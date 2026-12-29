import { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  // Reclassify normal customer payments recorded via "+ Record Payment" without an invoice_id
  // from ADVANCE_DEPOSIT back to INVOICE_SETTLEMENT, preserving genuine "+ Log Advance" deposits.
  await knex('customer_payments')
    .where('payment_type', 'ADVANCE_DEPOSIT')
    .whereRaw("COALESCE(notes, '') NOT ILIKE '%Advance Deposit%'")
    .whereRaw("COALESCE(payment_number, '') NOT ILIKE 'ADV-%'")
    .update({
      payment_type: 'INVOICE_SETTLEMENT',
      updated_at: knex.fn.now(),
    });
}

export async function down(_knex: Knex): Promise<void> {
  // No destructive rollback needed for payment type normalization.
}
