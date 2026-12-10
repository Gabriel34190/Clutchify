import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createTestDb } from './helpers/db.js';

describe('database migrations', () => {
  it('apply cleanly on a fresh database', async () => {
    const testDb = await createTestDb();
    const result = await testDb.db.execute(sql`select count(*)::int as n from information_schema.tables where table_schema='public'`);
    const rows = (result as unknown as { rows: { n: number }[] }).rows;
    expect(rows[0]!.n).toBeGreaterThanOrEqual(14);
    await testDb.close();
  });
});
