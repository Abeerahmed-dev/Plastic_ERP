import { Request, Response, NextFunction } from 'express';
import { ok } from '../../shared/apiResponse';
import {
  createSupplierSchema,
  updateSupplierSchema,
  supplierLedgerNoteSchema,
  supplierQuerySchema,
} from './suppliers.schemas';
import * as suppliersService from './suppliers.service';
import {
  getPartyNotesLedger,
  addManualPartyNote,
  updateManualPartyNote,
  deleteManualPartyNote,
  updateInvoiceNote,
} from '../shared/party-notes.repository';

export async function listSuppliersController(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const query = supplierQuerySchema.parse(req.query);
    const { data, meta } = await suppliersService.listSuppliers(query);
    res.status(200).json(ok(data, meta));
  } catch (err) { next(err); }
}

export async function getSupplierController(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const supplier = await suppliersService.getSupplier(req.params.id);
    res.status(200).json(ok(supplier));
  } catch (err) { next(err); }
}

export async function createSupplierController(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const data = createSupplierSchema.parse(req.body);
    const supplier = await suppliersService.addSupplier(data, req.user!.id);
    res.status(201).json(ok(supplier));
  } catch (err) { next(err); }
}

export async function updateSupplierController(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const data = updateSupplierSchema.parse(req.body);
    const supplier = await suppliersService.editSupplier(req.params.id, data);
    res.status(200).json(ok(supplier));
  } catch (err) { next(err); }
}

export async function deleteSupplierController(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const actorName = req.user?.name || req.user?.email || 'User';
    const actorRole = req.user?.roleName || '';
    const actorLabel = actorRole ? `${actorName} (${actorRole})` : actorName;
    const supplier = await suppliersService.deactivateSupplier(req.params.id, actorLabel);
    res.json(ok({ deleted: true, message: 'Party moved to Deleted archive', supplier }));
  } catch (error: any) {
    next(error);
  }
}

export async function restoreSupplierController(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const supplier = await suppliersService.restoreSupplier(req.params.id);
    res.status(200).json(ok(supplier));
  } catch (error: any) {
    next(error);
  }
}

export async function permanentDeleteSupplierController(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    await suppliersService.permanentDeleteSupplier(req.params.id);
    res.status(200).json(ok({ deleted: true, message: 'Party permanently deleted' }));
  } catch (error: any) {
    next(error);
  }
}

export async function getSupplierStatementController(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const statement = await suppliersService.getSupplierStatement(req.params.id);
    res.json(ok(statement));
  } catch (error: any) {
    next(error);
  }
}

export async function getSupplierLedgerController(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const ledger = await suppliersService.getSupplierStatement(req.params.id);
    res.json(ok(ledger));
  } catch (error: any) {
    next(error);
  }
}

export async function getSupplierRefundableCreditsController(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const credits = await suppliersService.getSupplierRefundableCredits(req.params.id);
    res.json(ok(credits));
  } catch (error: any) {
    next(error);
  }
}

export async function updateSupplierLedgerNoteController(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const parsed = supplierLedgerNoteSchema.parse(req.body || {});
    const noteValue = parsed.ledgerNote !== undefined ? parsed.ledgerNote : parsed.ledger_note;
    const supplier = await suppliersService.saveSupplierLedgerNote(req.params.id, noteValue);
    res.status(200).json(ok(supplier));
  } catch (error: any) {
    next(error);
  }
}

export async function recordSupplierPaymentController(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const payload = req.body;
    if (req.params.id && !payload.supplier_id) {
      payload.supplier_id = req.params.id;
    }

    const db = (await import('../../db/knex')).default;
    const trx = db;

    const isCash = (payload.payment_method as string) === 'CASH' || (payload.payment_method as string) === 'Cash';
    const isCheque = payload.payment_method === 'CHEQUE' || payload.payment_method === 'PDC';
    const chequeStatus = isCheque ? (payload.cheque_status || 'PENDING') : 'CLEARED';

    if (isCash) {
      payload.bank_account_id = null as any;
      const { getCashDrawerBalance } = await import('../bank-accounts/bank-accounts.repository');
      const cashBalance = await getCashDrawerBalance(trx);
      const availableBalance = parseFloat(String(cashBalance || 0));
      const requestedAmount = parseFloat((payload.amount as any) || 0);

      if (availableBalance < requestedAmount) {
        throw new Error(`INSUFFICIENT_LIQUIDITY: Cannot withdraw ${requestedAmount}. Cash drawer only holds ${availableBalance}.`);
      }
    } else if (payload.bank_account_id) {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payload.bank_account_id);
      const account = isUuid ? await trx('bank_accounts').where('id', payload.bank_account_id).first() : null;

      if (!account) {
        throw new Error(`NOT_FOUND: Bank account with ID ${payload.bank_account_id} does not exist.`);
      }

      const { getBankAccountBalance } = await import('../bank-accounts/bank-accounts.repository');
      const calculatedBalance = await getBankAccountBalance(account.id, trx);
      const availableBalance = Math.max(parseFloat(account.current_balance || 0), calculatedBalance);
      const requestedAmount = parseFloat((payload.amount as any) || 0);

      // Cheques / PDCs are post-dated liabilities with upcoming due dates.
      // Bypass liquidity wall unless the cheque is immediately CLEARED.
      if (!isCheque || chequeStatus === 'CLEARED') {
        if (availableBalance < requestedAmount) {
          throw new Error(`INSUFFICIENT_LIQUIDITY: Cannot withdraw ${requestedAmount}. Account only holds ${availableBalance}.`);
        }
      }
    } else if (!isCheque) {
      throw new Error('VALIDATION_ERROR: No bank_account_id provided in the request payload.');
    }

    const { createSupplierPayment } = await import('../supplier-payments/supplier-payments.service');
    const payment = await createSupplierPayment(payload, req.user!.id);
    res.status(201).json(ok(payment));
  } catch (error: any) {
    next(error);
  }
}

export async function getSupplierNotesLedgerController(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const data = await getPartyNotesLedger('supplier', req.params.id);
    res.status(200).json(ok(data));
  } catch (err) { next(err); }
}

export async function addSupplierNoteController(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { note, noteDate } = req.body ?? {};
    const userId = (req as Request & { user?: { id?: string } }).user?.id ?? null;
    const data = await addManualPartyNote('supplier', req.params.id, String(note ?? ''), noteDate, userId);
    res.status(201).json(ok(data));
  } catch (err) { next(err); }
}

export async function updateSupplierNoteController(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { note, noteDate } = req.body ?? {};
    const data = await updateManualPartyNote(req.params.noteId, String(note ?? ''), noteDate);
    res.status(200).json(ok(data));
  } catch (err) { next(err); }
}

export async function deleteSupplierNoteController(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    await deleteManualPartyNote(req.params.noteId);
    res.status(200).json(ok({ deleted: true }));
  } catch (err) { next(err); }
}

export async function updateSupplierInvoiceNoteController(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { note } = req.body ?? {};
    await updateInvoiceNote('supplier', req.params.invoiceId, note ?? null);
    res.status(200).json(ok({ updated: true }));
  } catch (err) { next(err); }
}


