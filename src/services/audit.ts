import { and, desc, eq, lt } from 'drizzle-orm';
import type { DbOrTransaction } from '../db/client.js';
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
export async function audit(db: DbOrTransaction, entry: AuditEntry): Promise<void> {
  await db.insert(auditLogs).values({
    guildId: entry.guildId,
    actorId: entry.actorId,
    action: entry.action,
    targetType: entry.targetType ?? null,
    targetId: entry.targetId ?? null,
    data: entry.data ?? {},
  });
}

export async function listAudit(db: DbOrTransaction, guildId: string, options: { limit?: number; targetType?: string; targetId?: string } = {}) {
  const conditions = [eq(auditLogs.guildId, guildId)];
  if (options.targetType) conditions.push(eq(auditLogs.targetType, options.targetType));
  if (options.targetId) conditions.push(eq(auditLogs.targetId, options.targetId));
  return db
    .select()
    .from(auditLogs)
    .where(and(...conditions))
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
    .limit(Math.min(options.limit ?? 20, 100));
}

export async function purgeAuditOlderThan(db: DbOrTransaction, cutoff: Date): Promise<number> {
  const deleted = await db.delete(auditLogs).where(lt(auditLogs.createdAt, cutoff)).returning({ id: auditLogs.id });
  return deleted.length;
}
