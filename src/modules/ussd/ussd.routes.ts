import { Router } from 'express';
import { validate } from '../../middlewares/validate.middleware.js';
import { ussdHandler } from './ussd.controller.js';
import { ussdSessionSchema } from './ussd.schema.js';

const router = Router();

router.post('/', validate({ body: ussdSessionSchema }), ussdHandler);
router.post('/session', validate({ body: ussdSessionSchema }), ussdHandler);
router.post('/842', validate({ body: ussdSessionSchema }), ussdHandler);

export default router;
