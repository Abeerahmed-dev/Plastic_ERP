import {
  cleanContraNotes,
  enrichCustomerContraRows,
  enrichSupplierContraRows,
  extractLegacyCustomerIdFromNotes,
  formatCounterpartyLabel,
} from '../../src/modules/payments/tripartite-contra.helper';
import { createPayment } from '../../src/modules/payments/payments.repository';
import db from '../../src/db/knex';

jest.mock('../../src/db/knex');

describe('Contra counterparty formatting, cleanup & hydration', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('formats counterparty name and city without empty parentheses when city is missing', () => {
    expect(formatCounterpartyLabel('JHANGIR AUTOS', 'Hyderabad')).toBe('JHANGIR AUTOS (Hyderabad)');
    expect(formatCounterpartyLabel('LAKHAN', 'RAWALPINDI')).toBe('LAKHAN (RAWALPINDI)');
    expect(formatCounterpartyLabel('Ayaz', null)).toBe('Ayaz');
    expect(formatCounterpartyLabel('Ayaz', '')).toBe('Ayaz');
    expect(formatCounterpartyLabel('Ayaz', '   ')).toBe('Ayaz');
    expect(formatCounterpartyLabel(null, 'Karachi')).toBeNull();
  });

  it('extracts legacy customer UUID and replaces raw UUID remarks cleanly while preserving invoice tags', () => {
    const legacyNote = 'Direct settlement received from customer ID: 45aba16f-8f01-4656-803f-3d6c19edb23f';
    expect(extractLegacyCustomerIdFromNotes(legacyNote)).toBe('45aba16f-8f01-4656-803f-3d6c19edb23f');

    expect(
      cleanContraNotes(legacyNote, 'CONTRA_CUSTOMER', 'LAKHAN', 'RAWALPINDI')
    ).toBe('Direct settlement received from LAKHAN (RAWALPINDI)');

    expect(
      cleanContraNotes(`${legacyNote} (Invoice #INV-00012)`, 'CONTRA_CUSTOMER', 'Ayaz', null)
    ).toBe('Direct settlement received from Ayaz (Invoice #INV-00012)');

    expect(
      cleanContraNotes(legacyNote, 'CONTRA_CUSTOMER', null, null)
    ).toBe('Direct settlement received from customer');
  });

  it('stores readable notes and counterparty linkage on both DIRECT_TO_SUPPLIER and CONTRA_CUSTOMER writes', async () => {
    const insertedCustPayments: any[] = [];
    const insertedSuppPayments: any[] = [];

    const mockTrx: any = (tableName: string) => {
      const q: any = {
        where: () => q,
        whereNull: () => q,
        whereNotIn: () => q,
        whereNot: () => q,
        andWhere: () => q,
        select: () => q,
        orderBy: () => q,
        first: async () => {
          if (tableName === 'suppliers') {
            return { id: 'sup-1', name: 'JHANGIR AUTOS', city: 'Hyderabad' };
          }
          if (tableName === 'customers') {
            return { id: '45aba16f-8f01-4656-803f-3d6c19edb23f', name: 'JHANGIR', city: 'Karachi' };
          }
          return null;
        },
        insert: (data: any) => {
          const rows = Array.isArray(data) ? data : [data];
          if (tableName === 'customer_payments') insertedCustPayments.push(...rows);
          if (tableName === 'supplier_payments') insertedSuppPayments.push(...rows);
          return {
            returning: async () => rows.map((r, i) => ({ id: `${tableName}-${i + 1}`, ...r })),
            then: (resolve: any) => resolve([1]),
          };
        },
        then: (resolve: any) => {
          if (tableName === 'supplier_payments') return resolve([{ payment_number: 'PAY-OUT-00004' }]);
          return resolve([]);
        },
      };
      return q;
    };

    mockTrx.raw = jest.fn(async () => undefined);
    mockTrx.schema = {
      hasTable: async () => false,
      hasColumn: async () => true,
    };

    (db.transaction as jest.Mock).mockImplementation(async (cb: any) => cb(mockTrx));

    await createPayment(
      {
        customer_id: '45aba16f-8f01-4656-803f-3d6c19edb23f',
        supplier_id: 'sup-1',
        invoice_id: null,
        payment_date: '2026-12-10',
        amount: 200000,
        payment_method: 'DIRECT_TO_SUPPLIER',
        notes: null,
      },
      'RCV-00002',
      'user-1'
    );

    expect(insertedCustPayments).toHaveLength(1);
    expect(insertedCustPayments[0]).toMatchObject({
      payment_method: 'DIRECT_TO_SUPPLIER',
      contra_supplier_id: 'sup-1',
      counterparty_name: 'JHANGIR AUTOS',
      counterparty_city: 'Hyderabad',
      notes: 'Direct payment sent to JHANGIR AUTOS (Hyderabad)',
    });

    expect(insertedSuppPayments).toHaveLength(1);
    expect(insertedSuppPayments[0]).toMatchObject({
      payment_method: 'CONTRA_CUSTOMER',
      payment_number: 'PAY-OUT-00005',
      contra_customer_id: '45aba16f-8f01-4656-803f-3d6c19edb23f',
      counterparty_name: 'JHANGIR',
      counterparty_city: 'Karachi',
      notes: 'Direct settlement received from JHANGIR (Karachi)',
    });
    expect(insertedSuppPayments[0].notes).not.toContain('45aba16f');
  });

  it('hydrates legacy CONTRA_CUSTOMER raw UUID rows and legacy DIRECT_TO_SUPPLIER rows gracefully', async () => {
    const mockDb: any = (tableName: string) => {
      const q: any = {
        join: () => q,
        where: () => q,
        whereIn: () => q,
        select: () => q,
        then: (resolve: any) => {
          if (tableName === 'customers') {
            return resolve([{ id: '45aba16f-8f01-4656-803f-3d6c19edb23f', name: 'LAKHAN', city: 'RAWALPINDI' }]);
          }
          if (tableName === 'suppliers') {
            return resolve([{ id: 'sup-1', name: 'JHANGIR AUTOS', city: 'Hyderabad' }]);
          }
          return resolve([]);
        },
      };
      return q;
    };

    const supplierEnriched = await enrichSupplierContraRows(
      [
        {
          id: 'sp-1',
          payment_method: 'CONTRA_CUSTOMER',
          amount: 200000,
          payment_date: '2026-12-10',
          notes: 'Direct settlement received from customer ID: 45aba16f-8f01-4656-803f-3d6c19edb23f',
        },
        {
          id: 'sp-orphan',
          payment_method: 'CONTRA_CUSTOMER',
          amount: 500,
          payment_date: '2026-12-01',
          notes: 'Legacy manual entry',
        },
      ],
      mockDb
    );

    expect(supplierEnriched[0].counterparty_name).toBe('LAKHAN');
    expect(supplierEnriched[0].counterparty_city).toBe('RAWALPINDI');
    expect(supplierEnriched[0].notes).toBe('Direct settlement received from LAKHAN (RAWALPINDI)');

    expect(supplierEnriched[1].counterparty_name).toBeNull();
    expect(supplierEnriched[1].counterparty_city).toBeNull();
    expect(supplierEnriched[1].notes).toBe('Legacy manual entry');

    const customerEnriched = await enrichCustomerContraRows(
      [
        {
          id: 'cp-1',
          payment_method: 'DIRECT_TO_SUPPLIER',
          amount: 200000,
          payment_date: '2026-12-10',
          notes: 'Direct to Supplier - JHANGIR AUTOS (Invoice #INV-00010)',
        },
        {
          id: 'cp-orphan',
          payment_method: 'DIRECT_TO_SUPPLIER',
          amount: 1000,
          payment_date: '2026-11-01',
          notes: 'Advance Deposit to Wallet',
        },
      ],
      mockDb
    );

    expect(customerEnriched[0].supplier_name).toBe('JHANGIR AUTOS');
    expect(customerEnriched[0].supplier_city).toBe('Hyderabad');
    expect(customerEnriched[1].supplier_name).toBeNull();
    expect(customerEnriched[1].supplier_city).toBeNull();
  });
});
