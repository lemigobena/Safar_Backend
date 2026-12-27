import type { Request, Response } from 'express';
import { sendSuccess } from '../../utils/response.js';
import type { CheckoutReservationsInput, HoldSeatsInput } from './reservations.station.schema.js';
import {
  checkoutReservations,
  holdSeats,
  listReservationsForTrip,
} from './reservations.station.service.js';

export function listTripReservationsHandler(req: Request, res: Response): void {
  const items = listReservationsForTrip(String(req.params['tripId'] ?? ''));
  sendSuccess(res, { items, total: items.length });
}

export function holdSeatsHandler(req: Request, res: Response): void {
  const actorId = req.user?.sub ?? 'op-mercato-01';
  const result = holdSeats(req.body as HoldSeatsInput, actorId);
  sendSuccess(res, result, 201, 'Seats locked for 10 minutes');
}

export function checkoutHandler(req: Request, res: Response): void {
  const actorId = req.user?.sub ?? 'op-mercato-01';
  const receipt = checkoutReservations(req.body as CheckoutReservationsInput, actorId);
  sendSuccess(res, receipt, 200, 'Cash payment recorded and ticket issued');
}
