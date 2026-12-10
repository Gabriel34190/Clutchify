import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from './schema.js';

/**
 * Database access. Production uses PostgreSQL through node-postgres.
 * `pglite:<dir>` or `pglite:memory` uses PGlite — a real Postgres engine compiled to WASM —
 * for tests and local development without a PostgreSQL server. Both share the same
 * schema and SQL migrations.
 */
export type Db = NodePgDatabase<typeof schema>;
export type Transaction = Parameters<Parameters<Db['transaction']>[0]>[0];
/** Anything that can run queries: the db itself or a transaction. */
export type DbOrTransaction = Db | Transaction;

export interface DbHandle {
  db: Db;
  close: () => Promise<void>;
  kind: 'postgres' | 'pglite';
}

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../drizzle');

export async function createDb(url: string, options: { ssl?: boolean } = {}): Promise<DbHandle> {
  if (url.startsWith('pglite:')) {
    const { PGlite } = await import('@electric-sql/pglite');
    const { drizzle } = await import('drizzle-orm/pglite');
    const target = url.slice('pglite:'.length);
    let client;
    if (target === 'memory' || target === '') {
      client = new PGlite();
    } else {
      mkdirSync(target, { recursive: true });
      client = new PGlite(target);
    }
    const db = drizzle(client, { schema }) as unknown as Db;
    return { db, kind: 'pglite', close: () => client.close() };
  }
  const postgres = await import('pg');
  const { drizzle } = await import('drizzle-orm/node-postgres');
  const pool = new postgres.default.Pool({
    connectionString: url,
    max: 10,
    ssl: options.ssl ? { rejectUnauthorized: false } : undefined,
  });
  pool.on('error', (error) => {
    // Imported lazily to keep this module free of config side effects in tests.
    console.error('[db] idle client error', error.message);
  });
  const db = drizzle(pool, { schema });
  return { db, kind: 'postgres', close: () => pool.end() };
}

export async function runMigrations(handle: DbHandle): Promise<void> {
  if (handle.kind === 'pglite') {
    const { migrate } = await import('drizzle-orm/pglite/migrator');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await migrate(handle.db as any, { migrationsFolder: MIGRATIONS_DIR });
  } else {
    const { migrate } = await import('drizzle-orm/node-postgres/migrator');
    await migrate(handle.db, { migrationsFolder: MIGRATIONS_DIR });
  }
}
