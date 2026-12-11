import type { RequestHandler } from 'express';
import { Errors, sendSuccess } from '../../utils/response.js';
import type {
  PassengerTripsQuery,
  RegisterPassengerInput,
  UpdatePassengerProfileInput,
} from './passengers.schema.js';
import {
  getPassengerProfile,
  registerPassenger,
  searchPassengerTrips,
  updatePassengerProfile,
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
