import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  const hasCustLedgerNote = await knex.schema.hasColumn('customers', 'ledger_note');
  if (!hasCustLedgerNote) {
    await knex.schema.alterTable('customers', (table) => {
      table.text('ledger_note').nullable();
    });
  }

  const hasSuppLedgerNote = await knex.schema.hasColumn('suppliers', 'ledger_note');
  if (!hasSuppLedgerNote) {
    await knex.schema.alterTable('suppliers', (table) => {
      table.text('ledger_note').nullable();
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  const hasCustLedgerNote = await knex.schema.hasColumn('customers', 'ledger_note');
  if (hasCustLedgerNote) {
    await knex.schema.alterTable('customers', (table) => {
      table.dropColumn('ledger_note');
    });
  }

  const hasSuppLedgerNote = await knex.schema.hasColumn('suppliers', 'ledger_note');
  if (hasSuppLedgerNote) {
    await knex.schema.alterTable('suppliers', (table) => {
      table.dropColumn('ledger_note');
    });
  }
}
