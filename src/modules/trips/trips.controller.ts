import type { RequestHandler } from 'express';
import { sendSuccess } from '../../utils/response.js';
import type { TripIdParams } from './trips.schema.js';
import { getTripSeatMap } from './trips.service.js';

export const getTripSeatsHandler: RequestHandler = async (req, res) => {
  const { id } = (req.validated?.params ?? req.params) as TripIdParams;
  const viewerId = req.user?.role === 'PASSENGER' ? req.user.id : undefined;
  const seatMap = await getTripSeatMap(id, viewerId);
  sendSuccess(res, seatMap, 200);
};
