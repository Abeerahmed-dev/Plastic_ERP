import { processPOSCheckout } from '../../src/modules/pos/pos.repository';
import { createInvoiceWithItems } from '../../src/modules/invoices/invoices.repository';
import db from '../../src/db/knex';

jest.mock('../../src/db/knex');

function createMockTrx(options?: {
  existingPayOutNumbers?: string[];
  supplier?: { id: string; name: string } | null;
}) {
  const insertedSalesInvoices: any[] = [];
  const insertedCustomerPayments: any[] = [];
  const insertedSupplierPayments: any[] = [];
  const insertedPaymentAllocations: any[] = [];
  const insertedCashDrawer: any[] = [];
  const insertedBankTransactions: any[] = [];
  let bankIncremented = false;

  const mockProduct = {
    id: 'prod-uuid-1',
    name: 'Polymer Resin HD-5211',
    name_urdu: 'پالیمر',
    size: '4x18',
    total_stock_kg: '100.0000',
    rolling_avg_cost_per_kg: '100.0000',
    cost_price: '100.00',
    fixed_retail_price_per_kg: '150.00',
    sale_price: '150.00',
    min_markup_percent: 5,
    bag_weight_kg: 25.0,
    category: 'Raw Materials',
  };

  const mockBatches = [
    {
      id: 'batch-uuid-1',
      product_id: 'prod-uuid-1',
      remaining_qty: '100.0000',
      batch_buy_price_per_kg: '100.0000',
      buy_price_per_kg: '100.0000',
      created_at: new Date('2026-01-01'),
    },
  ];

  const mockCustomer = {
    id: 'cust-cash-uuid',
    name: 'Walk-In Customer',
    customer_type: 'CASH',
    phone: '0000000000',
    credit_limit: 0,
    opening_balance: 0,
  };

  const supplierRow = options && 'supplier' in options
    ? options.supplier
    : { id: 'sup-uuid-1', name: 'Al-Rehman Polymers' };

  const existingPayOuts = (options?.existingPayOutNumbers || []).map((payment_number) => ({ payment_number }));

  const mockTrx: any = (tableName: string) => {
    const query: any = {
      where: () => query,
      whereNull: () => query,
      leftJoin: () => query,
      join: () => query,
      forUpdate: () => query,
      select: () => query,
      orderBy: () => query,
      andWhere: () => query,
      increment: async () => {
        if (tableName === 'bank_accounts') bankIncremented = true;
        return 1;
      },
      first: async () => {
        if (tableName.includes('customers')) return mockCustomer;
        if (tableName.includes('suppliers')) return supplierRow;
        if (tableName.includes('products')) return mockProduct;
        if (tableName.includes('bank_accounts')) return null;
        if (tableName.includes('inventory_batches')) return mockBatches[0];
        return null;
      },
      update: async () => [1],
      insert: (data: any) => {
        const rows = Array.isArray(data) ? data : [data];
        if (tableName === 'sales_invoices') insertedSalesInvoices.push(...rows);
        if (tableName === 'customer_payments') insertedCustomerPayments.push(...rows);
        if (tableName === 'supplier_payments') insertedSupplierPayments.push(...rows);
        if (tableName === 'payment_allocations') insertedPaymentAllocations.push(...rows);
        if (tableName === 'cash_drawer_ledger') insertedCashDrawer.push(...rows);
        if (tableName === 'bank_transactions') insertedBankTransactions.push(...rows);

        const insertQuery: any = {
          returning: async () => {
            if (tableName === 'sales_invoices') {
              return [{ id: 'inv-uuid-1', invoice_number: data.invoice_number || 'INV-00001', ...data }];
            }
            if (tableName === 'sales_invoice_items') {
              return rows.map((d, idx) => ({ id: `sii-${idx + 1}`, ...d }));
            }
            if (tableName === 'customer_payments') {
              return rows.map((d, idx) => ({ id: `cp-${idx + 1}`, ...d }));
            }
            if (tableName === 'supplier_payments') {
              return rows.map((d, idx) => ({ id: `sp-${idx + 1}`, ...d }));
            }
            return rows;
          },
          then: (resolve: any) => resolve([1]),
        };
        return insertQuery;
      },
      then: (resolve: any) => {
        if (tableName === 'supplier_payments') return resolve(existingPayOuts);
        if (tableName === 'sales_invoices') return resolve([]);
        if (tableName === 'inventory_batches') return resolve(mockBatches);
        return resolve([]);
      },
    };
    return query;
  };

  mockTrx.raw = (sql: string, bindings?: any[]) => ({ sql, bindings });
  mockTrx.schema = {
    hasTable: async (tbl: string) =>
      tbl === 'payment_allocations' || tbl === 'cash_drawer_ledger' || tbl === 'bank_transactions',
    hasColumn: async () => true,
  };

  return {
    mockTrx,
    insertedSalesInvoices,
    insertedCustomerPayments,
    insertedSupplierPayments,
    insertedPaymentAllocations,
    insertedCashDrawer,
    insertedBankTransactions,
    wasBankIncremented: () => bankIncremented,
  };
}

describe('Direct to Supplier (Tripartite) Settlement in POS & Cash Customer Invoices', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('records DIRECT_TO_SUPPLIER customer payment + CONTRA_CUSTOMER supplier payment on POS checkout without touching Cash Drawer or Bank', async () => {
    const ctx = createMockTrx({ existingPayOutNumbers: ['PAY-OUT-00004'] });
    (db.transaction as jest.Mock).mockImplementation(async (cb: any) => cb(ctx.mockTrx));

    const invoice: any = await processPOSCheckout(
      'cashier-1',
      [{ product_id: 'prod-uuid-1', quantity: 10, selected_unit: 'KG', unit_price: 150 }],
      0,
      'CASHIER',
      'cust-cash-uuid',
      1500,
      'DIRECT_TO_SUPPLIER',
      null,
      undefined,
      undefined,
      0,
      0,
      { supplier_id: 'sup-uuid-1' }
    );

    expect(invoice.payment_method).toBe('DIRECT_TO_SUPPLIER');
    expect(invoice.change_returned).toBe(0);
    expect(invoice.supplier_id).toBe('sup-uuid-1');
    expect(invoice.supplier_name).toBe('Al-Rehman Polymers');

    expect(ctx.insertedCustomerPayments).toHaveLength(1);
    expect(ctx.insertedCustomerPayments[0]).toMatchObject({
      payment_method: 'DIRECT_TO_SUPPLIER',
      payment_type: 'INVOICE_SETTLEMENT',
      bank_account_id: null,
      amount: 1500,
    });

    expect(ctx.insertedSupplierPayments).toHaveLength(1);
    expect(ctx.insertedSupplierPayments[0]).toMatchObject({
      supplier_id: 'sup-uuid-1',
      purchase_invoice_id: null,
      payment_number: 'PAY-OUT-00005',
      amount: 1500,
      payment_method: 'CONTRA_CUSTOMER',
      payment_type: 'INVOICE_SETTLEMENT',
      bank_account_id: null,
      cheque_status: 'CLEARED',
    });

    expect(ctx.insertedCashDrawer).toHaveLength(0);
    expect(ctx.insertedBankTransactions).toHaveLength(0);
    expect(ctx.wasBankIncremented()).toBe(false);
  });

  it('rejects POS DIRECT_TO_SUPPLIER checkout when supplier_id is missing', async () => {
    const ctx = createMockTrx();
    (db.transaction as jest.Mock).mockImplementation(async (cb: any) => cb(ctx.mockTrx));

    await expect(
      processPOSCheckout(
        'cashier-1',
        [{ product_id: 'prod-uuid-1', quantity: 10, selected_unit: 'KG', unit_price: 150 }],
        0,
        'CASHIER',
        'cust-cash-uuid',
        1500,
        'DIRECT_TO_SUPPLIER'
      )
    ).rejects.toThrow('Target supplier is required');
  });

  it('records DIRECT_TO_SUPPLIER customer payment + CONTRA_CUSTOMER supplier payment on Cash Customer Sales Invoice', async () => {
    const ctx = createMockTrx({ existingPayOutNumbers: ['PAY-OUT-00009'] });
    (db.transaction as jest.Mock).mockImplementation(async (cb: any) => cb(ctx.mockTrx));

    const invoiceId = await createInvoiceWithItems(
      {
        customer_id: 'cust-cash-uuid',
        date: '2026-12-02',
        payment_method: 'DIRECT_TO_SUPPLIER',
        payment_account_id: 'DIRECT_TO_SUPPLIER',
        supplier_id: 'sup-uuid-1',
        discount: 0,
        delivery_charge: 0,
        slip_charges: 0,
        advance_applied_amount: 0,
        items: [
          {
            product_id: 'prod-uuid-1',
            quantity: 20,
            selected_unit: 'KG',
            unit_price: 200,
          },
        ],
      },
      'cashier-1'
    );

    expect(invoiceId).toBe('inv-uuid-1');
    expect(ctx.insertedSalesInvoices[0].total_amount).toBe(4000);
    expect(ctx.insertedSalesInvoices[0].paid_amount).toBe(4000);
    expect(ctx.insertedSalesInvoices[0].status).toBe('PAID');
    expect(ctx.insertedCustomerPayments).toHaveLength(1);
    expect(ctx.insertedCustomerPayments[0]).toMatchObject({
      payment_method: 'DIRECT_TO_SUPPLIER',
      payment_type: 'INVOICE_SETTLEMENT',
      bank_account_id: null,
      amount: 4000,
    });

    expect(ctx.insertedPaymentAllocations).toHaveLength(1);
    expect(ctx.insertedSupplierPayments).toHaveLength(1);
    expect(ctx.insertedSupplierPayments[0]).toMatchObject({
      supplier_id: 'sup-uuid-1',
      purchase_invoice_id: null,
      payment_number: 'PAY-OUT-00010',
      amount: 4000,
      payment_method: 'CONTRA_CUSTOMER',
      payment_type: 'INVOICE_SETTLEMENT',
      bank_account_id: null,
      cheque_status: 'CLEARED',
    });

    expect(ctx.insertedCashDrawer).toHaveLength(0);
    expect(ctx.insertedBankTransactions).toHaveLength(0);
    expect(ctx.wasBankIncremented()).toBe(false);
  });
});
