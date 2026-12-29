import { Router } from 'express';
import { requireAuth } from '../../middleware/requireAuth';
import { verifyRole } from '../../middleware/requireRole';
import {
  listSuppliersController,
  getSupplierController,
  createSupplierController,
  updateSupplierController,
  updateSupplierLedgerNoteController,
  deleteSupplierController,
  restoreSupplierController,
  permanentDeleteSupplierController,
  getSupplierLedgerController,
  getSupplierStatementController,
  getSupplierRefundableCreditsController,
  recordSupplierPaymentController,
  getSupplierNotesLedgerController,
  addSupplierNoteController,
  updateSupplierNoteController,
  deleteSupplierNoteController,
  updateSupplierInvoiceNoteController,
} from './suppliers.controller';

const router = Router();

router.get('/', requireAuth, listSuppliersController);
router.get('/:id', requireAuth, getSupplierController);
router.get('/:id/statement', requireAuth, getSupplierStatementController);
router.get('/:id/ledger', requireAuth, getSupplierLedgerController);
router.get('/:id/refundable-credits', requireAuth, getSupplierRefundableCreditsController);
router.post('/payments', requireAuth, verifyRole(['ADMIN', 'OWNER', 'CASHIER']), recordSupplierPaymentController);
router.post('/:id/payments', requireAuth, verifyRole(['ADMIN', 'OWNER', 'CASHIER']), recordSupplierPaymentController);
router.post('/', requireAuth, verifyRole(['ADMIN', 'OWNER', 'CASHIER', 'ACCOUNTANT']), createSupplierController);
router.put('/:id', requireAuth, verifyRole(['ADMIN', 'OWNER', 'ACCOUNTANT']), updateSupplierController);
router.patch('/:id/ledger-note', requireAuth, verifyRole(['ADMIN', 'OWNER', 'ACCOUNTANT']), updateSupplierLedgerNoteController);
router.get('/:id/notes', requireAuth, getSupplierNotesLedgerController);
router.post('/:id/notes', requireAuth, verifyRole(['ADMIN', 'OWNER', 'ACCOUNTANT']), addSupplierNoteController);
router.patch('/:id/notes/:noteId', requireAuth, verifyRole(['ADMIN', 'OWNER', 'ACCOUNTANT']), updateSupplierNoteController);
router.delete('/:id/notes/:noteId', requireAuth, verifyRole(['ADMIN', 'OWNER', 'ACCOUNTANT']), deleteSupplierNoteController);
router.patch('/:id/invoice-notes/:invoiceId', requireAuth, verifyRole(['ADMIN', 'OWNER', 'ACCOUNTANT']), updateSupplierInvoiceNoteController);
router.delete('/:id', requireAuth, verifyRole(['ADMIN', 'OWNER', 'ACCOUNTANT', 'CASHIER']), deleteSupplierController);
router.post('/:id/restore', requireAuth, verifyRole(['ADMIN', 'OWNER']), restoreSupplierController);
router.delete('/:id/permanent', requireAuth, verifyRole(['ADMIN', 'OWNER']), permanentDeleteSupplierController);

export default router;
