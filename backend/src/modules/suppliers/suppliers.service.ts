import { NotFoundError } from '../../shared/errors';
import { CreateSupplierInput, UpdateSupplierInput, SupplierQuery } from './suppliers.schemas';
import {
  findAllSuppliers,
  findSupplierById,
  createSupplier,
  updateSupplier,
  updateSupplierLedgerNote,
  softDeleteSupplier,
  restoreSupplier as repoRestoreSupplier,
  permanentDeleteSupplier as repoPermanentDeleteSupplier,
  getSupplierStatement as repoGetSupplierStatement,
  getSupplierRefundableCredits as repoGetSupplierRefundableCredits,
  SupplierWithBalance,
} from './suppliers.repository';
import { PaginationMeta } from '../../shared/apiResponse';

export async function listSuppliers(query: SupplierQuery): Promise<{
  data: SupplierWithBalance[];
  meta: PaginationMeta;
}> {
  const { rows, total } = await findAllSuppliers(query);
  return {
    data: rows,
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  };
}

export async function getSupplier(id: string): Promise<SupplierWithBalance> {
  const supplier = await findSupplierById(id);
  if (!supplier) throw new NotFoundError('Supplier');
  return supplier;
}

export async function addSupplier(
  data: CreateSupplierInput,
  createdBy?: string,
): Promise<SupplierWithBalance> {
  return createSupplier(data, createdBy);
}

export async function editSupplier(
  id: string,
  data: UpdateSupplierInput,
): Promise<SupplierWithBalance> {
  await getSupplier(id);
  const updated = await updateSupplier(id, data);
  if (!updated) throw new NotFoundError('Supplier');
  return updated;
}

export async function deactivateSupplier(id: string, actorLabel = 'System'): Promise<SupplierWithBalance | undefined> {
  await getSupplier(id);
  return softDeleteSupplier(id, actorLabel);
}

export async function restoreSupplier(id: string): Promise<SupplierWithBalance> {
  await getSupplier(id);
  const restored = await repoRestoreSupplier(id);
  if (!restored) throw new NotFoundError('Supplier');
  return restored;
}

export async function permanentDeleteSupplier(id: string): Promise<void> {
  await getSupplier(id);
  await repoPermanentDeleteSupplier(id);
}

export async function getSupplierStatement(id: string) {
  await getSupplier(id);
  return repoGetSupplierStatement(id);
}

export async function getSupplierLedger(id: string) {
  return getSupplierStatement(id);
}

export async function getSupplierRefundableCredits(id: string) {
  await getSupplier(id);
  return repoGetSupplierRefundableCredits(id);
}

export async function saveSupplierLedgerNote(
  id: string,
  ledgerNote: string | null | undefined,
): Promise<SupplierWithBalance> {
  await getSupplier(id);
  const updated = await updateSupplierLedgerNote(id, ledgerNote);
  if (!updated) throw new NotFoundError('Supplier');
  return updated;
}

