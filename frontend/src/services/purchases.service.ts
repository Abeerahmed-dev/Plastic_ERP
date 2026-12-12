import api from './api';
import { PaginationMeta, ApiSuccess } from '../types/api.types';
import { offlineMasterCache } from './offline-master-cache.service';
import { offlineVaultService } from './offline-vault.service';
import { isEffectivelyOffline, isOfflineOrNetworkError } from '../utils/networkError';
import { computePurchaseBillTotal } from '../utils/ledgerReconciliation';

export interface PurchaseInvoiceItem {
  id?: string;
  purchase_invoice_id?: string;
  product_id: string;
  product_name?: string;
  size?: string;
  quantity: number | string;
  unit_price: number | string;
  total_price?: number | string;
  delivery_charge_per_kg?: number | string;
  landed_cost_per_kg?: number | string;
}

export interface PurchaseInvoice {
  id: string;
  supplier_id: string;
  supplier_name?: string;
  invoice_number: string;
  date: string;
  due_date: string | null;
  subtotal: number | string;
  discount: number | string;
  delivery_charges?: number | string;
  cartage_badana?: number | string;
  total_amount: number | string;
  paid_amount: number | string;
  status: 'UNPAID' | 'PARTIAL' | 'PAID';
  notes: string | null;
  created_at: string;
  expense_id?: string | null;
  items?: PurchaseInvoiceItem[];
  payments?: any[];
  linked_returns_total?: number | string;
  net_invoice_total?: number | string;
  balance_due?: number | string;
}

export interface StockUpdatePurchaseItem {
  id: string;
  purchase_invoice_id: string;
  product_id: string;
  product_name: string;
  product_code: string;
  size: string;
  quantity: number;
  quantity_kg: number;
  unit_price: number;
  base_unit_price: number;
  delivery_charge_per_kg: number;
  landed_cost_per_kg: number;
  current_sale_price: number;
  current_cost_price: number;
  current_wac: number;
  total_stock_kg: number;
}

export interface StockUpdatePurchase {
  id: string;
  invoice_number: string;
  date: string;
  created_at: string;
  subtotal: number;
  discount: number;
  total_amount: number;
  delivery_charges: number;
  cartage_badana?: number;
  expense_id?: string | null;
  supplier_id: string;
  supplier_name: string;
  total_kg: number;
  items: StockUpdatePurchaseItem[];
}

export interface PurchaseInvoiceQuery {
  page?: number;
  limit?: number;
  search?: string;
  city?: string;
  status?: string;
  supplier_id?: string;
  startDate?: string;
  endDate?: string;
}

export const purchasesService = {
  getInvoices: async (params?: any): Promise<{ data: PurchaseInvoice[]; meta: PaginationMeta }> => {
    const response = await api.get<{ data: PurchaseInvoice[]; meta: PaginationMeta }>('/purchases', { params });
    return response.data;
  },

  getInvoice: async (id: string): Promise<PurchaseInvoice> => {
    return offlineMasterCache.fetchWithCache(`purchase_detail:${id}`, async () => {
      const response = await api.get<ApiSuccess<PurchaseInvoice>>(`/purchases/${id}`);
      return response.data.data;
    });
  },

  createInvoice: async (data: Omit<PurchaseInvoice, 'id' | 'invoice_number' | 'status' | 'paid_amount' | 'created_at'>): Promise<PurchaseInvoice> => {
    const response = await api.post<ApiSuccess<PurchaseInvoice>>('/purchases', data);
    return response.data.data;
  },

  updateInvoice: async (
    id: string,
    data: Omit<PurchaseInvoice, 'id' | 'invoice_number' | 'status' | 'paid_amount' | 'created_at'>,
    meta?: { oldInvoice?: PurchaseInvoice | null; reference_no?: string | null }
  ): Promise<PurchaseInvoice> => {
    const computeStockDeltas = () => {
      const oldItems = Array.isArray(meta?.oldInvoice?.items) ? meta!.oldInvoice!.items! : [];
      const newItems = Array.isArray((data as any)?.items) ? (data as any).items : [];
      const deltas: Array<{ product_id: string; delta_kg: number }> = [];
      for (const oldIt of oldItems) {
        if (oldIt?.product_id) {
          deltas.push({ product_id: oldIt.product_id, delta_kg: -Number(oldIt.quantity || 0) });
        }
      }
      for (const newIt of newItems) {
        if (newIt?.product_id) {
          deltas.push({ product_id: newIt.product_id, delta_kg: Number(newIt.quantity ?? newIt.quantity_kg ?? 0) });
        }
      }
      return deltas;
    };

    const queueOffline = async () => {
      const newTotal = computePurchaseBillTotal(data);
      const stockDeltas = computeStockDeltas();
      const updatedSnapshot: any = {
        ...(meta?.oldInvoice || {}),
        ...data,
        id,
        total_amount: newTotal,
        _offline_queued: true,
      };
      await offlineMasterCache.set(`purchase_detail:${id}`, updatedSnapshot);
      await offlineVaultService.queueLedgerAction({
        action_type: 'UPDATE_PURCHASE_INVOICE',
        target_id: id,
        entity_type: 'supplier',
        entity_id: data.supplier_id,
        reference_no: meta?.reference_no || meta?.oldInvoice?.invoice_number || null,
        payload: data,
        meta: {
          old_total: Number(meta?.oldInvoice?.total_amount || 0),
          new_total: newTotal,
          stock_deltas: stockDeltas,
        },
      });
      return updatedSnapshot;
    };

    if (isEffectivelyOffline()) {
      return queueOffline();
    }
    try {
      const response = await api.put<ApiSuccess<PurchaseInvoice>>(`/purchases/${id}`, data);
      await offlineMasterCache.set(`purchase_detail:${id}`, response.data.data);
      return response.data.data;
    } catch (err: any) {
      if (isOfflineOrNetworkError(err)) {
        return queueOffline();
      }
      throw err;
    }
  },

  updateInvoiceStatus: async (id: string, data: { status?: string; paid_amount?: number }): Promise<PurchaseInvoice> => {
    const response = await api.patch<ApiSuccess<PurchaseInvoice>>(`/purchases/${id}/status`, data);
    return response.data.data;
  },

  createPurchaseReturn: async (data: {
    parent_invoice_id: string;
    items?: { product_id: string; return_quantity: number }[];
    line_items?: { product_id: string; return_quantity: number }[];
    return_reason?: string;
  }): Promise<any> => {
    const response = await api.post('/purchase-returns', data);
    return response.data.data;
  },

  getInvoiceReturnSummary: async (parentInvoiceId: string): Promise<any> => {
    const response = await api.get(`/purchases/${parentInvoiceId}/returns/summary`);
    return response.data.data;
  },

  getRecentForStockUpdate: async (limit: number = 20): Promise<StockUpdatePurchase[]> => {
    const response = await api.get<{ success: boolean; data: StockUpdatePurchase[] }>('/purchases/recent-for-stock-update', {
      params: { limit },
    });
    return response.data.data;
  },

  updateStockDcAndPrices: async (
    purchaseId: string,
    payload: {
      delivery_charges?: number;
      items: Array<{
        product_id: string;
        selling_price: number;
      }>;
    }
  ): Promise<{ success: boolean; message: string }> => {
    const response = await api.post(`/purchases/${purchaseId}/update-stock-dc-and-prices`, payload);
    return response.data;
  },

  voidInvoice: async (id: string, voidReason?: string | null): Promise<any> => {
    const response = await api.post(`/purchases/${id}/void`, { voidReason: voidReason || '' });
    return response.data;
  },

  deleteInvoice: async (
    id: string,
    options?: { supplier_id?: string; reference_no?: string | null; voidReason?: string | null; oldInvoice?: PurchaseInvoice | null }
  ): Promise<any> => {
    const queueOffline = async () => {
      const cached = options?.oldInvoice || (await offlineMasterCache.get<PurchaseInvoice>(`purchase_detail:${id}`))?.data;
      const supplierId = options?.supplier_id || cached?.supplier_id || '';
      const stockDeltas = Array.isArray(cached?.items)
        ? cached!.items!.map((it: any) => ({ product_id: it.product_id, delta_kg: -Number(it.quantity || 0) }))
        : [];
      await offlineVaultService.queueLedgerAction({
        action_type: 'DELETE_PURCHASE_INVOICE',
        target_id: id,
        entity_type: 'supplier',
        entity_id: supplierId,
        reference_no: options?.reference_no || cached?.invoice_number || null,
        payload: { voidReason: options?.voidReason || '' },
        meta: {
          old_total: Number(cached?.total_amount || 0),
          stock_deltas: stockDeltas,
        },
      });
      return { success: true, _offline_queued: true };
    };

    if (isEffectivelyOffline()) {
      return queueOffline();
    }
    try {
      const response = await api.delete(`/purchases/${id}`, {
        data: { voidReason: options?.voidReason || '' },
      });
      return response.data;
    } catch (err: any) {
      if (isOfflineOrNetworkError(err)) {
        return queueOffline();
      }
      throw err;
    }
  },
};
