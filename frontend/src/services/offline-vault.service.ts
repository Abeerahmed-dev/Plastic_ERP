import api from './api';
import { invalidateAllDomains } from '../utils/querySync';
import { queryClient } from '../utils/queryClient';
import { erpSyncBus } from '../utils/erpSyncBus';
import { generateUuidV4, getLocalDateString } from '../utils/networkError';
import type { OfflineLedgerActionRecord } from '../utils/ledgerReconciliation';
import { offlineMasterCache } from './offline-master-cache.service';

export const OFFLINE_VAULT_CHANGED_EVENT = 'erp-offline-vault-changed';

export type OfflineRecordType = 'POS' | 'SALE_INVOICE';

export interface OfflineInvoiceRecord {
  id: string; // standard uuid_generate_v4()
  timestamp: number; // strict Unix timestamp (epoch ms)
  record_type?: OfflineRecordType;
  local_bill_number?: string;
  payload: any;
  printable_preview?: any;
  customer_id?: string;
  customer_name?: string;
  walk_in_customer_name?: string | null;
  items: any[];
  payment_method?: string;
  amount_paid?: number;
  discount?: number;
  delivery_charges?: number;
  slip_charges?: number;
  subtotal?: number;
  total_amount?: number;
  bank_account_id?: string;
  supplier_id?: string | null;
  supplier_name?: string | null;
  supplier_city?: string | null;
  counterparty_name?: string | null;
  counterparty_city?: string | null;
  split_cash_amount?: number;
  split_bank_amount?: number;
  created_by_name?: string;
  sync_error?: string;
  status: 'PENDING' | 'SYNCED' | 'FAILED';
}

const DB_NAME = 'sabir_erp_offline_vault';
const DB_VERSION = 2;
const STORE_NAME = 'offline_invoices';
const LEDGER_ACTIONS_STORE = 'offline_ledger_actions';

class OfflineVaultService {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private syncInFlight: Promise<any> | null = null;

  private notifyChanged(): void {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(OFFLINE_VAULT_CHANGED_EVENT));
    }
  }

  /**
   * Initializes and opens IndexedDB database with offline_invoices object store
   */
  public async getDB(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;

    this.dbPromise = new Promise((resolve, reject) => {
      if (typeof window === 'undefined' || !window.indexedDB) {
        return reject(new Error('IndexedDB is not supported in this environment'));
      }

      const request = window.indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event: IDBVersionChangeEvent) => {
        const db = (event.target as IDBOpenDBRequest).result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(LEDGER_ACTIONS_STORE)) {
          db.createObjectStore(LEDGER_ACTIONS_STORE, { keyPath: 'id' });
        }
      };

      request.onsuccess = () => {
        resolve(request.result);
      };

      request.onerror = () => {
        this.dbPromise = null;
        reject(request.error);
      };
    });

    return this.dbPromise;
  }

  private async putRecord(record: OfflineInvoiceRecord): Promise<OfflineInvoiceRecord> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const putRequest = store.put(record);

      putRequest.onsuccess = () => {
        this.notifyChanged();
        resolve(record);
      };
      putRequest.onerror = () => reject(putRequest.error);
    });
  }

  /**
   * Store an offline POS invoice payload with a standard uuid v4 primary key and Unix timestamp
   */
  public async saveOfflineInvoice(orderData: any, customId?: string): Promise<OfflineInvoiceRecord> {
    const uuid = customId || generateUuidV4();

    const record: OfflineInvoiceRecord = {
      id: uuid,
      timestamp: Number(orderData.offline_timestamp || Date.now()),
      record_type: orderData.record_type || 'POS',
      local_bill_number: orderData.local_bill_number || orderData.invoice_number,
      payload: orderData,
      printable_preview: orderData.printable_preview,
      customer_id: orderData.customer_id,
      customer_name: orderData.customer_name,
      walk_in_customer_name: orderData.walk_in_customer_name ?? null,
      items: orderData.items || [],
      payment_method: orderData.payment_method || 'CASH',
      amount_paid: orderData.amount_paid,
      discount: orderData.discount,
      delivery_charges: orderData.delivery_charges ?? orderData.delivery_charge ?? 0,
      slip_charges: orderData.slip_charges ?? orderData.payload?.slip_charges ?? 0,
      subtotal: orderData.subtotal,
      total_amount: orderData.total_amount,
      bank_account_id: orderData.bank_account_id,
      supplier_id: orderData.supplier_id ?? orderData.payload?.supplier_id ?? null,
      supplier_name: orderData.supplier_name ?? orderData.printable_preview?.supplier_name ?? null,
      supplier_city: orderData.supplier_city ?? orderData.printable_preview?.supplier_city ?? null,
      counterparty_name: orderData.counterparty_name ?? orderData.supplier_name ?? orderData.printable_preview?.counterparty_name ?? null,
      counterparty_city: orderData.counterparty_city ?? orderData.supplier_city ?? orderData.printable_preview?.counterparty_city ?? null,
      split_cash_amount: orderData.split_cash_amount,
      split_bank_amount: orderData.split_bank_amount,
      created_by_name: orderData.created_by_name,
      status: 'PENDING',
    };

    return this.putRecord(record);
  }

  /**
   * Store an offline full Sale Invoice (Wholesale/Credit/Cash/Split) with printable snapshot
   */
  public async saveOfflineSaleInvoice(
    invoicePayload: any,
    printablePreview: any,
    customId?: string
  ): Promise<OfflineInvoiceRecord> {
    const uuid = customId || invoicePayload.offline_id || generateUuidV4();
    const record: OfflineInvoiceRecord = {
      id: uuid,
      timestamp: Number(invoicePayload.offline_timestamp || Date.now()),
      record_type: 'SALE_INVOICE',
      local_bill_number: printablePreview?.invoice_number || invoicePayload.local_bill_number,
      payload: invoicePayload,
      printable_preview: printablePreview,
      customer_id: invoicePayload.customer_id,
      customer_name: printablePreview?.customer_name || invoicePayload.walk_in_customer_name || 'Customer',
      walk_in_customer_name: invoicePayload.walk_in_customer_name ?? null,
      items: invoicePayload.items || [],
      payment_method: invoicePayload.payment_method || (invoicePayload.customer_id ? 'CREDIT' : 'CASH'),
      amount_paid: printablePreview?.paid_amount,
      discount: invoicePayload.discount ?? 0,
      delivery_charges: invoicePayload.delivery_charge ?? 0,
      slip_charges: invoicePayload.slip_charges ?? 0,
      subtotal: printablePreview?.subtotal,
      total_amount: printablePreview?.total_amount,
      supplier_id: invoicePayload.supplier_id ?? null,
      supplier_name: printablePreview?.supplier_name ?? invoicePayload.supplier_name ?? null,
      supplier_city: printablePreview?.supplier_city ?? invoicePayload.supplier_city ?? null,
      counterparty_name: printablePreview?.counterparty_name ?? printablePreview?.supplier_name ?? invoicePayload.supplier_name ?? null,
      counterparty_city: printablePreview?.counterparty_city ?? printablePreview?.supplier_city ?? invoicePayload.supplier_city ?? null,
      created_by_name: printablePreview?.created_by_name,
      status: 'PENDING',
    };

    return this.putRecord(record);
  }

  public async updateOfflineInvoice(id: string, updatedFields: Partial<OfflineInvoiceRecord>): Promise<void> {
    const existing = (await this.getOfflineInvoices()).find((r) => r.id === id);
    if (!existing) return;
    await this.putRecord({
      ...existing,
      ...updatedFields,
      payload: {
        ...(existing.payload || {}),
        ...(updatedFields.payload || {}),
      },
      status: 'PENDING',
    });
  }

  /**
   * Retrieve all queued offline invoices sorted newest-first or chronologically
   */
  public async getOfflineInvoices(): Promise<OfflineInvoiceRecord[]> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const request = store.getAll();

      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    });
  }

  /**
   * Queue an offline Purchase Bill or Payment Edit/Delete mutation into IndexedDB
   */
  public async queueLedgerAction(
    action: Omit<OfflineLedgerActionRecord, 'id' | 'timestamp' | 'status'>
  ): Promise<OfflineLedgerActionRecord> {
    const db = await this.getDB();
    const record: OfflineLedgerActionRecord = {
      ...action,
      id: generateUuidV4(),
      timestamp: Date.now(),
      status: 'PENDING',
    };

    if (action.meta?.stock_deltas && action.meta.stock_deltas.length > 0) {
      await offlineMasterCache.adjustCachedProductStockSigned(action.meta.stock_deltas);
    }

    const isLedgerNoteAction =
      action.action_type === 'UPDATE_CUSTOMER_LEDGER_NOTE' ||
      action.action_type === 'UPDATE_SUPPLIER_LEDGER_NOTE';

    return new Promise((resolve, reject) => {
      const tx = db.transaction(LEDGER_ACTIONS_STORE, 'readwrite');
      const store = tx.objectStore(LEDGER_ACTIONS_STORE);
      if (isLedgerNoteAction) {
        const allReq = store.getAll();
        allReq.onsuccess = () => {
          const existing: OfflineLedgerActionRecord[] = allReq.result || [];
          for (const prev of existing) {
            if (prev.action_type === action.action_type && prev.target_id === action.target_id) {
              store.delete(prev.id);
            }
          }
          store.put(record);
        };
      } else {
        store.put(record);
      }
      tx.oncomplete = () => {
        this.notifyChanged();
        resolve(record);
      };
      tx.onerror = () => reject(tx.error);
    });
  }

  public async getLedgerActions(): Promise<OfflineLedgerActionRecord[]> {
    try {
      const db = await this.getDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(LEDGER_ACTIONS_STORE, 'readonly');
        const store = tx.objectStore(LEDGER_ACTIONS_STORE);
        const req = store.getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return [];
    }
  }

  public async removeLedgerActions(ids: string[]): Promise<void> {
    if (!ids || ids.length === 0) return;
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(LEDGER_ACTIONS_STORE, 'readwrite');
      const store = tx.objectStore(LEDGER_ACTIONS_STORE);
      for (const id of ids) {
        store.delete(id);
      }
      tx.oncomplete = () => {
        this.notifyChanged();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    });
  }

  /**
   * Replays queued Purchase Bill & Payment Edit/Delete actions chronologically when online
   */
  public async syncOfflineLedgerActions(): Promise<{ synced: number; failed: number }> {
    const actions = await this.getLedgerActions();
    if (actions.length === 0) return { synced: 0, failed: 0 };

    const ordered = [...actions].sort((a, b) => Number(a.timestamp || 0) - Number(b.timestamp || 0));
    const succeededIds: string[] = [];
    let failed = 0;

    for (const act of ordered) {
      try {
        if (act.action_type === 'UPDATE_PURCHASE_INVOICE') {
          await api.put(`/purchases/${act.target_id}`, act.payload);
        } else if (act.action_type === 'DELETE_PURCHASE_INVOICE') {
          await api.delete(`/purchases/${act.target_id}`, { data: { voidReason: act.payload?.voidReason || '' } });
        } else if (act.action_type === 'UPDATE_SUPPLIER_PAYMENT') {
          await api.put(`/supplier-payments/${act.target_id}`, act.payload);
        } else if (act.action_type === 'DELETE_SUPPLIER_PAYMENT') {
          await api.delete(`/supplier-payments/${act.target_id}`);
        } else if (act.action_type === 'UPDATE_CUSTOMER_PAYMENT') {
          await api.put(`/payments/${act.target_id}`, act.payload);
        } else if (act.action_type === 'DELETE_CUSTOMER_PAYMENT') {
          await api.delete(`/payments/${act.target_id}`);
        } else if (act.action_type === 'UPDATE_CUSTOMER_LEDGER_NOTE') {
          await api.patch(`/customers/${act.target_id}/ledger-note`, act.payload);
        } else if (act.action_type === 'UPDATE_SUPPLIER_LEDGER_NOTE') {
          await api.patch(`/suppliers/${act.target_id}/ledger-note`, act.payload);
        } else if (act.action_type === 'ADD_PARTY_NOTE') {
          const base = act.entity_type === 'customer' ? '/customers' : '/suppliers';
          await api.post(`${base}/${act.entity_id}/notes`, act.payload);
        } else if (act.action_type === 'UPDATE_PARTY_NOTE') {
          const base = act.entity_type === 'customer' ? '/customers' : '/suppliers';
          await api.patch(`${base}/${act.entity_id}/notes/${act.target_id}`, act.payload);
        } else if (act.action_type === 'DELETE_PARTY_NOTE') {
          const base = act.entity_type === 'customer' ? '/customers' : '/suppliers';
          await api.delete(`${base}/${act.entity_id}/notes/${act.target_id}`);
        } else if (act.action_type === 'UPDATE_INVOICE_NOTE') {
          const base = act.entity_type === 'customer' ? '/customers' : '/suppliers';
          await api.patch(`${base}/${act.entity_id}/invoice-notes/${act.target_id}`, act.payload);
        } else if (act.action_type === 'SOFT_DELETE_CUSTOMER') {
          await api.delete(`/customers/${act.target_id}`);
        } else if (act.action_type === 'RESTORE_CUSTOMER') {
          await api.post(`/customers/${act.target_id}/restore`);
        } else if (act.action_type === 'SOFT_DELETE_SUPPLIER') {
          await api.delete(`/suppliers/${act.target_id}`);
        } else if (act.action_type === 'RESTORE_SUPPLIER') {
          await api.post(`/suppliers/${act.target_id}/restore`);
        } else if (act.action_type === 'UPDATE_SALES_INVOICE') {
          await api.put(`/invoices/${act.target_id}`, act.payload);
        }
        succeededIds.push(act.id);
      } catch (err: any) {
        failed += 1;
        const db = await this.getDB();
        await new Promise<void>((resolve) => {
          const tx = db.transaction(LEDGER_ACTIONS_STORE, 'readwrite');
          tx.objectStore(LEDGER_ACTIONS_STORE).put({
            ...act,
            status: 'FAILED',
            sync_error: err?.response?.data?.error || err?.message || 'Sync failed',
          });
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        });
      }
    }

    if (succeededIds.length > 0) {
      await this.removeLedgerActions(succeededIds);
      await invalidateAllDomains();
      erpSyncBus.emit('offline-sync');
    }

    return { synced: succeededIds.length, failed };
  }

  /**
   * Count pending offline invoices + pending ledger actions
   */
  public async getPendingCount(): Promise<number> {
    try {
      const [records, ledgerActions] = await Promise.all([
        this.getOfflineInvoices(),
        this.getLedgerActions(),
      ]);
      return records.filter((r) => r.status !== 'SYNCED').length + ledgerActions.length;
    } catch {
      return 0;
    }
  }

  /**
   * Remove specific record IDs after successful sync
   */
  public async removeOfflineInvoices(ids: string[]): Promise<void> {
    if (!ids || ids.length === 0) return;
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const id of ids) {
        store.delete(id);
      }
      tx.oncomplete = () => {
        this.notifyChanged();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    });
  }

  /**
   * Purge all records from offline vault
   */
  public async clearOfflineInvoices(): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const clearRequest = store.clear();

      clearRequest.onsuccess = () => {
        this.notifyChanged();
        resolve();
      };
      clearRequest.onerror = () => reject(clearRequest.error);
    });
  }

  /**
   * Flush pending POS + Sale Invoices to backend sync-offline endpoint (single-flight locked)
   */
  public async syncOfflineInvoices(): Promise<any> {
    if (this.syncInFlight) {
      return this.syncInFlight;
    }

    this.syncInFlight = (async () => {
      const records = await this.getOfflineInvoices();
      if (records.length === 0) return { synced: 0, failed: 0, data: [] };

      const ordered = [...records].sort((a, b) => Number(a.timestamp || 0) - Number(b.timestamp || 0));

      const payload = ordered.map((rec) => {
        if (rec.record_type === 'SALE_INVOICE') {
          return {
            ...rec.payload,
            date: rec.payload?.date || getLocalDateString(rec.timestamp),
            record_type: 'SALE_INVOICE',
            offline_id: rec.id,
            timestamp: rec.timestamp,
          };
        }

        return {
          record_type: 'POS',
          offline_id: rec.id,
          timestamp: rec.timestamp,
          date: rec.payload?.date || new Date(rec.timestamp).toISOString(),
          customer_id: rec.customer_id || rec.payload?.customer_id,
          items: (rec.items || rec.payload?.items || []).map((i: any) => ({
            product_id: i.product_id,
            quantity: Number(i.quantity) || 0,
            unit_price: Number(i.price !== undefined ? i.price : i.unit_price) || 0,
            price: Number(i.price !== undefined ? i.price : i.unit_price) || 0,
            selected_unit: i.selected_unit || 'KG',
          })),
          discount: rec.discount ?? rec.payload?.discount ?? 0,
          delivery_charges: rec.delivery_charges ?? rec.payload?.delivery_charges ?? rec.payload?.delivery_charge ?? 0,
          delivery_charge: rec.delivery_charges ?? rec.payload?.delivery_charges ?? rec.payload?.delivery_charge ?? 0,
          slip_charges: rec.slip_charges ?? rec.payload?.slip_charges ?? 0,
          amount_paid: rec.amount_paid ?? rec.payload?.amount_paid,
          payment_method: rec.payment_method || rec.payload?.payment_method || 'CASH',
          bank_account_id: rec.bank_account_id ?? rec.payload?.bank_account_id,
          supplier_id: rec.supplier_id ?? rec.payload?.supplier_id,
          split_cash_amount: rec.split_cash_amount ?? rec.payload?.split_cash_amount,
          split_bank_amount: rec.split_bank_amount ?? rec.payload?.split_bank_amount,
        };
      });

      const response = await api.post('/sync-offline', payload, { timeout: 25000 });

      if (response.data && response.data.success) {
        const resultRows: any[] = Array.isArray(response.data.data) ? response.data.data : [];
        const hasPerItemFailures = resultRows.some((r) => r?.failed && r?.offline_id);

        // Refetch invoices query BEFORE removing local offline entries so rows transition seamlessly
        await queryClient.refetchQueries({ queryKey: ['invoices'] }).catch(() => undefined);

        if (!hasPerItemFailures) {
          await this.removeOfflineInvoices(ordered.map((r) => r.id));
        } else {
          const failedById = new Map<string, string>();
          for (const row of resultRows) {
            if (row?.failed && row?.offline_id) {
              failedById.set(String(row.offline_id), String(row.error || 'Sync failed'));
            }
          }

          const succeededIds: string[] = [];
          for (const rec of ordered) {
            const errMsg = failedById.get(rec.id);
            if (errMsg) {
              await this.putRecord({ ...rec, status: 'FAILED', sync_error: errMsg });
            } else {
              succeededIds.push(rec.id);
            }
          }
          if (succeededIds.length > 0) {
            await this.removeOfflineInvoices(succeededIds);
          }
        }

        await invalidateAllDomains();
        erpSyncBus.emit('offline-sync');
        return {
          ...response.data,
          synced: ordered.length - resultRows.filter((r) => r?.failed).length,
          failed: resultRows.filter((r) => r?.failed).length,
        };
      }

      return response.data;
    })();

    try {
      return await this.syncInFlight;
    } finally {
      this.syncInFlight = null;
    }
  }
}

export const offlineVaultService = new OfflineVaultService();
