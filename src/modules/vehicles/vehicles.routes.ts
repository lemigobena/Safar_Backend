import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { listMyVehiclesHandler } from './vehicles.controller.js';

const router = Router();

router.get('/', authenticate, requireRoles('DRIVER'), listMyVehiclesHandler);

export default router;
