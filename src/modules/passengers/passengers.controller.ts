import type { RequestHandler } from 'express';
import { Errors, sendSuccess } from '../../utils/response.js';
import type {
  CreateTripRequestInput,
  PassengerDemandQuery,
  PassengerTicketsQuery,
  PassengerTripsQuery,
  RegisterPassengerInput,
  UpdatePassengerProfileInput,
  VerifyTicketQrInput,
} from './passengers.schema.js';
import {
  listPassengerDemandNotifications,
} from '../notifications/demandNotifications.service.js';
import {
  createPassengerTripRequest,
  getPassengerProfile,
  getPassengerTickets,
  listActivePassengerRoutes,
  listPassengerDemandSummary,
  listPassengerTripRequests,
  registerPassenger,
  searchPassengerTrips,
  updatePassengerProfile,
  verifyPassengerTicketQr,
} from './passengers.service.js';

export const registerHandler: RequestHandler = async (req, res) => {
  const input = (req.validated?.body ?? req.body) as RegisterPassengerInput;
  const result = await registerPassenger(input);
  sendSuccess(res, result, 201);
};

export const searchTripsHandler: RequestHandler = async (req, res) => {
  const query = (req.validated?.query ?? req.query) as PassengerTripsQuery;
  const { items, meta } = await searchPassengerTrips(query);
  sendSuccess(res, items, 200, meta);
};

export const getProfileHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const profile = await getPassengerProfile(req.user.id);
  sendSuccess(res, profile, 200);
};

export const updateProfileHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const input = (req.validated?.body ?? req.body) as UpdatePassengerProfileInput;
  const profile = await updatePassengerProfile(req.user.id, input);
  sendSuccess(res, profile, 200);
};

export const getTicketsHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const query = (req.validated?.query ?? req.query) as PassengerTicketsQuery;
  const tickets = await getPassengerTickets(req.user.id, query);
  sendSuccess(res, tickets, 200);
};

export const verifyTicketQrHandler: RequestHandler = async (req, res) => {
  const { token } = (req.validated?.body ?? req.body) as VerifyTicketQrInput;
  const result = await verifyPassengerTicketQr(token);
  sendSuccess(res, result, 200);
};

export const listRoutesHandler: RequestHandler = async (_req, res) => {
  const routes = await listActivePassengerRoutes();
  sendSuccess(res, routes, 200);
};

export const createTripRequestHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const input = (req.validated?.body ?? req.body) as CreateTripRequestInput;
  const created = await createPassengerTripRequest(req.user.id, input);
  sendSuccess(res, created, 201);
};

export const listTripRequestsHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const requests = await listPassengerTripRequests(req.user.id);
  sendSuccess(res, requests, 200);
};

export const listDemandHandler: RequestHandler = async (req, res) => {
  const query = (req.validated?.query ?? req.query) as PassengerDemandQuery;
  const items = await listPassengerDemandSummary(query);
  sendSuccess(res, items, 200);
};

export const listNotificationsHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const items = await listPassengerDemandNotifications(req.user.id);
  sendSuccess(res, items, 200);
};
