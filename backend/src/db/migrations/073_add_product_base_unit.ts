import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  const hasBaseUnit = await knex.schema.hasColumn('products', 'base_unit');
  if (!hasBaseUnit) {
    await knex.schema.alterTable('products', (table) => {
      table.string('base_unit', 20).notNullable().defaultTo('KG');
    });
  }

  await knex('products')
    .whereNull('base_unit')
    .orWhereRaw("TRIM(base_unit) = ''")
    .update({ base_unit: 'KG' });

  await knex('products')
    .whereRaw("UPPER(TRIM(base_unit)) IN ('PCS', 'PC', 'PIECE', 'PIECES')")
    .update({ base_unit: 'PCS' });

  await knex('products')
    .whereRaw("UPPER(TRIM(base_unit)) NOT IN ('KG', 'PCS')")
    .update({ base_unit: 'KG' });
}

export async function down(_knex: Knex): Promise<void> {
  // base_unit is also referenced by 017_add_unit_conversion_fields.ts; keep column safe on down
}
