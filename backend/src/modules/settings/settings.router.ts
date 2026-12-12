import { Router } from 'express';
import { requireAuth } from '../../middleware/requireAuth';
import { verifyRole } from '../../middleware/requireRole';
import {
  getFeatureAccessHandler,
  updateFeatureAccessHandler,
  getAdditionalChargesHandler,
  updateAdditionalChargesHandler,
} from './settings.controller';

const router = Router();

// Authenticated cashier feature flags (returns { customer_access, party_access })
router.get('/feature-access', requireAuth, getFeatureAccessHandler);

// Only Admin and Owner can update cashier feature access
router.put('/feature-access', requireAuth, verifyRole(['ADMIN', 'OWNER']), updateFeatureAccessHandler);

// Additional charges (e.g. default slip_charges = 2 Rs)
router.get('/additional-charges', requireAuth, getAdditionalChargesHandler);
router.put('/additional-charges', requireAuth, verifyRole(['ADMIN', 'OWNER']), updateAdditionalChargesHandler);

export default router;
