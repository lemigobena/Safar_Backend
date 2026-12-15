import { Router } from 'express';
import { requireAuth } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { loginHandler, meHandler } from './auth.controller.js';
import { loginSchema } from './auth.schema.js';

export const authRouter = Router();

authRouter.post('/login', validate({ body: loginSchema }), loginHandler);
authRouter.get('/me', requireAuth, meHandler);
