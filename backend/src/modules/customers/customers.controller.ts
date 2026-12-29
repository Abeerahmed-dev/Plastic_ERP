import { Request, Response, NextFunction } from 'express';
import { ok } from '../../shared/apiResponse';
import {
  createCustomerSchema,
  updateCustomerSchema,
  ledgerNoteSchema,
  customerQuerySchema,
} from './customers.schemas';
import * as customersService from './customers.service';
import {
  getPartyNotesLedger,
  addManualPartyNote,
  updateManualPartyNote,
  deleteManualPartyNote,
  updateInvoiceNote,
} from '../shared/party-notes.repository';

export async function listCustomersController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const query = customerQuerySchema.parse(req.query);
    const { data, meta } = await customersService.listCustomers(query);
    res.status(200).json(ok(data, meta));
  } catch (err) {
    next(err);
  }
}

export async function getCustomerController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const customer = await customersService.getCustomer(req.params.id);
    res.status(200).json(ok(customer));
  } catch (err) {
    next(err);
  }
}

export async function createCustomerController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const isCashier = (req.user?.roleName || '').toUpperCase() === 'CASHIER';
    const payload = { ...req.body };
    if (isCashier) {
      payload.credit_limit = 0;
    }
    const data = createCustomerSchema.parse(payload);
    const customer = await customersService.addCustomer(data, req.user!.id);
    res.status(201).json(ok(customer));
  } catch (err) {
    next(err);
  }
}

export async function updateCustomerController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = updateCustomerSchema.parse(req.body);
    const customer = await customersService.editCustomer(req.params.id, data);
    res.status(200).json(ok(customer));
  } catch (err) {
    next(err);
  }
}

export async function deleteCustomerController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const actorName = req.user?.name || req.user?.email || 'User';
    const actorRole = req.user?.roleName || '';
    const actorLabel = actorRole ? `${actorName} (${actorRole})` : actorName;
    const customer = await customersService.deactivateCustomer(req.params.id, actorLabel);
    res.status(200).json(ok({ message: 'Customer moved to Deleted archive', customer }));
  } catch (err) {
    next(err);
  }
}

export async function restoreCustomerController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const customer = await customersService.restoreCustomer(req.params.id);
    res.status(200).json(ok(customer));
  } catch (err) {
    next(err);
  }
}

export async function permanentDeleteCustomerController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    await customersService.permanentDeleteCustomer(req.params.id);
    res.status(200).json(ok({ deleted: true, message: 'Customer permanently deleted' }));
  } catch (err) {
    next(err);
  }
}

export async function getCustomerStatementController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const statement = await customersService.fetchCustomerStatement(req.params.id);
    res.status(200).json(ok(statement));
  } catch (err) {
    next(err);
  }
}

export async function getCustomerLedgerController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const ledger = await customersService.fetchCustomerStatement(req.params.id);
    res.status(200).json(ok(ledger));
  } catch (err) {
    next(err);
  }
}

export async function getCustomerRefundableCreditsController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const credits = await customersService.getCustomerRefundableCredits(req.params.id);
    res.status(200).json(ok(credits));
  } catch (err) {
    next(err);
  }
}

export async function updateCustomerLedgerNoteController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const parsed = ledgerNoteSchema.parse(req.body || {});
    const noteValue = parsed.ledgerNote !== undefined ? parsed.ledgerNote : parsed.ledger_note;
    const customer = await customersService.saveCustomerLedgerNote(req.params.id, noteValue);
    res.status(200).json(ok(customer));
  } catch (err) {
    next(err);
  }
}

export async function getCustomerNotesLedgerController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await getPartyNotesLedger('customer', req.params.id);
    res.status(200).json(ok(data));
  } catch (err) {
    next(err);
  }
}

export async function addCustomerNoteController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { note, noteDate } = req.body ?? {};
    const userId = (req as Request & { user?: { id?: string } }).user?.id ?? null;
    const data = await addManualPartyNote('customer', req.params.id, String(note ?? ''), noteDate, userId);
    res.status(201).json(ok(data));
  } catch (err) {
    next(err);
  }
}

export async function updateCustomerNoteController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { note, noteDate } = req.body ?? {};
    const data = await updateManualPartyNote(req.params.noteId, String(note ?? ''), noteDate);
    res.status(200).json(ok(data));
  } catch (err) {
    next(err);
  }
}

export async function deleteCustomerNoteController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    await deleteManualPartyNote(req.params.noteId);
    res.status(200).json(ok({ deleted: true }));
  } catch (err) {
    next(err);
  }
}

export async function updateCustomerInvoiceNoteController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { note } = req.body ?? {};
    await updateInvoiceNote('customer', req.params.invoiceId, note ?? null);
    res.status(200).json(ok({ updated: true }));
  } catch (err) {
    next(err);
  }
}

