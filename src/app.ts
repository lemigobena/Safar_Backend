import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import morgan from 'morgan';
import { env } from './config/env.js';
import { errorHandler, notFoundHandler } from './middlewares/error.middleware.js';
import { requestMetricsMiddleware } from './middlewares/metrics.middleware.js';
import { apiRateLimiter } from './middlewares/rateLimit.middleware.js';
import { approvalsRouter } from './modules/approvals/approvals.routes.js';
import auditRoutes from './modules/audit/audit.routes.js';
import authRoutes from './modules/auth/auth.routes.js';
import developersRoutes from './modules/developers/developers.routes.js';
import driversRoutes from './modules/drivers/drivers.routes.js';
import { federalManagersRouter } from './modules/federal-managers/federal-managers.routes.js';
import passengersRoutes from './modules/passengers/passengers.routes.js';
import paymentsRoutes from './modules/payments/payments.routes.js';
import { regionalManagersRouter } from './modules/regional-managers/regional-managers.routes.js';
import { reportsRouter } from './modules/reports/reports.routes.js';
import queueRequestsRoutes from './modules/queue-requests/queue-requests.routes.js';
import reservationsRoutes from './modules/reservations/reservations.routes.js';
import { stationManagersRouter } from './modules/station-managers/station-managers.routes.js';
import { stationOperatorsRouter } from './modules/station-operators/station-operators.routes.js';
import tripsRoutes from './modules/trips/trips.routes.js';
import ussdRoutes from './modules/ussd/ussd.routes.js';
import vehiclesRoutes from './modules/vehicles/vehicles.routes.js';
import { sendSuccess } from './utils/response.js';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);

  app.use(helmet());
  app.use(
    cors({
      origin:
        env.CORS_ORIGIN === '*'
          ? true
          : env.CORS_ORIGIN.split(',').map((origin) => origin.trim()),
      credentials: true,
      exposedHeaders: ['Content-Disposition'],
    }),
  );

  if (env.NODE_ENV !== 'test') {
    app.use(morgan('dev'));
  }

  // Capture rawBody so payment webhook HMAC signatures are verified against exact bytes.
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = Buffer.from(buf);
      },
    }),
  );
  app.use(
    express.urlencoded({
      extended: true,
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = Buffer.from(buf);
      },
    }),
  );

  app.use(requestMetricsMiddleware);

  app.get('/health', (_req, res) => {
    sendSuccess(res, {
      status: 'ok',
      service: 'safar-backend',
      timestamp: new Date().toISOString(),
    });
  });

  app.use('/api', apiRateLimiter);
  app.use('/api/auth', authRoutes);
  app.use('/api/developers', developersRoutes);
  app.use('/api/audit', auditRoutes);
  app.use('/api/passengers', passengersRoutes);
  app.use('/api/drivers', driversRoutes);
  app.use('/api/trips', tripsRoutes);
  app.use('/api/queue-requests', queueRequestsRoutes);
  app.use('/api/reservations', reservationsRoutes);
  app.use('/api/payments', paymentsRoutes);
  app.use('/api/ussd', ussdRoutes);
  app.use('/api/vehicles', vehiclesRoutes);
  app.use('/api/federal-managers', federalManagersRouter);
  app.use('/api/regional-managers', regionalManagersRouter);
  app.use('/api/station-managers', stationManagersRouter);
  app.use('/api/station-operators', stationOperatorsRouter);
  app.use('/api/approvals', approvalsRouter);
  app.use('/api/reports', reportsRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

export const app = createApp();
export default app;
