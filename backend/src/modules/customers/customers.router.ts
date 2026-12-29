import { Router } from 'express';
import { requireAuth } from '../../middleware/requireAuth';
import { verifyRole } from '../../middleware/requireRole';
import {
  listCustomersController,
  getCustomerController,
  createCustomerController,
  updateCustomerController,
  updateCustomerLedgerNoteController,
  deleteCustomerController,
  restoreCustomerController,
  permanentDeleteCustomerController,
  getCustomerLedgerController,
  getCustomerStatementController,
  getCustomerRefundableCreditsController,
  getCustomerNotesLedgerController,
  addCustomerNoteController,
  updateCustomerNoteController,
  deleteCustomerNoteController,
  updateCustomerInvoiceNoteController,
} from './customers.controller';

const router = Router();

router.get('/', requireAuth, listCustomersController);
router.get('/:id', requireAuth, getCustomerController);
router.get('/:id/statement', requireAuth, getCustomerStatementController);
router.get('/:id/ledger', requireAuth, getCustomerLedgerController);
router.get('/:id/refundable-credits', requireAuth, getCustomerRefundableCreditsController);
router.post('/', requireAuth, verifyRole(['ADMIN', 'OWNER', 'CASHIER', 'ACCOUNTANT']), createCustomerController);
router.put('/:id', requireAuth, verifyRole(['ADMIN', 'OWNER', 'ACCOUNTANT']), updateCustomerController);
router.patch('/:id/ledger-note', requireAuth, verifyRole(['ADMIN', 'OWNER', 'ACCOUNTANT']), updateCustomerLedgerNoteController);
router.get('/:id/notes', requireAuth, getCustomerNotesLedgerController);
router.post('/:id/notes', requireAuth, verifyRole(['ADMIN', 'OWNER', 'ACCOUNTANT']), addCustomerNoteController);
router.patch('/:id/notes/:noteId', requireAuth, verifyRole(['ADMIN', 'OWNER', 'ACCOUNTANT']), updateCustomerNoteController);
router.delete('/:id/notes/:noteId', requireAuth, verifyRole(['ADMIN', 'OWNER', 'ACCOUNTANT']), deleteCustomerNoteController);
router.patch('/:id/invoice-notes/:invoiceId', requireAuth, verifyRole(['ADMIN', 'OWNER', 'ACCOUNTANT']), updateCustomerInvoiceNoteController);
router.delete('/:id', requireAuth, verifyRole(['ADMIN', 'OWNER', 'ACCOUNTANT', 'CASHIER']), deleteCustomerController);
router.post('/:id/restore', requireAuth, verifyRole(['ADMIN', 'OWNER']), restoreCustomerController);
router.delete('/:id/permanent', requireAuth, verifyRole(['ADMIN', 'OWNER']), permanentDeleteCustomerController);

export default router;
