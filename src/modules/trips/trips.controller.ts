import type { RequestHandler } from 'express';
import { Errors, sendSuccess } from '../../utils/response.js';
import type {
  AnnounceTripInput,
  DriverTripsQueryInput,
  ReportDelayCancelInput,
} from './trips.schema.js';
import {
  announceDriverTrip,
  getDriverTripManifest,
  listDriverTrips,
  reportDriverTripDelayOrCancel,
} from './trips.service.js';

export const listDriverTripsHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const query = (req.validated?.query ?? req.query) as DriverTripsQueryInput;
  const trips = await listDriverTrips(req.user.id, query);
  sendSuccess(res, { trips }, 200);
};

export const announceTripHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const input = (req.validated?.body ?? req.body) as AnnounceTripInput;
  const trip = await announceDriverTrip(req.user.id, input);
  sendSuccess(res, { trip }, 201);
};

function getParamId(req: Parameters<RequestHandler>[0]): string {
  const validated = req.validated?.params as { id?: string } | undefined;
  if (validated?.id) return validated.id;
  const raw = req.params['id'];
  return Array.isArray(raw) ? (raw[0] ?? '') : (raw ?? '');
}

export const getTripManifestHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const tripId = getParamId(req);
  const data = await getDriverTripManifest(req.user.id, tripId);
  sendSuccess(res, data, 200);
};

export const reportTripDelayCancelHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const tripId = getParamId(req);
  const input = (req.validated?.body ?? req.body) as ReportDelayCancelInput;
  const result = await reportDriverTripDelayOrCancel(req.user.id, tripId, input);
  sendSuccess(res, result, 200);
};
