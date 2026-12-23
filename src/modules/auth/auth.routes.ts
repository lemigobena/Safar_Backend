import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { loginRateLimit } from '../../middlewares/rateLimit.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  driverLoginHandler,
  loginHandler,
  meHandler,
  updateLanguageHandler,
} from './auth.controller.js';
import { loginSchema, updateLanguageSchema } from './auth.schema.js';

const router = Router();

router.post('/login', loginRateLimit, validate({ body: loginSchema }), loginHandler);
router.post('/driver/login', loginRateLimit, validate({ body: loginSchema }), driverLoginHandler);
router.get('/me', authenticate, meHandler);
router.patch(
  '/language',
  authenticate,
  validate({ body: updateLanguageSchema }),
  updateLanguageHandler,
);

export default router;
