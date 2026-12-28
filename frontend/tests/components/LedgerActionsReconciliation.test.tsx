import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StatementOfAccount, StatementEntry } from '../../src/components/StatementOfAccount';
import {
  applyOfflineLedgerActionsToStatement,
  recalculateLedgerRunningBalances,
} from '../../src/utils/ledgerReconciliation';
import { purchasesService } from '../../src/services/purchases.service';
import { supplierPaymentsService } from '../../src/services/supplier-payments.service';

vi.mock('../../src/services/bank-accounts.service', () => ({
  bankAccountsService: {
    getBankAccounts: vi.fn(async () => [
      { id: 'bank-1', bank_name: 'Meezan Bank', account_title: 'Main', current_balance: 500000 },
    ]),
  },
}));

vi.mock('../../src/services/customers.service', () => ({
  getCustomers: vi.fn(async () => ({
    data: [{ id: 'cust-1', name: 'LAKHAN', city: 'RAWALPINDI' }],
    meta: { total: 1, page: 1, limit: 5000, totalPages: 1 },
  })),
}));

vi.mock('../../src/services/suppliers.service', () => ({
  getSuppliers: vi.fn(async () => ({
    data: [{ id: 'sup-1', name: 'JHANGIR AUTOS', city: 'Hyderabad' }],
    meta: { total: 1, page: 1, limit: 5000, totalPages: 1 },
  })),
}));

vi.mock('../../src/services/payments.service', () => ({
  paymentsService: {
    getPayment: vi.fn(),
    updatePayment: vi.fn(),
    deletePayment: vi.fn(),
  },
}));

vi.mock('../../src/services/supplier-payments.service', () => ({
  supplierPaymentsService: {
    getPayment: vi.fn(async () => ({
      id: 'pay-1',
      supplier_id: 'sup-1',
      payment_number: 'PAY-OUT-00005',
      payment_date: '2026-12-10',
      amount: 200000,
      payment_method: 'CONTRA_CUSTOMER',
      contra_customer_id: 'cust-1',
      counterparty_name: 'LAKHAN',
      counterparty_city: 'RAWALPINDI',
      notes: 'Direct settlement received from LAKHAN (RAWALPINDI)',
    })),
    updatePayment: vi.fn(async (_id, payload) => ({ id: 'pay-1', ...payload })),
    deletePayment: vi.fn(async (id) => ({ deletedId: id, supplier_id: 'sup-1', contra_customer_id: 'cust-1' })),
  },
}));

vi.mock('../../src/services/purchases.service', () => ({
  purchasesService: {
    getInvoice: vi.fn(),
    deleteInvoice: vi.fn(async () => ({ success: true })),
  },
}));

function renderWithQuery(ui: React.ReactElement) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

const sampleSupplierStatement: StatementEntry[] = [
  {
    id: 'opening',
    source_id: 'opening',
    date: '2026-12-01T00:00:00.000Z',
    type: 'OPENING_BALANCE',
    reference_no: 'OPENING-PAY',
    reference: 'Opening Payable',
    debit: 0,
    credit: 100000,
    running_balance: 100000,
    balance: 100000,
  },
  {
    id: 'pur-1',
    source_id: 'pur-1',
    date: '2026-12-05T00:00:00.000Z',
    type: 'INVOICE',
    reference_no: 'PUR-00001',
    reference: 'PUR-00001',
    debit: 0,
    credit: 250000,
    running_balance: 350000,
    balance: 350000,
  },
  {
    id: 'pay-1',
    source_id: 'pay-1',
    date: '2026-12-10T00:00:00.000Z',
    type: 'PAYMENT',
    reference_no: 'PAY-OUT-00005',
    reference: 'PAY-OUT-00005',
    debit: 200000,
    credit: 0,
    running_balance: 150000,
    balance: 150000,
    payment_method: 'CONTRA_CUSTOMER',
    contra_customer_id: 'cust-1',
    counterparty_name: 'LAKHAN',
    counterparty_city: 'RAWALPINDI',
    notes: 'Direct settlement received from LAKHAN (RAWALPINDI)',
  },
];

describe('Ledger Actions column, Edit/Delete modals, and Offline Reconciliation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders print:hidden ACTIONS column and tabular-nums whitespace-nowrap numeric cells', () => {
    renderWithQuery(
      <StatementOfAccount
        data={sampleSupplierStatement}
        entityType="supplier"
        entityId="sup-1"
        entityName="JHANGIR AUTOS"
      />
    );

    const actionsHeader = screen.getByRole('columnheader', { name: 'Actions' });
    expect(actionsHeader.className).toContain('print:hidden');

    const debitHeader = screen.getByRole('columnheader', { name: 'Debit (Rs)' });
    const creditHeader = screen.getByRole('columnheader', { name: 'Credit (Rs)' });
    const balanceHeader = screen.getByRole('columnheader', { name: 'Running Balance (Rs)' });
    expect(debitHeader.className).toContain('whitespace-nowrap');
    expect(creditHeader.className).toContain('whitespace-nowrap');
    expect(balanceHeader.className).toContain('whitespace-nowrap');

    // Edit & Delete buttons exist for PUR-00001 and PAY-OUT-00005, but NOT OPENING-PAY
    expect(screen.getByLabelText('Edit PUR-00001')).toBeInTheDocument();
    expect(screen.getByLabelText('Delete PUR-00001')).toBeInTheDocument();
    expect(screen.getByLabelText('Edit PAY-OUT-00005')).toBeInTheDocument();
    expect(screen.getByLabelText('Delete PAY-OUT-00005')).toBeInTheDocument();
    expect(screen.queryByLabelText('Edit OPENING-PAY')).toBeNull();
    expect(screen.queryByLabelText('Delete OPENING-PAY')).toBeNull();
  });

  it('opens pre-filled EditPaymentModal for PAY-OUT-00005 and submits reconciled update', async () => {
    const onRefresh = vi.fn();
    renderWithQuery(
      <StatementOfAccount
        data={sampleSupplierStatement}
        entityType="supplier"
        entityId="sup-1"
        entityName="JHANGIR AUTOS"
        onRefresh={onRefresh}
      />
    );

    fireEvent.click(screen.getByLabelText('Edit PAY-OUT-00005'));

    expect(await screen.findByText('Edit Payment (PAY-OUT-00005)')).toBeInTheDocument();
    const amtInput = await screen.findByDisplayValue('200000');
    fireEvent.change(amtInput, { target: { value: '150000' } });

    fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));

    await waitFor(() => {
      expect(supplierPaymentsService.updatePayment).toHaveBeenCalledWith(
        'pay-1',
        expect.objectContaining({
          amount: 150000,
          payment_method: 'CONTRA_CUSTOMER',
          contra_customer_id: 'cust-1',
        }),
        expect.objectContaining({ supplier_id: 'sup-1' })
      );
    });
    expect(onRefresh).toHaveBeenCalled();
  });

  it('opens Delete confirmation modal for Purchase Bill PUR-00001 and executes delete', async () => {
    const onRefresh = vi.fn();
    renderWithQuery(
      <StatementOfAccount
        data={sampleSupplierStatement}
        entityType="supplier"
        entityId="sup-1"
        entityName="JHANGIR AUTOS"
        onRefresh={onRefresh}
      />
    );

    fireEvent.click(screen.getByLabelText('Delete PUR-00001'));

    expect(await screen.findByText('Delete Purchase Bill (PUR-00001)')).toBeInTheDocument();
    expect(screen.getByText(/Product stock & weighted average cost/i)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('confirm-delete-transaction'));

    await waitFor(() => {
      expect(purchasesService.deleteInvoice).toHaveBeenCalledWith(
        'pur-1',
        expect.objectContaining({ supplier_id: 'sup-1', reference_no: 'PUR-00001' })
      );
    });
    expect(onRefresh).toHaveBeenCalled();
  });

  it('recalculates chronological running balances and bidirectional contra ledgers in offline reconciliation', () => {
    const baseCustomerStatement = [
      {
        id: 'sinv-1',
        source_id: 'sinv-1',
        date: '2026-12-08T00:00:00.000Z',
        type: 'INVOICE',
        reference_no: 'INV-00010',
        reference: 'INV-00010',
        debit: 300000,
        credit: 0,
        running_balance: 300000,
        balance: 300000,
      },
      {
        id: 'cp-1',
        source_id: 'cp-1',
        date: '2026-12-10T00:00:00.000Z',
        type: 'PAYMENT',
        reference_no: 'RCV-00002',
        reference: 'RCV-00002',
        debit: 0,
        credit: 200000,
        running_balance: 100000,
        balance: 100000,
        payment_method: 'DIRECT_TO_SUPPLIER',
        contra_supplier_id: 'sup-1',
        counterparty_name: 'JHANGIR AUTOS',
        counterparty_city: 'Hyderabad',
      },
    ];

    const offlineActions: any[] = [
      {
        id: 'act-1',
        timestamp: 1000,
        action_type: 'UPDATE_PURCHASE_INVOICE',
        target_id: 'pur-1',
        entity_type: 'supplier',
        entity_id: 'sup-1',
        reference_no: 'PUR-00001',
        payload: { date: '2026-12-05', discount: 0, cartage_badana: 0, items: [{ quantity: 100, unit_price: 2000 }] },
        meta: { old_total: 250000, new_total: 200000 },
        status: 'PENDING',
      },
      {
        id: 'act-2',
        timestamp: 2000,
        action_type: 'DELETE_SUPPLIER_PAYMENT',
        target_id: 'pay-1',
        entity_type: 'supplier',
        entity_id: 'sup-1',
        counterparty_id: 'cust-1',
        old_counterparty_id: 'cust-1',
        reference_no: 'PAY-OUT-00005',
        meta: { old_amount: 200000, old_method: 'CONTRA_CUSTOMER' },
        status: 'PENDING',
      },
    ];

    const updatedSupplierRows = applyOfflineLedgerActionsToStatement(
      sampleSupplierStatement,
      offlineActions,
      'supplier',
      'sup-1'
    );
    expect(updatedSupplierRows).toHaveLength(2);
    expect(updatedSupplierRows[0].running_balance).toBe(100000);
    expect(updatedSupplierRows[1].credit).toBe(200000);
    expect(updatedSupplierRows[1].running_balance).toBe(300000);

    // Mirrored contra customer ledger also removes RCV-00002 and recalculates closing balance = 300000
    const updatedCustomerRows = applyOfflineLedgerActionsToStatement(
      baseCustomerStatement,
      offlineActions,
      'customer',
      'cust-1'
    );
    expect(updatedCustomerRows).toHaveLength(1);
    expect(updatedCustomerRows[0].running_balance).toBe(300000);

    const recalculated = recalculateLedgerRunningBalances(updatedSupplierRows, 'supplier');
    expect(recalculated[recalculated.length - 1].balance).toBe(300000);
  });

  it('displays customer ledger rows newest-first (latest on top) while keeping closing balance accurate', () => {
    const chronologicalCustomerStatement: StatementEntry[] = [
      {
        id: 'sinv-1',
        source_id: 'sinv-1',
        date: '2026-11-25T00:00:00.000Z',
        type: 'INVOICE',
        reference_no: 'INV-00021',
        reference: 'INV-00021',
        debit: 2,
        credit: 0,
        running_balance: 2,
        balance: 2,
      },
      {
        id: 'sinv-2',
        source_id: 'sinv-2',
        date: '2026-11-25T00:00:00.000Z',
        type: 'INVOICE',
        reference_no: 'INV-00022',
        reference: 'INV-00022',
        debit: 2,
        credit: 0,
        running_balance: 4,
        balance: 4,
      },
      {
        id: 'sinv-3',
        source_id: 'sinv-3',
        date: '2026-12-28T00:00:00.000Z',
        type: 'INVOICE',
        reference_no: 'INV-00678',
        reference: 'INV-00678',
        debit: 5000,
        credit: 0,
        running_balance: 5004,
        balance: 5004,
      },
    ];

    renderWithQuery(
      <StatementOfAccount
        data={chronologicalCustomerStatement}
        entityType="customer"
        entityId="cust-8"
        entityName="ABDUL AHAD DARO"
      />
    );

    const rows = screen.getAllByRole('row').slice(1); // skip header row
    expect(rows[0]).toHaveTextContent('INV-00678');
    expect(rows[1]).toHaveTextContent('INV-00022');
    expect(rows[2]).toHaveTextContent('INV-00021');
    expect(screen.getByText(/Rs\. 5,004 Dr/)).toBeInTheDocument();
  });

  it('displays supplier ledger rows newest-first (latest on top) while keeping closing balance accurate', () => {
    renderWithQuery(
      <StatementOfAccount
        data={sampleSupplierStatement}
        entityType="supplier"
        entityId="sup-1"
        entityName="JHANGIR AUTOS"
      />
    );

    const rows = screen.getAllByRole('row').slice(1); // skip header row
    expect(rows[0]).toHaveTextContent('PAY-OUT-00005');
    expect(rows[1]).toHaveTextContent('PUR-00001');
    expect(rows[2]).toHaveTextContent('OPENING-PAY');
    expect(screen.getByText(/Rs\. 150,000 Dr/)).toBeInTheDocument();
  });
});
