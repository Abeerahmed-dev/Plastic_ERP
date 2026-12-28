import React, { useState, useMemo } from 'react';
import { PartyNoteLedgerEntry } from '../utils/ledgerReconciliation';
import {
  Printer,
  Calendar,
  FileText,
  CreditCard,
  ArrowUpRight,
  ArrowDownLeft,
  Filter,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
  Loader2,
  RefreshCw,
  Search,
  Plus,
  Phone,
  Pencil,
  Trash2,
  Pin,
  StickyNote,
  X,
} from 'lucide-react';
import { invoicesService } from '../services/invoices.service';
import { purchasesService, PurchaseInvoice } from '../services/purchases.service';
import InvoiceDetailModal, { InvoiceDetailData } from './InvoiceDetailModal';
import { PaymentReceiptModal } from './Modals/PaymentReceiptModal';
import { EditPaymentModal } from './Modals/EditPaymentModal';
import { DeleteTransactionConfirmModal } from './Modals/DeleteTransactionConfirmModal';
import PurchaseFormModal from '../pages/Purchases/PurchaseFormModal';
import { toast } from '../utils/toast';
import {
  isContraPaymentMethod,
  resolveContraCounterparty,
} from '../utils/contraFormatters';

export interface StatementEntry {
  id: string;
  source_id?: string;
  date: string;
  type: 'INVOICE' | 'CREDIT_NOTE' | 'PAYMENT' | 'ADVANCE_DEPOSIT' | 'CASH_REFUND' | 'OPENING_BALANCE' | 'RETURN';
  reference_no?: string;
  reference: string;
  debit: number;
  credit: number;
  running_balance?: number;
  balance: number;
  payment_method?: string | null;
  notes?: string | null;
  contra_supplier_id?: string | null;
  contra_customer_id?: string | null;
  counterparty_name?: string | null;
  counterparty_city?: string | null;
  supplier_name?: string | null;
  supplier_city?: string | null;
  customer_name?: string | null;
  customer_city?: string | null;
}

export interface StatementOfAccountProps {
  data?: StatementEntry[] | { data?: StatementEntry[]; transactions?: StatementEntry[] };
  isLoading?: boolean;
  entityType?: 'customer' | 'supplier';
  entityId?: string;
  entityName?: string;
  entityCode?: string;
  entityCity?: string | null;
  entityPhone?: string | null;
  ledgerNote?: string | null;
  onSaveLedgerNote?: (note: string | null) => Promise<void> | void;
  notesLedger?: PartyNoteLedgerEntry[];
  onAddNote?: (note: string, noteDate?: string) => Promise<void> | void;
  onUpdateNote?: (entry: PartyNoteLedgerEntry, note: string, noteDate?: string) => Promise<void> | void;
  onDeleteNote?: (entry: PartyNoteLedgerEntry) => Promise<void> | void;
  canManageActions?: boolean;
  onRefresh?: () => void;
  onRecordPayment?: () => void;
}

function formatRs(n: number | string | undefined | null) {
  if (n === undefined || n === null) return 'Rs. 0';
  const val = Number(n);
  return `Rs. ${val.toLocaleString('en-PK', { minimumFractionDigits: 0 })}`;
}

export const StatementOfAccount: React.FC<StatementOfAccountProps> = ({
  data,
  isLoading = false,
  entityType = 'customer',
  entityId = '',
  entityName,
  entityCode,
  entityCity,
  entityPhone,
  ledgerNote,
  onSaveLedgerNote,
  notesLedger = [],
  onAddNote,
  onUpdateNote,
  onDeleteNote,
  canManageActions = true,
  onRefresh,
  onRecordPayment,
}) => {
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Pinned Ledger Note modal states
  const [isNoteModalOpen, setIsNoteModalOpen] = useState<boolean>(false);
  const [noteDraft, setNoteDraft] = useState<string>('');
  const [isSavingNote, setIsSavingNote] = useState<boolean>(false);
  const [isNoteDeleteConfirmOpen, setIsNoteDeleteConfirmOpen] = useState<boolean>(false);

  // Chronological Notes Ledger states
  const [showNotesLedger, setShowNotesLedger] = useState<boolean>(false);
  const [notesModalOpen, setNotesModalOpen] = useState<boolean>(false);
  const [editingNoteEntry, setEditingNoteEntry] = useState<PartyNoteLedgerEntry | null>(null);
  const [noteEntryText, setNoteEntryText] = useState<string>('');
  const [noteEntryDate, setNoteEntryDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [isSavingNoteEntry, setIsSavingNoteEntry] = useState<boolean>(false);
  const [deletingNoteEntry, setDeletingNoteEntry] = useState<PartyNoteLedgerEntry | null>(null);

  const activeLedgerNote =
    ledgerNote && String(ledgerNote).trim().length > 0 ? String(ledgerNote).trim() : null;
  const hasActiveNote = Boolean(activeLedgerNote);

  const openNoteEditor = () => {
    setNoteDraft(activeLedgerNote || '');
    setIsNoteModalOpen(true);
  };

  const handleSaveNoteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onSaveLedgerNote || isSavingNote) return;
    const cleaned = noteDraft.trim();
    if (!cleaned) {
      toast.error('Please enter a note or click Delete to remove an existing note.');
      return;
    }
    try {
      setIsSavingNote(true);
      await onSaveLedgerNote(cleaned);
      setIsNoteModalOpen(false);
    } catch (err: any) {
      toast.error(err?.response?.data?.error || err?.message || 'Failed to save ledger note');
    } finally {
      setIsSavingNote(false);
    }
  };

  const handleConfirmDeleteNote = async () => {
    if (!onSaveLedgerNote || isSavingNote) return;
    try {
      setIsSavingNote(true);
      await onSaveLedgerNote(null);
      setIsNoteDeleteConfirmOpen(false);
    } catch (err: any) {
      toast.error(err?.response?.data?.error || err?.message || 'Failed to delete ledger note');
    } finally {
      setIsSavingNote(false);
    }
  };

  // Drill-down & action modal states
  const [selectedInvoice, setSelectedInvoice] = useState<InvoiceDetailData | null>(null);
  const [invoiceModalOpen, setInvoiceModalOpen] = useState<boolean>(false);
  const [isFetchingInvoice, setIsFetchingInvoice] = useState<boolean>(false);

  const [selectedPayment, setSelectedPayment] = useState<StatementEntry | null>(null);
  const [paymentModalOpen, setPaymentModalOpen] = useState<boolean>(false);

  const [editingPurchase, setEditingPurchase] = useState<PurchaseInvoice | null>(null);
  const [isPurchaseEditOpen, setIsPurchaseEditOpen] = useState<boolean>(false);

  const [editingPayment, setEditingPayment] = useState<StatementEntry | null>(null);
  const [isPaymentEditOpen, setIsPaymentEditOpen] = useState<boolean>(false);

  const [deletingEntry, setDeletingEntry] = useState<StatementEntry | null>(null);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState<boolean>(false);

  // Normalize incoming data (array or object wrapper)
  const transactions: StatementEntry[] = useMemo(() => {
    if (!data) return [];
    if (Array.isArray(data)) return data;
    if (Array.isArray((data as any).data)) return (data as any).data;
    if (Array.isArray((data as any).transactions)) return (data as any).transactions;
    return [];
  }, [data]);

  // Compute summary metrics
  const { totalDebit, totalCredit, closingBalance } = useMemo(() => {
    let debitSum = 0;
    let creditSum = 0;
    for (const t of transactions) {
      debitSum += Number(t.debit || 0);
      creditSum += Number(t.credit || 0);
    }
    const lastRow = transactions.length > 0 ? transactions[transactions.length - 1] : null;
    const finalBal = lastRow ? Number(lastRow.running_balance ?? lastRow.balance ?? 0) : 0;
    return {
      totalDebit: debitSum,
      totalCredit: creditSum,
      closingBalance: finalBal,
    };
  }, [transactions]);

  // Filter transactions and display newest first while keeping chronological running_balance
  const filteredTransactions = useMemo(() => {
    const filtered = transactions.filter((t) => {
      if (typeFilter !== 'ALL') {
        if (typeFilter === 'INVOICE' && t.type !== 'INVOICE') return false;
        if (typeFilter === 'PAYMENT' && t.type !== 'PAYMENT') return false;
        if (typeFilter === 'ADVANCE' && t.type !== 'ADVANCE_DEPOSIT') return false;
        if (typeFilter === 'RETURN' && t.type !== 'CREDIT_NOTE' && t.type !== 'RETURN') return false;
        if (typeFilter === 'REFUND' && t.type !== 'CASH_REFUND') return false;
      }
      if (searchQuery.trim()) {
        const query = searchQuery.toLowerCase();
        const ref = (t.reference_no || t.reference || '').toLowerCase();
        const notes = (t.notes || '').toLowerCase();
        const counterparty = (t.counterparty_name || t.supplier_name || t.customer_name || '').toLowerCase();
        const counterpartyCity = (t.counterparty_city || t.supplier_city || t.customer_city || '').toLowerCase();
        if (!ref.includes(query) && !notes.includes(query) && !counterparty.includes(query) && !counterpartyCity.includes(query)) {
          return false;
        }
      }
      return true;
    });
    return [...filtered].reverse();
  }, [transactions, typeFilter, searchQuery]);

  const handlePrint = () => {
    const wasDark = document.documentElement.classList.contains('dark');
    if (wasDark) {
      document.documentElement.classList.remove('dark');
    }
    const handleAfter = () => {
      if (wasDark) {
        document.documentElement.classList.add('dark');
      }
      window.removeEventListener('afterprint', handleAfter);
    };
    window.addEventListener('afterprint', handleAfter);
    window.print();
  };

  // Click on reference handler (Drill-Down)
  const handleReferenceClick = async (entry: StatementEntry) => {
    const isInv = entry.type === 'INVOICE' || entry.type === 'CREDIT_NOTE' || entry.type === 'RETURN';
    const isPay = entry.type === 'PAYMENT' || entry.type === 'ADVANCE_DEPOSIT' || entry.type === 'CASH_REFUND';

    if (isInv) {
      const targetId = entry.source_id || entry.id;
      if (!targetId || targetId === 'opening') return;

      try {
        setIsFetchingInvoice(true);
        if (entityType === 'supplier') {
          const purchaseInv = await purchasesService.getInvoice(targetId);
          setSelectedInvoice(purchaseInv as any);
        } else {
          const salesInv = await invoicesService.getInvoice(targetId);
          setSelectedInvoice(salesInv as any);
        }
        setInvoiceModalOpen(true);
      } catch (err) {
        console.error('Failed to fetch invoice for drill-down:', err);
      } finally {
        setIsFetchingInvoice(false);
      }
    } else if (isPay) {
      setSelectedPayment(entry);
      setPaymentModalOpen(true);
    }
  };

  const handleEditRow = async (entry: StatementEntry) => {
    const isPurchaseBill = entityType === 'supplier' && entry.type === 'INVOICE';
    const isEditablePayment = entry.type === 'PAYMENT' || entry.type === 'ADVANCE_DEPOSIT';

    if (isPurchaseBill) {
      const targetId = entry.source_id || entry.id;
      if (!targetId || targetId === 'opening') return;
      try {
        setIsFetchingInvoice(true);
        const purchaseInv = await purchasesService.getInvoice(targetId);
        setEditingPurchase(purchaseInv);
        setIsPurchaseEditOpen(true);
      } catch (err: any) {
        toast.error(err?.response?.data?.error || err?.message || 'Failed to load purchase bill for editing');
      } finally {
        setIsFetchingInvoice(false);
      }
    } else if (isEditablePayment) {
      setEditingPayment(entry);
      setIsPaymentEditOpen(true);
    }
  };

  const handleDeleteRow = (entry: StatementEntry) => {
    setDeletingEntry(entry);
    setIsDeleteModalOpen(true);
  };

  // Render badge helper
  const renderTypeBadge = (type: string) => {
    switch (type) {
      case 'INVOICE':
        return (
          <span className="inline-flex items-center gap-1 rounded-md bg-blue-50 border border-blue-200 dark:bg-blue-950/50 dark:border-blue-800/60 dark:text-blue-300 px-2 py-0.5 text-xs font-semibold text-blue-700">
            <FileText className="w-3 h-3 text-blue-600 dark:text-blue-400" />
            {entityType === 'supplier' ? 'Purchase Bill' : 'Sales Invoice'}
          </span>
        );
      case 'PAYMENT':
        return (
          <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 border border-emerald-200 dark:bg-emerald-950/50 dark:border-emerald-800/60 dark:text-emerald-300 px-2 py-0.5 text-xs font-semibold text-emerald-700">
            <CheckCircle2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
            Payment
          </span>
        );
      case 'ADVANCE_DEPOSIT':
        return (
          <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 border border-amber-200 dark:bg-amber-950/50 dark:border-amber-800/60 dark:text-amber-300 px-2 py-0.5 text-xs font-semibold text-amber-800">
            <ArrowUpRight className="w-3 h-3 text-amber-600 dark:text-amber-400" />
            Advance Deposit
          </span>
        );
      case 'CREDIT_NOTE':
      case 'RETURN':
        return (
          <span className="inline-flex items-center gap-1 rounded-md bg-red-50 border border-red-200 dark:bg-rose-950/50 dark:border-rose-800/60 dark:text-rose-300 px-2 py-0.5 text-xs font-bold text-red-700">
            <ArrowDownLeft className="w-3 h-3 text-red-600 dark:text-rose-400" />
            Return / Credit Note
          </span>
        );
      case 'CASH_REFUND':
        return (
          <span className="inline-flex items-center gap-1 rounded-md bg-purple-50 border border-purple-200 dark:bg-purple-950/50 dark:border-purple-800/60 dark:text-purple-300 px-2 py-0.5 text-xs font-semibold text-purple-700">
            <CreditCard className="w-3 h-3 text-purple-600 dark:text-purple-400" />
            Cash Refund
          </span>
        );
      case 'OPENING_BALANCE':
        return (
          <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 border border-slate-200 dark:bg-slate-800/80 dark:border-slate-700/60 dark:text-slate-300 px-2 py-0.5 text-xs font-medium text-slate-700">
            Opening Balance
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center rounded-md bg-gray-50 border border-gray-200 dark:bg-slate-800/80 dark:border-slate-700/60 dark:text-slate-300 px-2 py-0.5 text-xs font-medium text-gray-700">
            {type.replace(/_/g, ' ')}
          </span>
        );
    }
  };

  return (
    <div className="bg-white dark:bg-[#161925] rounded-2xl shadow-sm border border-slate-200 dark:border-[#23283B] overflow-hidden print:shadow-none print:border-none">
      {/* Header & Metric Bar */}
      <div className="p-6 border-b border-slate-200 dark:border-[#23283B] bg-white dark:bg-[#161925]">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">Statement of Account</h2>
              <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:border dark:border-slate-700/60 uppercase tracking-wider">
                General Ledger
              </span>
              {(entityCity || entityPhone) && (
                <div className="flex items-center gap-2 ml-1">
                  {entityCity && (
                    <span className="text-xs font-semibold px-2.5 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700">
                      {entityCity}
                    </span>
                  )}
                  {entityPhone && (
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-0.5 rounded-md bg-blue-50 text-blue-700 border border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800 font-mono">
                      <Phone className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                      <span>{entityPhone}</span>
                    </span>
                  )}
                </div>
              )}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Unified chronological record of all invoices, returns, payments, advances, and running balance.
            </p>
          </div>

          <div className="flex items-center gap-2 print:hidden">
            {onRecordPayment && (
              <button
                type="button"
                onClick={onRecordPayment}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-amber-400 via-amber-500 to-amber-600 hover:from-amber-500 hover:to-amber-700 px-3.5 py-2 text-xs font-bold text-slate-950 transition shadow-md shadow-amber-500/20 active:scale-95 cursor-pointer"
                title="Record Payment against Invoice"
              >
                <Plus className="w-4 h-4 text-slate-950" />
                + Record Payment
              </button>
            )}
            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                className="rounded-lg border border-slate-200 dark:border-slate-700/60 p-2 text-slate-600 dark:text-slate-300 hover:bg-slate-50 hover:dark:bg-slate-800 transition cursor-pointer"
                title="Refresh Statement"
              >
                <RefreshCw className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700/60 bg-white dark:bg-[#121520] px-3.5 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 hover:dark:bg-slate-800 transition shadow-2xs cursor-pointer"
            >
              <Printer className="w-4 h-4 text-slate-600 dark:text-slate-400" />
              Print / PDF
            </button>
          </div>
        </div>

        {/* Financial KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-5">
          <div className="rounded-xl border border-slate-200 dark:border-[#23283B] bg-slate-50/60 dark:bg-[#121520] p-3.5">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400 uppercase tracking-wider">Total Debits (Charged)</span>
            <p className="text-lg font-extrabold text-slate-900 dark:text-white mt-0.5 font-mono">
              {formatRs(totalDebit)}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-[#23283B] bg-slate-50/60 dark:bg-[#121520] p-3.5">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400 uppercase tracking-wider">Total Credits (Paid/Credited)</span>
            <p className="text-lg font-extrabold text-slate-900 dark:text-white mt-0.5 font-mono">
              {formatRs(totalCredit)}
            </p>
          </div>

          <div className={`rounded-xl border p-3.5 ${
            closingBalance > 0
              ? 'bg-red-50/60 border-red-200 dark:bg-rose-950/20 dark:border-rose-900/40'
              : closingBalance < 0
              ? 'bg-emerald-50/60 border-emerald-200 dark:bg-emerald-950/20 dark:border-emerald-900/40'
              : 'bg-slate-50/60 border-slate-200 dark:bg-[#121520] dark:border-[#23283B]'
          }`}>
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-600 dark:text-slate-400 uppercase tracking-wider">Closing Balance</span>
              <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${
                closingBalance > 0
                  ? 'bg-red-100 text-red-800 dark:bg-rose-950/60 dark:text-rose-300 dark:border dark:border-rose-800/60'
                  : closingBalance < 0
                  ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border dark:border-emerald-800/60'
                  : 'bg-slate-200 text-slate-700 dark:bg-slate-800/80 dark:text-slate-300 dark:border dark:border-slate-700/60'
              }`}>
                {closingBalance > 0
                  ? 'Outstanding (Udhaar)'
                  : closingBalance < 0
                  ? 'Advance Credit'
                  : 'Settled'}
              </span>
            </div>
            <p className={`text-xl font-extrabold mt-0.5 font-mono ${
              closingBalance > 0 ? 'text-red-700 dark:text-rose-400' : closingBalance < 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-900 dark:text-white'
            }`}>
              {formatRs(Math.abs(closingBalance))} {closingBalance > 0 ? 'Dr' : closingBalance < 0 ? 'Cr' : ''}
            </p>
          </div>
        </div>

        {/* Pinned Ledger Note Banner (near top summary/balance area, hidden on print) */}
        {hasActiveNote && (
          <div
            data-testid="pinned-ledger-note-card"
            className="mt-4 rounded-xl border border-amber-200 bg-amber-50/85 dark:border-amber-800/60 dark:bg-amber-950/25 px-4 py-3 flex items-start justify-between gap-3 print:hidden"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <div className="mt-0.5 p-1.5 rounded-lg bg-amber-100 text-amber-700 dark:bg-amber-900/50 dark:text-amber-300 shrink-0">
                <Pin className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-[11px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                  Pinned Ledger Note
                </div>
                <p
                  data-testid="pinned-ledger-note-text"
                  className="mt-0.5 text-sm text-slate-800 dark:text-slate-100 whitespace-pre-wrap break-words"
                >
                  {activeLedgerNote}
                </p>
              </div>
            </div>
            {canManageActions && onSaveLedgerNote && (
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={openNoteEditor}
                  aria-label="Edit ledger note"
                  title="Edit ledger note"
                  className="p-1.5 rounded-lg text-amber-800 hover:bg-amber-100 dark:text-amber-300 dark:hover:bg-amber-900/40 transition cursor-pointer"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setIsNoteDeleteConfirmOpen(true)}
                  aria-label="Delete ledger note"
                  title="Delete ledger note"
                  className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-100 dark:text-rose-400 dark:hover:bg-rose-950/40 transition cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        )}

        {/* Filter Toolbar (print:hidden) */}
        <div className="flex flex-wrap items-center justify-between gap-3 mt-5 pt-4 border-t border-slate-100 dark:border-slate-800/60 print:hidden">
          <div className="flex items-center space-x-1 overflow-x-auto text-xs">
            {['ALL', 'INVOICE', 'PAYMENT', 'ADVANCE', 'RETURN', 'REFUND', 'NOTES'].map((tab) => (
              <button
                key={tab}
                type="button"
                data-testid={tab === 'NOTES' ? 'notes-ledger-toggle' : undefined}
                onClick={() => setTypeFilter(tab)}
                className={`px-3 py-1.5 rounded-lg transition cursor-pointer whitespace-nowrap ${
                  typeFilter === tab
                    ? 'bg-blue-600 text-white font-bold shadow-xs'
                    : tab === 'NOTES'
                    ? 'bg-slate-800 text-white font-extrabold hover:bg-slate-900 dark:bg-slate-700 dark:hover:bg-slate-600 shadow-xs'
                    : 'font-semibold text-slate-600 hover:bg-slate-100 dark:text-slate-400 hover:dark:bg-slate-800/70 hover:dark:text-slate-200'
                }`}
              >
                {tab === 'ALL'
                  ? 'All Transactions'
                  : tab === 'INVOICE'
                  ? 'Invoices'
                  : tab === 'PAYMENT'
                  ? 'Payments'
                  : tab === 'ADVANCE'
                  ? 'Advances'
                  : tab === 'RETURN'
                  ? 'Returns'
                  : tab === 'REFUND'
                  ? 'Refunds'
                  : `Notes${notesLedger.length > 0 ? ` (${notesLedger.length})` : ''}`}
              </button>
            ))}
          </div>

          <div className="relative w-64">
            <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-slate-400 dark:text-slate-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search reference or notes…"
              className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 dark:bg-[#121520] dark:text-white dark:placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-100 dark:focus:ring-blue-900/40 focus:border-blue-500"
            />
          </div>
        </div>
      </div>

      {/* Printable Heading (print only) */}
      <div className="hidden print:block p-6 border-b border-gray-300">
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-xl font-bold text-gray-900">
              Statement of Account - {entityName || 'Entity'} {entityCode ? `(${entityCode})` : ''}
            </h1>
            <p className="text-xs text-gray-500">
              Generated on {new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}
            </p>
          </div>
          {(entityCity || entityPhone) && (
            <div className="text-right">
              <div className="flex items-center gap-2 justify-end text-sm">
                {entityCity && <span className="font-semibold text-gray-800">{entityCity}</span>}
                {entityCity && entityPhone && <span className="text-gray-400">•</span>}
                {entityPhone && (
                  <span className="inline-flex items-center gap-1 font-mono text-gray-700">
                    <Phone className="w-3.5 h-3.5 text-gray-500" />
                    <span>{entityPhone}</span>
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Table */}
      {typeFilter !== 'NOTES' && (
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200 dark:divide-slate-800/80 text-sm">
          <thead className="bg-slate-50/90 dark:bg-[#0F111A] text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400">
            <tr>
              <th className="px-5 py-3.5 text-left">Date</th>
              <th className="px-5 py-3.5 text-left">Transaction Type</th>
              <th className="px-5 py-3.5 text-left">Reference</th>
              <th className="px-5 py-3.5 text-right font-mono whitespace-nowrap">Debit (Rs)</th>
              <th className="px-5 py-3.5 text-right font-mono whitespace-nowrap">Credit (Rs)</th>
              <th className="px-5 py-3.5 text-right font-mono whitespace-nowrap">Running Balance (Rs)</th>
              {canManageActions && (
                <th className="px-4 py-3.5 text-right whitespace-nowrap print:hidden">Actions</th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60 bg-white dark:bg-[#161925]">
            {isLoading && (
              <tr>
                <td colSpan={canManageActions ? 7 : 6} className="py-12 text-center text-slate-400">
                  <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2 text-blue-500" />
                  Loading financial records…
                </td>
              </tr>
            )}

            {!isLoading && filteredTransactions.length === 0 && (
              <tr>
                <td colSpan={canManageActions ? 7 : 6} className="py-12 text-center text-slate-400">
                  No statement transactions found.
                </td>
              </tr>
            )}

            {!isLoading &&
              filteredTransactions.map((row, idx) => {
                const bal = Number(row.running_balance ?? row.balance ?? 0);
                const isClickable =
                  row.type === 'INVOICE' ||
                  row.type === 'CREDIT_NOTE' ||
                  row.type === 'RETURN' ||
                  row.type === 'PAYMENT' ||
                  row.type === 'ADVANCE_DEPOSIT' ||
                  row.type === 'CASH_REFUND';

                return (
                  <tr
                    key={row.id || idx}
                    className={`transition ${
                      idx % 2 === 0
                        ? 'bg-white dark:bg-[#161925]'
                        : 'bg-slate-50/30 dark:bg-[#121520]'
                    } hover:bg-blue-50/40 hover:dark:bg-[#1d2338]`}
                  >
                    {/* Date */}
                    <td className="px-5 py-3 whitespace-nowrap text-xs font-mono font-medium text-slate-700 dark:text-slate-300">
                      {row.date
                        ? new Date(row.date).toLocaleDateString('en-GB', {
                            day: '2-digit',
                            month: 'short',
                            year: 'numeric',
                          })
                        : '—'}
                    </td>

                    {/* Transaction Type */}
                    <td className="px-5 py-3 whitespace-nowrap">
                      {renderTypeBadge(row.type)}
                      {isContraPaymentMethod(row.payment_method) && (() => {
                        const { label } = resolveContraCounterparty(row, entityType);
                        return (
                          <div className="mt-1.5 flex flex-col items-start gap-0.5">
                            <span className="inline-block rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-mono font-bold text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                              {row.payment_method?.replace(/_/g, ' ')}
                            </span>
                            {label && (
                              <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                                {label}
                              </span>
                            )}
                          </div>
                        );
                      })()}
                    </td>

                    {/* Reference (Clickable Drill-Down) */}
                    <td className="px-5 py-3 whitespace-nowrap text-xs">
                      {isClickable ? (
                        <button
                          type="button"
                          onClick={() => handleReferenceClick(row)}
                          className="group inline-flex items-center gap-1 font-mono font-bold text-blue-600 hover:text-blue-800 hover:underline cursor-pointer transition dark:text-blue-400 hover:dark:text-blue-300"
                          title={`Click to view drill-down details for ${row.reference_no || row.reference}`}
                        >
                          <span>{row.reference_no || row.reference}</span>
                          <ExternalLink className="w-3 h-3 opacity-60 group-hover:opacity-100 transition dark:text-blue-400" />
                        </button>
                      ) : (
                        <span className="font-mono text-slate-700 dark:text-slate-300 font-medium">
                          {row.reference_no || row.reference}
                        </span>
                      )}
                    </td>

                    {/* Debit */}
                    <td className="px-5 py-3 whitespace-nowrap text-right font-mono tabular-nums text-xs text-slate-800 dark:text-slate-200">
                      {Number(row.debit) > 0 ? (
                        <span className="font-semibold text-slate-900 dark:text-white">{formatRs(row.debit)}</span>
                      ) : (
                        <span className="text-slate-300 dark:text-slate-600">—</span>
                      )}
                    </td>

                    {/* Credit */}
                    <td className="px-5 py-3 whitespace-nowrap text-right font-mono tabular-nums text-xs text-slate-800 dark:text-slate-200">
                      {Number(row.credit) > 0 ? (
                        <span className="font-semibold text-slate-900 dark:text-white">{formatRs(row.credit)}</span>
                      ) : (
                        <span className="text-slate-300 dark:text-slate-600">—</span>
                      )}
                    </td>

                    {/* Running Balance */}
                    <td className="px-5 py-3 whitespace-nowrap text-right font-mono tabular-nums text-xs">
                      {bal > 0 ? (
                        <span className="font-bold text-red-600 dark:text-rose-400 inline-flex items-center gap-1">
                          {formatRs(bal)} <span className="text-[10px] font-normal text-red-500 dark:text-rose-400/80">(Dr)</span>
                        </span>
                      ) : bal < 0 ? (
                        <span className="font-bold text-emerald-600 dark:text-emerald-400 inline-flex items-center gap-1">
                          {formatRs(Math.abs(bal))} <span className="text-[10px] font-normal text-emerald-500 dark:text-emerald-400/80">(Cr)</span>
                        </span>
                      ) : (
                        <span className="text-slate-400 dark:text-slate-500 font-medium">Rs. 0</span>
                      )}
                    </td>

                    {/* Actions (Edit & Delete) */}
                    {canManageActions && (
                      <td className="px-4 py-3 whitespace-nowrap text-right print:hidden">
                        {(() => {
                          const isOpening = row.type === 'OPENING_BALANCE' || row.source_id === 'opening' || row.id === 'opening';
                          const isPurchaseBill = entityType === 'supplier' && row.type === 'INVOICE' && !isOpening;
                          const isPayment = row.type === 'PAYMENT' || row.type === 'ADVANCE_DEPOSIT';
                          const isRefund = row.type === 'CASH_REFUND';
                          const canEdit = isPurchaseBill || isPayment;
                          const canDelete = isPurchaseBill || isPayment || isRefund;

                          if (!canEdit && !canDelete) {
                            return <span className="text-xs text-slate-300 dark:text-slate-600">—</span>;
                          }

                          const refLabel = row.reference_no || row.reference;
                          return (
                            <div className="inline-flex items-center justify-end gap-1">
                              {canEdit && (
                                <button
                                  type="button"
                                  onClick={() => handleEditRow(row)}
                                  title={`Edit ${refLabel}`}
                                  aria-label={`Edit ${refLabel}`}
                                  className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-blue-50 dark:text-slate-400 dark:hover:text-blue-400 dark:hover:bg-blue-950/40 transition cursor-pointer"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {canDelete && (
                                <button
                                  type="button"
                                  onClick={() => handleDeleteRow(row)}
                                  title={`Delete ${refLabel}`}
                                  aria-label={`Delete ${refLabel}`}
                                  className="p-1.5 rounded-lg text-slate-500 hover:text-red-600 hover:bg-red-50 dark:text-slate-400 dark:hover:text-rose-400 dark:hover:bg-rose-950/40 transition cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          );
                        })()}
                      </td>
                    )}
                  </tr>
                );
              })}
          </tbody>
        </table>
      </div>
      )}

      {/* Loading overlay indicator during invoice detail fetch */}
      {isFetchingInvoice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 dark:bg-black/60 backdrop-blur-xs">
          <div className="rounded-xl bg-white dark:bg-[#161925] dark:border dark:border-[#23283B] p-4 shadow-xl flex items-center gap-3 text-sm font-semibold text-slate-800 dark:text-white">
            <Loader2 className="w-5 h-5 animate-spin text-blue-600 dark:text-blue-400" />
            Loading transaction details…
          </div>
        </div>
      )}

      {/* Drill-Down Modals */}
      {invoiceModalOpen && selectedInvoice && (
        <InvoiceDetailModal
          isOpen={invoiceModalOpen}
          onClose={() => {
            setInvoiceModalOpen(false);
            setSelectedInvoice(null);
          }}
          invoice={selectedInvoice}
          type={entityType === 'supplier' ? 'purchase' : 'sales'}
        />
      )}

      {paymentModalOpen && selectedPayment && (
        <PaymentReceiptModal
          isOpen={paymentModalOpen}
          onClose={() => {
            setPaymentModalOpen(false);
            setSelectedPayment(null);
          }}
          payment={selectedPayment}
          entityType={entityType}
          entityName={entityName}
          entityCode={entityCode}
        />
      )}

      {isPurchaseEditOpen && editingPurchase && (
        <PurchaseFormModal
          editingInvoice={editingPurchase}
          onClose={() => {
            setIsPurchaseEditOpen(false);
            setEditingPurchase(null);
          }}
          onSuccess={() => {
            toast.success(`${editingPurchase.invoice_number} updated and balances recalculated.`);
            onRefresh?.();
          }}
        />
      )}

      {isPaymentEditOpen && editingPayment && (
        <EditPaymentModal
          isOpen={isPaymentEditOpen}
          onClose={() => {
            setIsPaymentEditOpen(false);
            setEditingPayment(null);
          }}
          entityType={entityType}
          entityId={entityId}
          entityName={entityName}
          payment={editingPayment}
          onSuccess={() => {
            onRefresh?.();
          }}
        />
      )}

      {isDeleteModalOpen && deletingEntry && (
        <DeleteTransactionConfirmModal
          isOpen={isDeleteModalOpen}
          onClose={() => {
            setIsDeleteModalOpen(false);
            setDeletingEntry(null);
          }}
          entityType={entityType}
          entityId={entityId}
          entityName={entityName}
          entry={deletingEntry}
          onSuccess={() => {
            onRefresh?.();
          }}
        />
      )}

      {/* Add / Edit Pinned Ledger Note Modal (hidden on print) */}
      {isNoteModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 print:hidden">
          <div
            className="w-full max-w-md rounded-2xl bg-white dark:bg-[#161925] shadow-2xl border border-slate-200 dark:border-[#23283B] overflow-hidden"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ledger-note-modal-title"
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 dark:border-[#23283B]">
              <div className="flex items-center gap-2">
                <StickyNote className="w-4 h-4 text-amber-600" />
                <h3 id="ledger-note-modal-title" className="text-base font-bold text-slate-900 dark:text-white">
                  {hasActiveNote ? 'Edit Pinned Ledger Note' : 'Add Pinned Ledger Note'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsNoteModalOpen(false)}
                disabled={isSavingNote}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveNoteSubmit} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Note for {entityName || (entityType === 'supplier' ? 'Party' : 'Customer')}
                </label>
                <textarea
                  rows={4}
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  placeholder="Enter important reminder, payment terms, or agreement note..."
                  autoFocus
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121520] px-3 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-200 focus:border-amber-500"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-[#23283B]">
                <button
                  type="button"
                  onClick={() => setIsNoteModalOpen(false)}
                  disabled={isSavingNote}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121520] text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingNote}
                  data-testid="save-ledger-note-btn"
                  className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-sm font-bold text-slate-950 shadow-sm disabled:opacity-50 cursor-pointer"
                >
                  {isSavingNote ? 'Saving...' : 'Save Note'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Pinned Ledger Note Confirmation Modal (hidden on print) */}
      {isNoteDeleteConfirmOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/65 backdrop-blur-xs p-4 print:hidden">
          <div
            className="w-full max-w-md rounded-2xl bg-white dark:bg-[#161925] shadow-2xl border border-red-200 dark:border-rose-900/60 overflow-hidden"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-ledger-note-title"
          >
            <div className="flex items-center justify-between px-5 py-3.5 bg-gradient-to-r from-red-600 to-rose-600 text-white">
              <div className="flex items-center gap-2">
                <Trash2 className="w-4 h-4" />
                <h3 id="delete-ledger-note-title" className="text-sm font-bold">
                  Delete Pinned Ledger Note
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsNoteDeleteConfirmOpen(false)}
                disabled={isSavingNote}
                className="rounded-lg p-1 text-white/80 hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4 text-sm text-slate-700 dark:text-slate-300">
              <p>Are you sure you want to remove the pinned ledger note for {entityName || 'this party'}?</p>
              {activeLedgerNote && (
                <div className="rounded-xl bg-slate-50 dark:bg-[#121520] border border-slate-200 dark:border-slate-700 p-3 text-xs italic text-slate-600 dark:text-slate-400">
                  &ldquo;{activeLedgerNote}&rdquo;
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsNoteDeleteConfirmOpen(false)}
                  disabled={isSavingNote}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121520] text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmDeleteNote}
                  disabled={isSavingNote}
                  data-testid="confirm-delete-ledger-note"
                  className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-sm font-bold text-white shadow-sm disabled:opacity-50 cursor-pointer"
                >
                  {isSavingNote ? 'Deleting...' : 'Delete Note'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Chronological Notes Panel (print:hidden) */}
      {typeFilter === 'NOTES' && (
        <div
          data-testid="notes-ledger-panel"
          className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 shadow-xs overflow-hidden print:hidden"
        >
          <div className="flex items-center justify-between px-4 py-3 bg-slate-50/70 dark:bg-slate-800/40 border-b border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-2">
              <FileText className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">Notes</h3>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                ({notesLedger.length} {notesLedger.length === 1 ? 'entry' : 'entries'})
              </span>
            </div>
            {canManageActions && onAddNote && (
              <button
                type="button"
                data-testid="add-notes-ledger-entry"
                onClick={() => {
                  setEditingNoteEntry(null);
                  setNoteEntryText('');
                  setNoteEntryDate(new Date().toISOString().slice(0, 10));
                  setNotesModalOpen(true);
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-xs cursor-pointer"
              >
                <span>+ Add Note</span>
              </button>
            )}
          </div>

          {notesLedger.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
              No invoice notes or manual notes recorded yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-100 dark:border-slate-800 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-slate-50/60 dark:bg-slate-800/30">
                    <th className="py-2.5 px-4 whitespace-nowrap">Date</th>
                    <th className="py-2.5 px-4 whitespace-nowrap">Reference</th>
                    <th className="py-2.5 px-4">Note</th>
                    {canManageActions && (onUpdateNote || onDeleteNote) && (
                      <th className="py-2.5 px-4 text-right whitespace-nowrap">Actions</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                  {notesLedger.map((entry) => {
                    const rawDate = entry.noteDate || (entry as unknown as { date?: string }).date;
                    const parsedDate = rawDate ? new Date(rawDate) : null;
                    const formattedDate =
                      parsedDate && !Number.isNaN(parsedDate.getTime())
                        ? parsedDate.toLocaleDateString('en-GB', {
                            day: '2-digit',
                            month: 'short',
                            year: 'numeric',
                          })
                        : '-';
                    const sourceType = entry.sourceType || (entry as unknown as { source?: string }).source;
                    const invNum = entry.invoiceNumber || (entry as unknown as { invoice_number?: string | null }).invoice_number;
                    return (
                    <tr key={entry.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-4 whitespace-nowrap text-slate-600 dark:text-slate-300 font-medium">
                        {formattedDate}
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        {sourceType === 'INVOICE' ? (
                          <button
                            type="button"
                            onClick={() => {
                              const refId = entry.invoiceId || (entry as unknown as { invoice_id?: string | null }).invoice_id || undefined;
                              const matchingRow = transactions.find(
                                (r) => r.reference_no === invNum || r.reference === invNum || (refId && r.id === refId),
                              );
                              if (matchingRow) {
                                handleReferenceClick(matchingRow);
                              }
                            }}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold bg-blue-50 text-blue-700 hover:bg-blue-100 dark:bg-blue-950/50 dark:text-blue-300 border border-blue-200/70 dark:border-blue-800/60 cursor-pointer"
                          >
                            <span>{invNum || (entry.invoiceType === 'PURCHASE' ? 'Purchase Invoice' : 'Sales Invoice')}</span>
                            <ExternalLink className="w-3 h-3" />
                          </button>
                        ) : (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300 border border-amber-200/70 dark:border-amber-800/60">
                            Manual Note
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-slate-800 dark:text-slate-200 whitespace-pre-wrap">
                        {entry.note}
                      </td>
                      {canManageActions && (onUpdateNote || onDeleteNote) && (
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            {onUpdateNote && (
                              <button
                                type="button"
                                title="Edit note"
                                data-testid={`edit-note-entry-${entry.id}`}
                                onClick={() => {
                                  setEditingNoteEntry(entry);
                                  setNoteEntryText(entry.note);
                                  setNoteEntryDate(String(rawDate || new Date().toISOString()).slice(0, 10));
                                  setNotesModalOpen(true);
                                }}
                                className="p-1.5 rounded-md text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 cursor-pointer"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {onDeleteNote && (
                              <button
                                type="button"
                                title="Delete note"
                                data-testid={`delete-note-entry-${entry.id}`}
                                onClick={() => setDeletingNoteEntry(entry)}
                                className="p-1.5 rounded-md text-slate-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Add / Edit Notes Ledger Entry Modal */}
      {notesModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 print:hidden">
          <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 shadow-xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                {editingNoteEntry ? 'Edit Note' : 'Add Note'}
              </h3>
              <button
                type="button"
                onClick={() => setNotesModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              {(!editingNoteEntry || editingNoteEntry.sourceType === 'MANUAL') && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Date
                  </label>
                  <input
                    type="date"
                    value={noteEntryDate}
                    onChange={(e) => setNoteEntryDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
                  />
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Note
                </label>
                <textarea
                  rows={3}
                  value={noteEntryText}
                  onChange={(e) => setNoteEntryText(e.target.value)}
                  placeholder="Write note..."
                  data-testid="notes-ledger-textarea"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setNotesModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isSavingNoteEntry || !noteEntryText.trim()}
                  data-testid="save-notes-ledger-entry"
                  onClick={async () => {
                    if (!noteEntryText.trim()) return;
                    setIsSavingNoteEntry(true);
                    try {
                      if (editingNoteEntry && onUpdateNote) {
                        await onUpdateNote(editingNoteEntry, noteEntryText.trim(), noteEntryDate);
                      } else if (!editingNoteEntry && onAddNote) {
                        await onAddNote(noteEntryText.trim(), noteEntryDate);
                      }
                      setNotesModalOpen(false);
                    } finally {
                      setIsSavingNoteEntry(false);
                    }
                  }}
                  className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-xs font-bold text-white disabled:opacity-50 cursor-pointer"
                >
                  {isSavingNoteEntry ? 'Saving...' : 'Save Note'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Delete Notes Ledger Entry Confirmation Modal */}
      {deletingNoteEntry && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 print:hidden">
          <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 shadow-xl w-full max-w-sm overflow-hidden">
            <div className="p-5 space-y-4">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">Delete Note</h3>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Are you sure you want to delete this note?
              </p>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setDeletingNoteEntry(null)}
                  className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isSavingNoteEntry}
                  data-testid="confirm-delete-notes-ledger-entry"
                  onClick={async () => {
                    if (!onDeleteNote) return;
                    setIsSavingNoteEntry(true);
                    try {
                      await onDeleteNote(deletingNoteEntry);
                      setDeletingNoteEntry(null);
                    } finally {
                      setIsSavingNoteEntry(false);
                    }
                  }}
                  className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-xs font-bold text-white disabled:opacity-50 cursor-pointer"
                >
                  {isSavingNoteEntry ? 'Deleting...' : 'Delete'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
