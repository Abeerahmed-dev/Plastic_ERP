import type { Knex } from 'knex';

export interface DirectToSupplierContraParams {
  supplierId: string;
  amount: number;
  paymentDate: Date | string;
  notes?: string | null;
  userId?: string | null;
  customerId?: string | null;
  customerName?: string | null;
  customerCity?: string | null;
}

/**
 * Formats counterparty label as "Name (City)" or "Name" when city is null/empty.
 */
export function formatCounterpartyLabel(name?: string | null, city?: string | null): string | null {
  const cleanName = (name || '').trim();
  const cleanCity = (city || '').trim();
  if (!cleanName) return null;
  return cleanCity ? `${cleanName} (${cleanCity})` : cleanName;
}

const UUID_IN_CONTRA_CUST_REGEX =
  /Direct settlement received from customer ID:\s*[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/i;

const UUID_ONLY_CUST_REGEX =
  /customer ID:\s*([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/i;

/**
 * Extracts a legacy customer UUID from notes like "Direct settlement received from customer ID: <uuid>".
 */
export function extractLegacyCustomerIdFromNotes(notes?: string | null): string | null {
  if (!notes) return null;
  const match = String(notes).match(UUID_ONLY_CUST_REGEX);
  return match ? match[1] : null;
}

/**
 * Replaces raw UUID contra remarks with human-readable counterparty labels while preserving invoice tags.
 */
export function cleanContraNotes(
  notes: string | null | undefined,
  paymentMethod?: string | null,
  counterpartyName?: string | null,
  counterpartyCity?: string | null
): string | null {
  if (!notes) return null;
  const trimmed = String(notes).trim();
  if (!trimmed) return null;

  const label = formatCounterpartyLabel(counterpartyName, counterpartyCity);
  const methodUpper = String(paymentMethod || '').toUpperCase();

  if (UUID_IN_CONTRA_CUST_REGEX.test(trimmed)) {
    return trimmed.replace(
      UUID_IN_CONTRA_CUST_REGEX,
      label ? `Direct settlement received from ${label}` : 'Direct settlement received from customer'
    );
  }

  if (methodUpper === 'DIRECT_TO_SUPPLIER' && /supplier ID:\s*[0-9a-fA-F-]+/i.test(trimmed)) {
    return trimmed.replace(
      /supplier ID:\s*[0-9a-fA-F-]+/i,
      label || 'supplier'
    );
  }

  return trimmed;
}

/**
 * Generates the next sequential PAY-OUT-NNNNN number and inserts the mirrored
 * CONTRA_CUSTOMER credit row into `supplier_payments` so a customer's direct
 * tripartite settlement immediately reduces the supplier's overall payable ledger.
 */
export async function recordDirectToSupplierContraPayment(
  trx: Knex.Transaction,
  params: DirectToSupplierContraParams
): Promise<string> {
  await trx.raw('SELECT pg_advisory_xact_lock(90011)');
  const rows = await trx('supplier_payments')
    .where('payment_number', 'like', 'PAY-OUT-%')
    .select('payment_number');

  let maxNum = 0;
  for (const r of rows) {
    if (r.payment_number) {
      const numPart = r.payment_number.replace('PAY-OUT-', '');
      const num = parseInt(numPart, 10);
      if (!isNaN(num) && num > maxNum) {
        maxNum = num;
      }
    }
  }
  const supplierPaymentNumber = `PAY-OUT-${(maxNum + 1).toString().padStart(5, '0')}`;

  let resolvedCustomerName = params.customerName ? params.customerName.trim() : null;
  let resolvedCustomerCity = params.customerCity ? params.customerCity.trim() : null;

  if (params.customerId && !resolvedCustomerName) {
    const cust = await trx('customers')
      .where({ id: params.customerId })
      .select('id', 'name', 'city')
      .first();
    if (cust) {
      resolvedCustomerName = cust.name ? String(cust.name).trim() : null;
      resolvedCustomerCity = cust.city ? String(cust.city).trim() : null;
    }
  }

  const label = formatCounterpartyLabel(resolvedCustomerName, resolvedCustomerCity);
  const rawNotes = params.notes ? cleanContraNotes(params.notes, 'CONTRA_CUSTOMER', resolvedCustomerName, resolvedCustomerCity) : null;
  const finalNotes = rawNotes || `Direct settlement received from ${label || 'Customer'}`;

  const insertPayload: Record<string, any> = {
    supplier_id: params.supplierId,
    purchase_invoice_id: null,
    payment_number: supplierPaymentNumber,
    payment_date: params.paymentDate,
    amount: params.amount,
    payment_method: 'CONTRA_CUSTOMER',
    payment_type: 'INVOICE_SETTLEMENT',
    bank_account_id: null,
    notes: finalNotes,
    cheque_status: 'CLEARED',
    created_by: params.userId || null,
  };

  const hasContraCols = await trx.schema.hasColumn('supplier_payments', 'contra_customer_id');
  if (hasContraCols) {
    insertPayload.contra_customer_id = params.customerId || null;
    insertPayload.counterparty_name = resolvedCustomerName || null;
    insertPayload.counterparty_city = resolvedCustomerCity || null;
  }

  await trx('supplier_payments').insert(insertPayload);

  return supplierPaymentNumber;
}

/**
 * Finds the mirrored DIRECT_TO_SUPPLIER row in `customer_payments` matching a CONTRA_CUSTOMER row in `supplier_payments`.
 */
export async function findMatchingCustomerContraPayment(
  trx: Knex.Transaction,
  suppPay: Record<string, any>
): Promise<Record<string, any> | null> {
  if (!suppPay) return null;

  const hasCustContraCols = await trx.schema.hasColumn('customer_payments', 'contra_supplier_id');
  const invMatch = String(suppPay.notes || '').match(/\(Invoice #([^)]+)\)/i);

  if (invMatch && invMatch[1]) {
    const invNo = invMatch[1].trim();
    const invRow = await trx('sales_invoices').where('invoice_number', invNo).select('id').first();
    if (invRow) {
      const candidates = await trx('customer_payments')
        .where('payment_method', 'DIRECT_TO_SUPPLIER')
        .where('invoice_id', invRow.id)
        .modify((qb: Knex.QueryBuilder) => {
          if (hasCustContraCols && suppPay.supplier_id) {
            qb.where(function () {
              this.where('contra_supplier_id', suppPay.supplier_id).orWhereNull('contra_supplier_id');
            });
          }
        })
        .select('*');
      if (candidates.length === 1) return candidates[0];
      const byAmt = candidates.filter((c: any) => Math.abs(Number(c.amount) - Number(suppPay.amount)) < 0.01);
      if (byAmt.length > 0) return byAmt[0];
    }
  }

  const targetCustomerId =
    suppPay.contra_customer_id || extractLegacyCustomerIdFromNotes(suppPay.notes) || null;

  const candidates = await trx('customer_payments')
    .where('payment_method', 'DIRECT_TO_SUPPLIER')
    .modify((qb: Knex.QueryBuilder) => {
      if (targetCustomerId) qb.where('customer_id', targetCustomerId);
      if (hasCustContraCols && suppPay.supplier_id) {
        qb.where(function () {
          this.where('contra_supplier_id', suppPay.supplier_id).orWhereNull('contra_supplier_id');
        });
      }
    })
    .orderBy('created_at', 'desc')
    .select('*');

  if (candidates.length === 0) return null;
  const sameAmt = candidates.filter((c: any) => Math.abs(Number(c.amount) - Number(suppPay.amount)) < 0.01);
  const pool = sameAmt.length > 0 ? sameAmt : candidates;
  const targetDay = toDayKey(suppPay.payment_date);
  const sameDay = pool.filter((c: any) => toDayKey(c.payment_date) === targetDay);
  if (sameDay.length === 1) return sameDay[0];
  if (targetCustomerId && pool.length >= 1) return pool[0];
  if (sameAmt.length === 1 && !targetCustomerId) return sameAmt[0];
  return null;
}

/**
 * Finds the mirrored CONTRA_CUSTOMER row in `supplier_payments` matching a DIRECT_TO_SUPPLIER row in `customer_payments`.
 */
export async function findMatchingSupplierContraPayment(
  trx: Knex.Transaction,
  custPay: Record<string, any>
): Promise<Record<string, any> | null> {
  if (!custPay) return null;

  const hasSuppContraCols = await trx.schema.hasColumn('supplier_payments', 'contra_customer_id');
  const invMatch = String(custPay.notes || '').match(/\(Invoice #([^)]+)\)/i);

  if (invMatch && invMatch[1]) {
    const invNo = invMatch[1].trim();
    const candidates = await trx('supplier_payments')
      .where('payment_method', 'CONTRA_CUSTOMER')
      .whereNull('purchase_invoice_id')
      .where('notes', 'like', `%(Invoice #${invNo})%`)
      .modify((qb: Knex.QueryBuilder) => {
        if (custPay.contra_supplier_id) qb.where('supplier_id', custPay.contra_supplier_id);
      })
      .select('*');
    if (candidates.length === 1) return candidates[0];
    const byAmt = candidates.filter((c: any) => Math.abs(Number(c.amount) - Number(custPay.amount)) < 0.01);
    if (byAmt.length > 0) return byAmt[0];
  }

  const candidates = await trx('supplier_payments')
    .where('payment_method', 'CONTRA_CUSTOMER')
    .whereNull('purchase_invoice_id')
    .modify((qb: Knex.QueryBuilder) => {
      if (custPay.contra_supplier_id) qb.where('supplier_id', custPay.contra_supplier_id);
      if (hasSuppContraCols && custPay.customer_id) {
        qb.where(function () {
          this.where('contra_customer_id', custPay.customer_id)
            .orWhereNull('contra_customer_id')
            .orWhere('notes', 'like', `%${custPay.customer_id}%`);
        });
      }
    })
    .orderBy('created_at', 'desc')
    .select('*');

  if (candidates.length === 0) return null;
  const sameAmt = candidates.filter((c: any) => Math.abs(Number(c.amount) - Number(custPay.amount)) < 0.01);
  const pool = sameAmt.length > 0 ? sameAmt : candidates;
  const targetDay = toDayKey(custPay.payment_date);
  const sameDay = pool.filter((c: any) => toDayKey(c.payment_date) === targetDay);
  if (sameDay.length === 1) return sameDay[0];
  if (custPay.contra_supplier_id && pool.length >= 1) return pool[0];
  if (sameAmt.length === 1) return sameAmt[0];
  return null;
}

/**
 * Recomputes paid_amount, balance_due, and status for a sales_invoices row from remaining allocations/payments.
 */
export async function reconcileSalesInvoiceStatus(trx: Knex.Transaction, invoiceId: string): Promise<void> {
  if (!invoiceId) return;
  const invoice = await trx('sales_invoices').where('id', invoiceId).first();
  if (!invoice || invoice.status === 'VOID' || invoice.status === 'CANCELLED') return;

  const hasAllocations = await trx.schema.hasTable('payment_allocations');
  const allocRows = hasAllocations
    ? await trx('payment_allocations as pa')
        .join('customer_payments as cp', 'pa.payment_id', 'cp.id')
        .where('pa.invoice_id', invoiceId)
        .where('cp.amount', '>', 0)
        .where('cp.payment_method', '!=', 'CASH_REFUND')
        .where(function () {
          this.whereNull('cp.cheque_status').orWhereNotIn('cp.cheque_status', ['BOUNCED', 'FAILED']);
        })
        .select('pa.payment_id', 'pa.allocated_amount')
    : [];

  const allocatedPaymentIds = new Set(allocRows.map((a: any) => a.payment_id));
  const allocatedSum = allocRows.reduce((s: number, a: any) => s + Number(a.allocated_amount || 0), 0);

  const directPayments = await trx('customer_payments')
    .where('invoice_id', invoiceId)
    .where('amount', '>', 0)
    .where('payment_method', '!=', 'CASH_REFUND')
    .where(function () {
      this.whereNull('cheque_status').orWhereNotIn('cheque_status', ['BOUNCED', 'FAILED']);
    })
    .select('id', 'amount');

  let directUnallocatedSum = 0;
  for (const dp of directPayments) {
    if (!allocatedPaymentIds.has(dp.id)) {
      directUnallocatedSum += Number(dp.amount || 0);
    }
  }

  const retRes = await trx('sales_invoices')
    .where('parent_invoice_id', invoiceId)
    .where(function () {
      this.where('invoice_type', 'CREDIT_NOTE')
        .orWhere('invoice_type', 'RETURN')
        .orWhere('invoice_number', 'like', 'CN-%');
    })
    .whereNotIn('status', ['CANCELLED', 'VOID'])
    .sum('total_amount as total_returned')
    .first();

  const returnedTotal = Math.abs(Number(retRes?.total_returned || 0));
  const invTotal = Number(invoice.total_amount || 0);
  const netTotal = invoice.has_returns ? invTotal : Math.round((invTotal - returnedTotal) * 100) / 100;
  const newPaidAmount = Math.round((allocatedSum + directUnallocatedSum) * 100) / 100;
  const newBalanceDue = Math.round((netTotal - newPaidAmount) * 100) / 100;
  const newStatus = newBalanceDue <= 0 ? 'PAID' : newPaidAmount > 0 ? 'PARTIAL' : 'UNPAID';

  const updatePayload: Record<string, any> = {
    paid_amount: newPaidAmount,
    status: newStatus,
    updated_at: new Date(),
  };
  const hasBalanceDue = await trx.schema.hasColumn('sales_invoices', 'balance_due');
  if (hasBalanceDue) updatePayload.balance_due = newBalanceDue;

  await trx('sales_invoices').where('id', invoiceId).update(updatePayload);
}

/**
 * Recomputes paid_amount, balance_due, and status for a purchase_invoices row from remaining allocations/payments.
 */
export async function reconcilePurchaseInvoiceStatus(trx: Knex.Transaction, purchaseInvoiceId: string): Promise<void> {
  if (!purchaseInvoiceId) return;
  const invoice = await trx('purchase_invoices').where('id', purchaseInvoiceId).first();
  if (!invoice || invoice.status === 'VOID' || invoice.status === 'CANCELLED') return;

  const hasAllocations = await trx.schema.hasTable('supplier_payment_allocations');
  const allocRows = hasAllocations
    ? await trx('supplier_payment_allocations as spa')
        .join('supplier_payments as sp', 'spa.payment_id', 'sp.id')
        .where('spa.purchase_invoice_id', purchaseInvoiceId)
        .where('sp.amount', '>', 0)
        .where(function () {
          this.whereNull('sp.cheque_status').orWhereNotIn('sp.cheque_status', ['BOUNCED', 'FAILED']);
        })
        .select('spa.payment_id', 'spa.allocated_amount')
    : [];

  const allocatedPaymentIds = new Set(allocRows.map((a: any) => a.payment_id));
  const allocatedSum = allocRows.reduce((s: number, a: any) => s + Number(a.allocated_amount || 0), 0);

  const directPayments = await trx('supplier_payments')
    .where('purchase_invoice_id', purchaseInvoiceId)
    .where('amount', '>', 0)
    .where(function () {
      this.whereNull('cheque_status').orWhereNotIn('cheque_status', ['BOUNCED', 'FAILED']);
    })
    .select('id', 'amount');

  let directUnallocatedSum = 0;
  for (const dp of directPayments) {
    if (!allocatedPaymentIds.has(dp.id)) {
      directUnallocatedSum += Number(dp.amount || 0);
    }
  }

  const retRes = await trx('purchase_invoices')
    .where('parent_invoice_id', purchaseInvoiceId)
    .where(function () {
      this.where('invoice_type', 'DEBIT_NOTE')
        .orWhere('invoice_type', 'RETURN')
        .orWhere('invoice_number', 'like', 'DN-%');
    })
    .whereNotIn('status', ['CANCELLED', 'VOID'])
    .sum('total_amount as total_returned')
    .first();

  const returnedTotal = Math.abs(Number(retRes?.total_returned || 0));
  const invTotal = Number(invoice.total_amount || 0);
  const netTotal = invoice.has_returns ? invTotal : Math.round((invTotal - returnedTotal) * 100) / 100;
  const newPaidAmount = Math.round((allocatedSum + directUnallocatedSum) * 100) / 100;
  const newBalanceDue = Math.round((netTotal - newPaidAmount) * 100) / 100;
  const newStatus = newBalanceDue <= 0 ? 'PAID' : newPaidAmount > 0 ? 'PARTIAL' : 'UNPAID';

  const updatePayload: Record<string, any> = {
    paid_amount: newPaidAmount,
    status: newStatus,
    updated_at: new Date(),
  };
  const hasBalanceDue = await trx.schema.hasColumn('purchase_invoices', 'balance_due');
  if (hasBalanceDue) updatePayload.balance_due = newBalanceDue;

  await trx('purchase_invoices').where('id', purchaseInvoiceId).update(updatePayload);
}

/**
 * Deletes any mirrored CONTRA_CUSTOMER row in `supplier_payments` associated with
 * a voided sales invoice so the supplier payable ledger reverts accurately.
 */
export async function reverseDirectToSupplierContraPayments(
  trx: Knex.Transaction,
  invoiceNumber?: string | null
): Promise<void> {
  if (!invoiceNumber) return;
  const hasSupplierPayments = await trx.schema.hasTable('supplier_payments');
  if (!hasSupplierPayments) return;

  await trx('supplier_payments')
    .where('payment_method', 'CONTRA_CUSTOMER')
    .whereNull('purchase_invoice_id')
    .where('notes', 'like', `%(Invoice #${invoiceNumber})%`)
    .delete();
}

function toDayKey(d: Date | string | null | undefined): string {
  if (!d) return '';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d).slice(0, 10);
  return dt.toISOString().slice(0, 10);
}

/**
 * Hydrates counterparty_name, counterparty_city, supplier_name, supplier_city and cleaned notes
 * for customer_payments rows (including legacy DIRECT_TO_SUPPLIER rows missing contra_supplier_id).
 */
export async function enrichCustomerContraRows<T extends Record<string, any>>(
  rows: T[],
  knexDb: Knex.Transaction | Knex
): Promise<Array<T & {
  counterparty_name?: string | null;
  counterparty_city?: string | null;
  supplier_name?: string | null;
  supplier_city?: string | null;
}>> {
  if (!rows || rows.length === 0) return [];

  const directRows = rows.filter((r) => String(r.payment_method || '').toUpperCase() === 'DIRECT_TO_SUPPLIER');
  const legacySupplierRows = directRows.filter((r) => !(r.cs_name || r.counterparty_name || r.supplier_name));

  // Build lookup maps only when legacy rows exist without stored counterparty info
  const suppliersByLowerName = new Map<string, { id: string; name: string; city: string | null } | null>();
  const contraByAmountAndDay = new Map<string, Array<{ supplier_id: string; name: string; city: string | null }>>();

  if (legacySupplierRows.length > 0) {
    const allSuppliers = await knexDb('suppliers').select('id', 'name', 'city');
    for (const s of allSuppliers) {
      const key = String(s.name || '').trim().toLowerCase();
      if (!key) continue;
      if (suppliersByLowerName.has(key)) {
        // Ambiguous duplicate name: mark null so we do not misattribute
        suppliersByLowerName.set(key, null);
      } else {
        suppliersByLowerName.set(key, { id: s.id, name: s.name, city: s.city || null });
      }
    }

    const stillMissingMatch = legacySupplierRows.some((r) => {
      const notes = String(r.notes || '');
      const m = notes.match(/Direct to Supplier\s*-\s*(.+?)(?:\s*\(Invoice #|$)/i);
      const rawCand = m?.[1]?.trim();
      const candKey = rawCand ? rawCand.replace(/\s*\([^)]*\)$/, '').trim().toLowerCase() : '';
      return !candKey || !suppliersByLowerName.get(candKey);
    });

    if (stillMissingMatch) {
      const contraRows = await knexDb('supplier_payments as sp')
        .join('suppliers as s', 'sp.supplier_id', 's.id')
        .where('sp.payment_method', 'CONTRA_CUSTOMER')
        .select('sp.amount', 'sp.payment_date', 's.id as supplier_id', 's.name', 's.city');
      for (const c of contraRows) {
        const key = `${Number(c.amount || 0).toFixed(2)}_${toDayKey(c.payment_date)}`;
        const arr = contraByAmountAndDay.get(key) || [];
        arr.push({ supplier_id: c.supplier_id, name: c.name, city: c.city || null });
        contraByAmountAndDay.set(key, arr);
      }
    }
  }

  return rows.map((r) => {
    const isDirect = String(r.payment_method || '').toUpperCase() === 'DIRECT_TO_SUPPLIER';
    if (!isDirect) {
      return {
        ...r,
        counterparty_name: r.counterparty_name ?? null,
        counterparty_city: r.counterparty_city ?? null,
      };
    }

    let name: string | null = r.cs_name || r.counterparty_name || r.supplier_name || null;
    let city: string | null = r.cs_city ?? r.counterparty_city ?? r.supplier_city ?? null;

    if (!name && r.notes) {
      const m = String(r.notes).match(/Direct to Supplier\s*-\s*(.+?)(?:\s*\(Invoice #|$)/i);
      if (m && m[1]) {
        const stripped = m[1].trim().replace(/\s*\([^)]*\)$/, '').trim().toLowerCase();
        const found = suppliersByLowerName.get(stripped);
        if (found) {
          name = found.name;
          city = found.city;
        }
      }
    }

    if (!name) {
      const key = `${Math.abs(Number(r.amount || 0)).toFixed(2)}_${toDayKey(r.payment_date)}`;
      const matches = contraByAmountAndDay.get(key) || [];
      if (matches.length === 1) {
        name = matches[0].name;
        city = matches[0].city;
      }
    }

    const cleanedNotes = cleanContraNotes(r.notes, r.payment_method, name, city);
    return {
      ...r,
      counterparty_name: name || null,
      counterparty_city: city ? String(city).trim() || null : null,
      supplier_name: name || null,
      supplier_city: city ? String(city).trim() || null : null,
      notes: cleanedNotes,
    };
  });
}

/**
 * Hydrates counterparty_name, counterparty_city, customer_name, customer_city and cleaned notes
 * for supplier_payments rows (including legacy CONTRA_CUSTOMER rows with raw customer UUID notes).
 */
export async function enrichSupplierContraRows<T extends Record<string, any>>(
  rows: T[],
  knexDb: Knex.Transaction | Knex
): Promise<Array<T & {
  counterparty_name?: string | null;
  counterparty_city?: string | null;
  customer_name?: string | null;
  customer_city?: string | null;
}>> {
  if (!rows || rows.length === 0) return [];

  const contraRows = rows.filter((r) => String(r.payment_method || '').toUpperCase() === 'CONTRA_CUSTOMER');
  const legacyRows = contraRows.filter((r) => !(r.cc_name || r.counterparty_name || r.customer_name));

  const customersById = new Map<string, { id: string; name: string; city: string | null }>();
  const customersByInvNo = new Map<string, { id: string; name: string; city: string | null }>();
  const directByAmountAndDay = new Map<string, Array<{ customer_id: string; name: string; city: string | null }>>();

  if (legacyRows.length > 0) {
    const legacyCustomerIds = new Set<string>();
    const legacyInvoiceNumbers = new Set<string>();
    let needsAmountDateFallback = false;

    for (const r of legacyRows) {
      const uid = extractLegacyCustomerIdFromNotes(r.notes);
      if (uid) {
        legacyCustomerIds.add(uid);
      } else {
        const invMatch = String(r.notes || '').match(/\(Invoice #([^)]+)\)/i);
        if (invMatch && invMatch[1]) {
          legacyInvoiceNumbers.add(invMatch[1].trim());
        } else {
          needsAmountDateFallback = true;
        }
      }
    }

    if (legacyCustomerIds.size > 0) {
      const custs = await knexDb('customers')
        .whereIn('id', Array.from(legacyCustomerIds))
        .select('id', 'name', 'city');
      for (const c of custs) {
        customersById.set(c.id, { id: c.id, name: c.name, city: c.city || null });
      }
    }

    if (legacyInvoiceNumbers.size > 0) {
      const invCusts = await knexDb('sales_invoices as si')
        .join('customers as c', 'si.customer_id', 'c.id')
        .whereIn('si.invoice_number', Array.from(legacyInvoiceNumbers))
        .select('si.invoice_number', 'c.id', 'c.name', 'c.city');
      for (const ic of invCusts) {
        customersByInvNo.set(ic.invoice_number, { id: ic.id, name: ic.name, city: ic.city || null });
      }
    }

    if (needsAmountDateFallback) {
      const directCustRows = await knexDb('customer_payments as cp')
        .join('customers as c', 'cp.customer_id', 'c.id')
        .where('cp.payment_method', 'DIRECT_TO_SUPPLIER')
        .select('cp.amount', 'cp.payment_date', 'c.id as customer_id', 'c.name', 'c.city');
      for (const d of directCustRows) {
        const key = `${Number(d.amount || 0).toFixed(2)}_${toDayKey(d.payment_date)}`;
        const arr = directByAmountAndDay.get(key) || [];
        arr.push({ customer_id: d.customer_id, name: d.name, city: d.city || null });
        directByAmountAndDay.set(key, arr);
      }
    }
  }

  return rows.map((r) => {
    const isContra = String(r.payment_method || '').toUpperCase() === 'CONTRA_CUSTOMER';
    if (!isContra) {
      return {
        ...r,
        counterparty_name: r.counterparty_name ?? null,
        counterparty_city: r.counterparty_city ?? null,
      };
    }

    let name: string | null = r.cc_name || r.counterparty_name || r.customer_name || null;
    let city: string | null = r.cc_city ?? r.counterparty_city ?? r.customer_city ?? null;

    if (!name) {
      const uid = extractLegacyCustomerIdFromNotes(r.notes);
      if (uid && customersById.has(uid)) {
        const c = customersById.get(uid)!;
        name = c.name;
        city = c.city;
      }
    }

    if (!name) {
      const invMatch = String(r.notes || '').match(/\(Invoice #([^)]+)\)/i);
      if (invMatch && invMatch[1] && customersByInvNo.has(invMatch[1].trim())) {
        const c = customersByInvNo.get(invMatch[1].trim())!;
        name = c.name;
        city = c.city;
      }
    }

    if (!name) {
      const key = `${Math.abs(Number(r.amount || 0)).toFixed(2)}_${toDayKey(r.payment_date)}`;
      const matches = directByAmountAndDay.get(key) || [];
      if (matches.length === 1) {
        name = matches[0].name;
        city = matches[0].city;
      }
    }

    const cleanedNotes = cleanContraNotes(r.notes, r.payment_method, name, city);
    return {
      ...r,
      counterparty_name: name || null,
      counterparty_city: city ? String(city).trim() || null : null,
      customer_name: name || null,
      customer_city: city ? String(city).trim() || null : null,
      notes: cleanedNotes,
    };
  });
}
