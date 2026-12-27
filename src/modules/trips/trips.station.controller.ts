import type { Request, Response } from 'express';
import { sendSuccess } from '../../utils/response.js';
import type { ListTripsQuery } from './trips.station.schema.js';
import { getTripById, listTrips } from './trips.station.service.js';

export function listTripsHandler(req: Request, res: Response): void {
  const trips = listTrips(req.query as ListTripsQuery);
  sendSuccess(res, { items: trips, total: trips.length });
}

export function getTripHandler(req: Request, res: Response): void {
  const trip = getTripById(String(req.params['id'] ?? ''));
  sendSuccess(res, trip);
}
