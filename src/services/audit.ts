import { and, desc, eq, lt } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { auditLogs } from '../db/schema.js';

export interface AuditEntry {
  guildId: string;
  actorId: string | null;
  action: string;
  targetType?: string;
  targetId?: string;
  data?: Record<string, unknown>;
}

/** Administration log: every mutating action is recorded here (who, what, when). */
export async function audit(db: DbOrTx, entry: AuditEntry): Promise<void> {
  await db.insert(auditLogs).values({
    guildId: entry.guildId,
    actorId: entry.actorId,
    action: entry.action,
    targetType: entry.targetType ?? null,
    targetId: entry.targetId ?? null,
    data: entry.data ?? {},
  });
}

export async function listAudit(db: DbOrTx, guildId: string, opts: { limit?: number; targetType?: string; targetId?: string } = {}) {
  const conds = [eq(auditLogs.guildId, guildId)];
  if (opts.targetType) conds.push(eq(auditLogs.targetType, opts.targetType));
  if (opts.targetId) conds.push(eq(auditLogs.targetId, opts.targetId));
  return db
    .select()
    .from(auditLogs)
    .where(and(...conds))
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
    .limit(Math.min(opts.limit ?? 20, 100));
}

export async function purgeAuditOlderThan(db: DbOrTx, cutoff: Date): Promise<number> {
  const res = await db.delete(auditLogs).where(lt(auditLogs.createdAt, cutoff)).returning({ id: auditLogs.id });
  return res.length;
}
