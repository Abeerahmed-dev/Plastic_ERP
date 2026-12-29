import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  // 1. Add soft-delete columns to customers
  const hasCustIsDeleted = await knex.schema.hasColumn('customers', 'is_deleted');
  if (!hasCustIsDeleted) {
    await knex.schema.alterTable('customers', (table) => {
      table.boolean('is_deleted').notNullable().defaultTo(false);
      table.timestamp('deleted_at', { useTz: true }).nullable();
      table.string('deleted_by', 150).nullable();
      table.jsonb('deleted_snapshot').nullable();
      table.index('is_deleted');
    });
  }

  // 2. Add soft-delete columns to suppliers
  const hasSuppIsDeleted = await knex.schema.hasColumn('suppliers', 'is_deleted');
  if (!hasSuppIsDeleted) {
    await knex.schema.alterTable('suppliers', (table) => {
      table.boolean('is_deleted').notNullable().defaultTo(false);
      table.timestamp('deleted_at', { useTz: true }).nullable();
      table.string('deleted_by', 150).nullable();
      table.jsonb('deleted_snapshot').nullable();
      table.index('is_deleted');
    });
  }

  // 3. Preserve snapshots & allow NULL customer_id on sales_invoices
  const hasSalesCustSnapshot = await knex.schema.hasColumn('sales_invoices', 'customer_name_snapshot');
  if (!hasSalesCustSnapshot) {
    await knex.schema.alterTable('sales_invoices', (table) => {
      table.string('customer_code_snapshot', 50).nullable();
      table.string('customer_name_snapshot', 200).nullable();
      table.string('customer_city_snapshot', 150).nullable();
      table.boolean('customer_deleted_permanent').notNullable().defaultTo(false);
    });
  }
  await knex.raw(`
    ALTER TABLE sales_invoices ALTER COLUMN customer_id DROP NOT NULL;
    ALTER TABLE sales_invoices DROP CONSTRAINT IF EXISTS sales_invoices_customer_id_foreign;
    ALTER TABLE sales_invoices
      ADD CONSTRAINT sales_invoices_customer_id_foreign
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL;
  `);

  // 4. Preserve snapshots & allow NULL customer_id on customer_payments
  const hasPayCustSnapshot = await knex.schema.hasColumn('customer_payments', 'customer_name_snapshot');
  if (!hasPayCustSnapshot) {
    await knex.schema.alterTable('customer_payments', (table) => {
      table.string('customer_code_snapshot', 50).nullable();
      table.string('customer_name_snapshot', 200).nullable();
      table.string('customer_city_snapshot', 150).nullable();
      table.boolean('customer_deleted_permanent').notNullable().defaultTo(false);
    });
  }
  await knex.raw(`
    ALTER TABLE customer_payments ALTER COLUMN customer_id DROP NOT NULL;
    ALTER TABLE customer_payments DROP CONSTRAINT IF EXISTS customer_payments_customer_id_foreign;
    ALTER TABLE customer_payments
      ADD CONSTRAINT customer_payments_customer_id_foreign
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL;
  `);

  // 5. Preserve snapshots & allow NULL supplier_id on purchase_invoices
  const hasPurchSuppSnapshot = await knex.schema.hasColumn('purchase_invoices', 'supplier_name_snapshot');
  if (!hasPurchSuppSnapshot) {
    await knex.schema.alterTable('purchase_invoices', (table) => {
      table.string('supplier_code_snapshot', 50).nullable();
      table.string('supplier_name_snapshot', 200).nullable();
      table.string('supplier_city_snapshot', 150).nullable();
      table.boolean('supplier_deleted_permanent').notNullable().defaultTo(false);
    });
  }
  await knex.raw(`
    ALTER TABLE purchase_invoices ALTER COLUMN supplier_id DROP NOT NULL;
    ALTER TABLE purchase_invoices DROP CONSTRAINT IF EXISTS purchase_invoices_supplier_id_foreign;
    ALTER TABLE purchase_invoices
      ADD CONSTRAINT purchase_invoices_supplier_id_foreign
      FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL;
  `);

  // 6. Preserve snapshots & allow NULL supplier_id on supplier_payments
  const hasSuppPaySnapshot = await knex.schema.hasColumn('supplier_payments', 'supplier_name_snapshot');
  if (!hasSuppPaySnapshot) {
    await knex.schema.alterTable('supplier_payments', (table) => {
      table.string('supplier_code_snapshot', 50).nullable();
      table.string('supplier_name_snapshot', 200).nullable();
      table.string('supplier_city_snapshot', 150).nullable();
      table.boolean('supplier_deleted_permanent').notNullable().defaultTo(false);
    });
  }
  await knex.raw(`
    ALTER TABLE supplier_payments ALTER COLUMN supplier_id DROP NOT NULL;
    ALTER TABLE supplier_payments DROP CONSTRAINT IF EXISTS supplier_payments_supplier_id_foreign;
    ALTER TABLE supplier_payments
      ADD CONSTRAINT supplier_payments_supplier_id_foreign
      FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('customers', (table) => {
    table.dropColumn('is_deleted');
    table.dropColumn('deleted_at');
    table.dropColumn('deleted_by');
    table.dropColumn('deleted_snapshot');
  });
  await knex.schema.alterTable('suppliers', (table) => {
    table.dropColumn('is_deleted');
    table.dropColumn('deleted_at');
    table.dropColumn('deleted_by');
    table.dropColumn('deleted_snapshot');
  });
}
