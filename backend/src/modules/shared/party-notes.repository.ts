import db from '../../db/knex';
import { NotFoundError, ValidationError } from '../../shared/errors';

export interface PartyNoteLedgerEntry {
  id: string;
  source: 'INVOICE' | 'MANUAL';
  entity_type: 'customer' | 'supplier';
  entity_id: string;
  date: string;
  invoice_id: string | null;
  invoice_number: string | null;
  note: string;
  created_at: string;
}

export async function getPartyNotesLedger(
  entityType: 'customer' | 'supplier',
  entityId: string
): Promise<PartyNoteLedgerEntry[]> {
  const entries: PartyNoteLedgerEntry[] = [];

  // 1. Invoice-linked & Payment-linked notes
  if (entityType === 'supplier') {
    try {
      const purRows = await db('purchase_invoices')
      .where('supplier_id', entityId)
      .whereNotIn('status', ['CANCELLED', 'VOID'])
      .whereNotNull('notes')
      .whereRaw("TRIM(notes) <> ''")
      .select('id', 'date', 'invoice_number', 'notes', 'created_at');

    for (const r of purRows) {
      entries.push({
        id: `inv-${r.id}`,
        source: 'INVOICE',
        entity_type: 'supplier',
        entity_id: entityId,
        date: r.date ? new Date(r.date).toISOString() : new Date(r.created_at).toISOString(),
        invoice_id: r.id,
        invoice_number: r.invoice_number,
        note: String(r.notes).trim(),
        created_at: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
      });
    }

    const supPayRows = await db('supplier_payments')
      .where('supplier_id', entityId)
      .whereNotNull('notes')
      .whereRaw("TRIM(notes) <> ''")
      .whereRaw("notes NOT ILIKE 'Advance Deposit%'")
      .whereRaw("notes NOT ILIKE 'Direct settlement received from%'")
      .whereRaw("notes NOT ILIKE 'Direct payment sent to%'")
      .select('id', 'payment_date', 'payment_number', 'notes', 'created_at');

    for (const p of supPayRows) {
      entries.push({
        id: `pay-${p.id}`,
        source: 'INVOICE',
        entity_type: 'supplier',
        entity_id: entityId,
        date: p.payment_date ? new Date(p.payment_date).toISOString() : new Date(p.created_at).toISOString(),
        invoice_id: p.id,
        invoice_number: p.payment_number,
        note: String(p.notes).trim(),
        created_at: p.created_at ? new Date(p.created_at).toISOString() : new Date().toISOString(),
      });
    }

    try {
      const advRows = await db('customer_advances')
        .where('customer_id', entityId)
        .whereNotNull('notes')
        .whereRaw("TRIM(notes) <> ''")
        .select('*');

      for (const a of advRows) {
        entries.push({
          id: `adv-${a.id}`,
          source: 'INVOICE',
          entity_type: 'customer',
          entity_id: entityId,
          date: a.date ? new Date(a.date).toISOString() : (a.payment_date ? new Date(a.payment_date).toISOString() : new Date(a.created_at).toISOString()),
          invoice_id: a.id,
          invoice_number: a.receipt_number || a.advance_number || a.payment_number || 'ADVANCE',
          note: String(a.notes).trim(),
          created_at: a.created_at ? new Date(a.created_at).toISOString() : new Date().toISOString(),
        });
      }
    } catch {
      // customer_advances table/columns may vary
    }
    } catch (err) {
      console.error('[party-notes] supplier notes query error:', err);
    }
  } else {
    try {
      const saleRows = await db('sales_invoices')
      .where('customer_id', entityId)
      .whereNotIn('status', ['CANCELLED', 'VOID'])
      .whereNotNull('notes')
      .whereRaw("TRIM(notes) <> ''")
      .select('id', 'date', 'invoice_number', 'notes', 'created_at');

    for (const r of saleRows) {
      entries.push({
        id: `inv-${r.id}`,
        source: 'INVOICE',
        entity_type: 'customer',
        entity_id: entityId,
        date: r.date ? new Date(r.date).toISOString() : new Date(r.created_at).toISOString(),
        invoice_id: r.id,
        invoice_number: r.invoice_number,
        note: String(r.notes).trim(),
        created_at: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
      });
    }

    const custPayRows = await db('payments')
      .where('customer_id', entityId)
      .whereNotNull('notes')
      .whereRaw("TRIM(notes) <> ''")
      .whereRaw("notes NOT ILIKE 'Advance Deposit%'")
      .whereRaw("notes NOT ILIKE 'Direct settlement received from%'")
      .whereRaw("notes NOT ILIKE 'Direct payment sent to%'")
      .select('id', 'payment_date', 'payment_number', 'notes', 'created_at');

    for (const p of custPayRows) {
      entries.push({
        id: `pay-${p.id}`,
        source: 'INVOICE',
        entity_type: 'customer',
        entity_id: entityId,
        date: p.payment_date ? new Date(p.payment_date).toISOString() : new Date(p.created_at).toISOString(),
        invoice_id: p.id,
        invoice_number: p.payment_number,
        note: String(p.notes).trim(),
        created_at: p.created_at ? new Date(p.created_at).toISOString() : new Date().toISOString(),
      });
    }

    try {
      const advRows = await db('customer_advances')
        .where('customer_id', entityId)
        .whereNotNull('notes')
        .whereRaw("TRIM(notes) <> ''")
        .select('*');

      for (const a of advRows) {
        entries.push({
          id: `adv-${a.id}`,
          source: 'INVOICE',
          entity_type: 'customer',
          entity_id: entityId,
          date: a.date ? new Date(a.date).toISOString() : (a.payment_date ? new Date(a.payment_date).toISOString() : new Date(a.created_at).toISOString()),
          invoice_id: a.id,
          invoice_number: a.receipt_number || a.advance_number || a.payment_number || 'ADVANCE',
          note: String(a.notes).trim(),
          created_at: a.created_at ? new Date(a.created_at).toISOString() : new Date().toISOString(),
        });
      }
    } catch {
      // customer_advances table/columns may vary
    }
    } catch (err) {
      console.error('[party-notes] customer notes query error:', err);
    }
  }

  // 2. Manual standalone notes
  const hasNotesTable = await db.schema.hasTable('party_ledger_notes');
  if (hasNotesTable) {
    const manualRows = await db('party_ledger_notes')
      .where({ entity_type: entityType, entity_id: entityId })
      .select('id', 'note_date', 'note', 'created_at');

    for (const m of manualRows) {
      entries.push({
        id: m.id,
        source: 'MANUAL',
        entity_type: entityType,
        entity_id: entityId,
        date: m.note_date ? new Date(m.note_date).toISOString() : new Date(m.created_at).toISOString(),
        invoice_id: null,
        invoice_number: null,
        note: String(m.note).trim(),
        created_at: m.created_at ? new Date(m.created_at).toISOString() : new Date().toISOString(),
      });
    }
  }

  // Chronological ASC (oldest first, e.g., 28 Nov then 29 Nov)
  return entries.sort((a, b) => {
    const diff = new Date(a.date).getTime() - new Date(b.date).getTime();
    if (diff !== 0) return diff;
    return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
  });
}

export async function addManualPartyNote(
  entityType: 'customer' | 'supplier',
  entityId: string,
  note: string,
  noteDate?: string | null,
  userId?: string | null
): Promise<PartyNoteLedgerEntry> {
  const cleaned = String(note || '').trim();
  if (!cleaned) throw new ValidationError('Note text is required');

  const [row] = await db('party_ledger_notes')
    .insert({
      entity_type: entityType,
      entity_id: entityId,
      note_date: noteDate || new Date().toISOString().split('T')[0],
      note: cleaned,
      created_by: userId || null,
    })
    .returning('*');

  return {
    id: row.id,
    source: 'MANUAL',
    entity_type: entityType,
    entity_id: entityId,
    date: row.note_date ? new Date(row.note_date).toISOString() : new Date().toISOString(),
    invoice_id: null,
    invoice_number: null,
    note: row.note,
    created_at: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
  };
}

export async function updateManualPartyNote(
  noteId: string,
  note: string,
  noteDate?: string | null
): Promise<PartyNoteLedgerEntry> {
  const cleaned = String(note || '').trim();
  if (!cleaned) throw new ValidationError('Note text is required');

  const updatePayload: Record<string, any> = {
    note: cleaned,
    updated_at: new Date(),
  };
  if (noteDate) updatePayload.note_date = noteDate;

  const [row] = await db('party_ledger_notes')
    .where({ id: noteId })
    .update(updatePayload)
    .returning('*');

  if (!row) throw new NotFoundError('Ledger note');

  return {
    id: row.id,
    source: 'MANUAL',
    entity_type: row.entity_type,
    entity_id: row.entity_id,
    date: row.note_date ? new Date(row.note_date).toISOString() : new Date().toISOString(),
    invoice_id: null,
    invoice_number: null,
    note: row.note,
    created_at: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
  };
}

export async function deleteManualPartyNote(noteId: string): Promise<void> {
  const count = await db('party_ledger_notes').where({ id: noteId }).delete();
  if (!count) throw new NotFoundError('Ledger note');
}

export async function updateInvoiceNote(
  entityType: 'customer' | 'supplier',
  invoiceId: string,
  note: string | null
): Promise<void> {
  const table = entityType === 'supplier' ? 'purchase_invoices' : 'sales_invoices';
  const cleaned = note && String(note).trim().length > 0 ? String(note).trim() : null;
  const count = await db(table)
    .where({ id: invoiceId })
    .update({ notes: cleaned, updated_at: new Date() });
  if (!count) throw new NotFoundError('Invoice');
}
