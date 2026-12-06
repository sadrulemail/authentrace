import {
  isValidGtin,
  isValidLotOrSerial,
  linkTypeIri,
  normalizeGtin,
  type LinkType,
  type ProductLink,
} from '@authentrace/core';
import type { Queryable } from '../db/client.js';
import { badRequest } from '../lib/errors.js';

/** The GS1 JSON-LD context for linksets, announced in a Link header on every linkset response. */
export const LINKSET_CONTEXT = 'https://ref.gs1.org/standards/resolver/linkset-context';

export interface Identity {
  gtin: string;
  lot?: string | undefined;
  serial?: string | undefined;
}

export interface ResolvedLink {
  type: LinkType;
  href: string;
  title: string;
  /** Media type of the target. */
  mediaType?: string | undefined;
  hreflang?: string[] | undefined;
  /** Whether the request's query string (e.g. the code's `sig`) is forwarded on redirect. */
  forwardQuery: boolean;
}

export interface Resolution {
  /** The canonical Digital Link URI of the identifier. */
  anchor: string;
  description: string;
  /** False when no product with this GTIN is registered. */
  known: boolean;
  links: ResolvedLink[];
}

/** RFC 9264 linkset document, with GS1 link types as full IRIs. */
export type Linkset = { linkset: Array<Record<string, unknown>> };

const segment = encodeURIComponent;

/**
 * GS1 Digital Link resolver: maps a GTIN, a lot or a serialised unit to the links published for
 * it. The platform publishes the verification page; manufacturers publish everything else
 * (leaflets, safety and sustainability information, certificates) per product.
 */
export class ResolverService {
  constructor(
    private readonly db: Queryable,
    private readonly options: { resolverRoot: string },
  ) {}

  /** The resolver description file served at /.well-known/gs1resolver. */
  description() {
    return {
      name: 'AuthenTrace GS1 Digital Link resolver',
      resolverRoot: this.root,
      supportedPrimaryKeys: ['01'],
      supportedLinkType: [{ namespace: 'https://ref.gs1.org/voc/', prefix: 'gs1:' }],
      linkTypeDefaultCanBeLinkset: false,
      jsonLdContextLocation: LINKSET_CONTEXT,
    };
  }

  async resolve(identity: Identity): Promise<Resolution> {
    if (!isValidGtin(identity.gtin)) {
      throw badRequest(`"${identity.gtin}" is not a valid GTIN: check the length and the check digit.`);
    }
    for (const [name, value] of [
      ['lot', identity.lot],
      ['serial', identity.serial],
    ] as const) {
      if (value !== undefined && !isValidLotOrSerial(value)) {
        throw badRequest(`"${value}" is not a valid ${name} number.`);
      }
    }
    const gtin = normalizeGtin(identity.gtin);
    const path =
      `/01/${gtin}` +
      (identity.lot ? `/10/${segment(identity.lot)}` : '') +
      (identity.lot && identity.serial ? `/21/${segment(identity.serial)}` : '');
    const anchor = `${this.root}${path}`;

    const { rows } = await this.db.query<{ name: string; links: ProductLink[] }>(
      'SELECT name, links FROM products WHERE gtin = $1',
      [gtin],
    );
    const product = rows[0];

    // A unit's own page checks its signature and history; above unit level there is no page
    // to verify, so the code entry page is the service.
    const unit = Boolean(identity.lot && identity.serial);
    const verification: ResolvedLink = unit
      ? {
          type: 'verificationService',
          href: anchor,
          title: 'Verify this product: authenticity, supply chain journey and recalls',
          mediaType: 'text/html',
          hreflang: ['en', 'bn'],
          forwardQuery: true,
        }
      : {
          type: 'verificationService',
          href: `${this.root}/`,
          title: 'Check a product code',
          mediaType: 'text/html',
          hreflang: ['en', 'bn'],
          forwardQuery: false,
        };

    const published: ResolvedLink[] = (product?.links ?? []).map((link) => ({
      type: link.type,
      href: link.href,
      title: link.title,
      hreflang: link.lang ? [link.lang] : undefined,
      forwardQuery: false,
    }));
    const information = published.find((link) => link.type === 'pip');
    const fallback = unit || !information ? verification : information;

    return {
      anchor,
      description: product
        ? [product.name, identity.lot && `lot ${identity.lot}`, unit && `serial ${identity.serial}`]
            .filter(Boolean)
            .join(', ')
        : `Unregistered GTIN ${gtin}`,
      known: product !== undefined,
      links: [{ ...fallback, type: 'defaultLink' }, verification, ...published],
    };
  }

  /** The RFC 9264 linkset for a resolution, link types written as GS1 IRIs. */
  static linkset(resolution: Resolution): Linkset {
    const entry: Record<string, unknown> = {
      anchor: resolution.anchor,
      description: resolution.description,
    };
    for (const link of resolution.links) {
      const key = linkTypeIri(link.type);
      const target: Record<string, unknown> = { href: link.href, title: link.title };
      if (link.mediaType) target.type = link.mediaType;
      if (link.hreflang) target.hreflang = link.hreflang;
      if (link.forwardQuery) target.fwqs = true;
      entry[key] = [...((entry[key] as unknown[] | undefined) ?? []), target];
    }
    return { linkset: [entry] };
  }

  /**
   * Picks the redirect target among the links of one type. A link in a language the client
   * accepts wins; with several candidates and no preference, the client must choose (null).
   */
  static choose(links: ResolvedLink[], acceptLanguage: string | undefined): ResolvedLink | null {
    if (links.length <= 1) return links[0] ?? null;
    for (const lang of preferredLanguages(acceptLanguage)) {
      const match = links.find((link) =>
        link.hreflang?.some((value) => value === lang || value.startsWith(`${lang}-`)),
      );
      if (match) return match;
    }
    return null;
  }

  /** Target URL of a redirect, forwarding the request's query string (minus linkType) when allowed. */
  static target(link: ResolvedLink, query: Record<string, unknown>): string {
    if (!link.forwardQuery) return link.href;
    const forwarded = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (key === 'linkType') continue;
      for (const item of Array.isArray(value) ? value : [value]) {
        if (typeof item === 'string') forwarded.append(key, item);
      }
    }
    const text = forwarded.toString();
    if (!text) return link.href;
    return `${link.href}${link.href.includes('?') ? '&' : '?'}${text}`;
  }

  private get root(): string {
    return this.options.resolverRoot.replace(/\/+$/, '');
  }
}

/** Languages from an Accept-Language header, most preferred first, without wildcards. */
export function preferredLanguages(header: string | undefined): string[] {
  if (!header) return [];
  return header
    .split(',')
    .map((part, index) => {
      const [tag = '', ...params] = part.trim().split(';');
      const quality = params.map((param) => param.trim()).find((param) => param.startsWith('q='));
      return { tag: tag.toLowerCase(), q: quality ? Number(quality.slice(2)) : 1, index };
    })
    .filter((entry) => entry.tag && entry.tag !== '*' && entry.q > 0 && Number.isFinite(entry.q))
    .sort((a, b) => b.q - a.q || a.index - b.index)
    .flatMap((entry) => {
      const base = entry.tag.split('-')[0]!;
      return base === entry.tag ? [entry.tag] : [entry.tag, base];
    });
}
