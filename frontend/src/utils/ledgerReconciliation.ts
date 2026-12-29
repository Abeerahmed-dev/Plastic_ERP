/**
 * Pure ledger balance recalculation & offline reconciliation helpers.
 */

export type LedgerActionType =
  | 'UPDATE_PURCHASE_INVOICE'
  | 'DELETE_PURCHASE_INVOICE'
  | 'UPDATE_SUPPLIER_PAYMENT'
  | 'DELETE_SUPPLIER_PAYMENT'
  | 'UPDATE_CUSTOMER_PAYMENT'
  | 'DELETE_CUSTOMER_PAYMENT'
  | 'UPDATE_CUSTOMER_LEDGER_NOTE'
  | 'UPDATE_SUPPLIER_LEDGER_NOTE'
  | 'ADD_PARTY_NOTE'
  | 'UPDATE_PARTY_NOTE'
  | 'DELETE_PARTY_NOTE'
  | 'UPDATE_INVOICE_NOTE'
  | 'SOFT_DELETE_CUSTOMER'
  | 'RESTORE_CUSTOMER'
  | 'SOFT_DELETE_SUPPLIER'
  | 'RESTORE_SUPPLIER'
  | 'UPDATE_SALES_INVOICE';

export interface OfflineLedgerActionRecord {
  id: string;
  timestamp: number;
  action_type: LedgerActionType;
  target_id: string;
  entity_type: 'customer' | 'supplier';
  entity_id: string;
  counterparty_id?: string | null;
  old_counterparty_id?: string | null;
  reference_no?: string | null;
  payload?: any;
  meta?: {
    old_total?: number;
    new_total?: number;
    old_amount?: number;
    new_amount?: number;
    old_method?: string | null;
    new_method?: string | null;
    counterparty_name?: string | null;
    counterparty_city?: string | null;
    stock_deltas?: Array<{ product_id: string; delta_kg: number }>;
  };
  status: 'PENDING' | 'FAILED';
  sync_error?: string;
}

export function computePurchaseBillTotal(payload: any): number {
  const items = Array.isArray(payload?.items) ? payload.items : [];
  let subtotal = 0;
  for (const item of items) {
    const qty = Number(item.quantity ?? item.quantity_kg ?? 0);
    const unitPrice = Number(item.unit_price ?? item.price_per_kg ?? 0);
    const total =
      item.total !== undefined && item.total !== null && item.total !== ''
        ? Number(item.total)
        : item.total_price !== undefined && item.total_price !== null && item.total_price !== ''
          ? Number(item.total_price)
          : qty * unitPrice;
    subtotal += Math.round(total * 100) / 100;
  }
  const discount = Math.round(Number(payload?.discount || 0) * 100) / 100;
  const cartage = Math.round(Number(payload?.cartage_badana || 0) * 100) / 100;
  return Math.max(0, Math.round((subtotal - discount + cartage) * 100) / 100);
}

export function recalculateLedgerRunningBalances<T extends Record<string, any>>(
  entries: T[],
  entityType: 'customer' | 'supplier'
): T[] {
  const sorted = [...entries].sort((a, b) => {
    if (a.type === 'OPENING_BALANCE' && b.type !== 'OPENING_BALANCE') return -1;
    if (a.type !== 'OPENING_BALANCE' && b.type === 'OPENING_BALANCE') return 1;
    const diff = new Date(a.date || 0).getTime() - new Date(b.date || 0).getTime();
    if (diff !== 0) return diff;
    if (a.type === 'INVOICE' && b.type !== 'INVOICE') return -1;
    if (a.type !== 'INVOICE' && b.type === 'INVOICE') return 1;
    return 0;
  });

  let runningBalance = 0;
  return sorted.map((row) => {
    const debit = Number(row.debit || 0);
    const credit = Number(row.credit || 0);
    if (row.type === 'OPENING_BALANCE') {
      runningBalance = entityType === 'supplier' ? credit - debit : debit - credit;
    } else {
      runningBalance =
        entityType === 'supplier'
          ? runningBalance + credit - debit
          : runningBalance + debit - credit;
    }
    const rounded = Math.round(runningBalance * 100) / 100;
    return {
      ...row,
      running_balance: rounded,
      balance: rounded,
    };
  });
}

function matchesLedgerEntry(row: any, targetId: string, refNo?: string | null): boolean {
  if (!row) return false;
  if (row.id === targetId || row.source_id === targetId) return true;
  if (refNo && (row.reference_no === refNo || row.reference === refNo)) return true;
  return false;
}

export function applyOfflineLedgerActionsToStatement<T extends Record<string, any>>(
  baseEntries: T[],
  actions: OfflineLedgerActionRecord[],
  entityType: 'customer' | 'supplier',
  entityId: string
): T[] {
  if (!Array.isArray(actions) || actions.length === 0) {
    return baseEntries;
  }

  let rows = baseEntries.map((r) => ({ ...r }));
  const ordered = [...actions].sort((a, b) => Number(a.timestamp || 0) - Number(b.timestamp || 0));

  for (const act of ordered) {
    if (act.action_type === 'DELETE_PURCHASE_INVOICE' && entityType === 'supplier' && act.entity_id === entityId) {
      rows = rows.filter((r) => !matchesLedgerEntry(r, act.target_id, act.reference_no));
    } else if (act.action_type === 'UPDATE_PURCHASE_INVOICE' && entityType === 'supplier' && act.entity_id === entityId) {
      const nextTotal = act.meta?.new_total ?? computePurchaseBillTotal(act.payload);
      rows = rows.map((r) => {
        if (!matchesLedgerEntry(r, act.target_id, act.reference_no)) return r;
        return {
          ...r,
          date: act.payload?.date ? new Date(act.payload.date).toISOString() : r.date,
          credit: nextTotal,
          debit: 0,
          notes: act.payload?.notes ?? r.notes,
        };
      });
    } else if (act.action_type === 'DELETE_SUPPLIER_PAYMENT') {
      if (entityType === 'supplier' && act.entity_id === entityId) {
        rows = rows.filter((r) => !matchesLedgerEntry(r, act.target_id, act.reference_no));
      } else if (
        entityType === 'customer' &&
        String(act.meta?.old_method || '').toUpperCase() === 'CONTRA_CUSTOMER' &&
        (act.counterparty_id === entityId || act.old_counterparty_id === entityId)
      ) {
        rows = rows.filter(
          (r) =>
            !(
              String(r.payment_method || '').toUpperCase() === 'DIRECT_TO_SUPPLIER' &&
              Math.abs(Number(r.credit || 0) - Number(act.meta?.old_amount || 0)) < 0.01
            )
        );
      }
    } else if (act.action_type === 'UPDATE_SUPPLIER_PAYMENT') {
      const newAmt = Number(act.payload?.amount ?? act.meta?.new_amount ?? 0);
      const newMethod = String(act.payload?.payment_method || act.meta?.new_method || 'CASH').toUpperCase();
      if (entityType === 'supplier' && act.entity_id === entityId) {
        rows = rows.map((r) => {
          if (!matchesLedgerEntry(r, act.target_id, act.reference_no)) return r;
          return {
            ...r,
            date: act.payload?.payment_date ? new Date(act.payload.payment_date).toISOString() : r.date,
            debit: newAmt,
            payment_method: newMethod,
            notes: act.payload?.notes !== undefined ? act.payload.notes : r.notes,
            contra_customer_id:
              newMethod === 'CONTRA_CUSTOMER'
                ? (act.payload?.contra_customer_id ?? act.counterparty_id ?? r.contra_customer_id)
                : null,
            counterparty_name: newMethod === 'CONTRA_CUSTOMER' ? (act.meta?.counterparty_name ?? r.counterparty_name) : null,
            counterparty_city: newMethod === 'CONTRA_CUSTOMER' ? (act.meta?.counterparty_city ?? r.counterparty_city) : null,
            customer_name: newMethod === 'CONTRA_CUSTOMER' ? (act.meta?.counterparty_name ?? r.customer_name) : null,
            customer_city: newMethod === 'CONTRA_CUSTOMER' ? (act.meta?.counterparty_city ?? r.customer_city) : null,
          };
        });
      } else if (
        entityType === 'customer' &&
        String(act.meta?.old_method || '').toUpperCase() === 'CONTRA_CUSTOMER' &&
        (act.counterparty_id === entityId || act.old_counterparty_id === entityId)
      ) {
        const oldAmt = Number(act.meta?.old_amount || 0);
        if (newMethod !== 'CONTRA_CUSTOMER' || (act.counterparty_id && act.counterparty_id !== entityId)) {
          rows = rows.filter(
            (r) =>
              !(
                String(r.payment_method || '').toUpperCase() === 'DIRECT_TO_SUPPLIER' &&
                Math.abs(Number(r.credit || 0) - oldAmt) < 0.01
              )
          );
        } else {
          let updatedOnce = false;
          rows = rows.map((r) => {
            if (
              !updatedOnce &&
              String(r.payment_method || '').toUpperCase() === 'DIRECT_TO_SUPPLIER' &&
              Math.abs(Number(r.credit || 0) - oldAmt) < 0.01
            ) {
              updatedOnce = true;
              return {
                ...r,
                date: act.payload?.payment_date ? new Date(act.payload.payment_date).toISOString() : r.date,
                credit: newAmt,
              };
            }
            return r;
          });
        }
      }
    } else if (act.action_type === 'DELETE_CUSTOMER_PAYMENT') {
      if (entityType === 'customer' && act.entity_id === entityId) {
        rows = rows.filter((r) => !matchesLedgerEntry(r, act.target_id, act.reference_no));
      } else if (
        entityType === 'supplier' &&
        String(act.meta?.old_method || '').toUpperCase() === 'DIRECT_TO_SUPPLIER' &&
        (act.counterparty_id === entityId || act.old_counterparty_id === entityId)
      ) {
        rows = rows.filter(
          (r) =>
            !(
              String(r.payment_method || '').toUpperCase() === 'CONTRA_CUSTOMER' &&
              Math.abs(Number(r.debit || 0) - Number(act.meta?.old_amount || 0)) < 0.01
            )
        );
      }
    } else if (act.action_type === 'UPDATE_CUSTOMER_PAYMENT') {
      const newAmt = Number(act.payload?.amount ?? act.meta?.new_amount ?? 0);
      const newMethod = String(act.payload?.payment_method || act.meta?.new_method || 'CASH').toUpperCase();
      if (entityType === 'customer' && act.entity_id === entityId) {
        rows = rows.map((r) => {
          if (!matchesLedgerEntry(r, act.target_id, act.reference_no)) return r;
          return {
            ...r,
            date: act.payload?.payment_date ? new Date(act.payload.payment_date).toISOString() : r.date,
            credit: newAmt,
            payment_method: newMethod,
            notes: act.payload?.notes !== undefined ? act.payload.notes : r.notes,
            contra_supplier_id:
              newMethod === 'DIRECT_TO_SUPPLIER'
                ? (act.payload?.supplier_id ?? act.counterparty_id ?? r.contra_supplier_id)
                : null,
            counterparty_name: newMethod === 'DIRECT_TO_SUPPLIER' ? (act.meta?.counterparty_name ?? r.counterparty_name) : null,
            counterparty_city: newMethod === 'DIRECT_TO_SUPPLIER' ? (act.meta?.counterparty_city ?? r.counterparty_city) : null,
            supplier_name: newMethod === 'DIRECT_TO_SUPPLIER' ? (act.meta?.counterparty_name ?? r.supplier_name) : null,
            supplier_city: newMethod === 'DIRECT_TO_SUPPLIER' ? (act.meta?.counterparty_city ?? r.supplier_city) : null,
          };
        });
      } else if (
        entityType === 'supplier' &&
        String(act.meta?.old_method || '').toUpperCase() === 'DIRECT_TO_SUPPLIER' &&
        (act.counterparty_id === entityId || act.old_counterparty_id === entityId)
      ) {
        const oldAmt = Number(act.meta?.old_amount || 0);
        if (newMethod !== 'DIRECT_TO_SUPPLIER' || (act.counterparty_id && act.counterparty_id !== entityId)) {
          rows = rows.filter(
            (r) =>
              !(
                String(r.payment_method || '').toUpperCase() === 'CONTRA_CUSTOMER' &&
                Math.abs(Number(r.debit || 0) - oldAmt) < 0.01
              )
          );
        } else {
          let updatedOnce = false;
          rows = rows.map((r) => {
            if (
              !updatedOnce &&
              String(r.payment_method || '').toUpperCase() === 'CONTRA_CUSTOMER' &&
              Math.abs(Number(r.debit || 0) - oldAmt) < 0.01
            ) {
              updatedOnce = true;
              return {
                ...r,
                date: act.payload?.payment_date ? new Date(act.payload.payment_date).toISOString() : r.date,
                debit: newAmt,
              };
            }
            return r;
          });
        }
      }
    }
  }

  return recalculateLedgerRunningBalances(rows, entityType);
}

/**
 * Resolves effective pinned ledgerNote on a customer/supplier record after applying
 * any queued offline note updates chronologically.
 */
export function resolveEffectiveLedgerNote(
  party: { ledger_note?: string | null; ledgerNote?: string | null } | null | undefined,
  actions: OfflineLedgerActionRecord[],
  entityType: 'customer' | 'supplier',
  entityId: string
): string | null {
  let note: string | null =
    party?.ledgerNote !== undefined
      ? (party.ledgerNote ?? null)
      : (party?.ledger_note ?? null);

  if (!Array.isArray(actions) || actions.length === 0) {
    return note && String(note).trim().length > 0 ? String(note).trim() : null;
  }

  const targetAction =
    entityType === 'customer' ? 'UPDATE_CUSTOMER_LEDGER_NOTE' : 'UPDATE_SUPPLIER_LEDGER_NOTE';
  const relevant = actions
    .filter((a) => a.action_type === targetAction && a.target_id === entityId)
    .sort((a, b) => Number(a.timestamp || 0) - Number(b.timestamp || 0));

  for (const act of relevant) {
    const val = act.payload?.ledgerNote ?? act.payload?.ledger_note ?? null;
    note = val && String(val).trim().length > 0 ? String(val).trim() : null;
  }

  return note && String(note).trim().length > 0 ? String(note).trim() : null;
}

export interface PartyNoteLedgerEntry {
  id: string;
  sourceType: 'INVOICE' | 'MANUAL';
  invoiceType?: 'PURCHASE' | 'SALE' | null;
  invoiceId?: string | null;
  invoiceNumber?: string | null;
  noteDate: string;
  note: string;
  createdAt?: string | null;
  updatedAt?: string | null;
}

/**
 * Replays queued Notes Ledger actions (ADD_PARTY_NOTE, UPDATE_PARTY_NOTE,
 * DELETE_PARTY_NOTE, UPDATE_INVOICE_NOTE) onto a cached notes array in chronological order.
 */
export function applyOfflineNotesActions(
  baseNotes: PartyNoteLedgerEntry[],
  actions: OfflineLedgerActionRecord[],
  entityType: 'customer' | 'supplier',
  entityId: string,
): PartyNoteLedgerEntry[] {
  const list: PartyNoteLedgerEntry[] = Array.isArray(baseNotes)
    ? baseNotes.map((n) => ({ ...n }))
    : [];

  if (Array.isArray(actions) && actions.length > 0) {
    const relevant = actions
      .filter(
        (a) =>
          a.entity_type === entityType &&
          a.entity_id === entityId &&
          (a.action_type === 'ADD_PARTY_NOTE' ||
            a.action_type === 'UPDATE_PARTY_NOTE' ||
            a.action_type === 'DELETE_PARTY_NOTE' ||
            a.action_type === 'UPDATE_INVOICE_NOTE'),
      )
      .sort((a, b) => Number(a.timestamp || 0) - Number(b.timestamp || 0));

    for (const act of relevant) {
      if (act.action_type === 'ADD_PARTY_NOTE') {
        const noteText = String(act.payload?.note ?? '').trim();
        if (!noteText) continue;
        const noteDate = String(act.payload?.noteDate || new Date(act.timestamp || Date.now()).toISOString().slice(0, 10));
        list.push({
          id: act.target_id,
          sourceType: 'MANUAL',
          invoiceType: null,
          invoiceId: null,
          invoiceNumber: null,
          noteDate,
          note: noteText,
          createdAt: new Date(act.timestamp || Date.now()).toISOString(),
          updatedAt: new Date(act.timestamp || Date.now()).toISOString(),
        });
      } else if (act.action_type === 'UPDATE_PARTY_NOTE') {
        const idx = list.findIndex((n) => n.id === act.target_id && n.sourceType === 'MANUAL');
        if (idx >= 0) {
          const noteText = String(act.payload?.note ?? '').trim();
          if (noteText) list[idx].note = noteText;
          if (act.payload?.noteDate) list[idx].noteDate = String(act.payload.noteDate);
          list[idx].updatedAt = new Date(act.timestamp || Date.now()).toISOString();
        }
      } else if (act.action_type === 'DELETE_PARTY_NOTE') {
        const idx = list.findIndex((n) => n.id === act.target_id && n.sourceType === 'MANUAL');
        if (idx >= 0) list.splice(idx, 1);
      } else if (act.action_type === 'UPDATE_INVOICE_NOTE') {
        const idx = list.findIndex(
          (n) => n.sourceType === 'INVOICE' && (n.invoiceId === act.target_id || n.id === act.target_id),
        );
        const noteVal = act.payload?.note != null ? String(act.payload.note).trim() : '';
        if (idx >= 0) {
          if (!noteVal) {
            list.splice(idx, 1);
          } else {
            list[idx].note = noteVal;
            list[idx].updatedAt = new Date(act.timestamp || Date.now()).toISOString();
          }
        }
      }
    }
  }

  return list.sort((a, b) => {
    const dA = new Date(a.noteDate).getTime();
    const dB = new Date(b.noteDate).getTime();
    if (dA !== dB) return dA - dB;
    return new Date(a.createdAt || a.noteDate).getTime() - new Date(b.createdAt || b.noteDate).getTime();
  });
}
