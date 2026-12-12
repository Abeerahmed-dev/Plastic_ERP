import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StatementOfAccount, StatementEntry } from '../../src/components/StatementOfAccount';
import { resolveEffectiveLedgerNote } from '../../src/utils/ledgerReconciliation';

const sampleEntries: StatementEntry[] = [
  {
    id: 'inv-1',
    source_id: 'inv-1',
    date: '2026-12-10T00:00:00.000Z',
    type: 'INVOICE',
    reference_no: 'PUR-00001',
    reference: 'PUR-00001',
    debit: 0,
    credit: 50000,
    running_balance: 50000,
    balance: 50000,
  },
];

function StatefulLedgerHarness({ initialNote = null as string | null }: { initialNote?: string | null }) {
  const [note, setNote] = useState<string | null>(initialNote);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  return (
    <QueryClientProvider client={qc}>
      <StatementOfAccount
        data={sampleEntries}
        entityType="supplier"
        entityId="sup-1"
        entityName="JHANGIR AUTOS"
        ledgerNote={note}
        onSaveLedgerNote={async (nextNote) => {
          setNote(nextNote);
        }}
      />
    </QueryClientProvider>
  );
}

describe('Pinned Party/Customer Ledger Note UI & Offline Sync', () => {
  it('renders pinned note card when initialNote is present and hides it on print', async () => {
    render(<StatefulLedgerHarness initialNote="Wait for owner approval before clearing." />);

    const refundsBtn = screen.getByRole('button', { name: 'Refunds' });
    expect(refundsBtn.parentElement?.parentElement?.className).toContain('print:hidden');

    const pinnedCard = screen.getByTestId('pinned-ledger-note-card');
    expect(pinnedCard.className).toContain('print:hidden');
    expect(screen.getByTestId('pinned-ledger-note-text')).toHaveTextContent(
      'Wait for owner approval before clearing.'
    );
  });

  it('supports Edit and Delete (with confirmation modal) for the pinned ledger note', async () => {
    render(<StatefulLedgerHarness initialNote="Send dispatch bilty on WhatsApp" />);

    expect(screen.getByTestId('pinned-ledger-note-text')).toHaveTextContent(
      'Send dispatch bilty on WhatsApp'
    );

    // Edit Note via Edit icon on pinned card
    fireEvent.click(screen.getByLabelText('Edit ledger note'));
    const editTextarea = await screen.findByDisplayValue('Send dispatch bilty on WhatsApp');
    fireEvent.change(editTextarea, { target: { value: 'Call party before dispatching.' } });
    fireEvent.click(screen.getByTestId('save-ledger-note-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('pinned-ledger-note-text')).toHaveTextContent(
        'Call party before dispatching.'
      );
    });

    // Delete Note with Confirmation
    fireEvent.click(screen.getByLabelText('Delete ledger note'));
    expect(await screen.findByText('Delete Pinned Ledger Note')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('confirm-delete-ledger-note'));

    await waitFor(() => {
      expect(screen.queryByTestId('pinned-ledger-note-card')).toBeNull();
    });
  });

  it('persists latest ledgerNote across offline queue replay order', () => {
    const baseCustomer = { id: 'cust-1', ledger_note: 'Initial note' };

    const afterOfflineEdit = resolveEffectiveLedgerNote(
      baseCustomer,
      [
        {
          id: 'act-1',
          timestamp: 1000,
          action_type: 'UPDATE_CUSTOMER_LEDGER_NOTE',
          target_id: 'cust-1',
          entity_type: 'customer',
          entity_id: 'cust-1',
          payload: { ledger_note: 'Offline edited note', ledgerNote: 'Offline edited note' },
          status: 'PENDING',
        },
      ],
      'customer',
      'cust-1'
    );
    expect(afterOfflineEdit).toBe('Offline edited note');

    const afterOfflineDelete = resolveEffectiveLedgerNote(
      baseCustomer,
      [
        {
          id: 'act-1',
          timestamp: 1000,
          action_type: 'UPDATE_CUSTOMER_LEDGER_NOTE',
          target_id: 'cust-1',
          entity_type: 'customer',
          entity_id: 'cust-1',
          payload: { ledger_note: 'Temp', ledgerNote: 'Temp' },
          status: 'PENDING',
        },
        {
          id: 'act-2',
          timestamp: 2000,
          action_type: 'UPDATE_CUSTOMER_LEDGER_NOTE',
          target_id: 'cust-1',
          entity_type: 'customer',
          entity_id: 'cust-1',
          payload: { ledger_note: null, ledgerNote: null },
          status: 'PENDING',
        },
      ],
      'customer',
      'cust-1'
    );
    expect(afterOfflineDelete).toBeNull();
  });
});
