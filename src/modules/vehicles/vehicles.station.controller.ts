import type { RequestHandler } from 'express';
import { sendSuccess } from '../../utils/response.js';
import type { UpdateVehicleCapabilityInput, VehicleListQuery } from './vehicles.station.schema.js';
import { listVehicles, updateVehicleCapability } from './vehicles.station.service.js';

export const listVehiclesHandler: RequestHandler = async (req, res) => {
  sendSuccess(res, await listVehicles(req.user!.stationId!, req.validated!.query as VehicleListQuery));
};

export const updateVehicleCapabilityHandler: RequestHandler = async (req, res) => {
  const data = await updateVehicleCapability(
    String(req.params['id']),
    req.body as UpdateVehicleCapabilityInput,
    req.user!.stationId!,
    req.user!.id,
  );
  sendSuccess(res, data, 200, 'Vehicle capability updated');
};
