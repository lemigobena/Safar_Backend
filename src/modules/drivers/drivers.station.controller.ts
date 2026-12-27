import type { Request, Response } from 'express';
import { sendSuccess } from '../../utils/response.js';
import type { RegisterDriverInput } from './drivers.station.schema.js';
import { findDriverByNid, listDrivers, registerDriver } from './drivers.station.service.js';

export function listDriversHandler(req: Request, res: Response): void {
  const search = typeof req.query['search'] === 'string' ? req.query['search'] : undefined;
  const status = typeof req.query['status'] === 'string' ? req.query['status'] : undefined;
  const items = listDrivers(search, status);
  sendSuccess(res, { items, total: items.length });
}

export function getDriverByNidHandler(req: Request, res: Response): void {
  const driver = findDriverByNid(String(req.params['nid'] ?? ''));
  sendSuccess(res, driver);
}

export function registerDriverHandler(req: Request, res: Response): void {
  const operatorId = req.user?.sub ?? 'op-mercato-01';
  const driver = registerDriver(req.body as RegisterDriverInput, operatorId);
  sendSuccess(res, driver, 201, 'Driver and vehicle registered');
}
