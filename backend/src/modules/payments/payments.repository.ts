import type { Knex } from 'knex';
import db from '../../db/knex';
import { CreatePaymentInput, UpdatePaymentInput } from './payments.schemas';
import { NotFoundError, ValidationError } from '../../shared/errors';
import {
  cleanContraNotes,
  enrichCustomerContraRows,
  findMatchingSupplierContraPayment,
  formatCounterpartyLabel,
  reconcilePurchaseInvoiceStatus,
  reconcileSalesInvoiceStatus,
  recordDirectToSupplierContraPayment,
} from './tripartite-contra.helper';

export async function generateNextPaymentNumber(trx: Knex.Transaction | Knex = db): Promise<string> {
  const rows = await trx('customer_payments')
    .where('payment_number', 'like', 'RCV-%')
    .select('payment_number');

  let maxNum = 0;
  for (const r of rows) {
    if (r.payment_number && !r.payment_number.startsWith('RCV-POS-')) {
      const numPart = r.payment_number.replace('RCV-', '');
      const num = parseInt(numPart, 10);
      if (!isNaN(num) && num > maxNum) {
        maxNum = num;
      }
    }
  }

  return `RCV-${(maxNum + 1).toString().padStart(5, '0')}`;
}

async function allocatePaymentToInvoices(
  trx: Knex.Transaction,
  paymentId: string,
  amount: number,
  customerId: string,
  invoiceId?: string | null
) {
  if (amount <= 0) return;

  if (invoiceId) {
    const invoice = await trx('sales_invoices').where('id', invoiceId).first();
    if (!invoice) {
      throw new Error('Invoice not found');
    }

    const allocRes = await trx('payment_allocations')
      .where('invoice_id', invoiceId)
      .sum('allocated_amount as total_allocated')
      .first();

    const retRes = await trx('sales_invoices')
      .where('parent_invoice_id', invoiceId)
      .where(function() {
        this.where('invoice_type', 'CREDIT_NOTE')
          .orWhere('invoice_type', 'RETURN')
          .orWhere('invoice_number', 'like', 'CN-%');
      })
      .whereNotIn('status', ['CANCELLED', 'VOID'])
      .sum('total_amount as total_returned')
      .first();

    const returnedTotal = Math.abs(Number(retRes?.total_returned || 0));
    const currentAllocated = Number(allocRes?.total_allocated || 0);
    const invTotal = Number(invoice.total_amount || 0);
    const netInvoiceTotal = invTotal - returnedTotal;
    const remainingUnpaid = Math.round((netInvoiceTotal - currentAllocated) * 100) / 100;

    const allocatedAmount = Math.min(amount, remainingUnpaid > 0 ? remainingUnpaid : amount);
    if (allocatedAmount > 0) {
      await trx('payment_allocations').insert({
        payment_id: paymentId,
        invoice_id: invoiceId,
        allocated_amount: allocatedAmount,
      });
    }

    const newPaidAmount = currentAllocated + allocatedAmount;
    let newStatus = 'UNPAID';
    if (newPaidAmount >= invTotal) {
      newStatus = 'PAID';
    } else if (newPaidAmount > 0) {
      newStatus = 'PARTIAL';
    }

    await trx('sales_invoices')
      .where('id', invoiceId)
      .update({
        paid_amount: newPaidAmount,
        status: newStatus,
        updated_at: trx.fn.now(),
      });
  } else {
    let remainingToAllocate = amount;

    const unpaidInvoices = await trx('sales_invoices')
      .where('customer_id', customerId)
      .whereNotIn('status', ['CANCELLED', 'VOID'])
      .whereNot('status', 'PAID')
      .where(function() {
        this.whereNull('invoice_type')
          .orWhere(function() {
            this.whereNot('invoice_type', 'CREDIT_NOTE')
              .whereNot('invoice_type', 'RETURN')
              .whereNot('invoice_number', 'like', 'CN-%');
          });
      })
      .orderBy('date', 'asc')
      .orderBy('created_at', 'asc');

    for (const inv of unpaidInvoices) {
      if (remainingToAllocate <= 0) break;

      const allocRes = await trx('payment_allocations')
        .where('invoice_id', inv.id)
        .sum('allocated_amount as total_allocated')
        .first();

      const retRes = await trx('sales_invoices')
        .where('parent_invoice_id', inv.id)
        .where(function() {
          this.where('invoice_type', 'CREDIT_NOTE')
            .orWhere('invoice_type', 'RETURN')
            .orWhere('invoice_number', 'like', 'CN-%');
        })
        .whereNotIn('status', ['CANCELLED', 'VOID'])
        .sum('total_amount as total_returned')
        .first();

      const returnedTotal = Math.abs(Number(retRes?.total_returned || 0));
      const currentAllocated = Number(allocRes?.total_allocated || 0);
      const invTotal = Number(inv.total_amount || 0);
      const netInvoiceTotal = invTotal - returnedTotal;
      const remainingUnpaid = Math.round((netInvoiceTotal - currentAllocated) * 100) / 100;

      if (remainingUnpaid > 0) {
        const allocationForThisInv = Math.min(remainingToAllocate, remainingUnpaid);
        await trx('payment_allocations').insert({
          payment_id: paymentId,
          invoice_id: inv.id,
          allocated_amount: allocationForThisInv,
        });

        const newPaidAmount = currentAllocated + allocationForThisInv;
        let newStatus = 'UNPAID';
        if (newPaidAmount >= netInvoiceTotal) {
          newStatus = 'PAID';
        } else if (newPaidAmount > 0) {
          newStatus = 'PARTIAL';
        }

        await trx('sales_invoices')
          .where('id', inv.id)
          .update({
            paid_amount: newPaidAmount,
            status: newStatus,
            updated_at: trx.fn.now(),
          });

        remainingToAllocate = Math.round((remainingToAllocate - allocationForThisInv) * 100) / 100;
      }
    }
  }
}

export async function createPayment(
  input: CreatePaymentInput,
  paymentNumber: string,
  userId?: string
): Promise<string> {
  return await db.transaction(async (trx) => {
    // ── Handle Split Payment (Cash + Bank) ──
    if (input.payment_method === 'SPLIT') {
      const splitCash = Math.round(Number(input.split_cash_amount || 0) * 100) / 100;
      const splitBank = Math.round(Number(input.split_bank_amount || 0) * 100) / 100;
      let primaryPaymentId = '';

      if (splitCash > 0) {
        const [cashPayment] = await trx('customer_payments')
          .insert({
            customer_id: input.customer_id,
            invoice_id: input.invoice_id || null,
            payment_number: `${paymentNumber}-CASH`,
            payment_date: input.payment_date,
            amount: splitCash,
            payment_method: 'CASH',
            payment_type: 'INVOICE_SETTLEMENT',
            bank_account_id: null,
            notes: input.notes ? `${input.notes} [Split Cash Portion]` : 'Split Payment - Cash Portion',
            cheque_status: 'CLEARED',
            created_by: userId || null,
          })
          .returning('*');

        primaryPaymentId = cashPayment.id;

        const hasCdl = await trx.schema.hasTable('cash_drawer_ledger');
        if (hasCdl) {
          await trx('cash_drawer_ledger').insert({
            type: 'INFLOW',
            amount: splitCash,
            reference_id: cashPayment.id,
            description: `Customer Split Cash Payment (${paymentNumber})`,
            created_by: userId || null,
          });
        }

        await allocatePaymentToInvoices(trx, cashPayment.id, splitCash, input.customer_id, input.invoice_id);
      }

      if (splitBank > 0) {
        const [bankPayment] = await trx('customer_payments')
          .insert({
            customer_id: input.customer_id,
            invoice_id: input.invoice_id || null,
            payment_number: `${paymentNumber}-BANK`,
            payment_date: input.payment_date,
            amount: splitBank,
            payment_method: 'BANK_TRANSFER',
            payment_type: 'INVOICE_SETTLEMENT',
            bank_account_id: input.bank_account_id || null,
            notes: input.notes ? `${input.notes} [Split Bank Portion]` : 'Split Payment - Bank Portion',
            cheque_status: 'CLEARED',
            created_by: userId || null,
          })
          .returning('*');

        if (!primaryPaymentId) primaryPaymentId = bankPayment.id;

        if (input.bank_account_id) {
          await trx('bank_accounts')
            .where('id', input.bank_account_id)
            .increment('current_balance', splitBank);

          const hasBankTx = await trx.schema.hasTable('bank_transactions');
          if (hasBankTx) {
            await trx('bank_transactions').insert({
              bank_account_id: input.bank_account_id,
              transaction_type: 'DEPOSIT',
              type: 'INFLOW',
              amount: splitBank,
              source_type: 'PAYMENT',
              source: 'PAYMENT',
              reference_id: bankPayment.id,
              description: `Customer Split Bank Payment (${paymentNumber})`,
              transaction_date: input.payment_date,
              category: 'SALES',
              created_by: userId || null,
            });
          }
        }

        await allocatePaymentToInvoices(trx, bankPayment.id, splitBank, input.customer_id, input.invoice_id);
      }

      return primaryPaymentId;
    }

    const isCheque = input.payment_method === 'CHEQUE' || input.payment_method === 'PDC';
    const chequeStatus = isCheque ? (input.cheque_status || 'PENDING') : 'CLEARED';
    const isDirectToSupplier = input.payment_method === 'DIRECT_TO_SUPPLIER' && !!input.supplier_id;

    let contraSupplierRow: { id: string; name: string; city?: string | null } | null = null;
    if (isDirectToSupplier && input.supplier_id) {
      contraSupplierRow = await trx('suppliers')
        .where({ id: input.supplier_id })
        .select('id', 'name', 'city')
        .first() || null;
    }

    const custInsertPayload: Record<string, any> = {
      customer_id: input.customer_id,
      invoice_id: input.invoice_id || null,
      payment_number: paymentNumber,
      payment_date: input.payment_date,
      amount: input.amount,
      payment_method: input.payment_method,
      payment_type: 'INVOICE_SETTLEMENT',
      bank_account_id: input.bank_account_id || null,
      notes: input.notes || null,
      cheque_number: input.cheque_number || null,
      cheque_bank_name: input.cheque_bank_name || null,
      cheque_due_date: input.cheque_due_date || null,
      cheque_status: chequeStatus,
      created_by: userId || null,
    };

    if (isDirectToSupplier && contraSupplierRow) {
      const hasCustContraCols = await trx.schema.hasColumn('customer_payments', 'contra_supplier_id');
      if (hasCustContraCols) {
        custInsertPayload.contra_supplier_id = contraSupplierRow.id;
        custInsertPayload.counterparty_name = contraSupplierRow.name || null;
        custInsertPayload.counterparty_city = contraSupplierRow.city || null;
      }
      if (!custInsertPayload.notes) {
        const suppLabel = formatCounterpartyLabel(contraSupplierRow.name, contraSupplierRow.city);
        if (suppLabel) {
          custInsertPayload.notes = `Direct payment sent to ${suppLabel}`;
        }
      }
    }

    // 1. Insert Payment
    const [payment] = await trx('customer_payments')
      .insert(custInsertPayload)
      .returning('*');

    // 1b. If PDC / Cheque, insert into incoming_pdcs table
    if (isCheque) {
      await trx('incoming_pdcs').insert({
        payment_id: payment.id,
        customer_id: input.customer_id,
        destination_bank_account_id: input.bank_account_id || null,
        cheque_number: input.cheque_number || 'CHQ-UNKNOWN',
        cheque_bank_name: input.cheque_bank_name || 'Customer Bank',
        cheque_due_date: input.cheque_due_date || input.payment_date,
        amount: input.amount,
        status: 'PENDING',
        notes: input.notes || null,
        created_by: userId || null,
      });
    }

    // 1c. Cash Drawer Ledger / Bank Transactions Inflow
    const isCash = (input.payment_method as string) === 'CASH' || (input.payment_method as string) === 'Cash';
    const isBank = (input.payment_method as string) === 'BANK' || (input.payment_method as string) === 'BANK_TRANSFER' || (input.payment_method as string) === 'Bank Transfer';

    if (isCash) {
      const hasCdl = await trx.schema.hasTable('cash_drawer_ledger');
      if (hasCdl) {
        await trx('cash_drawer_ledger').insert({
          type: 'INFLOW',
          amount: input.amount,
          reference_id: payment.id,
          description: `Customer Cash Payment (${paymentNumber})`,
          created_by: userId || null,
        });
      }
    } else if (isBank && input.bank_account_id) {
      await trx('bank_accounts')
        .where('id', input.bank_account_id)
        .increment('current_balance', input.amount);

      const hasBankTx = await trx.schema.hasTable('bank_transactions');
      if (hasBankTx) {
        await trx('bank_transactions').insert({
          bank_account_id: input.bank_account_id,
          transaction_type: 'DEPOSIT',
          type: 'INFLOW',
          amount: input.amount,
          source_type: 'PAYMENT',
          source: 'PAYMENT',
          reference_id: payment.id,
          description: `Customer Bank Payment (${paymentNumber})`,
          transaction_date: input.payment_date,
          category: 'SALES',
          created_by: userId || null,
        });
      }
    }

    // 2. If payment_method === 'DIRECT_TO_SUPPLIER' & supplier_id present, execute mirrored AP insert into supplier_payments
    if (input.payment_method === 'DIRECT_TO_SUPPLIER' && input.supplier_id) {
      const customerRow = await trx('customers')
        .where({ id: input.customer_id })
        .select('id', 'name', 'city')
        .first();
      const customerLabel = formatCounterpartyLabel(customerRow?.name, customerRow?.city);
      const contraNotes = input.notes
        ? input.notes
        : `Direct settlement received from ${customerLabel || 'Customer'}`;

      await recordDirectToSupplierContraPayment(trx, {
        supplierId: input.supplier_id,
        amount: input.amount,
        paymentDate: input.payment_date,
        notes: contraNotes,
        userId: userId || null,
        customerId: input.customer_id,
        customerName: customerRow?.name || null,
        customerCity: customerRow?.city || null,
      });
    }

    // 3. Allocate Payment to Invoice or Auto-allocate
    await allocatePaymentToInvoices(trx, payment.id, input.amount, input.customer_id, input.invoice_id);

    return payment.id;
  });
}

export async function clearCheque(paymentId: string): Promise<boolean> {
  const custUpdated = await db('customer_payments')
    .where('id', paymentId)
    .update({
      cheque_status: 'CLEARED',
      updated_at: db.fn.now(),
    });

  if (custUpdated === 0) {
    await db('supplier_payments')
      .where('id', paymentId)
      .update({
        cheque_status: 'CLEARED',
        updated_at: db.fn.now(),
      });
  }

  return true;
}

export async function findAllPayments(query?: { search?: string; customer_id?: string; invoice_id?: string }) {
  const { search, customer_id, invoice_id } = query || {};

  // 1. Fetch Invoices with their linked payments
  const hasCustSnap = await db.schema.hasColumn('sales_invoices', 'customer_name_snapshot');
  const invoicesQuery = db('sales_invoices as si')
    .leftJoin('customers as c', 'si.customer_id', 'c.id')
    .whereNotIn('si.status', ['CANCELLED', 'VOID'])
    .modify((qb) => {
      if (customer_id) qb.where('si.customer_id', customer_id);
      if (invoice_id) qb.where('si.id', invoice_id);
      if (search) {
        qb.where((inner) => {
          inner.whereILike('si.invoice_number', `%${search}%`)
               .orWhereILike('c.name', `%${search}%`)
               .orWhereILike('c.code', `%${search}%`);
          if (hasCustSnap) inner.orWhereILike('si.customer_name_snapshot', `%${search}%`);
        });
      }
    })
    .select(
      'si.id as invoice_id',
      'si.parent_invoice_id',
      'si.invoice_number',
      'si.invoice_type',
      'si.total_amount',
      'si.paid_amount',
      'si.status as invoice_status',
      'si.date as invoice_date',
      'si.created_at',
      'si.customer_id as customer_id',
      hasCustSnap ? db.raw("COALESCE(c.name, si.customer_name_snapshot, 'Deleted Customer') as customer_name") : 'c.name as customer_name',
      hasCustSnap ? db.raw("COALESCE(c.code, si.customer_code_snapshot, '—') as customer_code") : 'c.code as customer_code',
      hasCustSnap ? db.raw('COALESCE(c.city, si.customer_city_snapshot) as city') : 'c.city as city',
      'c.city as customer_city'
    )
    .orderBy('si.created_at', 'desc');

  const invoices = await invoicesQuery;
  const invoiceIds = invoices.map((inv: any) => inv.invoice_id);

  // 1a. Fetch incoming positive payments linked to these invoices
  const hasCustContraCols = await db.schema.hasColumn('customer_payments', 'contra_supplier_id');
  const rawPaymentsFetched = invoiceIds.length > 0
    ? await db('customer_payments as cp')
        .modify((qb) => {
          if (hasCustContraCols) {
            qb.leftJoin('suppliers as cs', 'cp.contra_supplier_id', 'cs.id');
          }
        })
        .whereIn('cp.invoice_id', invoiceIds)
        .where('cp.amount', '>', 0)
        .where('cp.payment_method', '!=', 'CASH_REFUND')
        .whereNotIn('cp.cheque_status', ['BOUNCED', 'FAILED'])
        .select(
          'cp.*',
          ...(hasCustContraCols ? ['cs.name as cs_name', 'cs.city as cs_city'] : [])
        )
        .orderBy('cp.created_at', 'asc')
    : [];

  const rawPayments = await enrichCustomerContraRows(rawPaymentsFetched, db);

  const linkedPaymentsMap = new Map<string, any[]>();
  for (const p of rawPayments) {
    if (p.invoice_id) {
      const list = linkedPaymentsMap.get(p.invoice_id) || [];
      list.push({
        id: p.id,
        type: 'PAYMENT',
        payment_no: p.payment_number,
        payment_number: p.payment_number,
        date: p.payment_date,
        payment_date: p.payment_date,
        method: p.payment_method,
        payment_method: p.payment_method,
        amount: Math.abs(Number(p.amount || 0)),
        notes: p.notes,
        contra_supplier_id: p.contra_supplier_id || null,
        counterparty_name: p.counterparty_name || null,
        counterparty_city: p.counterparty_city || null,
        supplier_name: p.supplier_name || null,
        supplier_city: p.supplier_city || null,
        cheque_number: p.cheque_number,
        cheque_bank_name: p.cheque_bank_name,
        cheque_due_date: p.cheque_due_date,
        cheque_status: p.cheque_status,
        polarity: 'POSITIVE',
        display_type: 'Payment Received',
        created_at: p.created_at,
      });
      linkedPaymentsMap.set(p.invoice_id, list);
    }
  }

  // 1b. Fetch linked Credit Notes (sales_invoices where parent_invoice_id IN invoiceIds)
  const linkedCreditNotes = invoiceIds.length > 0
    ? await db('sales_invoices')
        .whereIn('parent_invoice_id', invoiceIds)
        .where('invoice_type', 'CREDIT_NOTE')
        .whereNotIn('status', ['CANCELLED', 'VOID'])
        .select(
          'id',
          'parent_invoice_id',
          'invoice_number',
          'date',
          'total_amount',
          'return_reason',
          'notes',
          'created_at'
        )
        .orderBy('created_at', 'asc')
    : [];

  const linkedCreditNotesMap = new Map<string, any[]>();
  for (const cn of linkedCreditNotes) {
    if (cn.parent_invoice_id) {
      const list = linkedCreditNotesMap.get(cn.parent_invoice_id) || [];
      list.push({
        id: cn.id,
        type: 'CREDIT_NOTE',
        credit_note_number: cn.invoice_number,
        payment_no: cn.invoice_number,
        payment_number: cn.invoice_number,
        invoice_number: cn.invoice_number,
        date: cn.date,
        payment_date: cn.date,
        method: 'CREDIT_NOTE',
        payment_method: 'CREDIT_NOTE',
        amount: Math.abs(Number(cn.total_amount || 0)),
        notes: cn.notes || cn.return_reason || 'Goods Returned',
        return_reason: cn.return_reason,
        polarity: 'NEGATIVE',
        display_type: 'Goods Returned',
        created_at: cn.created_at,
      });
      linkedCreditNotesMap.set(cn.parent_invoice_id, list);
    }
  }

  // 1c. Fetch linked Cash Refunds (customer_payments linked to invoice via linked_invoice_id or invoice_id)
  const linkedRefunds = invoiceIds.length > 0
    ? await db('customer_payments')
        .where((qb) => {
          qb.whereIn('linked_invoice_id', invoiceIds)
            .orWhereIn('invoice_id', invoiceIds);
        })
        .andWhere((qb) => {
          qb.where('payment_method', 'CASH_REFUND')
            .orWhere('amount', '<', 0);
        })
        .whereNotIn('cheque_status', ['BOUNCED', 'FAILED'])
        .orderBy('created_at', 'asc')
    : [];

  const linkedRefundsMap = new Map<string, any[]>();
  for (const rf of linkedRefunds) {
    const parentId = rf.linked_invoice_id || rf.invoice_id;
    if (parentId) {
      const list = linkedRefundsMap.get(parentId) || [];
      list.push({
        id: rf.id,
        type: 'REFUND',
        payment_no: rf.payment_number,
        payment_number: rf.payment_number,
        date: rf.payment_date,
        payment_date: rf.payment_date,
        method: rf.payment_method || 'CASH_REFUND',
        payment_method: rf.payment_method || 'CASH_REFUND',
        amount: Math.abs(Number(rf.amount || 0)),
        notes: rf.notes || 'Cash Refunded to Customer',
        polarity: 'NEGATIVE',
        display_type: 'Cash Refunded to Customer',
        created_at: rf.created_at,
      });
      linkedRefundsMap.set(parentId, list);
    }
  }

  // 1d. Fetch line items for these invoices
  const rawLineItems = invoiceIds.length > 0
    ? await db('sales_invoice_items as sii')
        .join('products as p', 'sii.product_id', 'p.id')
        .whereIn('sii.invoice_id', invoiceIds)
        .select(
          'sii.id',
          'sii.invoice_id',
          'sii.product_id',
          'p.name as product_name',
          'p.size as product_size',
          'sii.quantity',
          'sii.selected_unit',
          'sii.actual_weight_per_unit',
          'sii.net_kg_processed',
          'sii.unit_price',
          'sii.total_price'
        )
    : [];

  const lineItemsMap = new Map<string, any[]>();
  for (const item of rawLineItems) {
    const list = lineItemsMap.get(item.invoice_id) || [];
    list.push({
      id: item.id,
      product_id: item.product_id,
      product_name: item.product_name,
      product_size: item.product_size,
      size: item.product_size,
      quantity: Number(item.quantity || 0),
      net_qty: Number(item.quantity || 0),
      selected_unit: item.selected_unit,
      actual_weight_per_unit: item.actual_weight_per_unit ? Number(item.actual_weight_per_unit) : null,
      net_kg_processed: item.net_kg_processed ? Number(item.net_kg_processed) : null,
      unit_price: Number(item.unit_price || 0),
      total_price: Number(item.total_price || 0),
      total: Number(item.total_price || 0),
    });
    lineItemsMap.set(item.invoice_id, list);
  }

  const invoiceResults = invoices.map((inv: any) => {
    const payments = linkedPaymentsMap.get(inv.invoice_id) || [];
    const creditNotes = linkedCreditNotesMap.get(inv.invoice_id) || [];
    const refunds = linkedRefundsMap.get(inv.invoice_id) || [];
    const lineItems = lineItemsMap.get(inv.invoice_id) || [];

    const totalPaid = payments.reduce((sum, item) => sum + Number(item.amount || 0), 0);
    const invoiceTotal = Math.abs(Number(inv.total_amount || 0));

    // Combine mixed items into chronological timeline
    const timeline = [...payments, ...creditNotes, ...refunds].sort((a, b) => {
      const timeA = new Date(a.created_at || a.date || a.payment_date || 0).getTime();
      const timeB = new Date(b.created_at || b.date || b.payment_date || 0).getTime();
      return timeA - timeB;
    });

    return {
      id: inv.invoice_id,
      sales_id: inv.invoice_id,
      invoice_id: inv.invoice_id,
      parent_invoice_id: inv.parent_invoice_id || null,
      invoice_number: inv.invoice_number,
      invoice_type: inv.invoice_type || 'SALE',
      type: inv.invoice_type || 'SALE',
      customer_id: inv.customer_id,
      customer_name: inv.customer_name,
      customer_code: inv.customer_code,
      city: inv.city || null,
      customer_city: inv.customer_city || null,
      original_total: Math.round(invoiceTotal * 100) / 100,
      invoice_total_amount: Math.round(invoiceTotal * 100) / 100,
      total_paid: Math.round(totalPaid * 100) / 100,
      total_paid_against_invoice: Math.round(totalPaid * 100) / 100,
      invoice_status: inv.invoice_status || 'UNPAID',
      line_items: lineItems,
      linked_credit_notes: creditNotes,
      linked_refunds: refunds,
      payment_history: timeline,
      created_at: inv.created_at,
    };
  });

  // 2. Fetch standalone Account Payments (where invoice_id IS NULL AND linked_invoice_id IS NULL)
  let standaloneResults: any[] = [];
  if (!invoice_id) {
    const hasPayCustSnap = await db.schema.hasColumn('customer_payments', 'customer_name_snapshot');
    const standaloneQuery = db('customer_payments as p')
      .leftJoin('customers as c', 'p.customer_id', 'c.id')
      .modify((qb) => {
        if (hasCustContraCols) {
          qb.leftJoin('suppliers as cs', 'p.contra_supplier_id', 'cs.id');
        }
      })
      .whereNull('p.invoice_id')
      .whereNull('p.linked_invoice_id')
      .whereNotIn('p.cheque_status', ['BOUNCED', 'FAILED'])
      .modify((qb) => {
        if (customer_id) qb.where('p.customer_id', customer_id);
        if (search) {
          qb.where((inner) => {
            inner.whereILike('p.payment_number', `%${search}%`)
                 .orWhereILike('c.name', `%${search}%`)
                 .orWhereILike('c.code', `%${search}%`);
            if (hasPayCustSnap) inner.orWhereILike('p.customer_name_snapshot', `%${search}%`);
          });
        }
      })
      .select(
        'p.id',
        'p.payment_number',
        'p.payment_date',
        'p.payment_method',
        'p.amount',
        'p.notes',
        'p.cheque_number',
        'p.cheque_bank_name',
        'p.cheque_due_date',
        'p.cheque_status',
        'p.created_at',
        'p.customer_id as customer_id',
        hasPayCustSnap ? db.raw("COALESCE(c.name, p.customer_name_snapshot, 'Deleted Customer') as customer_name") : 'c.name as customer_name',
        'c.code as customer_code',
        'c.city as city',
        'c.city as customer_city',
        ...(hasCustContraCols
          ? [
              'p.contra_supplier_id',
              'p.counterparty_name',
              'p.counterparty_city',
              'cs.name as cs_name',
              'cs.city as cs_city',
            ]
          : [])
      )
      .orderBy('p.created_at', 'desc');

    const standalonePayments = await enrichCustomerContraRows(await standaloneQuery, db);

    standaloneResults = standalonePayments.map((p: any) => {
      const amt = Number(p.amount || 0);
      const isRefund = p.payment_method === 'CASH_REFUND' || amt < 0;
      const historyItem = {
        id: p.id,
        type: isRefund ? 'REFUND' : 'PAYMENT',
        payment_no: p.payment_number,
        payment_number: p.payment_number,
        date: p.payment_date,
        payment_date: p.payment_date,
        method: p.payment_method,
        payment_method: p.payment_method,
        amount: Math.abs(amt),
        notes: p.notes,
        contra_supplier_id: p.contra_supplier_id || null,
        counterparty_name: p.counterparty_name || null,
        counterparty_city: p.counterparty_city || null,
        supplier_name: p.supplier_name || null,
        supplier_city: p.supplier_city || null,
        cheque_number: p.cheque_number,
        cheque_bank_name: p.cheque_bank_name,
        cheque_due_date: p.cheque_due_date,
        cheque_status: p.cheque_status,
        polarity: isRefund ? 'NEGATIVE' : 'POSITIVE',
        display_type: isRefund ? 'Cash Refunded to Customer' : 'Payment Received',
        created_at: p.created_at,
      };

      return {
        id: p.id,
        sales_id: p.id,
        invoice_id: null,
        parent_invoice_id: null,
        invoice_number: isRefund ? 'Cash Refund' : 'Account Payment',
        invoice_type: isRefund ? 'CASH_REFUND' : 'ACCOUNT_PAYMENT',
        type: isRefund ? 'CASH_REFUND' : 'ACCOUNT_PAYMENT',
        payment_method: p.payment_method,
        customer_id: p.customer_id,
        customer_name: p.customer_name,
        customer_code: p.customer_code,
        city: p.city || null,
        customer_city: p.customer_city || null,
        original_total: 0,
        invoice_total_amount: 0,
        total_paid: Math.round(amt * 100) / 100,
        total_paid_against_invoice: Math.round(amt * 100) / 100,
        invoice_status: isRefund ? 'REFUND' : 'ACCOUNT_PAYMENT',
        line_items: [],
        linked_credit_notes: [],
        linked_refunds: isRefund ? [historyItem] : [],
        payment_history: [historyItem],
        created_at: p.created_at,
      };
    });
  }

  // Combine invoices and standalone payments, sorted newest first
  const combined = [...invoiceResults, ...standaloneResults].sort(
    (a, b) => new Date(b.created_at || Date.now()).getTime() - new Date(a.created_at || Date.now()).getTime()
  );

  return combined;
}

export async function findPaymentById(id: string) {
  const hasCustContraCols = await db.schema.hasColumn('customer_payments', 'contra_supplier_id');
  const hasPayCustSnap = await db.schema.hasColumn('customer_payments', 'customer_name_snapshot');
  const row = await db('customer_payments as cp')
    .leftJoin('customers as c', 'cp.customer_id', 'c.id')
    .leftJoin('sales_invoices as si', 'cp.invoice_id', 'si.id')
    .modify((qb: Knex.QueryBuilder) => {
      if (hasCustContraCols) {
        qb.leftJoin('suppliers as cs', 'cp.contra_supplier_id', 'cs.id');
      }
    })
    .where('cp.id', id)
    .select(
      'cp.*',
      hasPayCustSnap ? db.raw("COALESCE(c.name, cp.customer_name_snapshot, 'Deleted Customer') as customer_name") : 'c.name as customer_name',
      hasPayCustSnap ? db.raw('COALESCE(c.city, cp.customer_city_snapshot) as customer_city') : 'c.city as customer_city',
      'si.invoice_number as sales_invoice_number',
      ...(hasCustContraCols ? ['cs.name as cs_name', 'cs.city as cs_city'] : [])
    )
    .first();

  if (!row) return undefined;
  const [enriched] = await enrichCustomerContraRows([row], db);
  return enriched;
}

async function findCustomerPaymentByIdInTrx(trx: Knex.Transaction | Knex, id: string) {
  const hasCustContraCols = await trx.schema.hasColumn('customer_payments', 'contra_supplier_id');
  const hasPayCustSnap = await trx.schema.hasColumn('customer_payments', 'customer_name_snapshot');
  const row = await trx('customer_payments as cp')
    .leftJoin('customers as c', 'cp.customer_id', 'c.id')
    .leftJoin('sales_invoices as si', 'cp.invoice_id', 'si.id')
    .modify((qb: Knex.QueryBuilder) => {
      if (hasCustContraCols) {
        qb.leftJoin('suppliers as cs', 'cp.contra_supplier_id', 'cs.id');
      }
    })
    .where('cp.id', id)
    .select(
      'cp.*',
      hasPayCustSnap ? db.raw("COALESCE(c.name, cp.customer_name_snapshot, 'Deleted Customer') as customer_name") : 'c.name as customer_name',
      hasPayCustSnap ? db.raw('COALESCE(c.city, cp.customer_city_snapshot) as customer_city') : 'c.city as customer_city',
      'si.invoice_number as sales_invoice_number',
      ...(hasCustContraCols ? ['cs.name as cs_name', 'cs.city as cs_city'] : [])
    )
    .first();
  if (!row) return undefined;
  const [enriched] = await enrichCustomerContraRows([row], trx);
  return enriched;
}

export async function updatePayment(paymentId: string, input: UpdatePaymentInput, userId?: string) {
  return await db.transaction(async (trx: Knex.Transaction) => {
    const oldPay = await trx('customer_payments').where('id', paymentId).forUpdate().first();
    if (!oldPay) {
      throw new NotFoundError('Customer payment');
    }

    const oldAmt = Number(oldPay.amount || 0);
    if (oldPay.payment_type === 'CASH_REFUND' || oldAmt < 0) {
      throw new ValidationError('Cash refund vouchers cannot be edited directly. Delete and re-issue if needed.');
    }

    const affectedSalesInvoiceIds = new Set<string>();
    if (oldPay.invoice_id) affectedSalesInvoiceIds.add(oldPay.invoice_id);
    if (oldPay.linked_invoice_id) affectedSalesInvoiceIds.add(oldPay.linked_invoice_id);

    const hasAllocTable = await trx.schema.hasTable('payment_allocations');
    if (hasAllocTable) {
      const oldAllocs = await trx('payment_allocations').where('payment_id', paymentId).select('invoice_id');
      for (const a of oldAllocs) if (a.invoice_id) affectedSalesInvoiceIds.add(a.invoice_id);
      await trx('payment_allocations').where('payment_id', paymentId).delete();
    }

    for (const invId of affectedSalesInvoiceIds) {
      await reconcileSalesInvoiceStatus(trx, invId);
    }

    // Reverse old liquidity & PDC side effects
    const oldMethodUpper = String(oldPay.payment_method || 'CASH').toUpperCase();
    const oldWasBankFlow =
      Boolean(oldPay.bank_account_id) &&
      (oldMethodUpper === 'BANK' ||
        oldMethodUpper === 'BANK_TRANSFER' ||
        ((oldMethodUpper === 'CHEQUE' || oldMethodUpper === 'PDC') && oldPay.cheque_status === 'CLEARED'));

    if (oldWasBankFlow && oldAmt !== 0) {
      await trx('bank_accounts').where('id', oldPay.bank_account_id).decrement('current_balance', oldAmt);
    }

    const hasCdl = await trx.schema.hasTable('cash_drawer_ledger');
    if (hasCdl) {
      await trx('cash_drawer_ledger').where('reference_id', oldPay.id).delete();
    }
    const hasBankTx = await trx.schema.hasTable('bank_transactions');
    if (hasBankTx) {
      await trx('bank_transactions').where('reference_id', oldPay.id).delete();
    }
    const hasIncomingPdcs = await trx.schema.hasTable('incoming_pdcs');
    if (hasIncomingPdcs) {
      await trx('incoming_pdcs').where('payment_id', oldPay.id).delete();
    }

    const isOldDirect = oldMethodUpper === 'DIRECT_TO_SUPPLIER';
    const newMethod = String(input.payment_method || oldPay.payment_method || 'CASH').toUpperCase();
    const isNewDirect = newMethod === 'DIRECT_TO_SUPPLIER';
    const newAmount = input.amount !== undefined ? Math.round(Number(input.amount) * 100) / 100 : oldAmt;
    if (newAmount <= 0) {
      throw new ValidationError('Amount must be greater than 0');
    }
    const newDate = input.payment_date ?? oldPay.payment_date;
    const newInvoiceId = input.invoice_id !== undefined ? input.invoice_id : oldPay.invoice_id;
    if (newInvoiceId) affectedSalesInvoiceIds.add(newInvoiceId);

    const isCash = newMethod === 'CASH';
    const isBank = newMethod === 'BANK' || newMethod === 'BANK_TRANSFER';
    const isCheque = newMethod === 'CHEQUE' || newMethod === 'PDC';
    const newChequeStatus = isNewDirect
      ? 'CLEARED'
      : isCheque
        ? (input.cheque_status ?? oldPay.cheque_status ?? 'PENDING')
        : 'CLEARED';
    const newBankId = isCash || isNewDirect
      ? null
      : (input.bank_account_id !== undefined ? input.bank_account_id : oldPay.bank_account_id);

    const hasCustContraCols = await trx.schema.hasColumn('customer_payments', 'contra_supplier_id');
    const mirroredSuppPay = isOldDirect ? await findMatchingSupplierContraPayment(trx, oldPay) : null;
    const custRow = await trx('customers').where({ id: oldPay.customer_id }).select('id', 'name', 'city').first();
    const customerLabel = formatCounterpartyLabel(custRow?.name, custRow?.city);

    let contraSupplierId: string | null = null;
    let contraSupplierName: string | null = null;
    let contraSupplierCity: string | null = null;

    if (isNewDirect) {
      contraSupplierId = input.supplier_id !== undefined
        ? (input.supplier_id || null)
        : (oldPay.contra_supplier_id || mirroredSuppPay?.supplier_id || null);

      if (!contraSupplierId) {
        throw new ValidationError('Target supplier is required for Direct to Supplier payment');
      }

      const suppRow = await trx('suppliers')
        .where({ id: contraSupplierId })
        .select('id', 'name', 'city')
        .first();
      if (!suppRow) {
        throw new NotFoundError('Target supplier');
      }
      contraSupplierName = suppRow.name || null;
      contraSupplierCity = suppRow.city || null;

      const suppLabel = formatCounterpartyLabel(contraSupplierName, contraSupplierCity);
      const rawNotes = input.notes !== undefined ? input.notes : oldPay.notes;
      const cleanedNotes = cleanContraNotes(rawNotes, 'DIRECT_TO_SUPPLIER', contraSupplierName, contraSupplierCity);
      const finalNotes = cleanedNotes || (suppLabel ? `Direct payment sent to ${suppLabel}` : oldPay.notes);

      const updateFields: Record<string, any> = {
        invoice_id: newInvoiceId || null,
        payment_date: newDate,
        amount: newAmount,
        payment_method: 'DIRECT_TO_SUPPLIER',
        bank_account_id: null,
        cheque_number: null,
        cheque_bank_name: null,
        cheque_due_date: null,
        cheque_status: 'CLEARED',
        notes: finalNotes,
        updated_at: new Date(),
      };
      if (hasCustContraCols) {
        updateFields.contra_supplier_id = contraSupplierId;
        updateFields.counterparty_name = contraSupplierName;
        updateFields.counterparty_city = contraSupplierCity;
      }

      await trx('customer_payments').where('id', paymentId).update(updateFields);

      // Update or create mirrored CONTRA_CUSTOMER row in supplier_payments
      const hasSuppContraCols = await trx.schema.hasColumn('supplier_payments', 'contra_customer_id');
      if (mirroredSuppPay) {
        const invTagMatch = String(mirroredSuppPay.notes || '').match(/\(Invoice #[^)]+\)/i);
        const mirroredNotes = input.notes !== undefined
          ? (input.notes || `Direct settlement received from ${customerLabel || 'Customer'}${invTagMatch ? ` ${invTagMatch[0]}` : ''}`)
          : cleanContraNotes(mirroredSuppPay.notes, 'CONTRA_CUSTOMER', custRow?.name, custRow?.city) ||
            `Direct settlement received from ${customerLabel || 'Customer'}${invTagMatch ? ` ${invTagMatch[0]}` : ''}`;

        const suppUpdate: Record<string, any> = {
          supplier_id: contraSupplierId,
          payment_date: newDate,
          amount: newAmount,
          notes: mirroredNotes,
          updated_at: new Date(),
        };
        if (hasSuppContraCols) {
          suppUpdate.contra_customer_id = oldPay.customer_id;
          suppUpdate.counterparty_name = custRow?.name || null;
          suppUpdate.counterparty_city = custRow?.city || null;
        }
        await trx('supplier_payments').where('id', mirroredSuppPay.id).update(suppUpdate);
        if (mirroredSuppPay.purchase_invoice_id) {
          await reconcilePurchaseInvoiceStatus(trx, mirroredSuppPay.purchase_invoice_id);
        }
      } else {
        await recordDirectToSupplierContraPayment(trx, {
          supplierId: contraSupplierId,
          amount: newAmount,
          paymentDate: newDate,
          notes: `Direct settlement received from ${customerLabel || 'Customer'}`,
          userId: userId || oldPay.created_by || null,
          customerId: oldPay.customer_id,
          customerName: custRow?.name || null,
          customerCity: custRow?.city || null,
        });
      }
    } else {
      // If previously DIRECT_TO_SUPPLIER and now non-contra, remove mirrored supplier_payments row
      if (mirroredSuppPay) {
        const suppInvIds = new Set<string>();
        if (mirroredSuppPay.purchase_invoice_id) suppInvIds.add(mirroredSuppPay.purchase_invoice_id);
        const hasSuppAlloc = await trx.schema.hasTable('supplier_payment_allocations');
        if (hasSuppAlloc) {
          const sAllocs = await trx('supplier_payment_allocations').where('payment_id', mirroredSuppPay.id).select('purchase_invoice_id');
          for (const a of sAllocs) if (a.purchase_invoice_id) suppInvIds.add(a.purchase_invoice_id);
          await trx('supplier_payment_allocations').where('payment_id', mirroredSuppPay.id).delete();
        }
        await trx('supplier_payments').where('id', mirroredSuppPay.id).delete();
        for (const pInvId of suppInvIds) {
          await reconcilePurchaseInvoiceStatus(trx, pInvId);
        }
      }

      const nextPaymentType = newInvoiceId
        ? 'INVOICE_SETTLEMENT'
        : (oldPay.payment_type === 'ADVANCE_DEPOSIT' ? 'ADVANCE_DEPOSIT' : 'INVOICE_SETTLEMENT');

      const updateFields: Record<string, any> = {
        invoice_id: newInvoiceId || null,
        payment_date: newDate,
        amount: newAmount,
        payment_method: newMethod,
        bank_account_id: newBankId,
        notes: input.notes !== undefined ? (input.notes || null) : oldPay.notes,
        cheque_number: isCheque ? (input.cheque_number ?? oldPay.cheque_number ?? null) : null,
        cheque_bank_name: isCheque ? (input.cheque_bank_name ?? oldPay.cheque_bank_name ?? null) : null,
        cheque_due_date: isCheque ? (input.cheque_due_date ?? oldPay.cheque_due_date ?? null) : null,
        cheque_status: newChequeStatus,
        payment_type: nextPaymentType,
        updated_at: new Date(),
      };
      if (hasCustContraCols) {
        updateFields.contra_supplier_id = null;
        updateFields.counterparty_name = null;
        updateFields.counterparty_city = null;
      }

      await trx('customer_payments').where('id', paymentId).update(updateFields);

      if (isCheque && hasIncomingPdcs) {
        await trx('incoming_pdcs').insert({
          payment_id: oldPay.id,
          customer_id: oldPay.customer_id,
          destination_bank_account_id: newBankId || null,
          cheque_number: input.cheque_number || oldPay.cheque_number || 'CHQ-UNKNOWN',
          cheque_bank_name: input.cheque_bank_name || oldPay.cheque_bank_name || 'Customer Bank',
          cheque_due_date: input.cheque_due_date || oldPay.cheque_due_date || newDate,
          amount: newAmount,
          status: newChequeStatus,
          notes: input.notes !== undefined ? (input.notes || null) : oldPay.notes,
          created_by: userId || oldPay.created_by || null,
        });
      }

      if (isCash && hasCdl) {
        await trx('cash_drawer_ledger').insert({
          type: 'INFLOW',
          amount: newAmount,
          reference_id: oldPay.id,
          description: `Customer Cash Payment (${oldPay.payment_number})`,
          transaction_date: newDate,
          created_by: userId || oldPay.created_by || null,
        });
      } else if ((isBank || (isCheque && newChequeStatus === 'CLEARED')) && newBankId) {
        await trx('bank_accounts').where('id', newBankId).increment('current_balance', newAmount);
        if (hasBankTx) {
          await trx('bank_transactions').insert({
            bank_account_id: newBankId,
            transaction_type: 'DEPOSIT',
            type: 'INFLOW',
            amount: newAmount,
            source_type: 'PAYMENT',
            source: 'PAYMENT',
            reference_id: oldPay.id,
            description: `Customer Bank Payment (${oldPay.payment_number})`,
            transaction_date: newDate,
            category: 'SALES',
            created_by: userId || oldPay.created_by || null,
          });
        }
      }
    }

    if (newInvoiceId || (oldPay.payment_type !== 'ADVANCE_DEPOSIT' && isNewDirect) || oldPay.payment_type === 'INVOICE_SETTLEMENT') {
      await allocatePaymentToInvoices(trx, paymentId, newAmount, oldPay.customer_id, newInvoiceId);
    }

    for (const invId of affectedSalesInvoiceIds) {
      await reconcileSalesInvoiceStatus(trx, invId);
    }

    return await findCustomerPaymentByIdInTrx(trx, paymentId);
  });
}

export async function deletePayment(paymentId: string) {
  return await db.transaction(async (trx: Knex.Transaction) => {
    const oldPay = await trx('customer_payments').where('id', paymentId).forUpdate().first();
    if (!oldPay) {
      throw new NotFoundError('Customer payment');
    }

    const oldAmt = Number(oldPay.amount || 0);
    const affectedSalesInvoiceIds = new Set<string>();
    if (oldPay.invoice_id) affectedSalesInvoiceIds.add(oldPay.invoice_id);
    if (oldPay.linked_invoice_id) affectedSalesInvoiceIds.add(oldPay.linked_invoice_id);

    const hasAllocTable = await trx.schema.hasTable('payment_allocations');
    if (hasAllocTable) {
      const oldAllocs = await trx('payment_allocations').where('payment_id', paymentId).select('invoice_id');
      for (const a of oldAllocs) if (a.invoice_id) affectedSalesInvoiceIds.add(a.invoice_id);
      await trx('payment_allocations').where('payment_id', paymentId).delete();
    }

    const hasIncomingPdcs = await trx.schema.hasTable('incoming_pdcs');
    if (hasIncomingPdcs) {
      await trx('incoming_pdcs').where('payment_id', paymentId).delete();
    }

    // Reverse liquidity side effects
    const oldMethodUpper = String(oldPay.payment_method || 'CASH').toUpperCase();
    const oldWasBankFlow =
      Boolean(oldPay.bank_account_id) &&
      (oldMethodUpper === 'BANK' ||
        oldMethodUpper === 'BANK_TRANSFER' ||
        ((oldMethodUpper === 'CHEQUE' || oldMethodUpper === 'PDC') && oldPay.cheque_status === 'CLEARED'));

    if (oldWasBankFlow && oldAmt !== 0) {
      await trx('bank_accounts').where('id', oldPay.bank_account_id).decrement('current_balance', oldAmt);
    }

    const hasCdl = await trx.schema.hasTable('cash_drawer_ledger');
    if (hasCdl) {
      await trx('cash_drawer_ledger').where('reference_id', oldPay.id).delete();
    }
    const hasBankTx = await trx.schema.hasTable('bank_transactions');
    if (hasBankTx) {
      await trx('bank_transactions').where('reference_id', oldPay.id).delete();
    }

    let matchedCounterpartySupplierId: string | null = oldPay.contra_supplier_id || null;
    if (oldMethodUpper === 'DIRECT_TO_SUPPLIER') {
      const mirroredSuppPay = await findMatchingSupplierContraPayment(trx, oldPay);
      if (mirroredSuppPay) {
        matchedCounterpartySupplierId = mirroredSuppPay.supplier_id;
        const suppInvIds = new Set<string>();
        if (mirroredSuppPay.purchase_invoice_id) suppInvIds.add(mirroredSuppPay.purchase_invoice_id);
        const hasSuppAlloc = await trx.schema.hasTable('supplier_payment_allocations');
        if (hasSuppAlloc) {
          const sAllocs = await trx('supplier_payment_allocations').where('payment_id', mirroredSuppPay.id).select('purchase_invoice_id');
          for (const a of sAllocs) if (a.purchase_invoice_id) suppInvIds.add(a.purchase_invoice_id);
          await trx('supplier_payment_allocations').where('payment_id', mirroredSuppPay.id).delete();
        }
        await trx('supplier_payments').where('id', mirroredSuppPay.id).delete();
        for (const pInvId of suppInvIds) {
          await reconcilePurchaseInvoiceStatus(trx, pInvId);
        }
      }
    }

    await trx('customer_payments').where('id', paymentId).delete();

    for (const invId of affectedSalesInvoiceIds) {
      await reconcileSalesInvoiceStatus(trx, invId);
    }

    return {
      deletedId: paymentId,
      customer_id: oldPay.customer_id,
      contra_supplier_id: matchedCounterpartySupplierId,
    };
  });
}

export async function createRefund(data: { customer_id: string; amount: number; source: string; notes?: string; linked_invoice_id?: string | null }, userId?: string) {
  return await db.transaction(async (trx) => {
    const paymentNumber = await generateNextPaymentNumber();
    const isCashDrawer = data.source === 'CASH_DRAWER';
    const isBank = !isCashDrawer && data.source;

    const [payment] = await trx('customer_payments').insert({
      customer_id: data.customer_id,
      invoice_id: data.linked_invoice_id || null,
      payment_number: paymentNumber,
      payment_date: new Date().toISOString().split('T')[0],
      amount: data.amount,
      payment_method: isCashDrawer ? 'CASH_REFUND' : 'BANK_TRANSFER',
      bank_account_id: isBank ? data.source : null,
      notes: data.notes || 'Customer Cash Refund from Advance Wallet',
      cheque_status: 'CLEARED',
      created_by: userId || null,
    }).returning('*');

    return payment;
  });
}
