import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  cbeBirrWebhookHandler,
  getPaymentStatusHandler,
  getRefundsHandler,
  initiatePaymentHandler,
  telebirrWebhookHandler,
} from './payments.controller.js';
import { initiatePaymentSchema, txRefParamsSchema } from './payments.schema.js';

const router = Router();

router.post(
  '/initiate',
  authenticate,
  requireRoles('PASSENGER'),
  validate({ body: initiatePaymentSchema }),
  initiatePaymentHandler,
);

router.get(
  '/refunds',
  authenticate,
  requireRoles('PASSENGER'),
  getRefundsHandler,
);

router.get(
  '/:txRef/status',
  authenticate,
  requireRoles('PASSENGER'),
  validate({ params: txRefParamsSchema }),
  getPaymentStatusHandler,
);

// Public webhook endpoints protected by HMAC-SHA256 signature verification.
router.post('/webhook/telebirr', telebirrWebhookHandler);
router.post('/webhook/cbe-birr', cbeBirrWebhookHandler);

export default router;
