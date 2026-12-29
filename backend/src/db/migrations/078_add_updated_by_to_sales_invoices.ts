import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  const hasUpdatedBy = await knex.schema.hasColumn('sales_invoices', 'updated_by');
  if (!hasUpdatedBy) {
    await knex.schema.alterTable('sales_invoices', (table) => {
      table.string('updated_by', 150).nullable();
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  const hasUpdatedBy = await knex.schema.hasColumn('sales_invoices', 'updated_by');
  if (hasUpdatedBy) {
    await knex.schema.alterTable('sales_invoices', (table) => {
      table.dropColumn('updated_by');
    });
  }
}
