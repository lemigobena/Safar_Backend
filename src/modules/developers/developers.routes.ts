import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  changeDeveloperPasswordHandler,
  deleteDeveloperAccountHandler,
  getConfigHandler,
  getDeveloperLogsHandler,
  getDiagnosticsHandler,
  getGatewaysHandler,
  getRuntimeTelemetryHandler,
  getSmsOutboxHandler,
  listAccountsHandler,
  listServicesHandler,
  provisionAccountHandler,
  simulateUssdHandler,
  toggleAccountStatusHandler,
  triggerSeatLockSweepHandler,
  unlockAccountHandler,
  verifyWebhookHandler,
} from './developers.controller.js';
import {
  accountParamsSchema,
  changeDeveloperPasswordSchema,
  deleteDeveloperAccountSchema,
  provisionAccountSchema,
  simulateUssdSchema,
  toggleAccountStatusSchema,
  unlockAccountSchema,
  verifyWebhookSchema,
} from './developers.schema.js';

const router = Router();

router.use(authenticate, requireRoles('DEVELOPER'));

router.get('/', getDiagnosticsHandler);
router.get('/diagnostics', getDiagnosticsHandler);
router.get('/runtime', getRuntimeTelemetryHandler);
router.get('/logs', getDeveloperLogsHandler);
router.get('/gateways', getGatewaysHandler);
router.post('/gateways/verify-webhook', validate({ body: verifyWebhookSchema }), verifyWebhookHandler);
router.get('/sms-outbox', getSmsOutboxHandler);
router.post('/ussd/simulate', validate({ body: simulateUssdSchema }), simulateUssdHandler);
router.post('/jobs/seat-lock-sweep', triggerSeatLockSweepHandler);

// System configuration is strictly read-only (GET only).
router.get('/config', getConfigHandler);

// Services health monitor is strictly read-only (GET only — no start/stop endpoints).
router.get('/services', listServicesHandler);

// Accounts directory & System Admin creation; status/unlock restricted to Passenger & Driver.
router.get('/accounts', listAccountsHandler);
router.post('/accounts', validate({ body: provisionAccountSchema }), provisionAccountHandler);
router.patch(
  '/accounts/:id/status',
  validate({ params: accountParamsSchema, body: toggleAccountStatusSchema }),
  toggleAccountStatusHandler,
);
router.post(
  '/accounts/:id/unlock',
  validate({ params: accountParamsSchema, body: unlockAccountSchema }),
  unlockAccountHandler,
);

// System Admin self-service profile endpoints.
router.post(
  '/profile/change-password',
  validate({ body: changeDeveloperPasswordSchema }),
  changeDeveloperPasswordHandler,
);
router.delete(
  '/profile',
  validate({ body: deleteDeveloperAccountSchema }),
  deleteDeveloperAccountHandler,
);

export default router;
