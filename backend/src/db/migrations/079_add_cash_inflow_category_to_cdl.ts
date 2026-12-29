import { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  const hasCategory = await knex.schema.hasColumn('cash_drawer_ledger', 'inflow_category');
  const hasUpdatedBy = await knex.schema.hasColumn('cash_drawer_ledger', 'updated_by');
  const hasCreatedByLabel = await knex.schema.hasColumn('cash_drawer_ledger', 'created_by_label');

  await knex.schema.alterTable('cash_drawer_ledger', (table) => {
    if (!hasCategory) {
      table.string('inflow_category', 100).nullable();
    }
    if (!hasUpdatedBy) {
      table.string('updated_by', 150).nullable();
    }
    if (!hasCreatedByLabel) {
      table.string('created_by_label', 150).nullable();
    }
  });
}

export async function down(knex: Knex): Promise<void> {
  const hasCategory = await knex.schema.hasColumn('cash_drawer_ledger', 'inflow_category');
  const hasUpdatedBy = await knex.schema.hasColumn('cash_drawer_ledger', 'updated_by');
  const hasCreatedByLabel = await knex.schema.hasColumn('cash_drawer_ledger', 'created_by_label');

  await knex.schema.alterTable('cash_drawer_ledger', (table) => {
    if (hasCategory) table.dropColumn('inflow_category');
    if (hasUpdatedBy) table.dropColumn('updated_by');
    if (hasCreatedByLabel) table.dropColumn('created_by_label');
  });
}
