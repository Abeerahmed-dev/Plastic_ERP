import api from './api';
import { Supplier, CreateSupplierData, UpdateSupplierData, SupplierFilters } from '../types/supplier.types';
import { ApiSuccess, PaginationMeta } from '../types/api.types';
import { RefundableCreditSource } from '../types/payment.types';
import { offlineMasterCache } from './offline-master-cache.service';
import { offlineVaultService } from './offline-vault.service';
import {
  applyOfflineLedgerActionsToStatement,
  resolveEffectiveLedgerNote,
  applyOfflineNotesActions,
  PartyNoteLedgerEntry,
} from '../utils/ledgerReconciliation';
import { isEffectivelyOffline, isOfflineOrNetworkError } from '../utils/networkError';

export async function getSuppliers(filters: SupplierFilters = {}): Promise<{
  data: Supplier[];
  meta: PaginationMeta;
}> {
  const isMasterDropdownFetch =
    !filters.search &&
    (!filters.page || filters.page === 1) &&
    typeof filters.limit === 'number' &&
    filters.limit >= 1000;

  const fetchFn = async () => {
    const res = await api.get<ApiSuccess<Supplier[]>>('/suppliers', { params: filters });
    return { data: res.data.data, meta: res.data.meta! };
  };

  if (isMasterDropdownFetch) {
    return offlineMasterCache.fetchWithCache('suppliers', fetchFn);
  }
  return fetchFn();
}

export async function getSupplier(id: string): Promise<Supplier> {
  let supplier: Supplier | undefined;
  try {
    supplier = await offlineMasterCache.fetchWithCache(`supplier:${id}`, async () => {
      const res = await api.get<ApiSuccess<Supplier>>(`/suppliers/${id}`);
      return res.data.data;
    });
  } catch (err) {
    if (isOfflineOrNetworkError(err)) {
      const listEntry = await offlineMasterCache.get<{ data: Supplier[] }>('suppliers');
      const fallback = listEntry?.data?.data?.find((s) => s.id === id);
      if (fallback) {
        supplier = fallback;
      } else {
        throw err;
      }
    } else {
      throw err;
    }
  }

  const pendingActions = await offlineVaultService.getLedgerActions();
  const effectiveNote = resolveEffectiveLedgerNote(supplier, pendingActions, 'supplier', id);
  return {
    ...supplier,
    ledger_note: effectiveNote,
    ledgerNote: effectiveNote,
  };
}

export async function updateSupplierLedgerNote(
  id: string,
  ledgerNote: string | null,
): Promise<Supplier & { _offline_queued?: boolean }> {
  const cleaned = ledgerNote && ledgerNote.trim().length > 0 ? ledgerNote.trim() : null;

  const updateLocalCache = async () => {
    const cachedDetail = await offlineMasterCache.get<Supplier>(`supplier:${id}`);
    if (cachedDetail?.data) {
      await offlineMasterCache.set(`supplier:${id}`, {
        ...cachedDetail.data,
        ledger_note: cleaned,
        ledgerNote: cleaned,
      });
    }
    const listCache = await offlineMasterCache.get<{ data: Supplier[]; meta: PaginationMeta }>('suppliers');
    if (listCache?.data?.data && Array.isArray(listCache.data.data)) {
      await offlineMasterCache.set('suppliers', {
        ...listCache.data,
        data: listCache.data.data.map((s) =>
          s.id === id ? { ...s, ledger_note: cleaned, ledgerNote: cleaned } : s
        ),
      });
    }
    return cachedDetail?.data;
  };

  const queueOffline = async () => {
    const existing = await updateLocalCache();
    await offlineVaultService.queueLedgerAction({
      action_type: 'UPDATE_SUPPLIER_LEDGER_NOTE',
      target_id: id,
      entity_type: 'supplier',
      entity_id: id,
      payload: { ledger_note: cleaned, ledgerNote: cleaned },
    });
    return {
      ...(existing || ({ id } as Supplier)),
      ledger_note: cleaned,
      ledgerNote: cleaned,
      _offline_queued: true,
    };
  };

  if (isEffectivelyOffline()) {
    return queueOffline();
  }

  try {
    const res = await api.patch<ApiSuccess<Supplier>>(`/suppliers/${id}/ledger-note`, {
      ledger_note: cleaned,
      ledgerNote: cleaned,
    });
    await offlineMasterCache.set(`supplier:${id}`, res.data.data);
    await updateLocalCache();
    return res.data.data;
  } catch (err: any) {
    if (isOfflineOrNetworkError(err)) {
      return queueOffline();
    }
    throw err;
  }
}

export async function createSupplier(data: CreateSupplierData): Promise<Supplier> {
  const res = await api.post<ApiSuccess<Supplier>>('/suppliers', data);
  return res.data.data;
}

export async function updateSupplier(id: string, data: UpdateSupplierData): Promise<Supplier> {
  const res = await api.put<ApiSuccess<Supplier>>(`/suppliers/${id}`, data);
  return res.data.data;
}

export async function deactivateSupplier(id: string): Promise<void> {
  await api.delete(`/suppliers/${id}`);
}

export async function getSupplierStatement(id: string): Promise<any[]> {
  const baseRows = await offlineMasterCache.fetchWithCache(`statement:supplier:${id}`, async () => {
    const res = await api.get<ApiSuccess<any[]>>(`/suppliers/${id}/statement`);
    return res.data.data;
  });
  const pendingActions = await offlineVaultService.getLedgerActions();
  return applyOfflineLedgerActionsToStatement(baseRows, pendingActions, 'supplier', id);
}

export async function getSupplierRefundableCredits(id: string): Promise<RefundableCreditSource[]> {
  const res = await api.get<ApiSuccess<RefundableCreditSource[]>>(`/suppliers/${id}/refundable-credits`);
  return res.data.data;
}

export async function getSupplierNotesLedger(id: string): Promise<PartyNoteLedgerEntry[]> {
  let baseNotes: PartyNoteLedgerEntry[];
  if (navigator.onLine) {
    try {
      const res = await api.get<ApiSuccess<PartyNoteLedgerEntry[]>>(`/suppliers/${id}/notes`);
      baseNotes = res.data.data;
      offlineMasterCache.set(`notes:supplier:${id}`, baseNotes).catch(() => {});
    } catch {
      baseNotes = await offlineMasterCache.fetchWithCache(`notes:supplier:${id}`, async () => []);
    }
  } else {
    baseNotes = await offlineMasterCache.fetchWithCache(`notes:supplier:${id}`, async () => []);
  }
  const pendingActions = await offlineVaultService.getLedgerActions();
  return applyOfflineNotesActions(baseNotes, pendingActions, 'supplier', id);
}

export async function addSupplierNote(id: string, note: string, noteDate?: string): Promise<void> {
  if (!navigator.onLine) {
    const tempId = `offline-note-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    await offlineVaultService.queueLedgerAction({
      action_type: 'ADD_PARTY_NOTE',
      target_id: tempId,
      entity_type: 'supplier',
      entity_id: id,
      payload: { note, noteDate },
    });
    return;
  }
  await api.post(`/suppliers/${id}/notes`, { note, noteDate });
}

export async function updateSupplierNote(id: string, noteId: string, note: string, noteDate?: string): Promise<void> {
  if (!navigator.onLine) {
    await offlineVaultService.queueLedgerAction({
      action_type: 'UPDATE_PARTY_NOTE',
      target_id: noteId,
      entity_type: 'supplier',
      entity_id: id,
      payload: { note, noteDate },
    });
    return;
  }
  await api.patch(`/suppliers/${id}/notes/${noteId}`, { note, noteDate });
}

export async function deleteSupplierNote(id: string, noteId: string): Promise<void> {
  if (!navigator.onLine) {
    await offlineVaultService.queueLedgerAction({
      action_type: 'DELETE_PARTY_NOTE',
      target_id: noteId,
      entity_type: 'supplier',
      entity_id: id,
    });
    return;
  }
  await api.delete(`/suppliers/${id}/notes/${noteId}`);
}

export async function updateSupplierInvoiceNote(id: string, invoiceId: string, note: string | null): Promise<void> {
  if (!navigator.onLine) {
    await offlineVaultService.queueLedgerAction({
      action_type: 'UPDATE_INVOICE_NOTE',
      target_id: invoiceId,
      entity_type: 'supplier',
      entity_id: id,
      payload: { note },
    });
    return;
  }
  await api.patch(`/suppliers/${id}/invoice-notes/${invoiceId}`, { note });
}

