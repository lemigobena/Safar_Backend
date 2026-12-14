import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import morgan from 'morgan';
import { env } from './config/env.js';
import { errorHandler, notFoundHandler } from './middlewares/error.middleware.js';
import authRoutes from './modules/auth/auth.routes.js';
import driversRoutes from './modules/drivers/drivers.routes.js';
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
    }),
  );

  if (env.NODE_ENV !== 'test') {
    app.use(morgan('dev'));
  }

  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));

  app.get('/health', (_req, res) => {
    sendSuccess(res, {
      status: 'ok',
      service: 'safar-backend',
      timestamp: new Date().toISOString(),
    });
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/drivers', driversRoutes);
  app.use('/api/trips', tripsRoutes);
  app.use('/api/ussd', ussdRoutes);
  app.use('/api/vehicles', vehiclesRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

export const app = createApp();
export default app;
