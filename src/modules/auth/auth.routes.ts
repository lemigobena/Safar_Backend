import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { authRateLimiter, loginRateLimit } from '../../middlewares/rateLimit.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  changePinHandler,
  developerLoginHandler,
  driverLoginHandler,
  federalLoginHandler,
  loginHandler,
  logoutHandler,
  meHandler,
  regionalLoginHandler,
  updateLanguageHandler,
} from './auth.controller.js';
import {
  changePinSchema,
  developerLoginSchema,
  federalLoginSchema,
  loginSchema,
  phoneLoginSchema,
  regionalLoginSchema,
  updateLanguageSchema,
} from './auth.schema.js';

const router = Router();

router.post('/login', loginRateLimit, validate({ body: loginSchema }), loginHandler);
router.post('/driver/login', loginRateLimit, validate({ body: phoneLoginSchema }), driverLoginHandler);
router.post(
  '/developer/login',
  authRateLimiter,
  validate({ body: developerLoginSchema }),
  developerLoginHandler,
);
router.post(
  '/federal/login',
  authRateLimiter,
  validate({ body: federalLoginSchema }),
  federalLoginHandler,
);
router.post(
  '/regional/login',
  loginRateLimit,
  validate({ body: regionalLoginSchema }),
  regionalLoginHandler,
);
router.post(
  '/driver/change-pin',
  loginRateLimit,
  authenticate,
  requireRoles('DRIVER'),
  validate({ body: changePinSchema }),
  changePinHandler,
);
router.get('/me', authenticate, meHandler);
router.patch(
  '/language',
  authenticate,
  validate({ body: updateLanguageSchema }),
  updateLanguageHandler,
);
router.post('/logout', authenticate, logoutHandler);

export default router;
