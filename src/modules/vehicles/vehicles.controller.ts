import type { RequestHandler } from 'express';
import { Errors, sendSuccess } from '../../utils/response.js';
import { getDriverVehicles } from './vehicles.service.js';

export const listMyVehiclesHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const vehicles = await getDriverVehicles(req.user.id);
  sendSuccess(res, { vehicles }, 200);
};
