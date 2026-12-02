import type { Knex } from 'knex';

export interface DirectToSupplierContraParams {
  supplierId: string;
  amount: number;
  paymentDate: Date | string;
  notes: string;
  userId?: string | null;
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

  await trx('supplier_payments').insert({
    supplier_id: params.supplierId,
    purchase_invoice_id: null,
    payment_number: supplierPaymentNumber,
    payment_date: params.paymentDate,
    amount: params.amount,
    payment_method: 'CONTRA_CUSTOMER',
    payment_type: 'INVOICE_SETTLEMENT',
    bank_account_id: null,
    notes: params.notes,
    cheque_status: 'CLEARED',
    created_by: params.userId || null,
  });

  return supplierPaymentNumber;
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
