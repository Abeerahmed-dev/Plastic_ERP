import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getCustomer,
  getCustomerStatement,
  updateCustomerLedgerNote,
  getCustomerNotesLedger,
  addCustomerNote,
  updateCustomerNote,
  deleteCustomerNote,
  updateCustomerInvoiceNote,
} from '../../services/customers.service';
import { PartyNoteLedgerEntry } from '../../utils/ledgerReconciliation';
import { useAuthStore } from '../../store/auth.store';
import { StatementOfAccount } from '../../components/StatementOfAccount';
import { toast } from '../../utils/toast';

interface CustomerLedgerProps {
  customerId: string;
  customerName?: string;
  customerCode?: string;
  customerCity?: string | null;
  customerPhone?: string | null;
  ledgerNote?: string | null;
}

export const CustomerLedger = ({
  customerId,
  customerName,
  customerCode,
  customerCity,
  customerPhone,
  ledgerNote,
}: CustomerLedgerProps) => {
  const qc = useQueryClient();
  const notesLedgerQuery = useQuery({
    queryKey: ['customer-notes-ledger', customerId],
    queryFn: () => getCustomerNotesLedger(customerId),
    enabled: Boolean(customerId),
    staleTime: 0,
    refetchOnMount: 'always',
  });
  const { user } = useAuthStore();
  const isCashier = (user?.roleName || user?.role || '').toUpperCase() === 'CASHIER';

  const { data: statement = [], isLoading, refetch } = useQuery({
    queryKey: ['customers', customerId, 'statement'],
    queryFn: () => getCustomerStatement(customerId),
  });

  const { data: customerDetail } = useQuery({
    queryKey: ['customers', customerId],
    queryFn: () => getCustomer(customerId),
    enabled: ledgerNote === undefined && Boolean(customerId),
  });

  const effectiveLedgerNote =
    ledgerNote !== undefined
      ? ledgerNote
      : (customerDetail?.ledgerNote ?? customerDetail?.ledger_note ?? null);

  const handleSaveLedgerNote = async (note: string | null) => {
    const updated = await updateCustomerLedgerNote(customerId, note);
    const nextNote = updated?.ledgerNote ?? updated?.ledger_note ?? (note ? note.trim() : null);
    qc.setQueryData(['customers', customerId], (old: any) =>
      old ? { ...old, ledger_note: nextNote, ledgerNote: nextNote } : updated
    );
    await qc.invalidateQueries({ queryKey: ['customers', customerId] });
    if (updated?._offline_queued) {
      toast.warning(note ? 'Offline mode: Ledger note saved locally and queued for sync.' : 'Offline mode: Ledger note removed locally and queued for sync.');
    } else {
      toast.success(note ? 'Pinned ledger note saved.' : 'Pinned ledger note deleted.');
    }
  };

  return (
    <StatementOfAccount
      data={statement}
      isLoading={isLoading}
      entityType="customer"
      entityId={customerId}
      entityName={customerName}
      entityCode={customerCode}
      entityCity={customerCity}
      entityPhone={customerPhone}
      ledgerNote={effectiveLedgerNote}
      onSaveLedgerNote={handleSaveLedgerNote}
      canManageActions={!isCashier}
      onRefresh={() => {
        refetch();
        notesLedgerQuery.refetch();
      }}
      notesLedger={notesLedgerQuery.data ?? []}
      onAddNote={async (note, noteDate) => {
        await addCustomerNote(customerId, note, noteDate);
        await qc.invalidateQueries({ queryKey: ['customer-notes-ledger', customerId] });
        toast.success('Note added');
      }}
      onUpdateNote={async (entry: PartyNoteLedgerEntry, note: string, noteDate?: string) => {
        if (entry.sourceType === 'INVOICE' && entry.invoiceId) {
          await updateCustomerInvoiceNote(customerId, entry.invoiceId, note);
        } else {
          await updateCustomerNote(customerId, entry.id, note, noteDate);
        }
        await qc.invalidateQueries({ queryKey: ['customer-notes-ledger', customerId] });
        toast.success('Note updated');
      }}
      onDeleteNote={async (entry: PartyNoteLedgerEntry) => {
        if (entry.sourceType === 'INVOICE' && entry.invoiceId) {
          await updateCustomerInvoiceNote(customerId, entry.invoiceId, null);
        } else {
          await deleteCustomerNote(customerId, entry.id);
        }
        await qc.invalidateQueries({ queryKey: ['customer-notes-ledger', customerId] });
        toast.success('Note deleted');
      }}
    />
  );
};

export default CustomerLedger;
