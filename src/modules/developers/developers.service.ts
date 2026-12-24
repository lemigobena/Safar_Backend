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
  ProvisionAccountInput,
  SimulateUssdInput,
  ToggleAccountStatusInput,
  UnlockAccountInput,
  UpdateDeveloperConfigInput,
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

export interface ManagedServiceInfo {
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
  logSourceId: string;
  name: string;
  kind: 'Backend' | 'Database' | 'Web Portal' | 'Mobile App';
  port: number | null;
  status: 'Running' | 'Stopped';
  updatedAt: string;
}

const runtimeConfig: SystemRuntimeConfig = {
  seatLockTtlMinutes: env.SEAT_LOCK_TTL_MINUTES,
  seatLockSweepIntervalSeconds: env.SEAT_LOCK_SWEEP_INTERVAL_SECONDS,
  authMaxFailedAttempts: env.AUTH_MAX_FAILED_ATTEMPTS,
  authLockoutMinutes: env.AUTH_LOCKOUT_MINUTES,
  ussdShortcode: env.USSD_SERVICE_CODE,
  maintenanceMode: false,
  readOnlyOperationalAccess: false,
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

const managedServices: ManagedServiceInfo[] = [
  { id: 'backend', logSourceId: 'Safar_Backend', name: 'Safar Backend API', kind: 'Backend', port: 3000, status: 'Running', updatedAt: new Date().toISOString() },
  { id: 'postgres', logSourceId: 'PostgreSQL_18', name: 'PostgreSQL 18 Database', kind: 'Database', port: 5432, status: 'Running', updatedAt: new Date().toISOString() },
  { id: 'developer-web', logSourceId: 'Safar_Developer_Web', name: 'Developer Console Web', kind: 'Web Portal', port: 5173, status: 'Running', updatedAt: new Date().toISOString() },
  { id: 'station-operator', logSourceId: 'Safar_StationOperator_Web', name: 'Station Operator Web', kind: 'Web Portal', port: 5174, status: 'Running', updatedAt: new Date().toISOString() },
  { id: 'station-manager', logSourceId: 'Safar_StationManager_Web', name: 'Station Manager Web', kind: 'Web Portal', port: 5175, status: 'Running', updatedAt: new Date().toISOString() },
  { id: 'regional-manager', logSourceId: 'Safar_RegionalManager_Web', name: 'Regional Manager Web', kind: 'Web Portal', port: 5176, status: 'Running', updatedAt: new Date().toISOString() },
  { id: 'federal-manager', logSourceId: 'Safar_FederalManager_Web', name: 'Federal Manager Web', kind: 'Web Portal', port: 5177, status: 'Running', updatedAt: new Date().toISOString() },
  { id: 'passenger-mobile', logSourceId: 'Safar_Passenger_Mobile', name: 'Passenger Mobile App', kind: 'Mobile App', port: null, status: 'Running', updatedAt: new Date().toISOString() },
  { id: 'driver-mobile', logSourceId: 'Safar_Driver_Mobile', name: 'Driver Mobile App', kind: 'Mobile App', port: null, status: 'Running', updatedAt: new Date().toISOString() },
];

let hydratedFromDb = false;

async function ensureHydratedFromDb(): Promise<void> {
  if (hydratedFromDb) return;
  try {
    const [latestCfgLogs, svcLogs] = await Promise.all([
      db.orm.public.AuditLog.where({ entityType: 'SystemConfig' })
        .orderBy((a) => a.createdAt.desc())
        .limit(1)
        .all(),
      db.orm.public.AuditLog.where({ entityType: 'Service' })
        .orderBy((a) => a.createdAt.desc())
        .limit(50)
        .all(),
    ]);

    const latestCfg = latestCfgLogs[0]?.newValue as Partial<SystemRuntimeConfig> | null | undefined;
    if (latestCfg && typeof latestCfg === 'object') {
      Object.assign(runtimeConfig, latestCfg);
    }

    const seenServices = new Set<string>();
    for (const log of svcLogs) {
      if (seenServices.has(log.entityId)) continue;
      seenServices.add(log.entityId);
      const svc = managedServices.find((s) => s.id === log.entityId);
      if (!svc) continue;
      if (log.action === 'DEVELOPER_SERVICE_STOPPED') {
        svc.status = 'Stopped';
      } else if (log.action === 'DEVELOPER_SERVICE_STARTED') {
        svc.status = 'Running';
      }
      svc.updatedAt = log.createdAt instanceof Date ? log.createdAt.toISOString() : String(log.createdAt);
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

export async function listManagedServices(): Promise<ManagedServiceInfo[]> {
  await ensureHydratedFromDb();
  return managedServices.map((s) => ({ ...s }));
}

export async function stopManagedService(
  serviceId: ManagedServiceInfo['id'],
  developerId: string,
): Promise<ManagedServiceInfo> {
  await ensureHydratedFromDb();
  const target = managedServices.find((s) => s.id === serviceId);
  if (!target) {
    throw Errors.notFound(`Unknown service '${serviceId}'`);
  }
  const previousStatus = target.status;
  target.status = 'Stopped';
  target.updatedAt = new Date().toISOString();

  await logAudit({
    entityType: 'Service',
    entityId: target.id,
    action: 'DEVELOPER_SERVICE_STOPPED',
    oldValue: { status: previousStatus },
    newValue: { status: 'Stopped', name: target.name, port: target.port },
    actorId: developerId,
    actorRole: 'DEVELOPER',
    channel: 'Web',
  });

  return { ...target };
}

export async function startManagedService(
  serviceId: ManagedServiceInfo['id'],
  developerId: string,
): Promise<ManagedServiceInfo> {
  await ensureHydratedFromDb();
  const target = managedServices.find((s) => s.id === serviceId);
  if (!target) {
    throw Errors.notFound(`Unknown service '${serviceId}'`);
  }
  const previousStatus = target.status;
  target.status = 'Running';
  target.updatedAt = new Date().toISOString();

  await logAudit({
    entityType: 'Service',
    entityId: target.id,
    action: 'DEVELOPER_SERVICE_STARTED',
    oldValue: { status: previousStatus },
    newValue: { status: 'Running', name: target.name, port: target.port },
    actorId: developerId,
    actorRole: 'DEVELOPER',
    channel: 'Web',
  });

  return { ...target };
}

export async function updateSystemConfig(
  input: UpdateDeveloperConfigInput,
  developerId: string,
): Promise<SystemRuntimeConfig> {
  await ensureHydratedFromDb();
  const previous = { ...runtimeConfig };

  if (input.seatLockTtlMinutes !== undefined) runtimeConfig.seatLockTtlMinutes = input.seatLockTtlMinutes;
  if (input.seatLockSweepIntervalSeconds !== undefined) runtimeConfig.seatLockSweepIntervalSeconds = input.seatLockSweepIntervalSeconds;
  if (input.authMaxFailedAttempts !== undefined) runtimeConfig.authMaxFailedAttempts = input.authMaxFailedAttempts;
  if (input.authLockoutMinutes !== undefined) runtimeConfig.authLockoutMinutes = input.authLockoutMinutes;
  if (input.maintenanceMode !== undefined) runtimeConfig.maintenanceMode = input.maintenanceMode;
  if (input.ussdShortcode !== undefined) runtimeConfig.ussdShortcode = input.ussdShortcode;
  if (input.maxHoldsPerPassenger !== undefined) runtimeConfig.maxHoldsPerPassenger = input.maxHoldsPerPassenger;
  if (input.webhookGraceSeconds !== undefined) runtimeConfig.webhookGraceSeconds = input.webhookGraceSeconds;
  if (input.jwtAccessTtlMinutes !== undefined) runtimeConfig.jwtAccessTtlMinutes = input.jwtAccessTtlMinutes;
  if (input.apiRateLimitPerMin !== undefined) runtimeConfig.apiRateLimitPerMin = input.apiRateLimitPerMin;
  if (input.authRateLimitPer15m !== undefined) runtimeConfig.authRateLimitPer15m = input.authRateLimitPer15m;
  if (input.corsOrigins !== undefined) runtimeConfig.corsOrigins = input.corsOrigins;
  if (input.defaultLanguage !== undefined) runtimeConfig.defaultLanguage = input.defaultLanguage;
  if (input.gatewayMode !== undefined) runtimeConfig.gatewayMode = input.gatewayMode;
  if (input.smsRetryAttempts !== undefined) runtimeConfig.smsRetryAttempts = input.smsRetryAttempts;
  if (input.allowWalkInBookings !== undefined) runtimeConfig.allowWalkInBookings = input.allowWalkInBookings;
  if (input.enforceHmacSignatures !== undefined) runtimeConfig.enforceHmacSignatures = input.enforceHmacSignatures;
  if (input.verboseRequestLogging !== undefined) runtimeConfig.verboseRequestLogging = input.verboseRequestLogging;
  if (input.auditRetentionDays !== undefined) runtimeConfig.auditRetentionDays = input.auditRetentionDays;
  if (input.logRetentionDays !== undefined) runtimeConfig.logRetentionDays = input.logRetentionDays;
  if (input.metricsIntervalSeconds !== undefined) runtimeConfig.metricsIntervalSeconds = input.metricsIntervalSeconds;
  if (input.slowQueryThresholdMs !== undefined) runtimeConfig.slowQueryThresholdMs = input.slowQueryThresholdMs;

  runtimeConfig.updatedAt = new Date().toISOString();
  runtimeConfig.updatedBy = developerId;

  await logAudit({
    entityType: 'SystemConfig',
    entityId: 'safar-runtime-config',
    action: 'DEVELOPER_CONFIG_UPDATED',
    oldValue: previous,
    newValue: { ...runtimeConfig },
    actorId: developerId,
    actorRole: 'DEVELOPER',
    channel: 'Web',
  });

  return getSystemConfig();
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

export async function getGatewayHealthReport(options?: { simulateTimeout?: boolean }) {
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
      getMobileMoneyGatewayHealth({ simulateTimeout: options?.simulateTimeout ?? false }),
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

export interface ManagedAccountView {
  id: string;
  name: string;
  email: string;
  phone: string;
  role: 'FederalManager' | 'RegionalManager';
  scope: string;
  regionId: string | null;
  isActive: boolean;
  failedAttempts: number;
  lockedUntil: string | null;
  preferredLang: 'EN' | 'AM' | 'AO';
  createdAt: string;
}

export async function listTopTierAccounts(): Promise<{
  accounts: ManagedAccountView[];
  regions: Array<{ id: string; name: string; code: string }>;
}> {
  const [federalManagers, regionalManagers, regions] = await Promise.all([
    db.orm.public.FederalManager.orderBy((f) => f.createdAt.desc()).all(),
    db.orm.public.RegionalManager.include('region')
      .orderBy((r) => r.createdAt.desc())
      .all(),
    db.orm.public.Region.orderBy((r) => r.name.asc()).all(),
  ]);

  const accounts: ManagedAccountView[] = [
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
    })),
  ];

  return {
    accounts,
    regions: regions.map((reg) => ({
      id: reg.id,
      name: reg.name,
      code: reg.code,
    })),
  };
}

export async function provisionTopTierAccount(
  input: ProvisionAccountInput,
  developerId: string,
): Promise<ManagedAccountView> {
  const passwordHash = await bcrypt.hash(input.password, 10);
  const now = new Date();

  if (input.role === 'FederalManager') {
    const [existingByEmail, existingByPhone] = await Promise.all([
      db.orm.public.FederalManager.where({ email: input.email }).first(),
      db.orm.public.FederalManager.where({ phone: input.phone }).first(),
    ]);

    if (existingByEmail || existingByPhone) {
      throw Errors.conflict(
        'ACCOUNT_ALREADY_EXISTS',
        'A Federal Manager with this email or phone already exists',
      );
    }

    const created = await db.transaction(async (tx) => {
      const fm = await tx.orm.public.FederalManager.create({
        name: input.name,
        email: input.email,
        phone: input.phone,
        passwordHash,
        preferredLang: input.preferredLang,
        isActive: true,
        registeredByDevId: developerId,
        updatedAt: now,
      });

      await logAudit(
        {
          entityType: 'FederalManager',
          entityId: fm.id,
          action: 'FEDERAL_MANAGER_PROVISIONED',
          newValue: {
            id: fm.id,
            name: fm.name,
            email: fm.email,
            phone: fm.phone,
            isActive: fm.isActive,
          },
          actorId: developerId,
          actorRole: 'DEVELOPER',
          channel: 'Web',
        },
        tx,
      );

      return fm;
    });

    return {
      id: created.id,
      name: created.name,
      email: created.email,
      phone: created.phone,
      role: 'FederalManager',
      scope: 'National (Ministry of Logistics)',
      regionId: null,
      isActive: created.isActive,
      failedAttempts: created.failedAttempts,
      lockedUntil: null,
      preferredLang: created.preferredLang,
      createdAt: created.createdAt.toISOString(),
    };
  }

  const region = await db.orm.public.Region.where({ id: input.regionId! }).first();
  if (!region) {
    throw Errors.notFound('REGION_NOT_FOUND', 'Target region does not exist');
  }

  const [existingByEmail, existingByPhone] = await Promise.all([
    db.orm.public.RegionalManager.where({ email: input.email }).first(),
    db.orm.public.RegionalManager.where({ phone: input.phone }).first(),
  ]);

  if (existingByEmail || existingByPhone) {
    throw Errors.conflict(
      'ACCOUNT_ALREADY_EXISTS',
      'A Regional Manager with this email or phone already exists',
    );
  }

  const created = await db.transaction(async (tx) => {
    const rm = await tx.orm.public.RegionalManager.create({
      name: input.name,
      email: input.email,
      phone: input.phone,
      passwordHash,
      preferredLang: input.preferredLang,
      regionId: region.id,
      isActive: true,
      registeredByDevId: developerId,
      updatedAt: now,
    });

    await logAudit(
      {
        entityType: 'RegionalManager',
        entityId: rm.id,
        action: 'REGIONAL_MANAGER_PROVISIONED',
        newValue: {
          id: rm.id,
          name: rm.name,
          email: rm.email,
          phone: rm.phone,
          regionId: region.id,
          regionCode: region.code,
          isActive: rm.isActive,
        },
        actorId: developerId,
        actorRole: 'DEVELOPER',
        channel: 'Web',
      },
      tx,
    );

    return rm;
  });

  return {
    id: created.id,
    name: created.name,
    email: created.email,
    phone: created.phone,
    role: 'RegionalManager',
    scope: `${region.name} (${region.code})`,
    regionId: region.id,
    isActive: created.isActive,
    failedAttempts: created.failedAttempts,
    lockedUntil: null,
    preferredLang: created.preferredLang,
    createdAt: created.createdAt.toISOString(),
  };
}

export async function toggleTopTierAccountStatus(
  id: string,
  input: ToggleAccountStatusInput,
  developerId: string,
) {
  const now = new Date();

  if (input.role === 'FederalManager') {
    const existing = await db.orm.public.FederalManager.where({ id }).first();
    if (!existing) {
      throw Errors.notFound('ACCOUNT_NOT_FOUND', 'Federal Manager account not found');
    }

    await db.transaction(async (tx) => {
      await tx.orm.public.FederalManager.where({ id }).update({
        isActive: input.isActive,
        updatedAt: now,
      });

      await logAudit(
        {
          entityType: 'FederalManager',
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
      role: 'FederalManager' as const,
      isActive: input.isActive,
    };
  }

  const existing = await db.orm.public.RegionalManager.where({ id }).first();
  if (!existing) {
    throw Errors.notFound('ACCOUNT_NOT_FOUND', 'Regional Manager account not found');
  }

  await db.transaction(async (tx) => {
    await tx.orm.public.RegionalManager.where({ id }).update({
      isActive: input.isActive,
      updatedAt: now,
    });

    await logAudit(
      {
        entityType: 'RegionalManager',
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
    role: 'RegionalManager' as const,
    isActive: input.isActive,
  };
}

export async function unlockTopTierAccount(
  id: string,
  input: UnlockAccountInput,
  developerId: string,
) {
  const now = new Date();
  if (input.role === 'FederalManager') {
    const existing = await db.orm.public.FederalManager.where({ id }).first();
    if (!existing) {
      throw Errors.notFound('ACCOUNT_NOT_FOUND', 'Federal Manager account not found');
    }

    await db.transaction(async (tx) => {
      await tx.orm.public.FederalManager.where({ id }).update({
        failedAttempts: 0,
        lockedUntil: null,
        updatedAt: now,
      });

      await logAudit(
        {
          entityType: 'FederalManager',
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
      role: 'FederalManager' as const,
      failedAttempts: 0,
      lockedUntil: null,
    };
  }

  const existing = await db.orm.public.RegionalManager.where({ id }).first();
  if (!existing) {
    throw Errors.notFound('ACCOUNT_NOT_FOUND', 'Regional Manager account not found');
  }

  await db.transaction(async (tx) => {
    await tx.orm.public.RegionalManager.where({ id }).update({
      failedAttempts: 0,
      lockedUntil: null,
      updatedAt: now,
    });

    await logAudit(
      {
        entityType: 'RegionalManager',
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
    role: 'RegionalManager' as const,
    failedAttempts: 0,
    lockedUntil: null,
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
