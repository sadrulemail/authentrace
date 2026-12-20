import { mkdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';

export type Row = Record<string, unknown>;

/** The part of a database connection that services use. Works the same inside and outside a transaction. */
export interface Queryable {
  query<T = Row>(text: string, params?: readonly unknown[]): Promise<{ rows: T[] }>;
  /** Runs one or more statements without parameters (migrations). */
  exec(text: string): Promise<void>;
}

export interface Database extends Queryable {
  readonly kind: 'postgres' | 'pglite';
  /** Runs `work` in a transaction. Inside it, use only the `tx` handle it receives. */
  transaction<T>(work: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const INT8_OID = 20;
const DATE_OID = 1082;

/**
 * PostgreSQL when DATABASE_URL is set; otherwise PGlite, a WebAssembly build of PostgreSQL that
 * runs in-process. Same SQL, same behaviour, no server to install for development and tests.
 */
export async function createDatabase(options: {
  url?: string | undefined;
  pgliteDataDir: string;
}): Promise<Database> {
  return options.url ? createPostgres(options.url) : createPglite(options.pgliteDataDir);
}

function createPostgres(url: string): Database {
  // BIGINT as a JS number (sequence values stay far below 2^53); DATE as the plain `YYYY-MM-DD` string.
  pg.types.setTypeParser(INT8_OID, (value: string) => Number(value));
  pg.types.setTypeParser(DATE_OID, (value: string) => value);
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  // An idle connection the server closes (a restart, a failover) is reported here. Without a
  // listener Node treats it as an uncaught error and the API exits; the pool replaces it anyway.
  pool.on('error', (error) => console.error(`Lost an idle database connection: ${error.message}`));

  const wrap = (client: pg.Pool | pg.PoolClient): Queryable => ({
    async query<T>(text: string, params?: readonly unknown[]) {
      const result = await client.query(text, params as unknown[] | undefined);
      return { rows: result.rows as T[] };
    },
    async exec(text: string) {
      await client.query(text);
    },
  });

  return {
    kind: 'postgres',
    ...wrap(pool),
    async transaction<T>(work: (tx: Queryable) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      // A connection that breaks mid-transaction fails the query (or the COMMIT) below and must
      // not go back into the pool.
      let broken: Error | undefined;
      const onError = (error: Error) => {
        broken = error;
      };
      client.on('error', onError);
      try {
        await client.query('BEGIN');
        const result = await work(wrap(client));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(onError);
        throw error;
      } finally {
        client.removeListener('error', onError);
        client.release(broken);
      }
    },
    close: () => pool.end(),
  };
}

async function createPglite(dataDir: string): Promise<Database> {
  const inMemory = dataDir === 'memory://';
  if (!inMemory) mkdirSync(dataDir, { recursive: true });
  const db = await PGlite.create(inMemory ? undefined : dataDir, {
    parsers: {
      [INT8_OID]: (value: string) => Number(value),
      [DATE_OID]: (value: string) => value,
    },
  });

  type PgliteLike = Pick<PGlite, 'query' | 'exec'>;
  const wrap = (client: PgliteLike): Queryable => ({
    async query<T>(text: string, params?: readonly unknown[]) {
      const result = await client.query<T>(text, params as unknown[] | undefined);
      return { rows: result.rows };
    },
    async exec(text: string) {
      await client.exec(text);
    },
  });

  return {
    kind: 'pglite',
    ...wrap(db),
    transaction: <T>(work: (tx: Queryable) => Promise<T>) => db.transaction((tx) => work(wrap(tx))),
    close: () => db.close(),
  };
}

/** PostgreSQL unique-violation, used to turn duplicate inserts into 409 responses. */
export function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '23505';
}
