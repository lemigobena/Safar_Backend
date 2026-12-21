import type { RequestHandler } from 'express';
import { sendSuccess } from '../../utils/response.js';
import type { AuditListQuery } from './audit.schema.js';
import { getAuditLogById, queryAuditLogs } from './audit.service.js';

export const listAuditLogsHandler: RequestHandler = async (req, res) => {
  const query = (req.validated?.query ?? req.query) as AuditListQuery;
  const result = await queryAuditLogs(query);
  sendSuccess(res, result, 200, {
    limit: query.limit,
    nextCursor: result.nextCursor,
    hasMore: result.hasMore,
  });
};

export const getAuditLogByIdHandler: RequestHandler = async (req, res) => {
  const params = (req.validated?.params ?? req.params) as { id: string };
  const entry = await getAuditLogById(params.id);
  sendSuccess(res, entry, 200);
};
