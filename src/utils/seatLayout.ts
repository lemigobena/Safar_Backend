import type { Models } from '../generated/prisma/contract.d.js';

export type VehicleType = NonNullable<Models.public_Vehicle['vehicleType']>;

/** One row of seats from front to back; seats are numbered left to right. */
export interface SeatRow {
  /** Seats left of the aisle, or all seats of a row without an aisle. */
  left: number;
  right: number;
  hasAisle: boolean;
  /** The driver sits in this row, in front on the left; not a passenger seat. */
  hasDriver: boolean;
}

/**
 * Usual passenger seats per type, front to back: "2+1" is two seats, the aisle and one
 * seat; "4" is a full row. The first row is beside the driver. Buses differ too much in
 * length to have one usual layout.
 */
export const USUAL_SEAT_LAYOUTS: Partial<Record<VehicleType, string>> = {
  MinibusStandard: '0+2/2+1/2+1/3',
  MinibusHighRoof: '0+2/2+1/2+1/2+1/4',
  MinibusCoaster: '0+1/2+2/2+2/2+2/2+2/2+2/4',
};

const MAX_SEATS_PER_ROW = 6;

/** Null when the text is not a layout with exactly `seatCapacity` seats. */
export function parseSeatLayout(layout: string, seatCapacity: number): SeatRow[] | null {
  const rows: SeatRow[] = [];
  for (const [index, part] of layout.split('/').entries()) {
    const match = /^(\d)(?:\+(\d))?$/.exec(part);
    if (!match) return null;
    const left = Number(match[1]);
    const right = Number(match[2] ?? 0);
    const seats = left + right;
    if (seats > MAX_SEATS_PER_ROW || (seats === 0 && index > 0)) return null;
    rows.push({ left, right, hasAisle: match[2] !== undefined, hasDriver: index === 0 });
  }
  const total = rows.reduce((sum, row) => sum + row.left + row.right, 0);
  return total === seatCapacity ? rows : null;
}

/** The layout stored at registration, or null so apps fall back to one guessed from the seat count. */
export function seatRowsOf(vehicle: {
  seatLayout: string | null;
  seatCapacity: number;
}): SeatRow[] | null {
  return vehicle.seatLayout ? parseSeatLayout(vehicle.seatLayout, vehicle.seatCapacity) : null;
}
