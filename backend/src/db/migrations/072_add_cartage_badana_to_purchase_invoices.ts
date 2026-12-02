import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  const hasCartageBadana = await knex.schema.hasColumn('purchase_invoices', 'cartage_badana');
  if (!hasCartageBadana) {
    await knex.schema.alterTable('purchase_invoices', (table) => {
      table.decimal('cartage_badana', 14, 2).notNullable().defaultTo(0);
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  const hasCartageBadana = await knex.schema.hasColumn('purchase_invoices', 'cartage_badana');
  if (hasCartageBadana) {
    await knex.schema.alterTable('purchase_invoices', (table) => {
      table.dropColumn('cartage_badana');
    });
  }
}
