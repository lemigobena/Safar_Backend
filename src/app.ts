import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import morgan from 'morgan';
import { errorHandler } from './middlewares/error.middleware.js';
import { approvalsRouter } from './modules/approvals/approvals.routes.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { driversRouter } from './modules/drivers/drivers.routes.js';
import { reportsRouter } from './modules/reports/reports.routes.js';
import { reservationsRouter } from './modules/reservations/reservations.routes.js';
import { stationManagersRouter } from './modules/station-managers/station-managers.routes.js';
import { stationOperatorsRouter } from './modules/station-operators/station-operators.routes.js';
import { tripsRouter } from './modules/trips/trips.routes.js';
import { vehiclesRouter } from './modules/vehicles/vehicles.routes.js';
import { sendError, sendSuccess } from './utils/response.js';

export function createApp() {
  const app = express();

  app.use(helmet());
  app.use(cors({ exposedHeaders: ['Content-Disposition'] }));
  app.use(express.json());
  if (process.env['NODE_ENV'] !== 'test') {
    app.use(morgan('dev'));
  }

  app.get('/health', (_req, res) => {
    sendSuccess(res, { status: 'ok', service: 'Safar_Backend', timestamp: new Date().toISOString() });
  });

  app.use('/api/auth', authRouter);
  app.use('/api/station-managers', stationManagersRouter);
  app.use('/api/station-operators', stationOperatorsRouter);
  app.use('/api/vehicles', vehiclesRouter);
  app.use('/api/trips', tripsRouter);
  app.use('/api/approvals', approvalsRouter);
  app.use('/api/reservations', reservationsRouter);
  app.use('/api/drivers', driversRouter);
  app.use('/api/reports', reportsRouter);

  app.use((_req, res) => {
    sendError(res, 404, 'NOT_FOUND', 'Endpoint not found');
  });

  app.use(errorHandler);

  return app;
}
