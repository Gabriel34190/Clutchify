import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createTestDb } from './helpers/db.js';

describe('database migrations', () => {
  it('apply cleanly on a fresh database', async () => {
    const h = await createTestDb();
    const res = await h.db.execute(sql`select count(*)::int as n from information_schema.tables where table_schema='public'`);
    const rows = (res as unknown as { rows: { n: number }[] }).rows;
    expect(rows[0]!.n).toBeGreaterThanOrEqual(14);
    await h.close();
  });
});
