import type { RequestHandler } from 'express';
import { sendSuccess } from '../../utils/response.js';
import type { CheckoutReservationsInput, HoldSeatsInput } from './reservations.station.schema.js';
import { checkoutReservations, holdSeats, listReservationsForTrip } from './reservations.station.service.js';

export const listTripReservationsHandler: RequestHandler = async (req, res) => {
  const items = await listReservationsForTrip(String(req.params['tripId'] ?? ''), req.user!.stationId);
  sendSuccess(res, { items, total: items.length });
};

export const holdSeatsHandler: RequestHandler = async (req, res) => {
  const result = await holdSeats(req.body as HoldSeatsInput, req.user!);
  sendSuccess(res, result, 201, 'Seats locked for 10 minutes');
};

export const checkoutHandler: RequestHandler = async (req, res) => {
  const receipt = await checkoutReservations(req.body as CheckoutReservationsInput, req.user!);
  sendSuccess(res, receipt, 200, 'Cash payment recorded and ticket issued');
};
