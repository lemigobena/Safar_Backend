import type { RequestHandler } from 'express';
import { openLiveConnection } from '../../realtime/liveEvents.js';
import { Errors, sendSuccess } from '../../utils/response.js';
import { getDriverVehicles } from '../vehicles/vehicles.service.js';
import { getDriverAlerts } from './alerts.service.js';
import type { DemandQueryInput } from './drivers.schema.js';
import { getDriverDemand, getDriverMe } from './drivers.service.js';
import { getDriverSettlements, getDriverTripSettlement } from './settlements.service.js';

export const getDriverMeHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const profile = await getDriverMe(req.user.id);
  sendSuccess(res, profile, 200);
};

export const getDriverVehiclesHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const vehicles = await getDriverVehicles(req.user.id);
  sendSuccess(res, { vehicles }, 200);
};

export const getDriverDemandHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const query = (req.validated?.query ?? req.query) as DemandQueryInput;
  const demand = await getDriverDemand(req.user.id, query);
  sendSuccess(res, demand, 200);
};

export const getDriverSettlementsHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const data = await getDriverSettlements(req.user.id);
  sendSuccess(res, data, 200);
};

export const getDriverTripSettlementHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const validated = req.validated?.params as { id?: string } | undefined;
  const raw = req.params['id'];
  const tripId = validated?.id ?? (Array.isArray(raw) ? (raw[0] ?? '') : (raw ?? ''));
  const ledger = await getDriverTripSettlement(req.user.id, tripId);
  sendSuccess(res, { settlement: ledger }, 200);
};

export const openDriverLiveHandler: RequestHandler = (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  openLiveConnection(req.user.id, res);
};

export const getDriverAlertsHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const alerts = await getDriverAlerts(req.user.id);
  sendSuccess(res, alerts, 200);
};
