import { db } from '../../config/db.js';
import type { Models } from '../../generated/prisma/contract.d.js';
import { Errors, sanitizeJson } from '../../utils/response.js';
import type { AuditListQuery } from './audit.schema.js';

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

export interface AuditLogRecordView {
  id: string;
  entityType: string;
  entityId: string;
  action: string;
  oldValue: unknown;
  newValue: unknown;
  actorId: string;
  actorRole: string;
  channel: string;
  createdAt: string;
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

function toAuditRecordView(row: Models.public_AuditLog): AuditLogRecordView {
  return {
    id: row.id.toString(),
    entityType: row.entityType,
    entityId: row.entityId,
    action: row.action,
    oldValue: row.oldValue,
    newValue: row.newValue,
    actorId: row.actorId,
    actorRole: row.actorRole,
    channel: row.channel,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function queryAuditLogs(query: AuditListQuery): Promise<{
  items: AuditLogRecordView[];
  nextCursor: string | null;
  hasMore: boolean;
}> {
  const rows = await db.orm.public.AuditLog.orderBy((a) => a.id.desc()).all();

  const cursorId = query.cursor ? BigInt(query.cursor) : null;
  const fromDate = query.from ? new Date(query.from) : null;
  const toDate = query.to ? new Date(query.to) : null;
  const actionFilter = query.action?.toLowerCase();
  const entityFilter = query.entityType?.toLowerCase();
  const roleFilter = query.actorRole?.toLowerCase();
  const actorIdFilter = query.actorId?.toLowerCase();
  const channelFilter = query.channel?.toLowerCase();

  const filtered = rows.filter((row) => {
    if (cursorId !== null && row.id >= cursorId) return false;
    if (entityFilter && !row.entityType.toLowerCase().includes(entityFilter)) return false;
    if (actionFilter && !row.action.toLowerCase().includes(actionFilter)) return false;
    if (roleFilter && row.actorRole.toLowerCase() !== roleFilter) return false;
    if (actorIdFilter && !row.actorId.toLowerCase().includes(actorIdFilter)) return false;
    if (channelFilter && row.channel.toLowerCase() !== channelFilter) return false;
    if (fromDate && row.createdAt.getTime() < fromDate.getTime()) return false;
    if (toDate && row.createdAt.getTime() > toDate.getTime()) return false;
    return true;
  });

  const page = filtered.slice(0, query.limit);
  const hasMore = filtered.length > query.limit;
  const lastItem = page[page.length - 1];

  return {
    items: page.map(toAuditRecordView),
    nextCursor: hasMore && lastItem ? lastItem.id.toString() : null,
    hasMore,
  };
}

export async function getAuditLogById(id: string): Promise<AuditLogRecordView> {
  const targetId = BigInt(id);
  const row = await db.orm.public.AuditLog.where({ id: targetId }).first();
  if (!row) {
    throw Errors.notFound('AUDIT_LOG_NOT_FOUND', 'Audit log entry not found');
  }
  return toAuditRecordView(row);
}
