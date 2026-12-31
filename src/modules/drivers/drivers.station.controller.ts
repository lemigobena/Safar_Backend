import type { RequestHandler } from 'express';
import { sendSuccess } from '../../utils/response.js';
import type { RegisterDriverInput } from './drivers.station.schema.js';
import { findDriverByNid, listDrivers, registerDriver } from './drivers.station.service.js';

export const listDriversHandler: RequestHandler = async (req, res) => {
  const search = typeof req.query['search'] === 'string' ? req.query['search'] : undefined;
  const status = typeof req.query['status'] === 'string' ? req.query['status'] : undefined;
  const items = await listDrivers(req.user!, search, status);
  sendSuccess(res, { items, total: items.length });
};

export const getDriverByNidHandler: RequestHandler = async (req, res) => {
  sendSuccess(res, await findDriverByNid(String(req.params['nid'] ?? '')));
};

export const registerDriverHandler: RequestHandler = async (req, res) => {
  const driver = await registerDriver(req.validated!.body as RegisterDriverInput, req.user!.id);
  sendSuccess(res, driver, 201, 'Driver and vehicle registered');
};
