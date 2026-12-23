import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import type { NextFunction, Request, Response } from 'express';
import { db } from '../../src/config/db.js';
import { authenticate, optionalAuth } from '../../src/middlewares/auth.middleware.js';
import { signAccessToken } from '../../src/utils/jwt.js';
import { AppError } from '../../src/utils/response.js';

function createMockReq(authorization?: string): Request {
  return {
    headers: authorization ? { authorization } : {},
  } as unknown as Request;
}

function invokeMiddleware(
  mw: typeof authenticate,
  req: Request,
): Promise<{ nextError: unknown }> {
  return new Promise((resolve) => {
    const next: NextFunction = (err?: unknown) => {
      resolve({ nextError: err });
    };
    void mw(req, {} as Response, next);
  });
}

function assertIsAppError(err: unknown): asserts err is AppError {
  if (!(err instanceof AppError)) {
    assert.fail(`Expected AppError, got ${String(err)}`);
  }
}

describe('auth.middleware', () => {
  afterEach(() => {
    mock.restoreAll();
  });

  it('authenticate loads DRIVER from DB and populates req.user from DB instead of token claims', async () => {
    const token = signAccessToken({
      sub: 'driver-1',
      role: 'DRIVER',
      phone: '+251911000000',
      preferredLang: 'EN',
      name: 'Stale Token Name',
    });

    mock.method(
      db.orm.public.Driver,
      'where',
      (() => ({
        first: async () => ({
          id: 'driver-1',
          phone: '+251911999999',
          preferredLang: 'AM' as const,
          name: 'Fresh DB Name',
          isActive: true,
        }),
      })) as unknown as typeof db.orm.public.Driver.where,
    );

    const req = createMockReq(`Bearer ${token}`);
    const { nextError } = await invokeMiddleware(authenticate, req);

    assert.equal(nextError, undefined);
    assert.deepEqual(req.user, {
      id: 'driver-1',
      role: 'DRIVER',
      phone: '+251911999999',
      preferredLang: 'AM',
      name: 'Fresh DB Name',
    });
  });

  it('authenticate returns 401 AUTH_TOKEN_INVALID when DRIVER or PASSENGER is missing', async () => {
    const driverToken = signAccessToken({
      sub: 'missing-driver',
      role: 'DRIVER',
      phone: '+251911000001',
      preferredLang: 'EN',
      name: 'Missing Driver',
    });

    mock.method(
      db.orm.public.Driver,
      'where',
      (() => ({
        first: async () => null,
      })) as unknown as typeof db.orm.public.Driver.where,
    );

    const req1 = createMockReq(`Bearer ${driverToken}`);
    const res1 = await invokeMiddleware(authenticate, req1);
    assertIsAppError(res1.nextError);
    assert.equal(res1.nextError.statusCode, 401);
    assert.equal(res1.nextError.code, 'AUTH_TOKEN_INVALID');
    assert.equal(req1.user, undefined);

    const passengerToken = signAccessToken({
      sub: 'missing-passenger',
      role: 'PASSENGER',
      phone: '+251911000002',
      preferredLang: 'EN',
      name: 'Missing Passenger',
    });

    mock.method(
      db.orm.public.Passenger,
      'where',
      (() => ({
        first: async () => null,
      })) as unknown as typeof db.orm.public.Passenger.where,
    );

    const req2 = createMockReq(`Bearer ${passengerToken}`);
    const res2 = await invokeMiddleware(authenticate, req2);
    assertIsAppError(res2.nextError);
    assert.equal(res2.nextError.statusCode, 401);
    assert.equal(res2.nextError.code, 'AUTH_TOKEN_INVALID');
    assert.equal(req2.user, undefined);
  });

  it('authenticate returns 401 ACCOUNT_DISABLED when DRIVER or PASSENGER is inactive', async () => {
    const passengerToken = signAccessToken({
      sub: 'disabled-passenger',
      role: 'PASSENGER',
      phone: '+251911000003',
      preferredLang: 'EN',
      name: 'Disabled Passenger',
    });

    mock.method(
      db.orm.public.Passenger,
      'where',
      (() => ({
        first: async () => ({
          id: 'disabled-passenger',
          phone: '+251911000003',
          preferredLang: 'EN' as const,
          name: 'Disabled Passenger',
          isActive: false,
        }),
      })) as unknown as typeof db.orm.public.Passenger.where,
    );

    const req = createMockReq(`Bearer ${passengerToken}`);
    const { nextError } = await invokeMiddleware(authenticate, req);
    assertIsAppError(nextError);
    assert.equal(nextError.statusCode, 401);
    assert.equal(nextError.code, 'ACCOUNT_DISABLED');
    assert.equal(req.user, undefined);
  });

  it('authenticate forwards database errors to error handler instead of 401 or granting access', async () => {
    const token = signAccessToken({
      sub: 'driver-db-err',
      role: 'DRIVER',
      phone: '+251911000004',
      preferredLang: 'EN',
      name: 'Driver',
    });

    const dbError = new Error('ECONNREFUSED');
    mock.method(
      db.orm.public.Driver,
      'where',
      (() => ({
        first: async () => {
          throw dbError;
        },
      })) as unknown as typeof db.orm.public.Driver.where,
    );

    const req = createMockReq(`Bearer ${token}`);
    const { nextError } = await invokeMiddleware(authenticate, req);
    assert.equal(nextError, dbError);
    assert.equal(req.user, undefined);
  });

  it('authenticate leaves non-DRIVER/PASSENGER roles unchanged without DB lookup', async () => {
    const token = signAccessToken({
      sub: 'op-1',
      role: 'STATION_OPERATOR',
      phone: '+251911000005',
      preferredLang: 'AO',
      name: 'Operator',
    });

    const req = createMockReq(`Bearer ${token}`);
    const { nextError } = await invokeMiddleware(authenticate, req);
    assert.equal(nextError, undefined);
    assert.deepEqual(req.user, {
      id: 'op-1',
      role: 'STATION_OPERATOR',
      phone: '+251911000005',
      preferredLang: 'AO',
      name: 'Operator',
    });
  });

  it('optionalAuth populates DB user when active, omits user when missing/disabled, and forwards DB errors', async () => {
    const token = signAccessToken({
      sub: 'driver-opt',
      role: 'DRIVER',
      phone: '+251911000006',
      preferredLang: 'EN',
      name: 'Old Name',
    });

    // Disabled -> continues without user
    mock.method(
      db.orm.public.Driver,
      'where',
      (() => ({
        first: async () => ({
          id: 'driver-opt',
          phone: '+251911000006',
          preferredLang: 'EN' as const,
          name: 'Disabled Driver',
          isActive: false,
        }),
      })) as unknown as typeof db.orm.public.Driver.where,
    );

    const reqDisabled = createMockReq(`Bearer ${token}`);
    const resDisabled = await invokeMiddleware(optionalAuth, reqDisabled);
    assert.equal(resDisabled.nextError, undefined);
    assert.equal(reqDisabled.user, undefined);

    mock.restoreAll();

    // Missing -> continues without user
    mock.method(
      db.orm.public.Driver,
      'where',
      (() => ({
        first: async () => null,
      })) as unknown as typeof db.orm.public.Driver.where,
    );

    const reqMissing = createMockReq(`Bearer ${token}`);
    const resMissing = await invokeMiddleware(optionalAuth, reqMissing);
    assert.equal(resMissing.nextError, undefined);
    assert.equal(reqMissing.user, undefined);

    mock.restoreAll();

    // DB error -> forwarded to error handler, not swallowed as anonymous access
    const dbError = new Error('DB outage');
    mock.method(
      db.orm.public.Driver,
      'where',
      (() => ({
        first: async () => {
          throw dbError;
        },
      })) as unknown as typeof db.orm.public.Driver.where,
    );

    const reqErr = createMockReq(`Bearer ${token}`);
    const resErr = await invokeMiddleware(optionalAuth, reqErr);
    assert.equal(resErr.nextError, dbError);
    assert.equal(reqErr.user, undefined);
  });
});
