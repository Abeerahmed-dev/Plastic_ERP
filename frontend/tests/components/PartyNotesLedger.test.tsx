import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { StatementOfAccount } from '../../src/components/StatementOfAccount';
import { applyOfflineNotesActions, PartyNoteLedgerEntry } from '../../src/utils/ledgerReconciliation';

describe('Party Notes Ledger UI & Offline Sync', () => {
  const sampleNotes: PartyNoteLedgerEntry[] = [
    {
      id: 'inv-1',
      sourceType: 'INVOICE',
      invoiceType: 'PURCHASE',
      invoiceId: 'inv-1',
      invoiceNumber: 'PUR-0028',
      noteDate: '2026-11-28',
      note: '28 Nov purchase note',
    },
    {
      id: 'note-1',
      sourceType: 'MANUAL',
      invoiceType: null,
      invoiceId: null,
      invoiceNumber: null,
      noteDate: '2026-11-29',
      note: '29 Nov manual note',
    },
  ];

  it('renders chronological Notes Ledger panel with print:hidden and supports Add, Edit, Delete', async () => {
    const onAddNote = vi.fn().mockResolvedValue(undefined);
    const onUpdateNote = vi.fn().mockResolvedValue(undefined);
    const onDeleteNote = vi.fn().mockResolvedValue(undefined);

    render(
      <StatementOfAccount
        data={[]}
        entityType="supplier"
        entityId="supp-1"
        entityName="Test Supplier"
        notesLedger={sampleNotes}
        onAddNote={onAddNote}
        onUpdateNote={onUpdateNote}
        onDeleteNote={onDeleteNote}
      />,
    );

    const toggle = screen.getByTestId('notes-ledger-toggle');
    fireEvent.click(toggle);

    const panel = screen.getByTestId('notes-ledger-panel');
    expect(panel.className).toContain('print:hidden');
    expect(screen.getByText('PUR-0028')).toBeTruthy();
    expect(screen.getByText('28 Nov purchase note')).toBeTruthy();
    expect(screen.getByText('Manual Note')).toBeTruthy();
    expect(screen.getByText('29 Nov manual note')).toBeTruthy();

    // Add Note
    fireEvent.click(screen.getByTestId('add-notes-ledger-entry'));
    fireEvent.change(screen.getByTestId('notes-ledger-textarea'), { target: { value: '30 Nov new note' } });
    fireEvent.click(screen.getByTestId('save-notes-ledger-entry'));
    await waitFor(() => expect(onAddNote).toHaveBeenCalledWith('30 Nov new note', expect.any(String)));

    // Edit Note
    fireEvent.click(screen.getByTestId('edit-note-entry-inv-1'));
    fireEvent.change(screen.getByTestId('notes-ledger-textarea'), { target: { value: 'Updated 28 Nov note' } });
    fireEvent.click(screen.getByTestId('save-notes-ledger-entry'));
    await waitFor(() =>
      expect(onUpdateNote).toHaveBeenCalledWith(sampleNotes[0], 'Updated 28 Nov note', '2026-11-28'),
    );

    // Delete Note
    fireEvent.click(screen.getByTestId('delete-note-entry-note-1'));
    fireEvent.click(screen.getByTestId('confirm-delete-notes-ledger-entry'));
    await waitFor(() => expect(onDeleteNote).toHaveBeenCalledWith(sampleNotes[1]));
  });

  it('replays offline ADD, UPDATE, DELETE note actions chronologically', () => {
    const result = applyOfflineNotesActions(
      sampleNotes,
      [
        {
          id: 'act-1',
          timestamp: 1000,
          action_type: 'ADD_PARTY_NOTE',
          target_id: 'offline-note-1',
          entity_type: 'supplier',
          entity_id: 'supp-1',
          payload: { note: 'Offline added', noteDate: '2026-11-30' },
        },
        {
          id: 'act-2',
          timestamp: 2000,
          action_type: 'UPDATE_INVOICE_NOTE',
          target_id: 'inv-1',
          entity_type: 'supplier',
          entity_id: 'supp-1',
          payload: { note: 'Offline edited invoice note' },
        },
        {
          id: 'act-3',
          timestamp: 3000,
          action_type: 'DELETE_PARTY_NOTE',
          target_id: 'note-1',
          entity_type: 'supplier',
          entity_id: 'supp-1',
        },
      ],
      'supplier',
      'supp-1',
    );

    expect(result).toHaveLength(2);
    expect(result[0].note).toBe('Offline edited invoice note');
    expect(result[1].note).toBe('Offline added');
  });
});
