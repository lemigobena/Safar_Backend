import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { db } from '../../config/db.js';
import type { LanguageCode } from '../../utils/jwt.js';
import { Errors } from '../../utils/response.js';
import { logAudit } from '../audit/audit.service.js';
import type { RegisterRegionalManagerInput } from './federal-managers.schema.js';

interface Actor {
  id: string;
}

export interface RegionalManagerView {
  id: string;
  name: string;
  phone: string;
  email: string;
  regionId: string;
  region: string;
  preferredLang: LanguageCode;
  isActive: boolean;
}

type RegionalManagerRecord = Omit<RegionalManagerView, 'region'>;

function toView(manager: RegionalManagerRecord, region: string): RegionalManagerView {
  return {
    id: manager.id,
    name: manager.name,
    phone: manager.phone,
    email: manager.email,
    regionId: manager.regionId,
    region,
    preferredLang: manager.preferredLang,
    isActive: manager.isActive,
  };
}

export async function listRegionalManagers() {
  const [managers, regions] = await Promise.all([
    db.orm.public.RegionalManager.orderBy((m) => m.name.asc()).all(),
    db.orm.public.Region.orderBy((r) => r.name.asc()).all(),
  ]);
  const regionName = new Map(regions.map((r) => [r.id, r.name]));
  return {
    managers: managers.map((m) => toView(m, regionName.get(m.regionId) ?? '')),
    regions: regions.map((r) => ({ id: r.id, name: r.name })),
  };
}

/**
 * Registers a Regional Manager with a generated password, which is returned once and stored only
 * as a hash. A region can have several Regional Managers.
 */
export async function registerRegionalManager(actor: Actor, input: RegisterRegionalManagerInput) {
  const [region, sameEmail, samePhone] = await Promise.all([
    db.orm.public.Region.where({ id: input.regionId }).first(),
    db.orm.public.RegionalManager.where({ email: input.email }).first(),
    db.orm.public.RegionalManager.where({ phone: input.phone }).first(),
  ]);
  if (!region) throw Errors.notFound('REGION_NOT_FOUND', 'Region not found');
  const conflicts = [...(samePhone ? ['phone'] : []), ...(sameEmail ? ['email'] : [])];
  if (conflicts.length > 0) {
    throw Errors.conflict('ACCOUNT_ALREADY_EXISTS', 'A Regional Manager with this phone or email already exists', {
      fields: conflicts,
    });
  }

  const temporaryPassword = crypto.randomBytes(9).toString('base64url');
  const passwordHash = await bcrypt.hash(temporaryPassword, 10);

  const manager = await db.transaction(async (tx) => {
    const created = await tx.orm.public.RegionalManager.create({
      ...input,
      passwordHash,
      isActive: true,
      registeredByFedId: actor.id,
      updatedAt: new Date(),
    });
    await logAudit(
      {
        entityType: 'RegionalManager',
        entityId: created.id,
        action: 'REGIONAL_MANAGER_REGISTERED',
        newValue: { name: created.name, email: created.email, phone: created.phone, regionId: region.id, isActive: true },
        actorId: actor.id,
        actorRole: 'FEDERAL_MANAGER',
        channel: 'Web',
      },
      tx,
    );
    return created;
  });

  return { manager: toView(manager, region.name), temporaryPassword };
}

/** Suspended managers are refused on their next request, because every request checks `isActive`. */
export async function setRegionalManagerActive(
  actor: Actor,
  managerId: string,
  isActive: boolean,
  reason?: string,
): Promise<RegionalManagerView> {
  return db.transaction(async (tx) => {
    const manager = await tx.orm.public.RegionalManager.where({ id: managerId }).first();
    if (!manager) throw Errors.notFound('REGIONAL_MANAGER_NOT_FOUND', 'Regional Manager not found');
    if (manager.isActive === isActive) {
      throw isActive
        ? Errors.conflict('ALREADY_ACTIVE', 'This Regional Manager is already active')
        : Errors.conflict('ALREADY_SUSPENDED', 'This Regional Manager is already suspended');
    }

    await tx.orm.public.RegionalManager.where({ id: managerId }).update({
      isActive,
      ...(isActive ? { failedAttempts: 0, lockedUntil: null } : {}),
      updatedAt: new Date(),
    });
    await logAudit(
      {
        entityType: 'RegionalManager',
        entityId: managerId,
        action: isActive ? 'REGIONAL_MANAGER_ACTIVATED' : 'REGIONAL_MANAGER_SUSPENDED',
        oldValue: { isActive: manager.isActive },
        newValue: { isActive, regionId: manager.regionId, ...(reason ? { reason } : {}) },
        actorId: actor.id,
        actorRole: 'FEDERAL_MANAGER',
        channel: 'Web',
      },
      tx,
    );

    const region = await tx.orm.public.Region.where({ id: manager.regionId }).first();
    return toView({ ...manager, isActive }, region?.name ?? '');
  });
}
