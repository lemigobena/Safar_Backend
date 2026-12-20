import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { loginHandler, meHandler } from './auth.controller.js';
import { loginSchema } from './auth.schema.js';

const router = Router();

router.post('/login', validate({ body: loginSchema }), loginHandler);
router.get('/me', authenticate, meHandler);

export default router;
