import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getSupplier,
  getSupplierStatement,
  updateSupplierLedgerNote,
  getSupplierNotesLedger,
  addSupplierNote,
  updateSupplierNote,
  deleteSupplierNote,
  updateSupplierInvoiceNote,
} from '../../services/suppliers.service';
import { PartyNoteLedgerEntry } from '../../utils/ledgerReconciliation';
import { useAuthStore } from '../../store/auth.store';
import { StatementOfAccount } from '../../components/StatementOfAccount';
import { toast } from '../../utils/toast';

interface SupplierLedgerProps {
  supplierId: string;
  supplierName?: string;
  supplierCode?: string;
  supplierCity?: string | null;
  supplierPhone?: string | null;
  ledgerNote?: string | null;
}

export const SupplierLedger = ({
  supplierId,
  supplierName,
  supplierCode,
  supplierCity,
  supplierPhone,
  ledgerNote,
}: SupplierLedgerProps) => {
  const qc = useQueryClient();
  const notesLedgerQuery = useQuery({
    queryKey: ['supplier-notes-ledger', supplierId],
    queryFn: () => getSupplierNotesLedger(supplierId),
    enabled: Boolean(supplierId),
    staleTime: 0,
    refetchOnMount: 'always',
  });
  const { user } = useAuthStore();
  const isCashier = (user?.roleName || user?.role || '').toUpperCase() === 'CASHIER';

  const { data: statement = [], isLoading, refetch } = useQuery({
    queryKey: ['suppliers', supplierId, 'statement'],
    queryFn: () => getSupplierStatement(supplierId),
  });

  const { data: supplierDetail } = useQuery({
    queryKey: ['suppliers', supplierId],
    queryFn: () => getSupplier(supplierId),
    enabled: ledgerNote === undefined && Boolean(supplierId),
  });

  const effectiveLedgerNote =
    ledgerNote !== undefined
      ? ledgerNote
      : (supplierDetail?.ledgerNote ?? supplierDetail?.ledger_note ?? null);

  const handleSaveLedgerNote = async (note: string | null) => {
    const updated = await updateSupplierLedgerNote(supplierId, note);
    const nextNote = updated?.ledgerNote ?? updated?.ledger_note ?? (note ? note.trim() : null);
    qc.setQueryData(['suppliers', supplierId], (old: any) =>
      old ? { ...old, ledger_note: nextNote, ledgerNote: nextNote } : updated
    );
    await qc.invalidateQueries({ queryKey: ['suppliers', supplierId] });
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
      entityType="supplier"
      entityId={supplierId}
      entityName={supplierName}
      entityCode={supplierCode}
      entityCity={supplierCity}
      entityPhone={supplierPhone}
      ledgerNote={effectiveLedgerNote}
      onSaveLedgerNote={handleSaveLedgerNote}
      canManageActions={!isCashier}
      onRefresh={() => {
        refetch();
        notesLedgerQuery.refetch();
      }}
      notesLedger={notesLedgerQuery.data ?? []}
      onAddNote={async (note, noteDate) => {
        await addSupplierNote(supplierId, note, noteDate);
        await qc.invalidateQueries({ queryKey: ['supplier-notes-ledger', supplierId] });
        toast.success('Note added');
      }}
      onUpdateNote={async (entry: PartyNoteLedgerEntry, note: string, noteDate?: string) => {
        if (entry.sourceType === 'INVOICE' && entry.invoiceId) {
          await updateSupplierInvoiceNote(supplierId, entry.invoiceId, note);
        } else {
          await updateSupplierNote(supplierId, entry.id, note, noteDate);
        }
        await qc.invalidateQueries({ queryKey: ['supplier-notes-ledger', supplierId] });
        toast.success('Note updated');
      }}
      onDeleteNote={async (entry: PartyNoteLedgerEntry) => {
        if (entry.sourceType === 'INVOICE' && entry.invoiceId) {
          await updateSupplierInvoiceNote(supplierId, entry.invoiceId, null);
        } else {
          await deleteSupplierNote(supplierId, entry.id);
        }
        await qc.invalidateQueries({ queryKey: ['supplier-notes-ledger', supplierId] });
        toast.success('Note deleted');
      }}
    />
  );
};

export default SupplierLedger;

