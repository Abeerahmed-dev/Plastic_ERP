import api from './api';
import { Customer, CreateCustomerData, UpdateCustomerData, CustomerFilters } from '../types/customer.types';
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

export async function getCustomers(filters: CustomerFilters = {}): Promise<{
  data: Customer[];
  meta: PaginationMeta;
}> {
  const isMasterDropdownFetch =
    !filters.search &&
    !filters.city &&
    !filters.customer_type &&
    !filters.region &&
    (!filters.page || filters.page === 1) &&
    typeof filters.limit === 'number' &&
    filters.limit >= 1000;

  const fetchFn = async () => {
    const res = await api.get<ApiSuccess<Customer[]>>('/customers', { params: filters });
    return { data: res.data.data, meta: res.data.meta! };
  };

  if (isMasterDropdownFetch) {
    return offlineMasterCache.fetchWithCache('customers', fetchFn);
  }
  return fetchFn();
}

export async function getCustomer(id: string): Promise<Customer> {
  let customer: Customer | undefined;
  try {
    customer = await offlineMasterCache.fetchWithCache(`customer:${id}`, async () => {
      const res = await api.get<ApiSuccess<Customer>>(`/customers/${id}`);
      return res.data.data;
    });
  } catch (err) {
    if (isOfflineOrNetworkError(err)) {
      const listEntry = await offlineMasterCache.get<{ data: Customer[] }>('customers');
      const fallback = listEntry?.data?.data?.find((c) => c.id === id);
      if (fallback) {
        customer = fallback;
      } else {
        throw err;
      }
    } else {
      throw err;
    }
  }

  const pendingActions = await offlineVaultService.getLedgerActions();
  const effectiveNote = resolveEffectiveLedgerNote(customer, pendingActions, 'customer', id);
  return {
    ...customer,
    ledger_note: effectiveNote,
    ledgerNote: effectiveNote,
  };
}

export async function updateCustomerLedgerNote(
  id: string,
  ledgerNote: string | null,
): Promise<Customer & { _offline_queued?: boolean }> {
  const cleaned = ledgerNote && ledgerNote.trim().length > 0 ? ledgerNote.trim() : null;

  const updateLocalCache = async () => {
    const cachedDetail = await offlineMasterCache.get<Customer>(`customer:${id}`);
    if (cachedDetail?.data) {
      await offlineMasterCache.set(`customer:${id}`, {
        ...cachedDetail.data,
        ledger_note: cleaned,
        ledgerNote: cleaned,
      });
    }
    const listCache = await offlineMasterCache.get<{ data: Customer[]; meta: PaginationMeta }>('customers');
    if (listCache?.data?.data && Array.isArray(listCache.data.data)) {
      await offlineMasterCache.set('customers', {
        ...listCache.data,
        data: listCache.data.data.map((c) =>
          c.id === id ? { ...c, ledger_note: cleaned, ledgerNote: cleaned } : c
        ),
      });
    }
    return cachedDetail?.data;
  };

  const queueOffline = async () => {
    const existing = await updateLocalCache();
    await offlineVaultService.queueLedgerAction({
      action_type: 'UPDATE_CUSTOMER_LEDGER_NOTE',
      target_id: id,
      entity_type: 'customer',
      entity_id: id,
      payload: { ledger_note: cleaned, ledgerNote: cleaned },
    });
    return {
      ...(existing || ({ id } as Customer)),
      ledger_note: cleaned,
      ledgerNote: cleaned,
      _offline_queued: true,
    };
  };

  if (isEffectivelyOffline()) {
    return queueOffline();
  }

  try {
    const res = await api.patch<ApiSuccess<Customer>>(`/customers/${id}/ledger-note`, {
      ledger_note: cleaned,
      ledgerNote: cleaned,
    });
    await offlineMasterCache.set(`customer:${id}`, res.data.data);
    await updateLocalCache();
    return res.data.data;
  } catch (err: any) {
    if (isOfflineOrNetworkError(err)) {
      return queueOffline();
    }
    throw err;
  }
}

export async function createCustomer(data: CreateCustomerData): Promise<Customer> {
  const res = await api.post<ApiSuccess<Customer>>('/customers', data);
  return res.data.data;
}

export async function updateCustomer(id: string, data: UpdateCustomerData): Promise<Customer> {
  const res = await api.put<ApiSuccess<Customer>>(`/customers/${id}`, data);
  return res.data.data;
}

export async function deactivateCustomer(id: string): Promise<void> {
  await api.delete(`/customers/${id}`);
}

export async function getCustomerStatement(id: string): Promise<any[]> {
  const baseRows = await offlineMasterCache.fetchWithCache(`statement:customer:${id}`, async () => {
    const res = await api.get<ApiSuccess<any[]>>(`/customers/${id}/statement`);
    return res.data.data;
  });
  const pendingActions = await offlineVaultService.getLedgerActions();
  return applyOfflineLedgerActionsToStatement(baseRows, pendingActions, 'customer', id);
}

export async function getCustomerRefundableCredits(id: string): Promise<RefundableCreditSource[]> {
  const res = await api.get<ApiSuccess<RefundableCreditSource[]>>(`/customers/${id}/refundable-credits`);
  return res.data.data;
}

export async function getCustomerNotesLedger(id: string): Promise<PartyNoteLedgerEntry[]> {
  let baseNotes: PartyNoteLedgerEntry[];
  if (navigator.onLine) {
    try {
      const res = await api.get<ApiSuccess<PartyNoteLedgerEntry[]>>(`/customers/${id}/notes`);
      baseNotes = res.data.data;
      offlineMasterCache.set(`notes:customer:${id}`, baseNotes).catch(() => {});
    } catch {
      baseNotes = await offlineMasterCache.fetchWithCache(`notes:customer:${id}`, async () => []);
    }
  } else {
    baseNotes = await offlineMasterCache.fetchWithCache(`notes:customer:${id}`, async () => []);
  }
  const pendingActions = await offlineVaultService.getLedgerActions();
  return applyOfflineNotesActions(baseNotes, pendingActions, 'customer', id);
}

export async function addCustomerNote(id: string, note: string, noteDate?: string): Promise<void> {
  if (!navigator.onLine) {
    const tempId = `offline-note-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    await offlineVaultService.queueLedgerAction({
      action_type: 'ADD_PARTY_NOTE',
      target_id: tempId,
      entity_type: 'customer',
      entity_id: id,
      payload: { note, noteDate },
    });
    return;
  }
  await api.post(`/customers/${id}/notes`, { note, noteDate });
}

export async function updateCustomerNote(id: string, noteId: string, note: string, noteDate?: string): Promise<void> {
  if (!navigator.onLine) {
    await offlineVaultService.queueLedgerAction({
      action_type: 'UPDATE_PARTY_NOTE',
      target_id: noteId,
      entity_type: 'customer',
      entity_id: id,
      payload: { note, noteDate },
    });
    return;
  }
  await api.patch(`/customers/${id}/notes/${noteId}`, { note, noteDate });
}

export async function deleteCustomerNote(id: string, noteId: string): Promise<void> {
  if (!navigator.onLine) {
    await offlineVaultService.queueLedgerAction({
      action_type: 'DELETE_PARTY_NOTE',
      target_id: noteId,
      entity_type: 'customer',
      entity_id: id,
    });
    return;
  }
  await api.delete(`/customers/${id}/notes/${noteId}`);
}

export async function updateCustomerInvoiceNote(id: string, invoiceId: string, note: string | null): Promise<void> {
  if (!navigator.onLine) {
    await offlineVaultService.queueLedgerAction({
      action_type: 'UPDATE_INVOICE_NOTE',
      target_id: invoiceId,
      entity_type: 'customer',
      entity_id: id,
      payload: { note },
    });
    return;
  }
  await api.patch(`/customers/${id}/invoice-notes/${invoiceId}`, { note });
}

