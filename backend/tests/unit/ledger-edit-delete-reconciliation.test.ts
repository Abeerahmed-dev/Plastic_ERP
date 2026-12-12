import {
  deleteSupplierPayment,
  updateSupplierPayment,
} from '../../src/modules/supplier-payments/supplier-payments.repository';
import {
  deletePayment,
  updatePayment,
} from '../../src/modules/payments/payments.repository';
import db from '../../src/db/knex';

jest.mock('../../src/db/knex');

describe('Purchase & Payment Edit/Delete Atomic Reconciliation', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('updateSupplierPayment on CONTRA_CUSTOMER atomically updates supplier payment and mirrored DIRECT_TO_SUPPLIER customer payment', async () => {
    const supplierUpdates: any[] = [];
    const customerUpdates: any[] = [];
    const salesInvoiceUpdates: any[] = [];
    const allocationUpdates: any[] = [];

    const mockTrx: any = (tableName: string) => {
      const q: any = {
        where: () => q,
        whereNull: () => q,
        whereNotIn: () => q,
        whereNot: () => q,
        andWhere: () => q,
        modify: () => q,
        join: () => q,
        leftJoin: () => q,
        forUpdate: () => q,
        select: () => q,
        orderBy: () => q,
        sum: () => q,
        increment: async () => 1,
        decrement: async () => 1,
        delete: async () => 1,
        del: async () => 1,
        first: async () => {
          if (tableName === 'supplier_payments') {
            return {
              id: 'sp-contra-1',
              supplier_id: 'sup-1',
              purchase_invoice_id: null,
              payment_number: 'PAY-OUT-00005',
              payment_date: '2026-12-10',
              amount: 200000,
              payment_method: 'CONTRA_CUSTOMER',
              payment_type: 'INVOICE_SETTLEMENT',
              bank_account_id: null,
              cheque_status: 'CLEARED',
              contra_customer_id: 'cust-1',
              notes: 'Direct settlement received from LAKHAN (RAWALPINDI)',
            };
          }
          if (tableName === 'suppliers') {
            return { id: 'sup-1', name: 'JHANGIR AUTOS', city: 'Hyderabad' };
          }
          if (tableName === 'customers') {
            return { id: 'cust-1', name: 'LAKHAN', city: 'RAWALPINDI' };
          }
          if (tableName === 'sales_invoices') {
            return { id: 'sinv-1', total_amount: 200000, paid_amount: 200000, has_returns: false, status: 'PAID' };
          }
          return null;
        },
        update: (payload: any) => {
          if (tableName.includes('supplier_payments')) supplierUpdates.push(payload);
          if (tableName.includes('customer_payments')) customerUpdates.push(payload);
          if (tableName.includes('sales_invoices')) salesInvoiceUpdates.push(payload);
          if (tableName.includes('payment_allocations')) allocationUpdates.push(payload);
          return {
            returning: async () => [{ id: 'sp-contra-1', ...payload }],
            then: (resolve: any) => resolve([1]),
          };
        },
        then: (resolve: any) => {
          if (tableName === 'customer_payments') {
            return resolve([
              {
                id: 'cp-direct-1',
                customer_id: 'cust-1',
                invoice_id: 'sinv-1',
                payment_method: 'DIRECT_TO_SUPPLIER',
                contra_supplier_id: 'sup-1',
                amount: 200000,
                payment_date: '2026-12-10',
              },
            ]);
          }
          if (tableName.includes('payment_allocations')) {
            return resolve([{ payment_id: 'cp-direct-1', invoice_id: 'sinv-1', allocated_amount: 150000 }]);
          }
          return resolve([]);
        },
      };
      return q;
    };

    mockTrx.schema = {
      hasTable: async () => true,
      hasColumn: async () => true,
    };

    (db.transaction as jest.Mock).mockImplementation(async (cb: any) => cb(mockTrx));

    await updateSupplierPayment(
      'sp-contra-1',
      {
        amount: 150000,
        payment_date: '2026-12-11',
        payment_method: 'CONTRA_CUSTOMER',
        contra_customer_id: 'cust-1',
      },
      'user-1'
    );

    expect(supplierUpdates[0]).toMatchObject({
      amount: 150000,
      payment_date: '2026-12-11',
      payment_method: 'CONTRA_CUSTOMER',
      contra_customer_id: 'cust-1',
      counterparty_name: 'LAKHAN',
      counterparty_city: 'RAWALPINDI',
    });

    expect(customerUpdates[0]).toMatchObject({
      customer_id: 'cust-1',
      amount: 150000,
      payment_date: '2026-12-11',
      contra_supplier_id: 'sup-1',
    });

    expect(allocationUpdates[0]).toMatchObject({ allocated_amount: 150000 });
    expect(salesInvoiceUpdates[0]).toMatchObject({
      paid_amount: 150000,
      balance_due: 50000,
      status: 'PARTIAL',
    });
  });

  it('deleteSupplierPayment on CONTRA_CUSTOMER deletes mirrored DIRECT_TO_SUPPLIER entry and reconciles sales invoice', async () => {
    const deletedTables: string[] = [];
    const salesInvoiceUpdates: any[] = [];
    let custPaymentDeleted = false;

    const mockTrx: any = (tableName: string) => {
      const q: any = {
        where: () => q,
        whereNull: () => q,
        whereNotIn: () => q,
        modify: () => q,
        join: () => q,
        forUpdate: () => q,
        select: () => q,
        orderBy: () => q,
        sum: () => q,
        increment: async () => 1,
        delete: async () => {
          deletedTables.push(tableName);
          if (tableName === 'customer_payments') custPaymentDeleted = true;
          return 1;
        },
        first: async () => {
          if (tableName === 'supplier_payments') {
            return {
              id: 'sp-contra-1',
              supplier_id: 'sup-1',
              purchase_invoice_id: null,
              amount: 200000,
              payment_method: 'CONTRA_CUSTOMER',
              contra_customer_id: 'cust-1',
              payment_date: '2026-12-10',
              notes: 'Direct settlement received from LAKHAN (RAWALPINDI)',
            };
          }
          if (tableName === 'sales_invoices') {
            return { id: 'sinv-1', total_amount: 200000, paid_amount: 200000, has_returns: false, status: 'PAID' };
          }
          return null;
        },
        update: async (payload: any) => {
          if (tableName === 'sales_invoices') salesInvoiceUpdates.push(payload);
          return [1];
        },
        then: (resolve: any) => {
          if (tableName === 'customer_payments') {
            if (custPaymentDeleted) return resolve([]);
            return resolve([
              {
                id: 'cp-direct-1',
                customer_id: 'cust-1',
                invoice_id: 'sinv-1',
                payment_method: 'DIRECT_TO_SUPPLIER',
                contra_supplier_id: 'sup-1',
                amount: 200000,
                payment_date: '2026-12-10',
              },
            ]);
          }
          return resolve([]);
        },
      };
      return q;
    };

    mockTrx.schema = {
      hasTable: async () => true,
      hasColumn: async () => true,
    };

    (db.transaction as jest.Mock).mockImplementation(async (cb: any) => cb(mockTrx));

    const res = await deleteSupplierPayment('sp-contra-1');
    expect(res).toEqual({
      deletedId: 'sp-contra-1',
      supplier_id: 'sup-1',
      contra_customer_id: 'cust-1',
    });
    expect(deletedTables).toContain('customer_payments');
    expect(deletedTables).toContain('supplier_payments');
    expect(deletedTables).toContain('payment_allocations');
    expect(salesInvoiceUpdates[0]).toMatchObject({
      paid_amount: 0,
      balance_due: 200000,
      status: 'UNPAID',
    });
  });

  it('deletePayment on customer DIRECT_TO_SUPPLIER reverses bank/allocations and deletes mirrored CONTRA_CUSTOMER payment', async () => {
    const deletedTables: string[] = [];
    const salesInvoiceUpdates: any[] = [];

    const mockTrx: any = (tableName: string) => {
      const q: any = {
        where: () => q,
        whereNull: () => q,
        whereNotIn: () => q,
        modify: () => q,
        join: () => q,
        forUpdate: () => q,
        select: () => q,
        orderBy: () => q,
        sum: () => q,
        decrement: async () => 1,
        delete: async () => {
          deletedTables.push(tableName);
          return 1;
        },
        first: async () => {
          if (tableName === 'customer_payments') {
            return {
              id: 'cp-direct-1',
              customer_id: 'cust-1',
              invoice_id: 'sinv-1',
              amount: 75000,
              payment_method: 'DIRECT_TO_SUPPLIER',
              contra_supplier_id: 'sup-1',
              payment_date: '2026-12-10',
              notes: 'Direct to Supplier - JHANGIR AUTOS',
            };
          }
          if (tableName === 'sales_invoices') {
            return { id: 'sinv-1', total_amount: 100000, paid_amount: 75000, has_returns: false, status: 'PARTIAL' };
          }
          return null;
        },
        update: async (payload: any) => {
          if (tableName === 'sales_invoices') salesInvoiceUpdates.push(payload);
          return [1];
        },
        then: (resolve: any) => {
          if (tableName === 'supplier_payments') {
            return resolve([
              {
                id: 'sp-contra-1',
                supplier_id: 'sup-1',
                purchase_invoice_id: null,
                payment_method: 'CONTRA_CUSTOMER',
                contra_customer_id: 'cust-1',
                amount: 75000,
                payment_date: '2026-12-10',
              },
            ]);
          }
          return resolve([]);
        },
      };
      return q;
    };

    mockTrx.schema = {
      hasTable: async () => true,
      hasColumn: async () => true,
    };

    (db.transaction as jest.Mock).mockImplementation(async (cb: any) => cb(mockTrx));

    const res = await deletePayment('cp-direct-1');
    expect(res).toEqual({
      deletedId: 'cp-direct-1',
      customer_id: 'cust-1',
      contra_supplier_id: 'sup-1',
    });
    expect(deletedTables).toContain('supplier_payments');
    expect(deletedTables).toContain('customer_payments');
    expect(salesInvoiceUpdates[0]).toMatchObject({
      paid_amount: 0,
      balance_due: 100000,
      status: 'UNPAID',
    });
  });

  it('updatePayment reverses old bank balance and increments new bank balance on method switch', async () => {
    const bankIncrements: Array<{ amt: number }> = [];
    const bankDecrements: Array<{ amt: number }> = [];
    const custUpdates: any[] = [];

    const mockTrx: any = (tableName: string) => {
      const q: any = {
        where: () => q,
        whereNull: () => q,
        whereNotIn: () => q,
        modify: () => q,
        join: () => q,
        leftJoin: () => q,
        forUpdate: () => q,
        select: () => q,
        orderBy: () => q,
        sum: () => q,
        increment: async (_col: string, amt: number) => {
          if (tableName === 'bank_accounts') bankIncrements.push({ amt });
          return 1;
        },
        decrement: async (_col: string, amt: number) => {
          if (tableName === 'bank_accounts') bankDecrements.push({ amt });
          return 1;
        },
        delete: async () => 1,
        insert: () => ({ then: (resolve: any) => resolve([1]) }),
        first: async () => {
          if (tableName === 'customer_payments' || tableName.includes('customer_payments')) {
            return {
              id: 'cp-1',
              customer_id: 'cust-1',
              invoice_id: null,
              payment_number: 'RCV-00010',
              payment_date: '2026-12-10',
              amount: 10000,
              payment_method: 'CASH',
              payment_type: 'ADVANCE_DEPOSIT',
              bank_account_id: null,
              cheque_status: 'CLEARED',
            };
          }
          if (tableName === 'customers') {
            return { id: 'cust-1', name: 'Ali Traders', city: 'Lahore' };
          }
          return null;
        },
        update: async (payload: any) => {
          if (tableName === 'customer_payments') custUpdates.push(payload);
          return [1];
        },
        then: (resolve: any) => resolve([]),
      };
      return q;
    };

    mockTrx.schema = {
      hasTable: async () => true,
      hasColumn: async () => true,
    };

    (db.transaction as jest.Mock).mockImplementation(async (cb: any) => cb(mockTrx));

    await updatePayment('cp-1', {
      amount: 15000,
      payment_method: 'BANK_TRANSFER',
      bank_account_id: 'bank-1',
      payment_date: '2026-12-11',
    });

    expect(bankDecrements).toHaveLength(0);
    expect(bankIncrements).toEqual([{ amt: 15000 }]);
    expect(custUpdates[0]).toMatchObject({
      amount: 15000,
      payment_method: 'BANK_TRANSFER',
      bank_account_id: 'bank-1',
    });
  });
});
