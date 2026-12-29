import api from './api';
import { Invoice, CreateInvoiceData } from '../types/invoice.types';
import { ApiSuccess } from '../types/api.types';
import { offlineVaultService } from './offline-vault.service';
import { isEffectivelyOffline, isOfflineOrNetworkError } from '../utils/networkError';

export interface UpdateSalesInvoicePayload {
  customer_id?: string | null;
  walk_in_customer_name?: string | null;
  date: string;
  due_date?: string | null;
  discount?: number;
  delivery_charge?: number;
  slip_charges?: number;
  notes?: string | null;
  transport?: string | null;
  payment_account_id?: string | null;
  payment_method?: string | null;
  supplier_id?: string | null;
  payment_splits?: Array<{ payment_account_id: string; amount: number }> | null;
  items: Array<{
    product_id: string;
    size?: string | null;
    quantity: number;
    selected_unit?: string;
    unit_price: number;
    total?: number;
    total_price?: number;
  }>;
}

export const invoicesService = {
  getInvoices: async (params?: any): Promise<Invoice[]> => {
    const isParamObject = params && !params.queryKey && typeof params === 'object';
    const queryParams = isParamObject ? params : undefined;
    const response = await api.get<ApiSuccess<Invoice[]>>('/invoices', { params: queryParams });
    return response.data.data;
  },

  getInvoice: async (id: string): Promise<Invoice> => {
    const response = await api.get<ApiSuccess<Invoice>>(`/invoices/${id}`);
    return response.data.data;
  },

  createInvoice: async (
    data: CreateInvoiceData & { offline_id?: string; offline_timestamp?: number }
  ): Promise<Invoice> => {
    const response = await api.post<ApiSuccess<Invoice>>('/invoices', data, {
      timeout: 6000,
    });
    return response.data.data;
  },

  updateInvoice: async (
    id: string,
    data: UpdateSalesInvoicePayload,
    stockDeltas?: Array<{ product_id: string; delta_kg: number }>
  ): Promise<Invoice & { _offline_queued?: boolean }> => {
    const queueOffline = async () => {
      await offlineVaultService.queueLedgerAction({
        action_type: 'UPDATE_SALES_INVOICE',
        target_id: id,
        entity_type: 'customer',
        entity_id: String(data.customer_id || 'walk-in'),
        payload: data,
        meta: stockDeltas && stockDeltas.length > 0 ? { stock_deltas: stockDeltas } : undefined,
      });
      return { id, ...data, _offline_queued: true } as any;
    };

    if (isEffectivelyOffline()) {
      return queueOffline();
    }

    try {
      const response = await api.put<ApiSuccess<Invoice>>(`/invoices/${id}`, data);
      return response.data.data;
    } catch (err: any) {
      if (isOfflineOrNetworkError(err)) {
        return queueOffline();
      }
      throw err;
    }
  },

  getInvoiceReturnSummary: async (id: string): Promise<{ parentInvoice: any; items: any[] }> => {
    const response = await api.get<ApiSuccess<{ parentInvoice: any; items: any[] }>>(`/invoices/${id}/returns/summary`);
    return response.data.data;
  },

  createSalesReturn: async (
    parentInvoiceId: string,
    data: {
      return_reason: string;
      refund_mode?: 'LEDGER_ADJUSTMENT' | 'CASH' | 'BANK';
      bank_account_id?: string | number | null;
      items: { product_id: string; return_quantity: number }[];
    }
  ): Promise<Invoice> => {
    const response = await api.post<ApiSuccess<Invoice>>(`/sales/${parentInvoiceId}/returns`, data);
    return response.data.data;
  },

  voidInvoice: async (id: string, voidReason?: string | null): Promise<any> => {
    const response = await api.post<ApiSuccess<any>>(`/invoices/${id}/void`, { voidReason: voidReason || '' });
    return response.data;
  }
};

