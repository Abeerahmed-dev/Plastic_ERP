import type { Knex } from 'knex';

function formatCounterpartyLabel(name?: string | null, city?: string | null): string {
  const cleanName = (name || '').trim();
  const cleanCity = (city || '').trim();
  if (!cleanName) return '';
  return cleanCity ? `${cleanName} (${cleanCity})` : cleanName;
}

export async function up(knex: Knex): Promise<void> {
  // 1. Add counterparty linkage & snapshot columns to customer_payments
  const hasCustContraSupplierId = await knex.schema.hasColumn('customer_payments', 'contra_supplier_id');
  const hasCustCounterpartyName = await knex.schema.hasColumn('customer_payments', 'counterparty_name');
  const hasCustCounterpartyCity = await knex.schema.hasColumn('customer_payments', 'counterparty_city');

  if (!hasCustContraSupplierId || !hasCustCounterpartyName || !hasCustCounterpartyCity) {
    await knex.schema.alterTable('customer_payments', (table) => {
      if (!hasCustContraSupplierId) {
        table
          .uuid('contra_supplier_id')
          .nullable()
          .references('id')
          .inTable('suppliers')
          .onDelete('SET NULL');
      }
      if (!hasCustCounterpartyName) {
        table.string('counterparty_name', 255).nullable();
      }
      if (!hasCustCounterpartyCity) {
        table.string('counterparty_city', 255).nullable();
      }
    });
  }

  // 2. Add counterparty linkage & snapshot columns to supplier_payments
  const hasSuppContraCustomerId = await knex.schema.hasColumn('supplier_payments', 'contra_customer_id');
  const hasSuppCounterpartyName = await knex.schema.hasColumn('supplier_payments', 'counterparty_name');
  const hasSuppCounterpartyCity = await knex.schema.hasColumn('supplier_payments', 'counterparty_city');

  if (!hasSuppContraCustomerId || !hasSuppCounterpartyName || !hasSuppCounterpartyCity) {
    await knex.schema.alterTable('supplier_payments', (table) => {
      if (!hasSuppContraCustomerId) {
        table
          .uuid('contra_customer_id')
          .nullable()
          .references('id')
          .inTable('customers')
          .onDelete('SET NULL');
      }
      if (!hasSuppCounterpartyName) {
        table.string('counterparty_name', 255).nullable();
      }
      if (!hasSuppCounterpartyCity) {
        table.string('counterparty_city', 255).nullable();
      }
    });
  }

  // 3. Backfill legacy CONTRA_CUSTOMER rows on supplier_payments
  const legacyContraSupplierRows = await knex('supplier_payments')
    .where('payment_method', 'CONTRA_CUSTOMER')
    .select('id', 'notes', 'amount', 'payment_date', 'contra_customer_id', 'counterparty_name', 'counterparty_city');

  for (const row of legacyContraSupplierRows) {
    const notesStr = String(row.notes || '');
    let resolvedCustomer: { id: string; name: string; city: string | null } | null = null;

    if (row.contra_customer_id) {
      resolvedCustomer = await knex('customers')
        .where({ id: row.contra_customer_id })
        .select('id', 'name', 'city')
        .first() || null;
    }

    // Check legacy raw UUID note: "Direct settlement received from customer ID: <uuid>"
    const uuidMatch = notesStr.match(/customer ID:\s*([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/i);
    if (!resolvedCustomer && uuidMatch) {
      resolvedCustomer = await knex('customers')
        .where({ id: uuidMatch[1] })
        .select('id', 'name', 'city')
        .first() || null;
    }

    // Check invoice reference in notes: "(Invoice #<invoiceNumber>)"
    const invMatch = notesStr.match(/\(Invoice #([^)]+)\)/i);
    if (!resolvedCustomer && invMatch) {
      const invRow = await knex('sales_invoices as si')
        .join('customers as c', 'si.customer_id', 'c.id')
        .where('si.invoice_number', invMatch[1].trim())
        .select('c.id', 'c.name', 'c.city')
        .first();
      if (invRow) {
        resolvedCustomer = invRow;
      }
    }

    // Check matching unique DIRECT_TO_SUPPLIER customer_payment with same amount & date
    if (!resolvedCustomer) {
      const matchingCustPays = await knex('customer_payments as cp')
        .join('customers as c', 'cp.customer_id', 'c.id')
        .where('cp.payment_method', 'DIRECT_TO_SUPPLIER')
        .where('cp.amount', row.amount)
        .where('cp.payment_date', row.payment_date)
        .select('c.id', 'c.name', 'c.city');
      if (matchingCustPays.length === 1) {
        resolvedCustomer = matchingCustPays[0];
      }
    }

    if (resolvedCustomer) {
      const label = formatCounterpartyLabel(resolvedCustomer.name, resolvedCustomer.city);
      let cleanedNotes = row.notes;
      if (uuidMatch && label) {
        cleanedNotes = notesStr.replace(/Direct settlement received from customer ID:\s*[0-9a-fA-F-]+/i, `Direct settlement received from ${label}`);
      }
      await knex('supplier_payments')
        .where({ id: row.id })
        .update({
          contra_customer_id: resolvedCustomer.id,
          counterparty_name: resolvedCustomer.name,
          counterparty_city: resolvedCustomer.city || null,
          notes: cleanedNotes,
        });
    }
  }

  // 4. Backfill legacy DIRECT_TO_SUPPLIER rows on customer_payments
  const legacyDirectCustRows = await knex('customer_payments')
    .where('payment_method', 'DIRECT_TO_SUPPLIER')
    .select('id', 'invoice_id', 'notes', 'amount', 'payment_date', 'contra_supplier_id', 'counterparty_name', 'counterparty_city');

  for (const row of legacyDirectCustRows) {
    if (row.contra_supplier_id && row.counterparty_name) continue;
    const notesStr = String(row.notes || '');
    let resolvedSupplier: { id: string; name: string; city: string | null } | null = null;

    if (row.contra_supplier_id) {
      resolvedSupplier = await knex('suppliers')
        .where({ id: row.contra_supplier_id })
        .select('id', 'name', 'city')
        .first() || null;
    }

    // Try matching name pattern: "Direct to Supplier - <name> (Invoice #...)" or "POS Direct to Supplier - <name> (Invoice #...)"
    if (!resolvedSupplier) {
      const nameMatch = notesStr.match(/Direct to Supplier\s*-\s*(.+?)(?:\s*\(Invoice #|$)/i);
      if (nameMatch && nameMatch[1]) {
        const candidateName = nameMatch[1].trim();
        const suppMatches = await knex('suppliers')
          .whereRaw('LOWER(TRIM(name)) = ?', [candidateName.toLowerCase()])
          .select('id', 'name', 'city');
        if (suppMatches.length === 1) {
          resolvedSupplier = suppMatches[0];
        }
      }
    }

    // Try matching unique CONTRA_CUSTOMER row in supplier_payments with same amount & payment_date
    if (!resolvedSupplier) {
      const matchingContra = await knex('supplier_payments as sp')
        .join('suppliers as s', 'sp.supplier_id', 's.id')
        .where('sp.payment_method', 'CONTRA_CUSTOMER')
        .where('sp.amount', row.amount)
        .where('sp.payment_date', row.payment_date)
        .select('s.id', 's.name', 's.city');
      if (matchingContra.length === 1) {
        resolvedSupplier = matchingContra[0];
      }
    }

    if (resolvedSupplier) {
      await knex('customer_payments')
        .where({ id: row.id })
        .update({
          contra_supplier_id: resolvedSupplier.id,
          counterparty_name: resolvedSupplier.name,
          counterparty_city: resolvedSupplier.city || null,
        });
    }
  }
}

export async function down(knex: Knex): Promise<void> {
  const hasCustContraSupplierId = await knex.schema.hasColumn('customer_payments', 'contra_supplier_id');
  const hasCustCounterpartyName = await knex.schema.hasColumn('customer_payments', 'counterparty_name');
  const hasCustCounterpartyCity = await knex.schema.hasColumn('customer_payments', 'counterparty_city');
  if (hasCustContraSupplierId || hasCustCounterpartyName || hasCustCounterpartyCity) {
    await knex.schema.alterTable('customer_payments', (table) => {
      if (hasCustContraSupplierId) table.dropColumn('contra_supplier_id');
      if (hasCustCounterpartyName) table.dropColumn('counterparty_name');
      if (hasCustCounterpartyCity) table.dropColumn('counterparty_city');
    });
  }

  const hasSuppContraCustomerId = await knex.schema.hasColumn('supplier_payments', 'contra_customer_id');
  const hasSuppCounterpartyName = await knex.schema.hasColumn('supplier_payments', 'counterparty_name');
  const hasSuppCounterpartyCity = await knex.schema.hasColumn('supplier_payments', 'counterparty_city');
  if (hasSuppContraCustomerId || hasSuppCounterpartyName || hasSuppCounterpartyCity) {
    await knex.schema.alterTable('supplier_payments', (table) => {
      if (hasSuppContraCustomerId) table.dropColumn('contra_customer_id');
      if (hasSuppCounterpartyName) table.dropColumn('counterparty_name');
      if (hasSuppCounterpartyCity) table.dropColumn('counterparty_city');
    });
  }
}
