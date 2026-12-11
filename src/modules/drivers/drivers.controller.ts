import type { RequestHandler } from 'express';
import { Errors, sendSuccess } from '../../utils/response.js';
import { getDriverVehicles } from '../vehicles/vehicles.service.js';
import type { DemandQueryInput } from './drivers.schema.js';
import { getDriverDemand, getDriverMe } from './drivers.service.js';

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
  const demand = await getDriverDemand(query);
  sendSuccess(res, demand, 200);
};
