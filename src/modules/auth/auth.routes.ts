import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { authRateLimiter } from '../../middlewares/rateLimit.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { developerLoginHandler, loginHandler, logoutHandler, meHandler } from './auth.controller.js';
import { developerLoginSchema, loginSchema } from './auth.schema.js';

const router = Router();

router.post('/login', authRateLimiter, validate({ body: loginSchema }), loginHandler);
router.post(
  '/developer/login',
  authRateLimiter,
  validate({ body: developerLoginSchema }),
  developerLoginHandler,
);
router.get('/me', authenticate, meHandler);
router.post('/logout', authenticate, logoutHandler);

export default router;
