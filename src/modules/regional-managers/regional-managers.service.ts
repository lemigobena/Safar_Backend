import bcrypt from 'bcryptjs';
import { db } from '../../config/db.js';
import type { LanguageCode } from '../../utils/jwt.js';
import { AppError, Errors } from '../../utils/response.js';
import { logAudit } from '../audit/audit.service.js';
import type {
  AssignStationManagerInput,
  FlagsQuery,
  ReportsQuery,
} from './regional-managers.schema.js';

function formatTimeHHMM(date: Date): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function formatShortDateTime(date: Date): string {
  return date.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function formatAuditStamp(date: Date): string {
  return `${date.toISOString().slice(0, 10)} ${date.toTimeString().slice(0, 5)}`;
}

function formatDepartedLabel(date: Date, nowMs: number): string {
  const diffHrs = (nowMs - date.getTime()) / (60 * 60_000);
  if (diffHrs < 18) return formatTimeHHMM(date);
  if (diffHrs < 48) return 'Yesterday';
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

function toManagerStatus(isActive: boolean, lockedUntil: Date | null): 'Active' | 'Locked' | 'Deactivated' {
  if (!isActive) return 'Deactivated';
  if (lockedUntil && lockedUntil.getTime() > Date.now()) return 'Locked';
  return 'Active';
}

function isWithinHours(date: Date, hours: number, nowMs: number): boolean {
  return nowMs - date.getTime() <= hours * 60 * 60_000;
}

function toAuditChannel(raw: string): 'Web' | 'Mobile' | 'USSD' | 'Cron' {
  const lower = raw.toLowerCase();
  if (lower.includes('cron')) return 'Cron';
  if (lower.includes('ussd')) return 'USSD';
  if (lower.includes('mobile')) return 'Mobile';
  return 'Web';
}

async function loadRegionalSnapshot(regionId: string) {
  const [
    allStations,
    allManagers,
    allOperators,
    allRoutes,
    allVehicles,
    allTrips,
    allReservations,
    allPayments,
    allApprovals,
  ] = await Promise.all([
    db.orm.public.Station.all(),
    db.orm.public.StationManager.all(),
    db.orm.public.StationOperator.all(),
    db.orm.public.Route.all(),
    db.orm.public.Vehicle.all(),
    db.orm.public.Trip.all(),
    db.orm.public.Reservation.all(),
    db.orm.public.Payment.all(),
    db.orm.public.Approval.all(),
  ]);

  const stationById = new Map(allStations.map((s) => [s.id, s]));
  const regionStations = allStations.filter((s) => s.regionId === regionId && s.isActive);
  const regionStationIds = new Set(regionStations.map((s) => s.id));
  const routeById = new Map(allRoutes.map((r) => [r.id, r]));
  const vehicleById = new Map(allVehicles.map((v) => [v.id, v]));
  const approvalByTripId = new Map(allApprovals.map((a) => [a.tripId, a]));

  const reservationsByTripId = new Map<string, typeof allReservations>();
  for (const res of allReservations) {
    const list = reservationsByTripId.get(res.tripId) ?? [];
    list.push(res);
    reservationsByTripId.set(res.tripId, list);
  }

  const paymentByResId = new Map(allPayments.map((p) => [p.reservationId, p]));

  const getRouteLabel = (routeId: string) => {
    const r = routeById.get(routeId);
    if (!r) return 'Unknown route';
    const origin = stationById.get(r.originStationId)?.city ?? 'Origin';
    const dest = stationById.get(r.destinationStationId)?.city ?? 'Destination';
    return `${origin}–${dest}`;
  };

  return {
    allStations,
    stationById,
    regionStations,
    regionStationIds,
    allManagers,
    allOperators,
    allRoutes,
    routeById,
    vehicleById,
    allTrips,
    approvalByTripId,
    reservationsByTripId,
    paymentByResId,
    getRouteLabel,
  };
}

export async function listRegionalStations(regionId: string) {
  const snap = await loadRegionalSnapshot(regionId);
  const nowMs = Date.now();

  return snap.regionStations.map((station) => {
    const activeManager =
      snap.allManagers.find((m) => m.stationId === station.id && m.isActive) ?? null;

    const operatorsCount = snap.allOperators.filter(
      (op) => op.assignedStationId === station.id && op.isActive,
    ).length;

    const stationTrips = snap.allTrips
      .filter((t) => t.stationId === station.id)
      .sort((a, b) => b.plannedDeparture.getTime() - a.plannedDeparture.getTime());

    let departuresToday = 0;
    let seatsSoldToday = 0;
    let seatsOfferedToday = 0;
    let revenueEtbToday = 0;
    let flaggedCount = 0;

    for (const trip of stationTrips) {
      const approval = snap.approvalByTripId.get(trip.id);
      if (trip.isFlagged && !(approval && approval.decision === 'Approved')) {
        flaggedCount += 1;
      }

      const tripRes = snap.reservationsByTripId.get(trip.id) ?? [];
      const confirmed = tripRes.filter((r) => r.status === 'Confirmed');
      const vehicle = snap.vehicleById.get(trip.vehicleId);
      const seatCap = vehicle?.seatCapacity ?? 14;

      if (isWithinHours(trip.plannedDeparture, 24, nowMs)) {
        departuresToday += 1;
        seatsSoldToday += confirmed.length;
        seatsOfferedToday += seatCap;
        for (const r of tripRes) {
          const pay = snap.paymentByResId.get(r.id);
          if (pay && pay.status === 'Paid') {
            revenueEtbToday += Number(pay.amount);
          }
        }
      }
    }

    const recentDepartures = stationTrips.slice(0, 5).map((trip) => {
      const vehicle = snap.vehicleById.get(trip.vehicleId);
      const tripRes = snap.reservationsByTripId.get(trip.id) ?? [];
      const seatsBooked = tripRes.filter((r) => r.status === 'Confirmed').length;
      return {
        tripId: trip.id,
        time: formatTimeHHMM(trip.plannedDeparture),
        plateNo: vehicle?.plateNo ?? 'UNKNOWN',
        routeName: snap.getRouteLabel(trip.routeId),
        seatsBooked,
        seatCapacity: vehicle?.seatCapacity ?? 14,
        status: trip.status,
      };
    });

    return {
      id: station.id,
      name: station.name,
      city: station.city,
      operatorsCount,
      departuresToday,
      seatsSoldToday,
      seatsOfferedToday,
      revenueEtbToday: Math.round(revenueEtbToday),
      flaggedCount,
      manager: activeManager
        ? {
            managerId: activeManager.id,
            name: activeManager.name,
            email: activeManager.email,
            phone: activeManager.phone,
            preferredLang: activeManager.preferredLang as LanguageCode,
            status: toManagerStatus(activeManager.isActive, activeManager.lockedUntil),
            assignedStationId: activeManager.stationId,
          }
        : null,
      recentDepartures,
    };
  });
}

export async function assignStationManager(
  regionId: string,
  stationId: string,
  actor: { id: string; name: string },
  input: AssignStationManagerInput,
) {
  const station = await db.orm.public.Station.where({ id: stationId }).first();
  if (!station || station.regionId !== regionId) {
    throw Errors.notFound('STATION_NOT_FOUND', 'Station not found in your region.');
  }

  const email = input.email.trim().toLowerCase();
  const phone = input.phone.trim();

  const existingByEmail = await db.orm.public.StationManager.where({ email }).first();
  if (existingByEmail && existingByEmail.isActive) {
    throw Errors.conflict('DUPLICATE_EMAIL', 'Email or phone already assigned to an active manager.');
  }
  const existingByPhone = await db.orm.public.StationManager.where({ phone }).first();
  if (existingByPhone && existingByPhone.isActive) {
    throw Errors.conflict('DUPLICATE_PHONE', 'Email or phone already assigned to an active manager.');
  }

  const now = new Date();
  const passwordHash = await bcrypt.hash(input.password ?? 'SafarPass123', 10);

  let managerRecord;
  if (existingByEmail && !existingByEmail.isActive) {
    await db.orm.public.StationManager.where({ id: existingByEmail.id }).update({
      name: input.name.trim(),
      phone,
      passwordHash,
      preferredLang: input.preferredLang,
      stationId,
      isActive: true,
      failedAttempts: 0,
      lockedUntil: null,
      updatedAt: now,
    });
    managerRecord = await db.orm.public.StationManager.where({ id: existingByEmail.id }).first();
  } else {
    managerRecord = await db.orm.public.StationManager.create({
      name: input.name.trim(),
      email,
      phone,
      passwordHash,
      preferredLang: input.preferredLang,
      isActive: true,
      stationId,
      registeredByRegionalId: actor.id,
      updatedAt: now,
    });
  }

  if (!managerRecord) {
    throw new AppError(500, 'CREATE_FAILED', 'Could not create station manager account.');
  }

  await logAudit({
    entityType: 'StationManager',
    entityId: managerRecord.id,
    action: 'SUBORDINATE_CREATED',
    oldValue: null,
    newValue: {
      name: managerRecord.name,
      email: managerRecord.email,
      stationId,
      stationName: station.name,
      summary: `Assigned ${managerRecord.name} to ${station.name}`,
    },
    actorId: actor.id,
    actorRole: 'REGIONAL_MANAGER',
    channel: 'Web',
  });

  return {
    managerId: managerRecord.id,
    name: managerRecord.name,
    email: managerRecord.email,
    phone: managerRecord.phone,
    preferredLang: managerRecord.preferredLang as LanguageCode,
    status: toManagerStatus(managerRecord.isActive, managerRecord.lockedUntil),
    assignedStationId: managerRecord.stationId,
  };
}

export async function removeStationManager(
  regionId: string,
  stationId: string,
  actor: { id: string; name: string },
  reason: string,
) {
  const station = await db.orm.public.Station.where({ id: stationId }).first();
  if (!station || station.regionId !== regionId) {
    throw Errors.notFound('STATION_NOT_FOUND', 'Station not found in your region.');
  }

  const allManagers = await db.orm.public.StationManager.where({ stationId }).all();
  const activeManager = allManagers.find((m) => m.isActive);
  if (!activeManager) {
    throw Errors.notFound('NO_ACTIVE_MANAGER', 'No active manager at this station.');
  }

  await db.orm.public.StationManager.where({ id: activeManager.id }).update({
    isActive: false,
    updatedAt: new Date(),
  });

  await logAudit({
    entityType: 'StationManager',
    entityId: activeManager.id,
    action: 'SUBORDINATE_DEACTIVATED',
    oldValue: { isActive: true, stationId },
    newValue: {
      isActive: false,
      reason: reason.trim(),
      stationId,
      stationName: station.name,
      summary: `Removed ${activeManager.name} from ${station.name}: ${reason.trim()}`,
    },
    actorId: actor.id,
    actorRole: 'REGIONAL_MANAGER',
    channel: 'Web',
  });

  return { removed: true, managerId: activeManager.id };
}

export async function listRegionalRoutes(regionId: string) {
  const snap = await loadRegionalSnapshot(regionId);
  const nowMs = Date.now();

  const regionalRoutes = snap.allRoutes.filter(
    (r) =>
      r.isActive &&
      (snap.regionStationIds.has(r.originStationId) ||
        snap.regionStationIds.has(r.destinationStationId)),
  );

  return regionalRoutes.map((r) => {
    const origin = snap.stationById.get(r.originStationId)?.city ?? 'Origin';
    const destination = snap.stationById.get(r.destinationStationId)?.city ?? 'Destination';
    const routeTrips = snap.allTrips.filter((t) => t.routeId === r.id);

    let tripsToday = 0;
    let trips7d = 0;
    let trips30d = 0;
    let seatsSoldToday = 0;
    let seatsOfferedToday = 0;
    let seatsSold7d = 0;
    let seatsOffered7d = 0;
    let seatsSold30d = 0;
    let seatsOffered30d = 0;

    for (const trip of routeTrips) {
      const cap = snap.vehicleById.get(trip.vehicleId)?.seatCapacity ?? 14;
      const sold = (snap.reservationsByTripId.get(trip.id) ?? []).filter(
        (res) => res.status === 'Confirmed',
      ).length;

      if (isWithinHours(trip.plannedDeparture, 24 * 30, nowMs)) {
        trips30d += 1;
        seatsSold30d += sold;
        seatsOffered30d += cap;
      }
      if (isWithinHours(trip.plannedDeparture, 24 * 7, nowMs)) {
        trips7d += 1;
        seatsSold7d += sold;
        seatsOffered7d += cap;
      }
      if (isWithinHours(trip.plannedDeparture, 24, nowMs)) {
        tripsToday += 1;
        seatsSoldToday += sold;
        seatsOfferedToday += cap;
      }
    }

    const utilPct = seatsOffered30d > 0 ? Math.round((seatsSold30d / seatsOffered30d) * 100) : 0;
    const demand: 'High' | 'Normal' | 'Low' =
      utilPct >= 85 ? 'High' : utilPct >= 65 ? 'Normal' : 'Low';

    return {
      id: r.id,
      routeName: `${origin}–${destination}`,
      origin,
      destination,
      tripsToday,
      trips7d,
      trips30d,
      seatsSoldToday,
      seatsOfferedToday,
      seatsSold7d,
      seatsOffered7d,
      seatsSold30d,
      seatsOffered30d,
      officialFareEtb: Number(r.officialFare),
      demand,
    };
  });
}

export async function listRegionalFlags(regionId: string, query: FlagsQuery) {
  const snap = await loadRegionalSnapshot(regionId);
  const allAudits = await db.orm.public.AuditLog.orderBy((a) => a.id.asc()).all();
  const nowMs = Date.now();

  const maxHours =
    query.period === '1h' ? 1 : query.period === 'today' ? 24 : query.period === '7d' ? 24 * 7 : 24 * 30;

  const flaggedTrips = snap.allTrips
    .filter((t) => snap.regionStationIds.has(t.stationId) && t.isFlagged)
    .filter((t) => isWithinHours(t.actualDeparture ?? t.plannedDeparture, maxHours, nowMs))
    .sort((a, b) => b.plannedDeparture.getTime() - a.plannedDeparture.getTime());

  return flaggedTrips.map((trip) => {
    const station = snap.stationById.get(trip.stationId);
    const vehicle = snap.vehicleById.get(trip.vehicleId);
    const approval = snap.approvalByTripId.get(trip.id);
    const manager = snap.allManagers.find((m) => m.stationId === trip.stationId && m.isActive);
    const departedAt = trip.actualDeparture ?? trip.plannedDeparture;
    const diffHours = (nowMs - departedAt.getTime()) / (60 * 60_000);
    const period: 'today' | '7d' | '30d' = diffHours <= 24 ? 'today' : diffHours <= 24 * 7 ? '7d' : '30d';

    const tripAudits = allAudits
      .filter((a) => a.entityId === trip.id)
      .map((a) => {
        const val = a.newValue as Record<string, unknown> | null;
        return {
          logId: Number(a.id),
          timestamp: formatTimeHHMM(a.createdAt),
          actor: a.actorRole === 'STATION_MANAGER' ? (manager?.name ?? 'Station Manager') : 'System',
          action: a.action,
          detail: typeof val?.['summary'] === 'string' ? val['summary'] : a.action,
        };
      });

    if (tripAudits.length === 0) {
      tripAudits.push({
        logId: 0,
        timestamp: formatTimeHHMM(departedAt),
        actor: 'System',
        action: 'FLAGGED_UNAPPROVED',
        detail: 'System flagged departure',
      });
    }

    const isCorrected = Boolean(approval && approval.decision === 'Approved');

    return {
      id: trip.id,
      tripId: trip.id,
      departedLabel: formatDepartedLabel(departedAt, nowMs),
      departedFull: formatShortDateTime(departedAt),
      period,
      stationId: trip.stationId,
      stationName: station?.name ?? 'Station',
      plateNo: vehicle?.plateNo ?? 'UNKNOWN',
      routeName: snap.getRouteLabel(trip.routeId),
      status: (isCorrected ? 'Corrected' : 'Flagged') as 'Flagged' | 'Corrected',
      approvalCode: approval?.approvalCode ?? null,
      capabilityCheck: approval ? (approval.capabilityPassed ? 'Passed' : 'Failed') : 'Not recorded',
      stationManagerName: manager?.name ?? 'Unassigned',
      auditTrail: tripAudits,
      correctionNote: approval?.reason ?? trip.delayOrCancelNote ?? null,
    };
  });
}

export async function getRegionalReports(regionId: string, query: ReportsQuery) {
  const snap = await loadRegionalSnapshot(regionId);
  const nowMs = Date.now();
  const maxHours = query.period === 'today' ? 24 : query.period === '7d' ? 24 * 7 : 24 * 30;

  const targetStations = snap.regionStations.filter(
    (s) => !query.stationId || query.stationId === 'all' || s.id === query.stationId,
  );

  const rows = targetStations.map((station) => {
    const stationTrips = snap.allTrips.filter(
      (t) =>
        t.stationId === station.id &&
        isWithinHours(t.plannedDeparture, maxHours, nowMs),
    );

    let seatsSold = 0;
    let seatsOffered = 0;
    let revenueEtb = 0;
    let refunds = 0;
    let flagged = 0;

    for (const trip of stationTrips) {
      const cap = snap.vehicleById.get(trip.vehicleId)?.seatCapacity ?? 14;
      seatsOffered += cap;
      if (trip.isFlagged) flagged += 1;

      const tripRes = snap.reservationsByTripId.get(trip.id) ?? [];
      seatsSold += tripRes.filter((r) => r.status === 'Confirmed').length;

      for (const r of tripRes) {
        const pay = snap.paymentByResId.get(r.id);
        if (!pay) continue;
        if (pay.status === 'Paid') revenueEtb += Number(pay.amount);
        if (pay.status === 'Refunded' || pay.status === 'RefundPending') refunds += 1;
      }
    }

    const activeManagers = snap.allManagers.filter(
      (m) => m.stationId === station.id && m.isActive,
    ).length;
    const operators = snap.allOperators.filter(
      (op) => op.assignedStationId === station.id && op.isActive,
    ).length;

    return {
      stationId: station.id,
      station: station.name,
      departures: stationTrips.length,
      seatsSold,
      revenueEtb: Math.round(revenueEtb),
      refunds,
      flagged,
      utilizationPct: seatsOffered > 0 ? Math.round((seatsSold / seatsOffered) * 100) : 0,
      activeManagers,
      operators,
    };
  });

  const totals = rows.reduce(
    (acc, row) => ({
      departures: acc.departures + row.departures,
      seatsSold: acc.seatsSold + row.seatsSold,
      revenueEtb: acc.revenueEtb + row.revenueEtb,
      refunds: acc.refunds + row.refunds,
      flagged: acc.flagged + row.flagged,
    }),
    { departures: 0, seatsSold: 0, revenueEtb: 0, refunds: 0, flagged: 0 },
  );

  return { rows, totals };
}

export async function listRegionalAuditLogs(regionId: string) {
  const snap = await loadRegionalSnapshot(regionId);
  const allAudits = await db.orm.public.AuditLog.orderBy((a) => a.id.desc()).all();

  const regionManagerIds = new Set(
    snap.allManagers.filter((m) => snap.regionStationIds.has(m.stationId)).map((m) => m.id),
  );
  const regionOperatorIds = new Set(
    snap.allOperators.filter((o) => snap.regionStationIds.has(o.assignedStationId)).map((o) => o.id),
  );
  const regionTripIds = new Set(
    snap.allTrips.filter((t) => snap.regionStationIds.has(t.stationId)).map((t) => t.id),
  );

  const regionalManagersInRegion = await db.orm.public.RegionalManager.where({ regionId }).all();
  const rmIds = new Set(regionalManagersInRegion.map((r) => r.id));

  const nameById = new Map<string, string>();
  for (const rm of regionalManagersInRegion) nameById.set(rm.id, rm.name);
  for (const sm of snap.allManagers) nameById.set(sm.id, sm.name);
  for (const op of snap.allOperators) nameById.set(op.id, op.name);

  const filtered = allAudits.filter((a) => {
    const val = a.newValue as Record<string, unknown> | null;
    if (typeof val?.['stationId'] === 'string' && snap.regionStationIds.has(val['stationId'])) {
      return true;
    }
    if (typeof val?.['regionId'] === 'string' && val['regionId'] === regionId) {
      return true;
    }
    if (rmIds.has(a.actorId) || rmIds.has(a.entityId)) return true;
    if (regionManagerIds.has(a.actorId) || regionManagerIds.has(a.entityId)) return true;
    if (regionOperatorIds.has(a.actorId) || regionOperatorIds.has(a.entityId)) return true;
    if (regionTripIds.has(a.entityId)) return true;
    if (snap.regionStationIds.has(a.entityId)) return true;
    return false;
  });

  return filtered.slice(0, 100).map((a) => {
    const val = a.newValue as Record<string, unknown> | null;
    const summary =
      typeof val?.['summary'] === 'string'
        ? val['summary']
        : `${a.action.replace(/_/g, ' ').toLowerCase()} (${a.entityType})`;
    return {
      logId: Number(a.id),
      timestamp: formatAuditStamp(a.createdAt),
      entityId: a.entityId,
      action: a.action,
      actor: nameById.get(a.actorId) ?? (a.channel === 'Cron' ? 'Cron Worker' : a.actorRole),
      channel: toAuditChannel(a.channel),
      summary,
    };
  });
}
