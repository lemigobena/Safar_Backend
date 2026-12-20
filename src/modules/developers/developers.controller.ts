import type { RequestHandler } from 'express';
import { Errors, sendSuccess } from '../../utils/response.js';
import type {
  ProvisionAccountInput,
  ToggleAccountStatusInput,
  UpdateDeveloperConfigInput,
} from './developers.schema.js';
import {
  getDiagnosticsOverview,
  getGatewayHealthReport,
  getSystemConfig,
  listTopTierAccounts,
  provisionTopTierAccount,
  toggleTopTierAccountStatus,
  updateSystemConfig,
} from './developers.service.js';

export const getDiagnosticsHandler: RequestHandler = async (_req, res) => {
  const overview = await getDiagnosticsOverview();
  sendSuccess(res, overview, 200);
};

export const getGatewaysHandler: RequestHandler = async (req, res) => {
  const query = (req.validated?.query ?? req.query) as { simulateTimeout?: 'true' | 'false' };
  const report = await getGatewayHealthReport({
    simulateTimeout: query.simulateTimeout === 'true',
  });
  sendSuccess(res, report, 200);
};

export const getConfigHandler: RequestHandler = async (_req, res) => {
  sendSuccess(res, getSystemConfig(), 200);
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
