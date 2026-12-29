import { db } from '../../config/db.js';
import { Errors } from '../../utils/response.js';
import { type SeatRow, seatRowsOf, type VehicleType } from '../../utils/seatLayout.js';

export interface VehicleApprovalSummary {
  id: string;
  tripId: string;
  approvalCode: string;
  capabilityPassed: boolean;
  decision: 'Approved' | 'Rejected';
  reason: string | null;
  decidedAt: string;
}

export interface DriverVehicleView {
  id: string;
  plateNo: string;
  vehicleType: VehicleType | null;
  seatCapacity: number;
  seatRows: SeatRow[] | null;
  permitExpiry: string;
  isPermitValid: boolean;
  complianceStatus: 'VERIFIED' | 'FLAGGED';
  latestApproval: VehicleApprovalSummary | null;
}

export async function getDriverVehicles(driverId: string): Promise<DriverVehicleView[]> {
  const now = Date.now();

  const vehicles = await db.orm.public.Vehicle.where({ driverId })
    .include('trips', (t) => t.include('approval'))
    .orderBy((v) => v.createdAt.asc())
    .all();

  return vehicles.map((vehicle) => {
    const isPermitValid = vehicle.permitExpiry.getTime() > now;

    const approvals = vehicle.trips
      .map((trip) => trip.approval)
      .filter((approval): approval is NonNullable<typeof approval> => approval !== null)
      .sort((a, b) => b.decidedAt.getTime() - a.decidedAt.getTime());

    const latest = approvals[0] ?? null;
    const latestApproval: VehicleApprovalSummary | null = latest
      ? {
          id: latest.id,
          tripId: latest.tripId,
          approvalCode: latest.approvalCode,
          capabilityPassed: latest.capabilityPassed,
          decision: latest.decision,
          reason: latest.reason,
          decidedAt: latest.decidedAt.toISOString(),
        }
      : null;

    const aprFailed =
      latestApproval !== null &&
      (!latestApproval.capabilityPassed || latestApproval.decision === 'Rejected');

    return {
      id: vehicle.id,
      plateNo: vehicle.plateNo,
      vehicleType: vehicle.vehicleType,
      seatCapacity: vehicle.seatCapacity,
      seatRows: seatRowsOf(vehicle),
      permitExpiry: vehicle.permitExpiry.toISOString(),
      isPermitValid,
      complianceStatus: isPermitValid && !aprFailed ? 'VERIFIED' : 'FLAGGED',
      latestApproval,
    };
  });
}

export async function getDriverVehicleById(driverId: string, vehicleId: string): Promise<DriverVehicleView> {
  const vehicles = await getDriverVehicles(driverId);
  const match = vehicles.find((v) => v.id === vehicleId);
  if (!match) {
    throw Errors.notFound('VEHICLE_NOT_FOUND', 'Registered vehicle not found for this driver');
  }
  return match;
}
