const makeChain = (rows: any[]) => {
  const chain: any = {
    where: jest.fn(() => chain),
    whereNotIn: jest.fn(() => chain),
    whereNotNull: jest.fn(() => chain),
    whereRaw: jest.fn(() => chain),
    select: jest.fn(() => Promise.resolve(rows)),
    first: jest.fn(() => Promise.resolve(rows[0])),
    insert: jest.fn(() => ({ returning: jest.fn(() => Promise.resolve(rows)) })),
    update: jest.fn(() => ({ returning: jest.fn(() => Promise.resolve(rows)) })),
    del: jest.fn(() => Promise.resolve(1)),
    delete: jest.fn(() => Promise.resolve(1)),
  };
  return chain;
};

let tableResponses: Record<string, any[]> = {};
const mockDb: any = jest.fn((table: string) => makeChain(tableResponses[table] || []));
mockDb.schema = {
  hasTable: jest.fn(async () => true),
};

jest.mock('../../src/db/knex', () => ({
  __esModule: true,
  default: mockDb,
}));

import {
  getPartyNotesLedger,
  addManualPartyNote,
  updateManualPartyNote,
  deleteManualPartyNote,
  updateInvoiceNote,
} from '../../src/modules/shared/party-notes.repository';

describe('party-notes.repository', () => {
  beforeEach(() => {
    tableResponses = {};
    mockDb.mockClear();
  });

  it('returns invoice, payment, and manual notes in chronological order', async () => {
    tableResponses = {
      purchase_invoices: [
        {
          id: 'inv-1',
          date: '2026-11-28',
          invoice_number: 'PUR-0001',
          notes: 'First batch note',
          created_at: '2026-11-28T10:00:00.000Z',
        },
      ],
      supplier_payments: [
        {
          id: 'pay-1',
          payment_date: '2026-11-28',
          payment_number: 'PAY-OUT-0001',
          notes: 'Cheque clearing note',
          created_at: '2026-11-28T12:00:00.000Z',
        },
      ],
      party_ledger_notes: [
        {
          id: 'note-1',
          note_date: '2026-11-29',
          note: 'Follow-up manual note',
          created_at: '2026-11-29T09:00:00.000Z',
        },
      ],
    };

    const result = await getPartyNotesLedger('supplier', 'supp-1');
    expect(result).toHaveLength(3);
    expect(result[0].invoice_number).toBe('PUR-0001');
    expect(result[0].date).toContain('2026-11-28');
    expect(result[1].invoice_number).toBe('PAY-OUT-0001');
    expect(result[2].source).toBe('MANUAL');
    expect(result[2].date).toContain('2026-11-29');
  });

  it('adds, updates, and deletes manual party notes', async () => {
    tableResponses = {
      suppliers: [{ id: 'supp-1' }],
      party_ledger_notes: [
        {
          id: 'note-2',
          entity_type: 'supplier',
          entity_id: 'supp-1',
          note_date: '2026-11-30',
          note: 'New manual note',
          created_at: '2026-11-30T00:00:00.000Z',
        },
      ],
    };
    const added = await addManualPartyNote('supplier', 'supp-1', 'New manual note', '2026-11-30', 'user-1');
    expect(added.note).toBe('New manual note');

    tableResponses.party_ledger_notes = [
      {
        id: 'note-2',
        entity_type: 'supplier',
        entity_id: 'supp-1',
        note_date: '2026-11-30',
        note: 'Edited manual note',
        created_at: '2026-11-30T00:00:00.000Z',
      },
    ];
    const updated = await updateManualPartyNote('note-2', 'Edited manual note', '2026-11-30');
    expect(updated.note).toBe('Edited manual note');

    await deleteManualPartyNote('note-2');
    expect(mockDb).toHaveBeenCalledWith('party_ledger_notes');
  });

  it('updates or clears an invoice note', async () => {
    tableResponses = {
      purchase_invoices: [{ id: 'inv-1' }],
    };
    await updateInvoiceNote('supplier', 'inv-1', 'Updated purchase note');
    expect(mockDb).toHaveBeenCalledWith('purchase_invoices');
  });
});
