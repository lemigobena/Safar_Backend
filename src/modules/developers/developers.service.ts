import bcrypt from 'bcryptjs';
import { getMobileMoneyGatewayHealth } from '../../adapters/mobileMoney.adapter.js';
import { getUssdSmsGatewayHealth } from '../../adapters/ussdSms.adapter.js';
import { db } from '../../config/db.js';
import { env } from '../../config/env.js';
import { getApiLatencyMetrics } from '../../middlewares/metrics.middleware.js';
import { Errors } from '../../utils/response.js';
import { logAudit } from '../audit/audit.service.js';
import type {
  ProvisionAccountInput,
  ToggleAccountStatusInput,
  UpdateDeveloperConfigInput,
} from './developers.schema.js';

export interface SystemRuntimeConfig {
  seatLockTtlMinutes: number;
  seatLockSweepIntervalSeconds: number;
  authMaxFailedAttempts: number;
  authLockoutMinutes: number;
  ussdShortcode: string;
  maintenanceMode: boolean;
  readOnlyOperationalAccess: true;
  updatedAt: string;
  updatedBy: string | null;
}

const runtimeConfig: SystemRuntimeConfig = {
  seatLockTtlMinutes: env.SEAT_LOCK_TTL_MINUTES,
  seatLockSweepIntervalSeconds: env.SEAT_LOCK_SWEEP_INTERVAL_SECONDS,
  authMaxFailedAttempts: env.AUTH_MAX_FAILED_ATTEMPTS,
  authLockoutMinutes: env.AUTH_LOCKOUT_MINUTES,
  ussdShortcode: env.USSD_SERVICE_CODE,
  maintenanceMode: false,
  readOnlyOperationalAccess: true,
  updatedAt: new Date().toISOString(),
  updatedBy: null,
};

export function getSystemConfig(): SystemRuntimeConfig {
  return { ...runtimeConfig };
}

export async function updateSystemConfig(
  input: UpdateDeveloperConfigInput,
  developerId: string,
): Promise<SystemRuntimeConfig> {
  const previous = { ...runtimeConfig };

  if (input.seatLockTtlMinutes !== undefined) {
    runtimeConfig.seatLockTtlMinutes = input.seatLockTtlMinutes;
  }
  if (input.seatLockSweepIntervalSeconds !== undefined) {
    runtimeConfig.seatLockSweepIntervalSeconds = input.seatLockSweepIntervalSeconds;
  }
  if (input.authMaxFailedAttempts !== undefined) {
    runtimeConfig.authMaxFailedAttempts = input.authMaxFailedAttempts;
  }
  if (input.authLockoutMinutes !== undefined) {
    runtimeConfig.authLockoutMinutes = input.authLockoutMinutes;
  }
  if (input.maintenanceMode !== undefined) {
    runtimeConfig.maintenanceMode = input.maintenanceMode;
  }
  if (input.ussdShortcode !== undefined) {
    runtimeConfig.ussdShortcode = input.ussdShortcode;
  }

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

export async function getGatewayHealthReport(options?: { simulateTimeout?: boolean }) {
  const dbStarted = Date.now();
  let dbStatus: 'Healthy' | 'Degraded' = 'Healthy';
  try {
    await db.orm.public.Region.first();
  } catch {
    dbStatus = 'Degraded';
  }
  const dbLatencyMs = Math.max(1, Date.now() - dbStarted);

  const [mobileMoney, ussdSms] = await Promise.all([
    getMobileMoneyGatewayHealth({ simulateTimeout: options?.simulateTimeout ?? false }),
    getUssdSmsGatewayHealth(),
  ]);

  const databaseCard = {
    id: 'postgres_cron',
    name: 'PostgreSQL 18 Primary + Seat-Lock Cron',
    mode: 'live' as const,
    status: dbStatus,
    latencyMs: dbLatencyMs,
    sweepIntervalSeconds: runtimeConfig.seatLockSweepIntervalSeconds,
    seatLockTtlMinutes: runtimeConfig.seatLockTtlMinutes,
    lastCheckedAt: new Date().toISOString(),
  };

  return {
    gateways: [...mobileMoney, ussdSms, databaseCard],
    summary: {
      total: mobileMoney.length + 2,
      healthy:
        mobileMoney.filter((g) => g.status === 'Healthy').length +
        (ussdSms.status === 'Healthy' ? 1 : 0) +
        (dbStatus === 'Healthy' ? 1 : 0),
    },
  };
}

export async function getDiagnosticsOverview() {
  const [
    gatewaysReport,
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
    config: getSystemConfig(),
    gateways: gatewaysReport.gateways,
    roleCounts: {
      DEVELOPER: 1,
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
