import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import {
  getMobileMoneyGatewayHealth,
  getWebhookSecret,
  parseWebhookPayload,
  verifyWebhookSignature,
} from '../../adapters/mobileMoney.adapter.js';
import {
  getRecentSimulatedSms,
  getUssdSmsGatewayHealth,
  handleUssdRequest,
} from '../../adapters/ussdSms.adapter.js';
import { db } from '../../config/db.js';
import { env } from '../../config/env.js';
import { expireStaleSeatLocks } from '../../jobs/seatLock.job.js';
import { getApiLatencyMetrics, getRecentRequestLogs } from '../../middlewares/metrics.middleware.js';
import { Errors } from '../../utils/response.js';
import { logAudit } from '../audit/audit.service.js';
import type {
  ChangeDeveloperPasswordInput,
  DeleteDeveloperAccountInput,
  ProvisionAccountInput,
  SimulateUssdInput,
  ToggleAccountStatusInput,
  UnlockAccountInput,
  VerifyWebhookInput,
} from './developers.schema.js';

export interface SystemRuntimeConfig {
  seatLockTtlMinutes: number;
  seatLockSweepIntervalSeconds: number;
  authMaxFailedAttempts: number;
  authLockoutMinutes: number;
  ussdShortcode: string;
  maintenanceMode: boolean;
  readOnlyOperationalAccess: boolean;
  maxHoldsPerPassenger: number;
  webhookGraceSeconds: number;
  jwtAccessTtlMinutes: number;
  apiRateLimitPerMin: number;
  authRateLimitPer15m: number;
  corsOrigins: string;
  defaultLanguage: 'EN' | 'AM' | 'AO';
  gatewayMode: 'simulated' | 'live';
  smsRetryAttempts: number;
  allowWalkInBookings: boolean;
  enforceHmacSignatures: boolean;
  verboseRequestLogging: boolean;
  auditRetentionDays: number;
  logRetentionDays: number;
  metricsIntervalSeconds: number;
  slowQueryThresholdMs: number;
  updatedAt: string;
  updatedBy: string | null;
}

export interface ServiceHealthInfo {
  id:
    | 'backend'
    | 'postgres'
    | 'developer-web'
    | 'station-operator'
    | 'station-manager'
    | 'regional-manager'
    | 'federal-manager'
    | 'passenger-mobile'
    | 'driver-mobile';
  name: string;
  kind: 'Backend' | 'Database' | 'Web Frontend' | 'Mobile App';
  port: number | null;
  url: string | null;
  status: 'Healthy' | 'Down';
  latencyMs: number | null;
  httpStatus: number | null;
  error: string | null;
  note: string | null;
  lastCheckedAt: string;
}

const runtimeConfig: SystemRuntimeConfig = {
  seatLockTtlMinutes: env.SEAT_LOCK_TTL_MINUTES,
  seatLockSweepIntervalSeconds: env.SEAT_LOCK_SWEEP_INTERVAL_SECONDS,
  authMaxFailedAttempts: env.AUTH_MAX_FAILED_ATTEMPTS,
  authLockoutMinutes: env.AUTH_LOCKOUT_MINUTES,
  ussdShortcode: env.USSD_SERVICE_CODE,
  maintenanceMode: false,
  readOnlyOperationalAccess: true,
  maxHoldsPerPassenger: 3,
  webhookGraceSeconds: 120,
  jwtAccessTtlMinutes: 30,
  apiRateLimitPerMin: 120,
  authRateLimitPer15m: 20,
  corsOrigins: env.CORS_ORIGIN === '*' ? '' : env.CORS_ORIGIN,
  defaultLanguage: 'EN',
  gatewayMode: 'simulated',
  smsRetryAttempts: 2,
  allowWalkInBookings: true,
  enforceHmacSignatures: true,
  verboseRequestLogging: false,
  auditRetentionDays: 365,
  logRetentionDays: 30,
  metricsIntervalSeconds: 30,
  slowQueryThresholdMs: 500,
  updatedAt: new Date().toISOString(),
  updatedBy: null,
};

let hydratedFromDb = false;

async function ensureHydratedFromDb(): Promise<void> {
  if (hydratedFromDb) return;
  try {
    const latestCfgLogs = await db.orm.public.AuditLog.where({ entityType: 'SystemConfig' })
      .orderBy((a) => a.createdAt.desc())
      .limit(1)
      .all();

    const latestCfg = latestCfgLogs[0]?.newValue as Partial<SystemRuntimeConfig> | null | undefined;
    if (latestCfg && typeof latestCfg === 'object') {
      Object.assign(runtimeConfig, latestCfg);
    }
    hydratedFromDb = true;
  } catch {
    // Allow retry on next call if DB is temporarily unavailable during unit tests
  }
}

export async function getSystemConfigHydrated(): Promise<SystemRuntimeConfig> {
  await ensureHydratedFromDb();
  return { ...runtimeConfig };
}

export function getSystemConfig(): SystemRuntimeConfig {
  return { ...runtimeConfig };
}

async function probeHttpEndpoint(
  port: number,
  path = '/',
  timeoutMs = 450,
): Promise<{
  healthy: boolean;
  latencyMs: number | null;
  httpStatus: number | null;
  error: string | null;
  url: string;
}> {
  const candidates = [`http://127.0.0.1:${port}${path}`, `http://localhost:${port}${path}`];
  let lastError = 'Unreachable';

  for (const url of candidates) {
    const started = Date.now();
    try {
      const response = await fetch(url, {
        method: 'GET',
        signal: AbortSignal.timeout(timeoutMs),
      });
      const latencyMs = Math.max(1, Date.now() - started);
      if (response.status < 500) {
        return {
          healthy: true,
          latencyMs,
          httpStatus: response.status,
          error: null,
          url,
        };
      }
      lastError = `HTTP ${response.status}`;
      return {
        healthy: false,
        latencyMs,
        httpStatus: response.status,
        error: lastError,
        url,
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'TimeoutError') {
        lastError = `Timeout after ${timeoutMs}ms`;
      } else {
        lastError = 'Connection refused';
      }
    }
  }

  return {
    healthy: false,
    latencyMs: null,
    httpStatus: null,
    error: lastError,
    url: `http://localhost:${port}${path}`,
  };
}

export async function listServiceHealthStatuses(): Promise<{
  services: ServiceHealthInfo[];
  summary: { total: number; healthy: number; down: number };
  checkedAt: string;
}> {
  const checkedAt = new Date().toISOString();

  const dbStart = Date.now();
  let dbHealthy = true;
  let dbError: string | null = null;
  try {
    await db.orm.public.Region.first();
  } catch (err) {
    dbHealthy = false;
    dbError = err instanceof Error ? err.message : 'Database connection failed';
  }
  const dbLatencyMs = Math.max(1, Date.now() - dbStart);

  const webTargets: Array<{
    id: ServiceHealthInfo['id'];
    name: string;
    port: number;
  }> = [
    { id: 'developer-web', name: 'System Admin Web', port: 5173 },
    { id: 'station-operator', name: 'Station Operator Web', port: 5174 },
    { id: 'station-manager', name: 'Station Manager Web', port: 5175 },
    { id: 'regional-manager', name: 'Regional Manager Web', port: 5176 },
    { id: 'federal-manager', name: 'Federal Manager Web', port: 5177 },
  ];

  const webResults = await Promise.all(
    webTargets.map(async (target): Promise<ServiceHealthInfo> => {
      const probe = await probeHttpEndpoint(target.port, '/');
      return {
        id: target.id,
        name: target.name,
        kind: 'Web Frontend',
        port: target.port,
        url: probe.url,
        status: probe.healthy ? 'Healthy' : 'Down',
        latencyMs: probe.latencyMs,
        httpStatus: probe.httpStatus,
        error: probe.healthy ? null : probe.error,
        note: null,
        lastCheckedAt: checkedAt,
      };
    }),
  );

  const services: ServiceHealthInfo[] = [
    {
      id: 'backend',
      name: 'Safar Backend API',
      kind: 'Backend',
      port: env.PORT,
      url: `http://localhost:${env.PORT}/health`,
      status: 'Healthy',
      latencyMs: 1,
      httpStatus: 200,
      error: null,
      note: 'Serving live API requests',
      lastCheckedAt: checkedAt,
    },
    {
      id: 'postgres',
      name: 'PostgreSQL 18 Database',
      kind: 'Database',
      port: 5432,
      url: null,
      status: dbHealthy ? 'Healthy' : 'Down',
      latencyMs: dbHealthy ? dbLatencyMs : null,
      httpStatus: null,
      error: dbError,
      note: dbHealthy ? 'Primary database reachable' : 'Database query failed',
      lastCheckedAt: checkedAt,
    },
    ...webResults,
    {
      id: 'passenger-mobile',
      name: 'Passenger Mobile App (API Link)',
      kind: 'Mobile App',
      port: null,
      url: `http://localhost:${env.PORT}/api/passengers`,
      status: dbHealthy ? 'Healthy' : 'Down',
      latencyMs: dbHealthy ? dbLatencyMs : null,
      httpStatus: null,
      error: dbHealthy ? null : 'Dependent database is down',
      note: 'Mobile client backed by Safar Backend API',
      lastCheckedAt: checkedAt,
    },
    {
      id: 'driver-mobile',
      name: 'Driver Mobile App (API Link)',
      kind: 'Mobile App',
      port: null,
      url: `http://localhost:${env.PORT}/api/drivers`,
      status: dbHealthy ? 'Healthy' : 'Down',
      latencyMs: dbHealthy ? dbLatencyMs : null,
      httpStatus: null,
      error: dbHealthy ? null : 'Dependent database is down',
      note: 'Mobile client backed by Safar Backend API',
      lastCheckedAt: checkedAt,
    },
  ];

  const healthy = services.filter((s) => s.status === 'Healthy').length;
  const down = services.length - healthy;

  return {
    services,
    summary: {
      total: services.length,
      healthy,
      down,
    },
    checkedAt,
  };
}

interface HourBucket {
  label: string;
  succeeded: number;
  failed: number;
}

function build12HourBuckets(
  events: Array<{ timestamp: Date | string; ok: boolean }>,
  nowMs = Date.now(),
): {
  totalRequests: number;
  succeededRequests: number;
  failedRequests: number;
  history: HourBucket[];
} {
  const hours: HourBucket[] = [];
  const startMs = nowMs - 11 * 60 * 60_000;
  for (let i = 0; i < 12; i += 1) {
    const d = new Date(startMs + i * 60 * 60_000);
    hours.push({
      label: `${String(d.getHours()).padStart(2, '0')}:00`,
      succeeded: 0,
      failed: 0,
    });
  }

  let succeededRequests = 0;
  let failedRequests = 0;

  for (const ev of events) {
    if (ev.ok) succeededRequests += 1;
    else failedRequests += 1;

    const ts = ev.timestamp instanceof Date ? ev.timestamp.getTime() : Date.parse(ev.timestamp);
    if (Number.isNaN(ts)) continue;
    const hoursAgo = Math.floor((nowMs - ts) / 3_600_000);
    if (hoursAgo >= 0 && hoursAgo < 12) {
      const idx = 11 - hoursAgo;
      if (ev.ok) hours[idx]!.succeeded += 1;
      else hours[idx]!.failed += 1;
    }
  }

  return {
    totalRequests: succeededRequests + failedRequests,
    succeededRequests,
    failedRequests,
    history: hours,
  };
}

export async function getGatewayHealthReport() {
  const dbStarted = Date.now();
  let dbStatus: 'Healthy' | 'Degraded' = 'Healthy';
  try {
    await db.orm.public.Region.first();
  } catch {
    dbStatus = 'Degraded';
  }
  const dbLatencyMs = Math.max(1, Date.now() - dbStarted);

  const [mobileMoney, ussdSms, payments, ussdReservations, ussdRequests, auditLogs] =
    await Promise.all([
      getMobileMoneyGatewayHealth({ simulateTimeout: false }),
      getUssdSmsGatewayHealth(),
      db.orm.public.Payment.all(),
      db.orm.public.Reservation.where({ channel: 'USSD' }).all(),
      db.orm.public.TripRequest.where({ channel: 'USSD' }).all(),
      db.orm.public.AuditLog.all(),
    ]);

  const nowMs = Date.now();
  const telebirrEvents = payments
    .filter((p) => (p.txRef ?? '').toUpperCase().startsWith('TEL'))
    .map((p) => ({ timestamp: p.createdAt, ok: p.status === 'Paid' }));
  const cbeEvents = payments
    .filter((p) => (p.txRef ?? '').toUpperCase().startsWith('CBE'))
    .map((p) => ({ timestamp: p.createdAt, ok: p.status === 'Paid' }));
  const ussdEvents = [
    ...ussdReservations.map((r) => ({
      timestamp: r.createdAt,
      ok: r.status === 'Confirmed' || r.status === 'Locked',
    })),
    ...ussdRequests.map((r) => ({ timestamp: r.createdAt, ok: true })),
  ];
  const recentLogs = getRecentRequestLogs(150);
  const pgEvents = [
    ...auditLogs.map((a) => ({
      timestamp: a.createdAt,
      ok: !a.action.toUpperCase().includes('FAIL'),
    })),
    ...recentLogs.map((l) => ({
      timestamp: l.timestamp,
      ok: l.status < 400,
    })),
  ];

  const enrichedMobileMoney = mobileMoney.map((g) => {
    const baseEvents = g.id === 'telebirr' ? telebirrEvents : cbeEvents;
    const stats = build12HourBuckets(baseEvents, nowMs);
    return { ...g, stats };
  });

  const ussdCard = {
    ...ussdSms,
    stats: build12HourBuckets(ussdEvents, nowMs),
  };

  const databaseCard = {
    id: 'postgres_cron',
    name: 'PostgreSQL 18 Primary + Seat-Lock Cron',
    mode: 'live' as const,
    status: dbStatus,
    latencyMs: dbLatencyMs,
    sweepIntervalSeconds: runtimeConfig.seatLockSweepIntervalSeconds,
    seatLockTtlMinutes: runtimeConfig.seatLockTtlMinutes,
    lastCheckedAt: new Date().toISOString(),
    stats: build12HourBuckets(pgEvents, nowMs),
  };

  return {
    gateways: [...enrichedMobileMoney, ussdCard, databaseCard],
    summary: {
      total: enrichedMobileMoney.length + 2,
      healthy:
        enrichedMobileMoney.filter((g) => g.status === 'Healthy').length +
        (ussdCard.status === 'Healthy' ? 1 : 0) +
        (dbStatus === 'Healthy' ? 1 : 0),
    },
  };
}

export async function getDeveloperLogsSnapshot() {
  const [auditLogs, payments, reservations, trips, approvals, settlements] = await Promise.all([
    db.orm.public.AuditLog.orderBy((a) => a.id.desc()).limit(200).all(),
    db.orm.public.Payment.all(),
    db.orm.public.Reservation.all(),
    db.orm.public.Trip.all(),
    db.orm.public.Approval.all(),
    db.orm.public.DriverSettlement.all(),
  ]);
  const apiMetrics = getApiLatencyMetrics();
  const requestLogs = getRecentRequestLogs(150);

  return {
    requestLogs,
    apiMetrics,
    auditLogs: auditLogs.map((a) => ({
      id: String(a.id),
      entityType: a.entityType,
      entityId: a.entityId,
      action: a.action,
      oldValue: a.oldValue,
      newValue: a.newValue,
      actorId: a.actorId,
      actorRole: a.actorRole,
      channel: a.channel,
      createdAt: a.createdAt instanceof Date ? a.createdAt.toISOString() : String(a.createdAt),
    })),
    dbCounts: {
      auditLogs: auditLogs.length,
      payments: payments.length,
      paidPayments: payments.filter((p) => p.status === 'Paid').length,
      failedPayments: payments.filter((p) => p.status !== 'Paid').length,
      reservations: reservations.length,
      confirmedReservations: reservations.filter((r) => r.status === 'Confirmed').length,
      expiredOrCancelled: reservations.filter(
        (r) => r.status === 'Cancelled' || r.status === 'Expired',
      ).length,
      trips: trips.length,
      flaggedTrips: trips.filter((tr) => tr.isFlagged).length,
      approvals: approvals.length,
      rejectedApprovals: approvals.filter((ap) => ap.decision === 'Rejected').length,
      settlements: settlements.length,
    },
  };
}

export async function getDiagnosticsOverview() {
  const [
    gatewaysReport,
    developers,
    federalManagers,
    regionalManagers,
    stationManagers,
    stationOperators,
    drivers,
    passengers,
    activeLockedSeats,
    regions,
  ] = await Promise.all([
    getGatewayHealthReport(),
    db.orm.public.Developer.all(),
    db.orm.public.FederalManager.all(),
    db.orm.public.RegionalManager.all(),
    db.orm.public.StationManager.all(),
    db.orm.public.StationOperator.all(),
    db.orm.public.Driver.all(),
    db.orm.public.Passenger.all(),
    db.orm.public.Reservation.where({ status: 'Locked' }).all(),
    db.orm.public.Region.all(),
  ]);

  const latency = getApiLatencyMetrics();

  return {
    serviceStatus: gatewaysReport.summary.healthy === gatewaysReport.summary.total ? 'Healthy' : 'Degraded',
    uptimeSeconds: latency.uptimeSeconds,
    config: await getSystemConfigHydrated(),
    gateways: gatewaysReport.gateways,
    roleCounts: {
      DEVELOPER: developers.length,
      FEDERAL_MANAGER: federalManagers.length,
      REGIONAL_MANAGER: regionalManagers.length,
      STATION_MANAGER: stationManagers.length,
      STATION_OPERATOR: stationOperators.length,
      DRIVER: drivers.length,
      PASSENGER: passengers.length,
    },
    activeSeatLocks: activeLockedSeats.length,
    regionsCount: regions.length,
    apiMetrics: latency,
  };
}

export type AnyAccountRole =
  | 'Developer'
  | 'FederalManager'
  | 'RegionalManager'
  | 'StationManager'
  | 'StationOperator'
  | 'Driver'
  | 'Passenger';

export interface ManagedAccountView {
  id: string;
  name: string;
  email: string;
  phone: string;
  role: AnyAccountRole;
  scope: string;
  regionId: string | null;
  isActive: boolean;
  failedAttempts: number;
  lockedUntil: string | null;
  preferredLang: 'EN' | 'AM' | 'AO';
  createdAt: string;
  canManage: boolean;
  isPrimaryAdmin?: boolean;
}

async function getPrimarySystemAdminId(): Promise<string | null> {
  const devs = await db.orm.public.Developer.orderBy((d) => d.createdAt.asc()).all();
  if (devs.length === 0) return null;
  // Deterministic tie-breaker if two records share the exact same createdAt timestamp.
  devs.sort((a, b) => {
    const diff = a.createdAt.getTime() - b.createdAt.getTime();
    return diff !== 0 ? diff : a.id.localeCompare(b.id);
  });
  return devs[0]!.id;
}

export async function listAllAccounts(currentAdminId?: string): Promise<{
  accounts: ManagedAccountView[];
  regions: Array<{ id: string; name: string; code: string }>;
  primaryAdminId: string | null;
  isCurrentPrimaryAdmin: boolean;
}> {
  const [
    developers,
    federalManagers,
    regionalManagers,
    stationManagers,
    stationOperators,
    drivers,
    passengers,
    regions,
    stations,
    primaryAdminId,
  ] = await Promise.all([
    db.orm.public.Developer.orderBy((d) => d.createdAt.desc()).all(),
    db.orm.public.FederalManager.orderBy((f) => f.createdAt.desc()).all(),
    db.orm.public.RegionalManager.include('region')
      .orderBy((r) => r.createdAt.desc())
      .all(),
    db.orm.public.StationManager.orderBy((sm) => sm.createdAt.desc()).all(),
    db.orm.public.StationOperator.orderBy((so) => so.createdAt.desc()).all(),
    db.orm.public.Driver.orderBy((dr) => dr.createdAt.desc()).all(),
    db.orm.public.Passenger.orderBy((p) => p.createdAt.desc()).all(),
    db.orm.public.Region.orderBy((r) => r.name.asc()).all(),
    db.orm.public.Station.all(),
    getPrimarySystemAdminId(),
  ]);

  const isCurrentPrimaryAdmin = Boolean(currentAdminId && primaryAdminId && currentAdminId === primaryAdminId);
  const stationMap = new Map(stations.map((s) => [s.id, `${s.name} (${s.city})`]));

  const accounts: ManagedAccountView[] = [
    ...developers.map((d) => {
      const isPrimary = d.id === primaryAdminId;
      return {
        id: d.id,
        name: d.name,
        email: d.email,
        phone: d.phone,
        role: 'Developer' as const,
        scope: isPrimary ? 'Primary System Admin' : 'System Administration',
        regionId: null,
        isActive: d.isActive,
        failedAttempts: d.failedAttempts,
        lockedUntil: d.lockedUntil ? d.lockedUntil.toISOString() : null,
        preferredLang: d.preferredLang,
        createdAt: d.createdAt.toISOString(),
        isPrimaryAdmin: isPrimary,
        // First (primary) System Admin can manage all OTHER System Admins.
        canManage: isCurrentPrimaryAdmin && !isPrimary,
      };
    }),
    ...federalManagers.map((f) => ({
      id: f.id,
      name: f.name,
      email: f.email,
      phone: f.phone,
      role: 'FederalManager' as const,
      scope: 'National (Ministry of Logistics)',
      regionId: null,
      isActive: f.isActive,
      failedAttempts: f.failedAttempts,
      lockedUntil: f.lockedUntil ? f.lockedUntil.toISOString() : null,
      preferredLang: f.preferredLang,
      createdAt: f.createdAt.toISOString(),
      canManage: false,
    })),
    ...regionalManagers.map((r) => ({
      id: r.id,
      name: r.name,
      email: r.email,
      phone: r.phone,
      role: 'RegionalManager' as const,
      scope: r.region ? `${r.region.name} (${r.region.code})` : r.regionId,
      regionId: r.regionId,
      isActive: r.isActive,
      failedAttempts: r.failedAttempts,
      lockedUntil: r.lockedUntil ? r.lockedUntil.toISOString() : null,
      preferredLang: r.preferredLang,
      createdAt: r.createdAt.toISOString(),
      canManage: false,
    })),
    ...stationManagers.map((sm) => ({
      id: sm.id,
      name: sm.name,
      email: sm.email,
      phone: sm.phone,
      role: 'StationManager' as const,
      scope: stationMap.get(sm.stationId) ?? sm.stationId,
      regionId: null,
      isActive: sm.isActive,
      failedAttempts: sm.failedAttempts,
      lockedUntil: sm.lockedUntil ? sm.lockedUntil.toISOString() : null,
      preferredLang: sm.preferredLang,
      createdAt: sm.createdAt.toISOString(),
      canManage: false,
    })),
    ...stationOperators.map((so) => ({
      id: so.id,
      name: so.name,
      email: so.email,
      phone: so.phone,
      role: 'StationOperator' as const,
      scope: stationMap.get(so.assignedStationId) ?? so.assignedStationId,
      regionId: null,
      isActive: so.isActive,
      failedAttempts: so.failedAttempts,
      lockedUntil: so.lockedUntil ? so.lockedUntil.toISOString() : null,
      preferredLang: so.preferredLang,
      createdAt: so.createdAt.toISOString(),
      canManage: false,
    })),
    ...drivers.map((dr) => ({
      id: dr.id,
      name: dr.name,
      email: '',
      phone: dr.phone,
      role: 'Driver' as const,
      scope: `License: ${dr.licenseNo}`,
      regionId: null,
      isActive: dr.isActive,
      failedAttempts: dr.failedAttempts,
      lockedUntil: dr.lockedUntil ? dr.lockedUntil.toISOString() : null,
      preferredLang: dr.preferredLang,
      createdAt: dr.createdAt.toISOString(),
      canManage: true,
    })),
    ...passengers.map((p) => ({
      id: p.id,
      name: p.name,
      email: '',
      phone: p.phone,
      role: 'Passenger' as const,
      scope: 'Passenger Account',
      regionId: null,
      isActive: p.isActive,
      failedAttempts: p.failedAttempts,
      lockedUntil: p.lockedUntil ? p.lockedUntil.toISOString() : null,
      preferredLang: p.preferredLang,
      createdAt: p.createdAt.toISOString(),
      canManage: true,
    })),
  ];

  return {
    accounts,
    regions: regions.map((reg) => ({
      id: reg.id,
      name: reg.name,
      code: reg.code,
    })),
    primaryAdminId,
    isCurrentPrimaryAdmin,
  };
}

export async function provisionSystemAdminAccount(
  input: ProvisionAccountInput,
  actorDeveloperId: string,
): Promise<ManagedAccountView> {
  const [existingByEmail, existingByPhone] = await Promise.all([
    db.orm.public.Developer.where({ email: input.email }).first(),
    db.orm.public.Developer.where({ phone: input.phone }).first(),
  ]);

  if (existingByEmail || existingByPhone) {
    throw Errors.conflict(
      'ACCOUNT_ALREADY_EXISTS',
      'A System Admin account with this email or phone already exists',
    );
  }

  const passwordHash = await bcrypt.hash(input.password, 10);
  const now = new Date();

  const created = await db.transaction(async (tx) => {
    const dev = await tx.orm.public.Developer.create({
      name: input.name,
      email: input.email,
      phone: input.phone,
      passwordHash,
      preferredLang: input.preferredLang,
      isActive: true,
      readOnlyAccess: true,
      updatedAt: now,
    });

    await logAudit(
      {
        entityType: 'Developer',
        entityId: dev.id,
        action: 'SYSTEM_ADMIN_CREATED',
        newValue: {
          id: dev.id,
          name: dev.name,
          email: dev.email,
          phone: dev.phone,
          isActive: dev.isActive,
        },
        actorId: actorDeveloperId,
        actorRole: 'DEVELOPER',
        channel: 'Web',
      },
      tx,
    );

    return dev;
  });

  return {
    id: created.id,
    name: created.name,
    email: created.email,
    phone: created.phone,
    role: 'Developer',
    scope: 'System Administration',
    regionId: null,
    isActive: created.isActive,
    failedAttempts: created.failedAttempts,
    lockedUntil: null,
    preferredLang: created.preferredLang,
    createdAt: created.createdAt.toISOString(),
    canManage: false,
  };
}

export async function toggleManageableAccountStatus(
  id: string,
  input: ToggleAccountStatusInput,
  developerId: string,
) {
  const now = new Date();

  if (input.role === 'Developer') {
    const primaryAdminId = await getPrimarySystemAdminId();
    if (!primaryAdminId || developerId !== primaryAdminId) {
      throw Errors.forbidden(
        'PRIMARY_ADMIN_REQUIRED',
        'Only the primary (first) System Admin can suspend or activate other System Admin accounts',
      );
    }
    if (id === primaryAdminId || id === developerId) {
      throw Errors.forbidden(
        'CANNOT_MANAGE_PRIMARY_ADMIN',
        'The primary System Admin account cannot be suspended or deactivated here',
      );
    }

    const existing = await db.orm.public.Developer.where({ id }).first();
    if (!existing) {
      throw Errors.notFound('ACCOUNT_NOT_FOUND', 'System Admin account not found');
    }

    await db.transaction(async (tx) => {
      await tx.orm.public.Developer.where({ id }).update({
        isActive: input.isActive,
        updatedAt: now,
      });

      await logAudit(
        {
          entityType: 'Developer',
          entityId: id,
          action: 'ACCOUNT_STATUS_TOGGLED',
          oldValue: { isActive: existing.isActive },
          newValue: { isActive: input.isActive },
          actorId: developerId,
          actorRole: 'DEVELOPER',
          channel: 'Web',
        },
        tx,
      );
    });

    return {
      id: existing.id,
      role: 'Developer' as const,
      isActive: input.isActive,
    };
  }

  if (input.role !== 'Passenger' && input.role !== 'Driver') {
    throw Errors.forbidden(
      'ACCOUNT_PROTECTED',
      'Only Passenger, Driver, or (as primary admin) other System Admin accounts can be managed',
    );
  }

  if (input.role === 'Passenger') {
    const existing = await db.orm.public.Passenger.where({ id }).first();
    if (!existing) {
      throw Errors.notFound('ACCOUNT_NOT_FOUND', 'Passenger account not found');
    }

    await db.transaction(async (tx) => {
      await tx.orm.public.Passenger.where({ id }).update({
        isActive: input.isActive,
        updatedAt: now,
      });

      await logAudit(
        {
          entityType: 'Passenger',
          entityId: id,
          action: 'ACCOUNT_STATUS_TOGGLED',
          oldValue: { isActive: existing.isActive },
          newValue: { isActive: input.isActive },
          actorId: developerId,
          actorRole: 'DEVELOPER',
          channel: 'Web',
        },
        tx,
      );
    });

    return {
      id: existing.id,
      role: 'Passenger' as const,
      isActive: input.isActive,
    };
  }

  const existing = await db.orm.public.Driver.where({ id }).first();
  if (!existing) {
    throw Errors.notFound('ACCOUNT_NOT_FOUND', 'Driver account not found');
  }

  await db.transaction(async (tx) => {
    await tx.orm.public.Driver.where({ id }).update({
      isActive: input.isActive,
      updatedAt: now,
    });

    await logAudit(
      {
        entityType: 'Driver',
        entityId: id,
        action: 'ACCOUNT_STATUS_TOGGLED',
        oldValue: { isActive: existing.isActive },
        newValue: { isActive: input.isActive },
        actorId: developerId,
        actorRole: 'DEVELOPER',
        channel: 'Web',
      },
      tx,
    );
  });

  return {
    id: existing.id,
    role: 'Driver' as const,
    isActive: input.isActive,
  };
}

export async function unlockManageableAccount(
  id: string,
  input: UnlockAccountInput,
  developerId: string,
) {
  const now = new Date();

  if (input.role === 'Developer') {
    const primaryAdminId = await getPrimarySystemAdminId();
    if (!primaryAdminId || developerId !== primaryAdminId) {
      throw Errors.forbidden(
        'PRIMARY_ADMIN_REQUIRED',
        'Only the primary (first) System Admin can unlock other System Admin accounts',
      );
    }
    if (id === primaryAdminId || id === developerId) {
      throw Errors.forbidden(
        'CANNOT_MANAGE_PRIMARY_ADMIN',
        'Use profile settings to manage the primary System Admin account',
      );
    }

    const existing = await db.orm.public.Developer.where({ id }).first();
    if (!existing) {
      throw Errors.notFound('ACCOUNT_NOT_FOUND', 'System Admin account not found');
    }

    await db.transaction(async (tx) => {
      await tx.orm.public.Developer.where({ id }).update({
        failedAttempts: 0,
        lockedUntil: null,
        updatedAt: now,
      });

      await logAudit(
        {
          entityType: 'Developer',
          entityId: id,
          action: 'ACCOUNT_LOCKOUT_CLEARED',
          oldValue: {
            failedAttempts: existing.failedAttempts,
            lockedUntil: existing.lockedUntil?.toISOString() ?? null,
          },
          newValue: { failedAttempts: 0, lockedUntil: null },
          actorId: developerId,
          actorRole: 'DEVELOPER',
          channel: 'Web',
        },
        tx,
      );
    });

    return {
      id: existing.id,
      role: 'Developer' as const,
      failedAttempts: 0,
      lockedUntil: null,
    };
  }

  if (input.role !== 'Passenger' && input.role !== 'Driver') {
    throw Errors.forbidden(
      'ACCOUNT_PROTECTED',
      'Only Passenger, Driver, or (as primary admin) other System Admin accounts can be unlocked',
    );
  }

  if (input.role === 'Passenger') {
    const existing = await db.orm.public.Passenger.where({ id }).first();
    if (!existing) {
      throw Errors.notFound('ACCOUNT_NOT_FOUND', 'Passenger account not found');
    }

    await db.transaction(async (tx) => {
      await tx.orm.public.Passenger.where({ id }).update({
        failedAttempts: 0,
        lockedUntil: null,
        updatedAt: now,
      });

      await logAudit(
        {
          entityType: 'Passenger',
          entityId: id,
          action: 'ACCOUNT_LOCKOUT_CLEARED',
          oldValue: {
            failedAttempts: existing.failedAttempts,
            lockedUntil: existing.lockedUntil?.toISOString() ?? null,
          },
          newValue: { failedAttempts: 0, lockedUntil: null },
          actorId: developerId,
          actorRole: 'DEVELOPER',
          channel: 'Web',
        },
        tx,
      );
    });

    return {
      id: existing.id,
      role: 'Passenger' as const,
      failedAttempts: 0,
      lockedUntil: null,
    };
  }

  const existing = await db.orm.public.Driver.where({ id }).first();
  if (!existing) {
    throw Errors.notFound('ACCOUNT_NOT_FOUND', 'Driver account not found');
  }

  await db.transaction(async (tx) => {
    await tx.orm.public.Driver.where({ id }).update({
      failedAttempts: 0,
      lockedUntil: null,
      updatedAt: now,
    });

    await logAudit(
      {
        entityType: 'Driver',
        entityId: id,
        action: 'ACCOUNT_LOCKOUT_CLEARED',
        oldValue: {
          failedAttempts: existing.failedAttempts,
          lockedUntil: existing.lockedUntil?.toISOString() ?? null,
        },
        newValue: { failedAttempts: 0, lockedUntil: null },
        actorId: developerId,
        actorRole: 'DEVELOPER',
        channel: 'Web',
      },
      tx,
    );
  });

  return {
    id: existing.id,
    role: 'Driver' as const,
    failedAttempts: 0,
    lockedUntil: null,
  };
}

export async function changeDeveloperPassword(
  developerId: string,
  input: ChangeDeveloperPasswordInput,
) {
  const developer = await db.orm.public.Developer.where({ id: developerId }).first();
  if (!developer) {
    throw Errors.notFound('ACCOUNT_NOT_FOUND', 'System Admin account not found');
  }

  const matches = await bcrypt.compare(input.currentPassword, developer.passwordHash);
  if (!matches) {
    throw Errors.unauthorized('INVALID_CREDENTIALS', 'Current password is incorrect');
  }

  if (input.currentPassword === input.newPassword) {
    throw Errors.badRequest(
      'PASSWORD_UNCHANGED',
      'New password must be different from your current password',
    );
  }

  const passwordHash = await bcrypt.hash(input.newPassword, 10);
  const now = new Date();

  await db.transaction(async (tx) => {
    await tx.orm.public.Developer.where({ id: developerId }).update({
      passwordHash,
      updatedAt: now,
    });

    await logAudit(
      {
        entityType: 'Developer',
        entityId: developerId,
        action: 'SYSTEM_ADMIN_PASSWORD_CHANGED',
        actorId: developerId,
        actorRole: 'DEVELOPER',
        channel: 'Web',
      },
      tx,
    );
  });

  return { changed: true };
}

export async function deleteDeveloperAccount(
  developerId: string,
  input: DeleteDeveloperAccountInput,
) {
  const developer = await db.orm.public.Developer.where({ id: developerId }).first();
  if (!developer) {
    throw Errors.notFound('ACCOUNT_NOT_FOUND', 'System Admin account not found');
  }

  const matches = await bcrypt.compare(input.password, developer.passwordHash);
  if (!matches) {
    throw Errors.unauthorized('INVALID_CREDENTIALS', 'Password confirmation is incorrect');
  }

  const [fedRefs, regRefs] = await Promise.all([
    db.orm.public.FederalManager.where({ registeredByDevId: developerId }).all(),
    db.orm.public.RegionalManager.where({ registeredByDevId: developerId }).all(),
  ]);

  const hasReferences = fedRefs.length > 0 || regRefs.length > 0;
  const now = new Date();

  if (hasReferences) {
    await db.transaction(async (tx) => {
      await tx.orm.public.Developer.where({ id: developerId }).update({
        isActive: false,
        updatedAt: now,
      });

      await logAudit(
        {
          entityType: 'Developer',
          entityId: developerId,
          action: 'SYSTEM_ADMIN_ACCOUNT_DEACTIVATED',
          oldValue: { isActive: developer.isActive },
          newValue: {
            isActive: false,
            reason: 'SELF_DELETE_WITH_PROVISION_REFERENCES',
          },
          actorId: developerId,
          actorRole: 'DEVELOPER',
          channel: 'Web',
        },
        tx,
      );
    });

    return {
      deleted: false,
      deactivated: true,
      message:
        'Your account has been permanently deactivated and signed out (retained only for historical manager provisioning records).',
    };
  }

  await db.transaction(async (tx) => {
    await logAudit(
      {
        entityType: 'Developer',
        entityId: developerId,
        action: 'SYSTEM_ADMIN_ACCOUNT_DELETED',
        oldValue: {
          id: developer.id,
          name: developer.name,
          email: developer.email,
        },
        actorId: developerId,
        actorRole: 'DEVELOPER',
        channel: 'Web',
      },
      tx,
    );

    await tx.orm.public.Developer.where({ id: developerId }).delete();
  });

  return {
    deleted: true,
    deactivated: false,
    message: 'Your System Admin account has been deleted.',
  };
}

export async function getRuntimeTelemetry() {
  const dbStart = Date.now();
  let dbStatus: 'Healthy' | 'Degraded' = 'Healthy';
  let auditLogCount = 0;
  let activeSeatLocks = 0;

  try {
    const [auditRows, lockedRows] = await Promise.all([
      db.orm.public.AuditLog.all(),
      db.orm.public.Reservation.where({ status: 'Locked' }).all(),
    ]);
    auditLogCount = auditRows.length;
    activeSeatLocks = lockedRows.length;
  } catch {
    dbStatus = 'Degraded';
  }

  const dbLatencyMs = Math.max(1, Date.now() - dbStart);
  const mem = process.memoryUsage();
  const metrics = getApiLatencyMetrics();

  return {
    nodeVersion: process.version,
    platform: process.platform,
    environment: env.NODE_ENV,
    uptimeSeconds: metrics.uptimeSeconds,
    memory: {
      rssMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
      heapUsedMb: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
      heapTotalMb: Math.round((mem.heapTotal / 1024 / 1024) * 10) / 10,
    },
    database: {
      status: dbStatus,
      latencyMs: dbLatencyMs,
    },
    auditLogCount,
    activeSeatLocks,
    rateLimitPolicy: {
      apiRequestsPerMinute: 120,
      authRequestsPer15Minutes: 20,
    },
    corsOrigin: env.CORS_ORIGIN,
  };
}

export async function triggerManualSeatLockSweep(developerId: string) {
  const result = await expireStaleSeatLocks();
  await logAudit({
    entityType: 'Job',
    entityId: 'seatLock.job',
    action: 'DEVELOPER_SEAT_LOCK_SWEEP_TRIGGERED',
    newValue: result,
    actorId: developerId,
    actorRole: 'DEVELOPER',
    channel: 'Web',
  });
  return {
    ...result,
    executedAt: new Date().toISOString(),
  };
}

export function listSimulatedSmsOutbox() {
  const messages = getRecentSimulatedSms();
  return {
    messages,
    count: messages.length,
  };
}

export async function simulateDeveloperUssd(input: SimulateUssdInput) {
  return handleUssdRequest({
    sessionId: input.sessionId,
    phoneNumber: input.phoneNumber,
    text: input.text,
    serviceCode: input.serviceCode,
  });
}

export function testWebhookSignature(input: VerifyWebhookInput) {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(input.rawPayload);
  } catch {
    throw Errors.badRequest('INVALID_JSON', 'rawPayload must be valid JSON');
  }

  const normalized = parseWebhookPayload(input.provider, parsedJson);
  const expectedSignature = crypto
    .createHmac('sha256', getWebhookSecret(input.provider))
    .update(input.rawPayload, 'utf8')
    .digest('hex');

  const signatureValid = input.signature
    ? verifyWebhookSignature(input.provider, input.rawPayload, input.signature)
    : verifyWebhookSignature(input.provider, input.rawPayload, expectedSignature);

  return {
    provider: input.provider,
    signatureValid,
    expectedSignature,
    payloadValid: normalized.success,
    normalized: normalized.success ? normalized.data : null,
    issues: normalized.success ? [] : normalized.issues,
  };
}
