import type { RequestHandler } from 'express';
import { sendSuccess } from '../../utils/response.js';
import type { ListTripsQuery } from './trips.station.schema.js';
import { getTripById, listTrips } from './trips.station.service.js';

export const listTripsHandler: RequestHandler = async (req, res) => {
  const items = await listTrips(req.user!, req.validated!.query as ListTripsQuery);
  sendSuccess(res, { items, total: items.length });
};

export const getTripHandler: RequestHandler = async (req, res) => {
  sendSuccess(res, await getTripById(req.user!, String(req.params['id'] ?? '')));
};
