import bcrypt from 'bcryptjs';
import { store } from '../../store/memoryStore.js';
import { signAuthToken } from '../../utils/jwt.js';
import { AppError } from '../../utils/response.js';
import type { LoginInput } from './auth.schema.js';

export async function loginStationOperator(input: LoginInput) {
  const id = input.identifier.trim().toLowerCase();

  const manager = store.stationManagers.find(
    (item) => item.email.toLowerCase() === id || item.phone.toLowerCase() === id
  );
  if (manager) {
    const valid = await bcrypt.compare(input.password, manager.passwordHash);
    if (!valid) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid phone/email or password');
    }

    const token = signAuthToken({
      sub: manager.id,
      role: 'STATION_MANAGER',
      name: manager.name,
      email: manager.email,
      stationId: manager.assignedStationId,
    });

    return {
      token,
      user: {
        id: manager.id,
        name: manager.name,
        email: manager.email,
        phone: manager.phone,
        role: 'STATION_MANAGER' as const,
        stationId: manager.assignedStationId,
        stationName: manager.stationName,
      },
    };
  }

  const op = store.operators.find(
    (item) => item.email.toLowerCase() === id || item.phone.toLowerCase() === id
  );

  if (!op) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid phone/email or password');
  }

  if (!op.isActive) {
    throw new AppError(403, 'ACCOUNT_SUSPENDED', 'This operator account is currently suspended');
  }

  const valid = await bcrypt.compare(input.password, op.passwordHash);
  if (!valid) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid phone/email or password');
  }

  const token = signAuthToken({
    sub: op.id,
    role: 'STATION_OPERATOR',
    name: op.name,
    email: op.email,
    stationId: op.assignedStationId,
  });

  return {
    token,
    user: {
      id: op.id,
      name: op.name,
      email: op.email,
      phone: op.phone,
      role: 'STATION_OPERATOR' as const,
      stationId: op.assignedStationId,
      stationName: op.stationName,
    },
  };
}
