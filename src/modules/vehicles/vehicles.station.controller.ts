import type { Request, Response } from 'express';
import { sendSuccess } from '../../utils/response.js';
import type { UpdateVehicleCapabilityInput, VehicleListQuery } from './vehicles.station.schema.js';
import { listVehicles, updateVehicleCapability } from './vehicles.station.service.js';

export function listVehiclesHandler(req: Request, res: Response): void {
  const stationId = req.user!.stationId!;
  const data = listVehicles(stationId, req.query as VehicleListQuery);
  sendSuccess(res, data);
}

export function updateVehicleCapabilityHandler(req: Request, res: Response): void {
  const stationId = req.user!.stationId!;
  const actorId = req.user!.sub;
  const actorRole = req.user!.role;
  const vehicleId = req.params['id'] as string;
  const data = updateVehicleCapability(
    vehicleId,
    req.body as UpdateVehicleCapabilityInput,
    stationId,
    actorId,
    actorRole
  );
  sendSuccess(res, data, 200, 'Vehicle capability updated');
}

