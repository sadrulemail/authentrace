import {
  epcisBizStep,
  EVENT_TYPES,
  parseEpcisDocument,
  toEpcisQueryDocument,
  type EpcisCapture,
  type EpcisItem,
  type EventPayload,
} from '@authentrace/core';
import type { Database, Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import { AppError, badRequest, unprocessable } from '../lib/errors.js';
import type { ContainerService } from './containers.js';
import type { CustodyService } from './custody.js';
import { lockLot } from './lots.js';
import { assertCanWrite, lotVisibility } from './util.js';

/** An event ready to record: its loose units by lot, and its cases. */
interface Resolved {
  event: EpcisCapture;
  lots: Map<string, string[]>;
  containers: string[];
}

export interface EpcisQuery {
  from?: string | undefined;
  to?: string | undefined;
  recordedFrom?: string | undefined;
  recordedTo?: string | undefined;
  bizSteps?: string[] | undefined;
  epcs?: EpcisItem[] | undefined;
  after?: number | undefined;
  limit: number;
}

/**
 * EPCIS 2.0 for partners' own systems (ERP, WMS, track and trace): records the supply chain events
 * they send, under the same rules as the portal, and answers queries in the same format.
 */
export class EpcisService {
  constructor(
    private readonly db: Database,
    private readonly custody: CustodyService,
    private readonly containers: ContainerService,
  ) {}

  /**
   * Records every event of a document, or none. An event the organisation sent before (same
   * eventID) is skipped, so a document can be sent again safely after a lost connection.
   */
  async capture(actor: Actor, document: unknown) {
    assertCanWrite(actor);
    const { events, problems } = parseEpcisDocument(document);
    if (problems[0]?.index === null) throw badRequest(problems[0].message);
    if (problems.length > 0) {
      throw badRequest(
        `${problems.length === 1 ? 'An event' : `${problems.length} events`} in this document cannot be captured. Nothing was recorded.`,
        problems.slice(0, 50).map(({ index, eventId, message }) => ({ index, eventID: eventId, message })),
      );
    }

    return this.db.transaction(async (tx) => {
      const ids = events.flatMap((event) => (event.eventId ? [event.eventId] : []));
      // Waits for a document with the same ids that is being captured right now.
      const { rows: claimed } = await tx.query<{ epcis_id: string }>(
        `INSERT INTO epcis_captures (org_id, epcis_id, event_ids)
         SELECT $1, id, '{}'::uuid[] FROM unnest($2::text[]) id ORDER BY id
         ON CONFLICT DO NOTHING RETURNING epcis_id`,
        [actor.orgId, ids],
      );
      const fresh = new Set(claimed.map((row) => row.epcis_id));
      const { rows: earlier } = await tx.query<{ epcis_id: string; event_ids: string[] }>(
        `SELECT epcis_id, event_ids FROM epcis_captures
         WHERE org_id = $1 AND epcis_id = ANY ($2::text[]) AND cardinality(event_ids) > 0`,
        [actor.orgId, ids],
      );

      const pending: Resolved[] = [];
      for (const event of events) {
        if (event.eventId && !fresh.has(event.eventId)) continue;
        pending.push(await this.at(event, () => this.resolve(tx, actor, event)));
      }
      // Every lot is locked up front and in one order, so two documents never wait for each other.
      const lotIds = new Set(pending.flatMap(({ lots }) => [...lots.keys()]));
      for (const { event, containers } of pending) {
        for (const sscc of containers) {
          const contents = await this.at(event, () => this.containers.contentsBySscc(tx, actor, sscc));
          for (const lotId of contents.lotIds) lotIds.add(lotId);
        }
      }
      for (const lotId of [...lotIds].sort()) await lockLot(tx, lotId);

      const captured: Array<{ eventID: string | null; type: string; eventIds: string[] }> = [];
      for (const resolved of pending) {
        const { event } = resolved;
        const eventIds = await this.at(event, () => this.record(tx, actor, resolved));
        if (event.eventId) {
          await tx.query('UPDATE epcis_captures SET event_ids = $3 WHERE org_id = $1 AND epcis_id = $2', [
            actor.orgId,
            event.eventId,
            eventIds,
          ]);
        }
        captured.push({ eventID: event.eventId, type: event.type, eventIds });
      }
      return {
        captured,
        duplicates: earlier.map((row) => ({ eventID: row.epcis_id, eventIds: row.event_ids })),
      };
    });
  }

  /** Runs one step for an event; a refusal says which event it is about. */
  private async at<T>(event: EpcisCapture, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      const name = `Event ${event.index + 1}${event.eventId ? ` (${event.eventId})` : ''}`;
      throw new AppError(error.statusCode, error.code, `${name}: ${error.message} Nothing was recorded.`, {
        index: event.index,
        eventID: event.eventId,
        details: error.details,
      });
    }
  }

  /** Finds the lot of every unit. Without a lot in the EPC, the GTIN and serial must name one unit. */
  private async resolve(tx: Queryable, actor: Actor, event: EpcisCapture): Promise<Resolved> {
    const { rows } = await tx.query<{ n: number; lot_id: string }>(
      `SELECT w.n::int AS n, b.id AS lot_id
       FROM unnest($2::text[], $3::text[], $4::text[]) WITH ORDINALITY AS w(gtin, serial, lot, n)
       JOIN products p ON p.gtin = w.gtin::char(14)
       JOIN batches b ON b.product_id = p.id AND (w.lot IS NULL OR b.lot = w.lot)
       JOIN items i ON i.batch_id = b.id AND i.serial = w.serial
       WHERE ${lotVisibility(actor, '$1')}`,
      [
        actor.orgId,
        event.units.map((unit) => unit.gtin),
        event.units.map((unit) => unit.serial),
        event.units.map((unit) => unit.lot),
      ],
    );
    const lotsOf = new Map<number, string[]>();
    for (const row of rows) lotsOf.set(row.n, [...(lotsOf.get(row.n) ?? []), row.lot_id]);

    const name = (unit: EpcisCapture['units'][number]) =>
      `(01)${unit.gtin}${unit.lot ? `(10)${unit.lot}` : ''}(21)${unit.serial}`;
    const pick = (matches: (count: number) => boolean) =>
      event.units.filter((_, index) => matches(lotsOf.get(index + 1)?.length ?? 0)).map(name);
    const unknown = pick((count) => count === 0);
    if (unknown.length > 0) {
      throw unprocessable(`${unknown.length} of its units are unknown to your organisation.`, {
        units: unknown.slice(0, 50),
      });
    }
    const ambiguous = pick((count) => count > 1);
    if (ambiguous.length > 0) {
      throw unprocessable('Some serial numbers exist in several lots: put the lot (/10/) in the EPC.', {
        units: ambiguous.slice(0, 50),
      });
    }

    const lots = new Map<string, string[]>();
    event.units.forEach((unit, index) => {
      const lotId = lotsOf.get(index + 1)![0]!;
      lots.set(lotId, [...(lots.get(lotId) ?? []), unit.serial]);
    });
    return { event, lots, containers: event.containers };
  }

  private async record(
    tx: Queryable,
    actor: Actor,
    { event, lots, containers }: Resolved,
  ): Promise<string[]> {
    const { type, occurredAt, data } = event;
    const recipientOrgId = event.recipientOrgId ?? undefined;
    const location = event.location ?? undefined;
    const eventIds: string[] = [];
    for (const sscc of containers) {
      const { id } = await this.containers.contentsBySscc(tx, actor, sscc);
      const input = { occurredAt, location, data };
      if (type === 'shipped') {
        eventIds.push(...(await this.containers.shipIn(tx, actor, id, { ...input, recipientOrgId })));
      } else if (type === 'received') {
        eventIds.push(...(await this.containers.receiveIn(tx, actor, id, input)));
      } else {
        eventIds.push(...(await this.containers.cancelShipmentIn(tx, actor, id, input)));
      }
    }
    for (const [lotId, serials] of lots) {
      eventIds.push(
        await this.custody.recordLoose(tx, actor, lotId, {
          type,
          occurredAt,
          serials,
          recipientOrgId,
          location,
          data,
        }),
      );
    }
    return eventIds;
  }

  /** Events of the lots the organisation may see, in the order they were recorded. */
  async query(actor: Actor, query: EpcisQuery): Promise<{ document: object; next: number | null }> {
    const types = query.bizSteps
      ? EVENT_TYPES.filter((type) => query.bizSteps!.includes(epcisBizStep(type)))
      : null;
    const units = query.epcs?.filter((epc) => epc.kind === 'unit') ?? [];
    const { rows } = await this.db.query<{
      id: string;
      seq: number;
      payload: EventPayload;
      hash: string;
      signature: string;
    }>(
      `SELECT e.id, e.seq, e.payload, e.hash, e.signature
       FROM events e JOIN batches b ON b.id = e.batch_id JOIN products p ON p.id = b.product_id
       WHERE ${lotVisibility(actor, '$1')}
         AND ($2::timestamptz IS NULL OR e.occurred_at >= $2::timestamptz)
         AND ($3::timestamptz IS NULL OR e.occurred_at < $3::timestamptz)
         AND ($4::timestamptz IS NULL OR e.created_at >= $4::timestamptz)
         AND ($5::timestamptz IS NULL OR e.created_at < $5::timestamptz)
         AND ($6::text[] IS NULL OR e.type = ANY ($6::text[]))
         AND ($7::bigint IS NULL OR e.seq > $7::bigint)
         AND (NOT $8::boolean OR e.payload -> 'data' ->> 'sscc' = ANY ($9::text[]) OR e.id IN (
           SELECT ei.event_id FROM unnest($10::text[], $11::text[], $12::text[]) AS w(gtin, serial, lot)
           JOIN products wp ON wp.gtin = w.gtin::char(14)
           JOIN batches wb ON wb.product_id = wp.id AND (w.lot IS NULL OR wb.lot = w.lot)
           JOIN items wi ON wi.batch_id = wb.id AND wi.serial = w.serial
           JOIN event_items ei ON ei.item_id = wi.id))
       ORDER BY e.seq LIMIT $13`,
      [
        actor.orgId,
        query.from ?? null,
        query.to ?? null,
        query.recordedFrom ?? null,
        query.recordedTo ?? null,
        types,
        query.after ?? null,
        query.epcs !== undefined,
        query.epcs?.flatMap((epc) => (epc.kind === 'container' ? [epc.sscc] : [])) ?? [],
        units.map((unit) => unit.gtin),
        units.map((unit) => unit.serial),
        units.map((unit) => unit.lot),
        query.limit + 1,
      ],
    );
    const page = rows.slice(0, query.limit);
    return {
      document: toEpcisQueryDocument(page, new Date().toISOString()),
      next: rows.length > query.limit ? page[page.length - 1]!.seq : null,
    };
  }
}
