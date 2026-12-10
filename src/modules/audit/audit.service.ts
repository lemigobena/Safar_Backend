import { db } from '../../config/db.js';
import type { Models } from '../../generated/prisma/contract.d.js';
import { sanitizeJson } from '../../utils/response.js';

export type DbClient = typeof db;
export type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type DbExecutor = DbClient | DbTx;
type AuditJsonValue = Models.public_AuditLog['oldValue'];

export interface AuditLogInput {
  entityType: string;
  entityId: string;
  action: string;
  oldValue?: unknown;
  newValue?: unknown;
  actorId: string;
  actorRole: string;
  channel: string;
}

/**
 * Append-only audit trail writer.
 * Intentionally exposes ONLY insert (`logAudit`) — no update or delete methods exist.
 */
export async function logAudit(
  entry: AuditLogInput,
  executor: DbExecutor = db,
): Promise<void> {
  const data = {
    entityType: entry.entityType,
    entityId: entry.entityId,
    action: entry.action,
    oldValue:
      entry.oldValue === undefined
        ? null
        : (sanitizeJson(entry.oldValue) as AuditJsonValue),
    newValue:
      entry.newValue === undefined
        ? null
        : (sanitizeJson(entry.newValue) as AuditJsonValue),
    actorId: entry.actorId,
    actorRole: entry.actorRole,
    channel: entry.channel,
  };

  await executor.orm.public.AuditLog.create(data);
}
