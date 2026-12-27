import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { getAuditLogByIdHandler, listAuditLogsHandler } from './audit.controller.js';
import { auditIdParamsSchema, auditListQuerySchema } from './audit.schema.js';

const router = Router();

// Read-only append-only audit stream for Developer and Federal Manager oversight.
router.use(authenticate, requireRoles('DEVELOPER', 'FEDERAL_MANAGER'));

router.get('/', validate({ query: auditListQuerySchema }), listAuditLogsHandler);
router.get('/:id', validate({ params: auditIdParamsSchema }), getAuditLogByIdHandler);

export default router;
