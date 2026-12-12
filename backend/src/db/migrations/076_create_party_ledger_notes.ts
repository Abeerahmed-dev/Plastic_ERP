import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  const exists = await knex.schema.hasTable('party_ledger_notes');
  if (!exists) {
    await knex.schema.createTable('party_ledger_notes', (table) => {
      table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
      table.string('entity_type', 20).notNullable(); // 'customer' | 'supplier'
      table.uuid('entity_id').notNullable();
      table.date('note_date').notNullable().defaultTo(knex.fn.now());
      table.text('note').notNullable();
      table.uuid('created_by').nullable();
      table.timestamps(true, true);

      table.index(['entity_type', 'entity_id']);
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('party_ledger_notes');
}
