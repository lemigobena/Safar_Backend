import type { RequestHandler } from 'express';
import { Errors, sendSuccess } from '../../utils/response.js';
import type {
  ProvisionAccountInput,
  SimulateUssdInput,
  ToggleAccountStatusInput,
  UnlockAccountInput,
  UpdateDeveloperConfigInput,
  VerifyWebhookInput,
} from './developers.schema.js';
import {
  getDeveloperLogsSnapshot,
  getDiagnosticsOverview,
  getGatewayHealthReport,
  getRuntimeTelemetry,
  getSystemConfigHydrated,
  listManagedServices,
  listSimulatedSmsOutbox,
  listTopTierAccounts,
  provisionTopTierAccount,
  simulateDeveloperUssd,
  startManagedService,
  stopManagedService,
  testWebhookSignature,
  toggleTopTierAccountStatus,
  triggerManualSeatLockSweep,
  unlockTopTierAccount,
  updateSystemConfig,
  type ManagedServiceInfo,
} from './developers.service.js';

export const getDiagnosticsHandler: RequestHandler = async (_req, res) => {
  const overview = await getDiagnosticsOverview();
  sendSuccess(res, overview, 200);
};

export const getRuntimeTelemetryHandler: RequestHandler = async (_req, res) => {
  const telemetry = await getRuntimeTelemetry();
  sendSuccess(res, telemetry, 200);
};

export const getDeveloperLogsHandler: RequestHandler = async (_req, res) => {
  const snapshot = await getDeveloperLogsSnapshot();
  sendSuccess(res, snapshot, 200);
};

export const getGatewaysHandler: RequestHandler = async (req, res) => {
  const query = (req.validated?.query ?? req.query) as { simulateTimeout?: 'true' | 'false' };
  const report = await getGatewayHealthReport({
    simulateTimeout: query.simulateTimeout === 'true',
  });
  sendSuccess(res, report, 200);
};

export const getConfigHandler: RequestHandler = async (_req, res) => {
  const cfg = await getSystemConfigHydrated();
  sendSuccess(res, cfg, 200);
};

export const listServicesHandler: RequestHandler = async (_req, res) => {
  const services = await listManagedServices();
  sendSuccess(res, { services }, 200);
};

export const stopServiceHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const params = (req.validated?.params ?? req.params) as { id: ManagedServiceInfo['id'] };
  const service = await stopManagedService(params.id, req.user.id);
  sendSuccess(res, service, 200);
};

export const startServiceHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const params = (req.validated?.params ?? req.params) as { id: ManagedServiceInfo['id'] };
  const service = await startManagedService(params.id, req.user.id);
  sendSuccess(res, service, 200);
};

export const updateConfigHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const input = (req.validated?.body ?? req.body) as UpdateDeveloperConfigInput;
  const updated = await updateSystemConfig(input, req.user.id);
  sendSuccess(res, updated, 200);
};

export const listAccountsHandler: RequestHandler = async (_req, res) => {
  const data = await listTopTierAccounts();
  sendSuccess(res, data, 200);
};

export const provisionAccountHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const input = (req.validated?.body ?? req.body) as ProvisionAccountInput;
  const account = await provisionTopTierAccount(input, req.user.id);
  sendSuccess(res, account, 201);
};

export const toggleAccountStatusHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const params = (req.validated?.params ?? req.params) as { id: string };
  const input = (req.validated?.body ?? req.body) as ToggleAccountStatusInput;
  const updated = await toggleTopTierAccountStatus(params.id, input, req.user.id);
  sendSuccess(res, updated, 200);
};

export const unlockAccountHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const params = (req.validated?.params ?? req.params) as { id: string };
  const input = (req.validated?.body ?? req.body) as UnlockAccountInput;
  const unlocked = await unlockTopTierAccount(params.id, input, req.user.id);
  sendSuccess(res, unlocked, 200);
};

export const triggerSeatLockSweepHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const result = await triggerManualSeatLockSweep(req.user.id);
  sendSuccess(res, result, 200);
};

export const getSmsOutboxHandler: RequestHandler = async (_req, res) => {
  const outbox = listSimulatedSmsOutbox();
  sendSuccess(res, outbox, 200);
};

export const simulateUssdHandler: RequestHandler = async (req, res) => {
  const input = (req.validated?.body ?? req.body) as SimulateUssdInput;
  const result = await simulateDeveloperUssd(input);
  sendSuccess(res, result, 200);
};

export const verifyWebhookHandler: RequestHandler = async (req, res) => {
  const input = (req.validated?.body ?? req.body) as VerifyWebhookInput;
  const result = testWebhookSignature(input);
  sendSuccess(res, result, 200);
};
