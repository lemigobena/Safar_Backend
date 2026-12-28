import type { RequestHandler } from 'express';
import { Errors, sendSuccess } from '../../utils/response.js';
import type {
  ChangeDeveloperPasswordInput,
  DeleteDeveloperAccountInput,
  ProvisionAccountInput,
  SimulateUssdInput,
  ToggleAccountStatusInput,
  UnlockAccountInput,
  VerifyWebhookInput,
} from './developers.schema.js';
import {
  changeDeveloperPassword,
  deleteDeveloperAccount,
  getDeveloperLogsSnapshot,
  getDiagnosticsOverview,
  getGatewayHealthReport,
  getRuntimeTelemetry,
  getSystemConfigHydrated,
  listAllAccounts,
  listServiceHealthStatuses,
  listSimulatedSmsOutbox,
  provisionSystemAdminAccount,
  simulateDeveloperUssd,
  testWebhookSignature,
  toggleManageableAccountStatus,
  triggerManualSeatLockSweep,
  unlockManageableAccount,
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

export const getGatewaysHandler: RequestHandler = async (_req, res) => {
  const report = await getGatewayHealthReport();
  sendSuccess(res, report, 200);
};

export const getConfigHandler: RequestHandler = async (_req, res) => {
  const cfg = await getSystemConfigHydrated();
  sendSuccess(res, cfg, 200);
};

export const listServicesHandler: RequestHandler = async (_req, res) => {
  const report = await listServiceHealthStatuses();
  sendSuccess(res, report, 200);
};

export const listAccountsHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const data = await listAllAccounts(req.user.id);
  sendSuccess(res, data, 200);
};

export const provisionAccountHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const input = (req.validated?.body ?? req.body) as ProvisionAccountInput;
  const account = await provisionSystemAdminAccount(input, req.user.id);
  sendSuccess(res, account, 201);
};

export const toggleAccountStatusHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const params = (req.validated?.params ?? req.params) as { id: string };
  const input = (req.validated?.body ?? req.body) as ToggleAccountStatusInput;
  const updated = await toggleManageableAccountStatus(params.id, input, req.user.id);
  sendSuccess(res, updated, 200);
};

export const unlockAccountHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const params = (req.validated?.params ?? req.params) as { id: string };
  const input = (req.validated?.body ?? req.body) as UnlockAccountInput;
  const unlocked = await unlockManageableAccount(params.id, input, req.user.id);
  sendSuccess(res, unlocked, 200);
};

export const changeDeveloperPasswordHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const input = (req.validated?.body ?? req.body) as ChangeDeveloperPasswordInput;
  const result = await changeDeveloperPassword(req.user.id, input);
  sendSuccess(res, result, 200);
};

export const deleteDeveloperAccountHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const input = (req.validated?.body ?? req.body) as DeleteDeveloperAccountInput;
  const result = await deleteDeveloperAccount(req.user.id, input);
  sendSuccess(res, result, 200);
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
