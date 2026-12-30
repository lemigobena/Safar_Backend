import type { RequestHandler } from 'express';
import { sendSuccess } from '../../utils/response.js';
import type {
  FederalReportQuery,
  RegionalManagerParams,
  RegisterRegionalManagerInput,
  SuspendRegionalManagerInput,
} from './federal-managers.schema.js';
import { listRegionalManagers, registerRegionalManager, setRegionalManagerActive } from './federal-managers.service.js';
import { getFederalOverview, getFederalReport } from './federal-reports.service.js';

export const listRegionalManagersHandler: RequestHandler = async (_req, res) => {
  sendSuccess(res, await listRegionalManagers());
};

export const registerRegionalManagerHandler: RequestHandler = async (req, res) => {
  const input = req.validated!.body as RegisterRegionalManagerInput;
  // The response holds a password, so nothing on the way may keep a copy.
  res.setHeader('Cache-Control', 'no-store');
  sendSuccess(res, await registerRegionalManager(req.user!, input), 201);
};

export const suspendRegionalManagerHandler: RequestHandler = async (req, res) => {
  const { managerId } = req.validated!.params as RegionalManagerParams;
  const { reason } = req.validated!.body as SuspendRegionalManagerInput;
  sendSuccess(res, await setRegionalManagerActive(req.user!, managerId, false, reason));
};

export const activateRegionalManagerHandler: RequestHandler = async (req, res) => {
  const { managerId } = req.validated!.params as RegionalManagerParams;
  sendSuccess(res, await setRegionalManagerActive(req.user!, managerId, true));
};

export const federalOverviewHandler: RequestHandler = async (_req, res) => {
  sendSuccess(res, await getFederalOverview());
};

export const federalReportHandler: RequestHandler = async (req, res) => {
  sendSuccess(res, await getFederalReport(req.validated!.query as FederalReportQuery));
};
