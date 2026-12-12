import api from './api';
import { Payment, CreatePaymentData } from '../types/payment.types';
import { ApiSuccess } from '../types/api.types';
import { offlineMasterCache } from './offline-master-cache.service';
import { offlineVaultService } from './offline-vault.service';
import { isEffectivelyOffline, isOfflineOrNetworkError } from '../utils/networkError';

export const paymentsService = {
  getPayments: async (params?: any): Promise<Payment[]> => {
    const response = await api.get<ApiSuccess<Payment[]>>('/payments', { params });
    return response.data.data;
  },

  createPayment: async (data: CreatePaymentData): Promise<Payment> => {
    const response = await api.post<ApiSuccess<Payment>>('/payments', data);
    return response.data.data;
  },

  getPayment: async (id: string): Promise<any> => {
    return offlineMasterCache.fetchWithCache(`payment_detail:customer:${id}`, async () => {
      const response = await api.get<ApiSuccess<any>>(`/payments/${id}`);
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
      invoice_id?: string | null;
      supplier_id?: string | null;
      notes?: string | null;
      cheque_number?: string | null;
      cheque_bank_name?: string | null;
      cheque_due_date?: string | null;
      cheque_status?: string | null;
    },
    meta?: {
      customer_id: string;
      reference_no?: string | null;
      old_amount?: number;
      old_method?: string | null;
      old_contra_supplier_id?: string | null;
      counterparty_name?: string | null;
      counterparty_city?: string | null;
    }
  ): Promise<any> => {
    const queueOffline = async () => {
      await offlineVaultService.queueLedgerAction({
        action_type: 'UPDATE_CUSTOMER_PAYMENT',
        target_id: id,
        entity_type: 'customer',
        entity_id: meta?.customer_id || '',
        counterparty_id: data.supplier_id ?? meta?.old_contra_supplier_id ?? null,
        old_counterparty_id: meta?.old_contra_supplier_id ?? null,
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
      const response = await api.put<ApiSuccess<any>>(`/payments/${id}`, data);
      await offlineMasterCache.set(`payment_detail:customer:${id}`, response.data.data);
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
      customer_id: string;
      reference_no?: string | null;
      old_amount?: number;
      old_method?: string | null;
      contra_supplier_id?: string | null;
    }
  ): Promise<any> => {
    const queueOffline = async () => {
      await offlineVaultService.queueLedgerAction({
        action_type: 'DELETE_CUSTOMER_PAYMENT',
        target_id: id,
        entity_type: 'customer',
        entity_id: meta?.customer_id || '',
        counterparty_id: meta?.contra_supplier_id ?? null,
        old_counterparty_id: meta?.contra_supplier_id ?? null,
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
      const response = await api.delete<ApiSuccess<any>>(`/payments/${id}`);
      return response.data.data;
    } catch (err: any) {
      if (isOfflineOrNetworkError(err)) {
        return queueOffline();
      }
      throw err;
    }
  },

  createRefund: async (data: {
    customer_id: string;
    amount: number;
    source?: string;
    notes?: string;
    refund_date?: string;
    linked_invoice_id?: string | null;
    source_id?: string | null;
    source_type?: string | null;
  }): Promise<any> => {
    const response = await api.post<ApiSuccess<any>>('/refunds/customer', data);
    return response.data.data;
  },

  logCustomerAdvance: async (data: {
    customer_id: string;
    amount: number;
    payment_date?: string;
    date?: string;
    source?: string;
    notes?: string;
  }): Promise<any> => {
    const response = await api.post<ApiSuccess<any>>('/advances/customer', data);
    return response.data.data;
  },

  logSupplierAdvance: async (data: {
    supplier_id: string;
    amount: number;
    payment_date?: string;
    date?: string;
    source?: string;
    notes?: string;
  }): Promise<any> => {
    const response = await api.post<ApiSuccess<any>>('/advances/supplier', data);
    return response.data.data;
  },

  processCustomerRefund: async (data: {
    customer_id: string;
    amount: number;
    payment_date?: string;
    refund_date?: string;
    date?: string;
    source?: string;
    notes?: string;
    linked_invoice_id?: string | null;
    source_id?: string | null;
    source_type?: 'OVERPAID_INVOICE' | 'ADVANCE' | string | null;
  }): Promise<any> => {
    const response = await api.post<ApiSuccess<any>>('/refunds/customer', data);
    return response.data.data;
  },

  processSupplierRefund: async (data: {
    supplier_id: string;
    amount: number;
    payment_date?: string;
    refund_date?: string;
    date?: string;
    source?: string;
    notes?: string;
    purchase_invoice_id?: string | null;
    source_id?: string | null;
    source_type?: 'OVERPAID_INVOICE' | 'ADVANCE' | string | null;
  }): Promise<any> => {
    const response = await api.post<ApiSuccess<any>>('/refunds/supplier', data);
    return response.data.data;
  },
};
