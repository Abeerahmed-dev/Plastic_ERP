import {
  updateCustomerLedgerNote,
} from '../../src/modules/customers/customers.repository';
import {
  updateSupplierLedgerNote,
} from '../../src/modules/suppliers/suppliers.repository';
import db from '../../src/db/knex';

jest.mock('../../src/db/knex');

describe('Party & Customer Pinned Ledger Note repository', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('adds, updates, and deletes customer ledger_note and exposes ledgerNote alias', async () => {
    const dbUpdates: any[] = [];
    let storedNote: string | null = null;

    const mockDb: any = (tableName: string) => {
      const q: any = {
        where: () => q,
        whereIn: () => q,
        whereNull: () => q,
        whereNotNull: () => q,
        whereNotIn: () => q,
        whereNot: () => q,
        andWhere: () => q,
        andWhereRaw: () => q,
        whereRaw: () => q,
        join: () => q,
        leftJoin: () => q,
        select: () => q,
        sum: () => q,
        first: async () => {
          if (tableName === 'customers') {
            return {
              id: 'cust-1',
              code: 'CUST-0001',
              name: 'LAKHAN',
              phone: null,
              email: null,
              address: null,
              city: 'RAWALPINDI',
              region: null,
              customer_type: 'CREDIT',
              credit_limit: 0,
              opening_balance: 0,
              is_active: true,
              notes: null,
              ledger_note: storedNote,
              created_by: null,
              created_at: new Date(),
              updated_at: new Date(),
            };
          }
          return { total: 0 };
        },
        update: async (payload: any) => {
          if ('ledger_note' in payload) {
            dbUpdates.push(payload);
            storedNote = payload.ledger_note;
          }
          return 1;
        },
        then: (resolve: any) => resolve([]),
      };
      return q;
    };

    mockDb.schema = {
      hasTable: async () => false,
      hasColumn: async () => true,
    };

    Object.assign(db, mockDb);
    (db as any).schema = mockDb.schema;

    // Mock db() call directly
    (db as unknown as jest.Mock).mockImplementation((tbl: string) => mockDb(tbl));

    const added = await updateCustomerLedgerNote('cust-1', '  Cheque on hold until 15th  ');
    expect(dbUpdates[0]).toMatchObject({ ledger_note: 'Cheque on hold until 15th' });
    expect(added?.ledger_note).toBe('Cheque on hold until 15th');
    expect(added?.ledgerNote).toBe('Cheque on hold until 15th');

    const edited = await updateCustomerLedgerNote('cust-1', 'Updated: Deliver only on cash');
    expect(edited?.ledgerNote).toBe('Updated: Deliver only on cash');

    const cleared = await updateCustomerLedgerNote('cust-1', '   ');
    expect(dbUpdates[2]).toMatchObject({ ledger_note: null });
    expect(cleared?.ledger_note).toBeNull();
    expect(cleared?.ledgerNote).toBeNull();
  });

  it('adds, updates, and deletes supplier ledger_note and exposes ledgerNote alias', async () => {
    const dbUpdates: any[] = [];
    let storedNote: string | null = null;

    const mockDb: any = (tableName: string) => {
      const q: any = {
        where: () => q,
        whereIn: () => q,
        whereNull: () => q,
        whereNotNull: () => q,
        whereNotIn: () => q,
        whereNot: () => q,
        andWhere: () => q,
        andWhereRaw: () => q,
        whereRaw: () => q,
        join: () => q,
        leftJoin: () => q,
        select: () => q,
        sum: () => q,
        first: async () => {
          if (tableName === 'suppliers') {
            return {
              id: 'sup-1',
              code: 'SUPP-0001',
              name: 'JHANGIR AUTOS',
              phone: null,
              email: null,
              address: null,
              city: 'Hyderabad',
              region: null,
              payment_terms: 30,
              opening_payable: 0,
              is_active: true,
              notes: null,
              ledger_note: storedNote,
              created_by: null,
              created_at: new Date(),
              updated_at: new Date(),
            };
          }
          return { total: 0 };
        },
        update: async (payload: any) => {
          if ('ledger_note' in payload) {
            dbUpdates.push(payload);
            storedNote = payload.ledger_note;
          }
          return 1;
        },
        then: (resolve: any) => resolve([]),
      };
      return q;
    };

    (db as any).schema = {
      hasTable: async () => false,
      hasColumn: async () => true,
    };
    (db as any).fn = {
      now: () => new Date(),
    };
    (db as unknown as jest.Mock).mockImplementation((tbl: string) => mockDb(tbl));

    const added = await updateSupplierLedgerNote('sup-1', 'Pay only via Meezan Bank');
    expect(dbUpdates[0]).toMatchObject({ ledger_note: 'Pay only via Meezan Bank' });
    expect(added?.ledger_note).toBe('Pay only via Meezan Bank');
    expect(added?.ledgerNote).toBe('Pay only via Meezan Bank');

    const deleted = await updateSupplierLedgerNote('sup-1', null);
    expect(dbUpdates[1]).toMatchObject({ ledger_note: null });
    expect(deleted?.ledgerNote).toBeNull();
  });
});
