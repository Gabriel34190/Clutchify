import { createDb, runMigrations, type DbHandle } from '../../src/db/client.js';

/** Fresh in-memory Postgres (PGlite) with all migrations applied. */
export async function createTestDb(): Promise<DbHandle> {
  const handle = await createDb('pglite:memory');
  await runMigrations(handle);
  return handle;
}
