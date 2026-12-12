import api from './api';
import { PaginationMeta } from '../types/api.types';
import { offlineMasterCache } from './offline-master-cache.service';
import { offlineVaultService } from './offline-vault.service';
import { isEffectivelyOffline, isOfflineOrNetworkError } from '../utils/networkError';

export interface PaymentHistoryItem {
  id: string;
  type?: string;
  payment_no: string;
  payment_number?: string;
  debit_note_number?: string;
  invoice_number?: string;
  date: string;
  payment_date?: string;
  method: string;
  payment_method?: string;
  amount: number;
  notes?: string | null;
  return_reason?: string;
  polarity?: string;
  display_type?: string;
  created_at?: string;
}

export interface SupplierPaymentSummary {
  id: string;
  purchase_id: string;
  purchase_invoice_id: string | null;
  parent_invoice_id?: string | null;
  purchase_invoice_number: string;
  invoice_number?: string;
  invoice_type?: string;
  supplier_id: string;
  supplier_name: string;
  supplier_code?: string;
  original_total?: number;
  invoice_total_amount: number;
  total_paid_against_invoice: number;
  total_paid?: number;
  invoice_status: string;
  dynamic_status?: string;
  line_items?: any[];
  linked_debit_notes?: any[];
  payment_history: PaymentHistoryItem[];
}

export interface SupplierPayment extends SupplierPaymentSummary {}

export interface CreateSupplierPaymentData {
  supplier_id: string;
  purchase_invoice_id?: string | null;
  payment_date: string;
  amount: number;
  payment_method: 'CASH' | 'BANK_TRANSFER' | 'CHEQUE' | 'PDC' | 'SPLIT';
  bank_account_id?: string | null;
  split_cash_amount?: number;
  split_bank_amount?: number;
  notes?: string;
  cheque_number?: string;
  cheque_bank_name?: string;
  cheque_due_date?: string;
  cheque_status?: 'PENDING' | 'CLEARED' | 'BOUNCED';
}

export const supplierPaymentsService = {
  getPayments: async (params?: any): Promise<{ data: SupplierPaymentSummary[]; meta: PaginationMeta }> => {
    const response = await api.get('/supplier-payments', { params });
    return response.data;
  },
  createPayment: async (data: CreateSupplierPaymentData): Promise<SupplierPayment> => {
    const response = await api.post('/supplier-payments', data);
    return response.data.data;
  },
  clearCheque: async (id: string): Promise<void> => {
    await api.put(`/supplier-payments/${id}/clear-cheque`);
  },
  getPayment: async (id: string): Promise<any> => {
    return offlineMasterCache.fetchWithCache(`payment_detail:supplier:${id}`, async () => {
      const response = await api.get(`/supplier-payments/${id}`);
      return response.data.data;
    });
  },
  updatePayment: async (
    id: string,
    data: {
      payment_date?: string;
      amount?: number;
      payment_method?: string;
      bank_account_id?: string | null;
      purchase_invoice_id?: string | null;
      contra_customer_id?: string | null;
      notes?: string | null;
      cheque_number?: string | null;
      cheque_bank_name?: string | null;
      cheque_due_date?: string | null;
      cheque_status?: string | null;
    },
    meta?: {
      supplier_id: string;
      reference_no?: string | null;
      old_amount?: number;
      old_method?: string | null;
      old_contra_customer_id?: string | null;
      counterparty_name?: string | null;
      counterparty_city?: string | null;
    }
  ): Promise<any> => {
    const queueOffline = async () => {
      await offlineVaultService.queueLedgerAction({
        action_type: 'UPDATE_SUPPLIER_PAYMENT',
        target_id: id,
        entity_type: 'supplier',
        entity_id: meta?.supplier_id || '',
        counterparty_id: data.contra_customer_id ?? meta?.old_contra_customer_id ?? null,
        old_counterparty_id: meta?.old_contra_customer_id ?? null,
        reference_no: meta?.reference_no || null,
        payload: data,
        meta: {
          old_amount: meta?.old_amount,
          new_amount: data.amount,
          old_method: meta?.old_method,
          new_method: data.payment_method,
          counterparty_name: meta?.counterparty_name ?? null,
          counterparty_city: meta?.counterparty_city ?? null,
        },
      });
      return { id, ...data, _offline_queued: true };
    };

    if (isEffectivelyOffline()) {
      return queueOffline();
    }
    try {
      const response = await api.put(`/supplier-payments/${id}`, data);
      await offlineMasterCache.set(`payment_detail:supplier:${id}`, response.data.data);
      return response.data.data;
    } catch (err: any) {
      if (isOfflineOrNetworkError(err)) {
        return queueOffline();
      }
      throw err;
    }
  },
  deletePayment: async (
    id: string,
    meta?: {
      supplier_id: string;
      reference_no?: string | null;
      old_amount?: number;
      old_method?: string | null;
      contra_customer_id?: string | null;
    }
  ): Promise<any> => {
    const queueOffline = async () => {
      await offlineVaultService.queueLedgerAction({
        action_type: 'DELETE_SUPPLIER_PAYMENT',
        target_id: id,
        entity_type: 'supplier',
        entity_id: meta?.supplier_id || '',
        counterparty_id: meta?.contra_customer_id ?? null,
        old_counterparty_id: meta?.contra_customer_id ?? null,
        reference_no: meta?.reference_no || null,
        meta: {
          old_amount: meta?.old_amount,
          old_method: meta?.old_method,
        },
      });
      return { deletedId: id, _offline_queued: true };
    };

    if (isEffectivelyOffline()) {
      return queueOffline();
    }
    try {
      const response = await api.delete(`/supplier-payments/${id}`);
      return response.data.data;
    } catch (err: any) {
      if (isOfflineOrNetworkError(err)) {
        return queueOffline();
      }
      throw err;
    }
  },
};
