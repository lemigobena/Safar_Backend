import type { RequestHandler } from 'express';
import { Errors, sendSuccess } from '../../utils/response.js';
import type {
  AssignStationManagerInput,
  FlagsQuery,
  RemoveStationManagerInput,
  ReportsQuery,
} from './regional-managers.schema.js';
import {
  assignStationManager,
  getRegionalReports,
  listRegionalAuditLogs,
  listRegionalFlags,
  listRegionalRoutes,
  listRegionalStations,
  removeStationManager,
} from './regional-managers.service.js';

function requireRegionId(req: Parameters<RequestHandler>[0]): string {
  const regionId = req.user?.regionId;
  if (!regionId) {
    throw Errors.forbidden('REGION_SCOPE_MISSING', 'Regional jurisdiction is missing from session.');
  }
  return regionId;
}

export const getStationsHandler: RequestHandler = async (req, res) => {
  const regionId = requireRegionId(req);
  const stations = await listRegionalStations(regionId);
  sendSuccess(res, stations);
};

export const assignManagerHandler: RequestHandler = async (req, res) => {
  const regionId = requireRegionId(req);
  const stationId = req.params['stationId'] as string;
  const input = (req.validated?.body ?? req.body) as AssignStationManagerInput;
  const manager = await assignStationManager(
    regionId,
    stationId,
    { id: req.user!.id, name: req.user!.name },
    input,
  );
  sendSuccess(res, manager, 201, 'Station manager assigned successfully');
};

export const removeManagerHandler: RequestHandler = async (req, res) => {
  const regionId = requireRegionId(req);
  const stationId = req.params['stationId'] as string;
  const input = (req.validated?.body ?? req.body) as RemoveStationManagerInput;
  const result = await removeStationManager(
    regionId,
    stationId,
    { id: req.user!.id, name: req.user!.name },
    input.reason,
  );
  sendSuccess(res, result, 200, 'Station manager removed successfully');
};

export const getRoutesHandler: RequestHandler = async (req, res) => {
  const regionId = requireRegionId(req);
  const routes = await listRegionalRoutes(regionId);
  sendSuccess(res, routes);
};

export const getFlagsHandler: RequestHandler = async (req, res) => {
  const regionId = requireRegionId(req);
  const query = (req.validated?.query ?? req.query) as FlagsQuery;
  const flags = await listRegionalFlags(regionId, query);
  sendSuccess(res, flags);
};

export const getReportsHandler: RequestHandler = async (req, res) => {
  const regionId = requireRegionId(req);
  const query = (req.validated?.query ?? req.query) as ReportsQuery;
  const report = await getRegionalReports(regionId, query);
  sendSuccess(res, report);
};

export const getAuditLogsHandler: RequestHandler = async (req, res) => {
  const regionId = requireRegionId(req);
  const logs = await listRegionalAuditLogs(regionId);
  sendSuccess(res, logs);
};

