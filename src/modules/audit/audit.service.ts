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

function classifySeverity(action: string): 'error' | 'warning' | 'success' | 'info' {
  const upper = action.toUpperCase();
  if (
    upper.includes('FAILED') ||
    upper.includes('LOCKED') ||
    upper.includes('BLOCKED') ||
    upper.includes('DELETE') ||
    upper.includes('REJECT') ||
    upper.includes('DEACTIVATED')
  ) {
    return 'error';
  }
  if (
    upper.includes('FLAG') ||
    upper.includes('CONFIG') ||
    upper.includes('SWEEP') ||
    upper.includes('EXPIRED') ||
    upper.includes('CANCEL') ||
    upper.includes('TOGGLED')
  ) {
    return 'warning';
  }
  if (
    upper.includes('APPROVE') ||
    upper.includes('CREATED') ||
    upper.includes('PROVISION') ||
    upper.includes('PAID') ||
    upper.includes('CONFIRMED') ||
    upper.includes('UNLOCK') ||
    upper.includes('CLEARED')
  ) {
    return 'success';
  }
  return 'info';
}

export async function queryAuditLogs(query: AuditListQuery): Promise<{
  items: AuditLogRecordView[];
  total: number;
  nextCursor: string | null;
  hasMore: boolean;
}> {
  const sortAsc = query.sort === 'asc';
  const rows = await db.orm.public.AuditLog.orderBy((a) =>
    sortAsc ? a.id.asc() : a.id.desc(),
  ).all();

  const cursorId = query.cursor ? BigInt(query.cursor) : null;
  const fromDate = query.from ? new Date(query.from) : null;
  const toDate = query.to ? new Date(query.to) : null;
  const actionFilter = query.action?.toLowerCase();
  const entityFilter = query.entityType?.toLowerCase();
  const entityIdFilter = query.entityId?.toLowerCase();
  const roleFilter = query.actorRole?.toLowerCase();
  const actorIdFilter = query.actorId?.toLowerCase();
  const channelFilter = query.channel?.toLowerCase();
  const searchFilter = query.search?.toLowerCase();
  const severityFilter = query.severity;

  const matchingNoCursor = rows.filter((row) => {
    if (entityFilter && !row.entityType.toLowerCase().includes(entityFilter)) return false;
    if (entityIdFilter && !row.entityId.toLowerCase().includes(entityIdFilter)) return false;
    if (actionFilter && !row.action.toLowerCase().includes(actionFilter)) return false;
    if (roleFilter && row.actorRole.toLowerCase() !== roleFilter) return false;
    if (actorIdFilter && !row.actorId.toLowerCase().includes(actorIdFilter)) return false;
    if (channelFilter && row.channel.toLowerCase() !== channelFilter) return false;
    if (severityFilter && classifySeverity(row.action) !== severityFilter) return false;
    if (fromDate && row.createdAt.getTime() < fromDate.getTime()) return false;
    if (toDate && row.createdAt.getTime() > toDate.getTime()) return false;
    if (searchFilter) {
      const hay = [
        row.id.toString(),
        row.action,
        row.entityType,
        row.entityId,
        row.actorId,
        row.actorRole,
        row.channel,
        row.oldValue ? JSON.stringify(row.oldValue) : '',
        row.newValue ? JSON.stringify(row.newValue) : '',
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(searchFilter)) return false;
    }
    return true;
  });

  const filtered = matchingNoCursor.filter((row) => {
    if (cursorId !== null) {
      if (sortAsc ? row.id <= cursorId : row.id >= cursorId) return false;
    }
    return true;
  });

  const page = filtered.slice(0, query.limit);
  const hasMore = filtered.length > query.limit;
  const lastItem = page[page.length - 1];

  return {
    items: page.map(toAuditRecordView),
    total: matchingNoCursor.length,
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
