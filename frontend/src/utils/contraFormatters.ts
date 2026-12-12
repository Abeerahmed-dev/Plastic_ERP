/**
 * Shared formatters for Direct-to-Supplier / Contra-Customer tripartite payments.
 */

export function formatCounterpartyLabel(name?: string | null, city?: string | null): string | null {
  const cleanName = (name || '').trim();
  const cleanCity = (city || '').trim();
  if (!cleanName) return null;
  return cleanCity ? `${cleanName} (${cleanCity})` : cleanName;
}

export function isContraPaymentMethod(paymentMethod?: string | null): boolean {
  const m = String(paymentMethod || '').toUpperCase();
  return m === 'DIRECT_TO_SUPPLIER' || m === 'CONTRA_CUSTOMER';
}

export function resolveContraCounterparty(
  record: any,
  entityType?: 'customer' | 'supplier'
): { name: string | null; city: string | null; label: string | null } {
  if (!record) return { name: null, city: null, label: null };

  const method = String(record.payment_method || record.method || '').toUpperCase();
  const isDirectToSupplier = method === 'DIRECT_TO_SUPPLIER';
  const isContraCustomer = method === 'CONTRA_CUSTOMER';

  let name: string | null = null;
  let city: string | null = null;

  if (isDirectToSupplier || (!isContraCustomer && entityType === 'customer')) {
    name = record.counterparty_name || record.supplier_name || null;
    city = record.counterparty_city ?? record.supplier_city ?? null;
  } else if (isContraCustomer || (!isDirectToSupplier && entityType === 'supplier')) {
    name = record.counterparty_name || record.customer_name || null;
    city = record.counterparty_city ?? record.customer_city ?? null;
  }

  return {
    name: name ? String(name).trim() || null : null,
    city: city ? String(city).trim() || null : null,
    label: formatCounterpartyLabel(name, city),
  };
}

const RAW_CUSTOMER_UUID_REGEX =
  /Direct settlement received from customer ID:\s*[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/i;

export function formatContraNotes(
  notes?: string | null,
  paymentMethod?: string | null,
  counterpartyName?: string | null,
  counterpartyCity?: string | null
): string | null {
  if (!notes) return null;
  const trimmed = String(notes).trim();
  if (!trimmed) return null;

  const label = formatCounterpartyLabel(counterpartyName, counterpartyCity);
  if (RAW_CUSTOMER_UUID_REGEX.test(trimmed)) {
    return trimmed.replace(
      RAW_CUSTOMER_UUID_REGEX,
      label ? `Direct settlement received from ${label}` : 'Direct settlement received from customer'
    );
  }

  const methodUpper = String(paymentMethod || '').toUpperCase();
  if (methodUpper === 'DIRECT_TO_SUPPLIER' && /supplier ID:\s*[0-9a-fA-F-]+/i.test(trimmed)) {
    return trimmed.replace(/supplier ID:\s*[0-9a-fA-F-]+/i, label || 'supplier');
  }

  return trimmed;
}
