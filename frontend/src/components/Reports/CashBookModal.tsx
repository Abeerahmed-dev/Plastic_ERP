import React, { useState, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  X,
  DollarSign,
  Calendar,
  ArrowDownLeft,
  ArrowUpRight,
  RefreshCw,
  ChevronDown,
  ChevronRight,
  ShoppingBag,
  Users,
  Layers,
  Sparkles,
  TrendingDown,
  TrendingUp,
  FileDown,
  Plus,
  Pencil,
  Trash2,
  AlertTriangle,
  Wallet,
} from 'lucide-react';
import { toast } from 'sonner';
import api from '../../services/api';
import { useAuthStore } from '../../store/auth.store';
import { useReportStore } from '../../store/useReportStore';
import { downloadCashInflowOutflowPdf, CashPdfEntryInput } from '../../utils/cashLedgerPdf';

const OWNER_CASH_CATEGORIES = [
  'Opening Cash (Galla)',
  'Owner Cash Deposit',
  'Other Inflow',
] as const;

interface CashBookModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export interface OrderDetailItem {
  product_name: string;
  qty: number;
  net_kg?: number;
  price: number;
  total?: number;
}

export interface CashLedgerEntry {
  id: string;
  date: string;
  created_at: string;
  entry_type: string;
  description: string;
  amount: number;
  cash_in?: number;
  cash_out?: number;
  running_balance?: number;
  source?: 'POS' | 'CUSTOMER_PAYMENT' | 'OUTFLOW' | 'BANK_MEMO';
  source_type?: 'POS' | 'CUSTOMER_PAYMENT' | 'OUTFLOW' | 'BANK_MEMO';
  transaction_type?: 'DEPOSIT' | 'WITHDRAWAL' | 'MEMO';
  is_non_cash_memo?: boolean;
  is_owner_cash_inflow?: boolean;
  isSale?: boolean;
  ledger_type?: string;
  inflow_category?: string | null;
  note?: string | null;
  created_by_label?: string | null;
  bank_name?: string | null;
  order_details: OrderDetailItem[];
}

type FilterType = 'today' | 'yesterday' | 'this_month' | 'custom' | 'all';

export const CashBookModal: React.FC<CashBookModalProps> = ({ isOpen, onClose }) => {
  const queryClient = useQueryClient();
  const { user } = useAuthStore();
  const userRole = String(user?.roleName || user?.role || '').toUpperCase();
  const canManageCashInflow = userRole === 'OWNER' || userRole === 'ADMIN';

  const [filter, setFilter] = useState<FilterType>('today');
  const [customStartDate, setCustomStartDate] = useState('');
  const [customEndDate, setCustomEndDate] = useState('');
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({});

  // Add / Edit / Delete Owner Cash Inflow state
  const [isInflowModalOpen, setIsInflowModalOpen] = useState(false);
  const [editingInflow, setEditingInflow] = useState<CashLedgerEntry | null>(null);
  const [inflowAmount, setInflowAmount] = useState('');
  const [inflowDate, setInflowDate] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });
  const [inflowCategory, setInflowCategory] = useState<string>('Opening Cash (Galla)');
  const [inflowNote, setInflowNote] = useState('');
  const [isSavingInflow, setIsSavingInflow] = useState(false);

  const [deletingInflow, setDeletingInflow] = useState<CashLedgerEntry | null>(null);
  const [isDeletingInflow, setIsDeletingInflow] = useState(false);

  // 3-Way Cash Flow Triangulation Filters
  const [filterPos, setFilterPos] = useState<boolean>(true);
  const [filterCust, setFilterCust] = useState<boolean>(true);
  const [filterOutflows, setFilterOutflows] = useState<boolean>(true);

  const getDateRange = () => {
    const now = new Date();

    if (filter === 'today') {
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
      const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
      return { startDate: start.toISOString(), endDate: end.toISOString() };
    }

    if (filter === 'yesterday') {
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 0, 0, 0, 0);
      const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 23, 59, 59, 999);
      return { startDate: start.toISOString(), endDate: end.toISOString() };
    }

    if (filter === 'this_month') {
      const start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
      const end = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
      return { startDate: start.toISOString(), endDate: end.toISOString() };
    }

    if (filter === 'custom' && customStartDate && customEndDate) {
      const [sYear, sMonth, sDay] = customStartDate.split('-').map(Number);
      const [eYear, eMonth, eDay] = customEndDate.split('-').map(Number);
      const start = new Date(sYear, sMonth - 1, sDay, 0, 0, 0, 0);
      const end = new Date(eYear, eMonth - 1, eDay, 23, 59, 59, 999);
      return { startDate: start.toISOString(), endDate: end.toISOString() };
    }

    return { startDate: undefined, endDate: undefined };
  };

  const { startDate, endDate } = getDateRange();

  const { data: entries = [], isLoading, refetch } = useQuery<CashLedgerEntry[]>({
    queryKey: ['cashLedger', filter, startDate, endDate],
    queryFn: async () => {
      const response = await api.get<{ data: CashLedgerEntry[] }>('/reports/cash-ledger', {
        params: { startDate, endDate },
      });
      return response.data.data;
    },
    enabled: isOpen,
  });

  const toggleRow = (id: string) => {
    setExpandedRows((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  };

  const toLocalDateKey = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  const getLocalBounds = (): { startKey?: string; endKey?: string } => {
    const now = new Date();
    if (filter === 'today') {
      const k = toLocalDateKey(now);
      return { startKey: k, endKey: k };
    }
    if (filter === 'yesterday') {
      const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
      const k = toLocalDateKey(y);
      return { startKey: k, endKey: k };
    }
    if (filter === 'this_month') {
      const start = new Date(now.getFullYear(), now.getMonth(), 1);
      const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      return { startKey: toLocalDateKey(start), endKey: toLocalDateKey(end) };
    }
    if (filter === 'custom' && customStartDate && customEndDate) {
      return { startKey: customStartDate, endKey: customEndDate };
    }
    return {};
  };

  const { startKey, endKey } = getLocalBounds();

  const periodEntries = useMemo(() => {
    if (!startKey || !endKey) return entries;
    return entries.filter((item) => {
      if (item.is_owner_cash_inflow && item.date && /^\d{4}-\d{2}-\d{2}/.test(String(item.date))) {
        const itemKey = String(item.date).slice(0, 10);
        return itemKey >= startKey && itemKey <= endKey;
      }
      const raw = item.created_at || item.date;
      if (!raw) return false;
      const d = new Date(raw);
      if (Number.isNaN(d.getTime())) return false;
      const itemKey = toLocalDateKey(d);
      return itemKey >= startKey && itemKey <= endKey;
    });
  }, [entries, startKey, endKey]);

  const syncCashCaches = async () => {
    await Promise.all([
      refetch(),
      useReportStore.getState().fetchAllReports(true),
      queryClient.invalidateQueries({ queryKey: ['cashLedger'] }),
      queryClient.invalidateQueries({ queryKey: ['cash-ledger'] }),
      queryClient.invalidateQueries({ queryKey: ['bank-accounts'] }),
      queryClient.invalidateQueries({ queryKey: ['cash-drawer-balance'] }),
      queryClient.invalidateQueries({ queryKey: ['reports'] }),
      queryClient.invalidateQueries({ queryKey: ['dashboardMetrics'] }),
    ]);
  };

  const openAddCashModal = () => {
    setEditingInflow(null);
    setInflowAmount('');
    setInflowDate(toLocalDateKey(new Date()));
    setInflowCategory('Opening Cash (Galla)');
    setInflowNote('');
    setIsInflowModalOpen(true);
  };

  const openEditCashModal = (item: CashLedgerEntry, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingInflow(item);
    setInflowAmount(String(Number(item.cash_in || item.amount || 0)));
    const dateKey =
      item.date && /^\d{4}-\d{2}-\d{2}/.test(String(item.date))
        ? String(item.date).slice(0, 10)
        : toLocalDateKey(new Date(item.created_at || Date.now()));
    setInflowDate(dateKey);
    setInflowCategory(item.inflow_category || 'Opening Cash (Galla)');
    setInflowNote(item.note || '');
    setIsInflowModalOpen(true);
  };

  const handleSaveCashInflow = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(inflowAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      toast.error('Please enter a valid positive amount greater than 0.');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(inflowDate)) {
      toast.error('Please select a valid date.');
      return;
    }
    setIsSavingInflow(true);
    try {
      const payload = {
        amount: Math.round(amt * 100) / 100,
        date: inflowDate,
        category: inflowCategory || 'Opening Cash (Galla)',
        note: inflowNote.trim(),
      };
      if (editingInflow) {
        await api.put(`/reports/cash-inflows/${editingInflow.id}`, payload);
        toast.success('Owner cash inflow updated — Cash Drawer balance reconciled.');
      } else {
        await api.post('/reports/cash-inflows', payload);
        toast.success('Cash added to Drawer (Galla) — Sales & Profit unaffected.');
      }
      setIsInflowModalOpen(false);
      setEditingInflow(null);
      await syncCashCaches();
    } catch (err: any) {
      toast.error(err?.response?.data?.error || 'Failed to save cash inflow.');
    } finally {
      setIsSavingInflow(false);
    }
  };

  const handleConfirmDeleteInflow = async () => {
    if (!deletingInflow) return;
    setIsDeletingInflow(true);
    try {
      await api.delete(`/reports/cash-inflows/${deletingInflow.id}`);
      toast.success('Owner cash inflow deleted — Cash Drawer balance rolled back.');
      setDeletingInflow(null);
      await syncCashCaches();
    } catch (err: any) {
      toast.error(err?.response?.data?.error || 'Failed to delete cash inflow.');
    } finally {
      setIsDeletingInflow(false);
    }
  };

  // 3-Way Segregated Filtering
  const filteredEntries = useMemo(() => {
    return periodEntries.filter((item) => {
      if (item.is_non_cash_memo || item.transaction_type === 'MEMO' || item.source === 'BANK_MEMO') {
        return filterPos || filterCust;
      }
      const isDeposit = item.transaction_type === 'DEPOSIT' || Number(item.cash_in || 0) > 0 || (item.entry_type && item.entry_type.includes('SALE'));
      const isWithdrawal = item.transaction_type === 'WITHDRAWAL' || Number(item.cash_out || 0) > 0 || item.source === 'OUTFLOW';
      const isPos = item.source === 'POS' || item.source_type === 'POS' || (item.entry_type ? /\bPOS\b/i.test(item.entry_type) : false);
      const isCust = item.source === 'CUSTOMER_PAYMENT' || item.source_type === 'CUSTOMER_PAYMENT' || (!isPos && isDeposit);

      if (isDeposit && isPos) return filterPos;
      if (isDeposit && isCust) return filterCust;
      if (isWithdrawal) return filterOutflows;
      return true;
    });
  }, [periodEntries, filterPos, filterCust, filterOutflows]);

  // Dynamic Cash Flow Stats & Insights
  const stats = useMemo(() => {
    let posTotal = 0;
    let posCount = 0;
    let custTotal = 0;
    let custCount = 0;
    let outflowTotal = 0;
    let outflowCount = 0;

    for (const item of periodEntries) {
      if (item.is_non_cash_memo || item.transaction_type === 'MEMO' || item.source === 'BANK_MEMO') {
        continue;
      }
      const isDeposit = item.transaction_type === 'DEPOSIT' || Number(item.cash_in || 0) > 0 || (item.entry_type && item.entry_type.includes('SALE'));
      const isWithdrawal = item.transaction_type === 'WITHDRAWAL' || Number(item.cash_out || 0) > 0 || item.source === 'OUTFLOW';
      const isPos = item.source === 'POS' || item.source_type === 'POS' || (item.entry_type ? /\bPOS\b/i.test(item.entry_type) : false);

      const inAmt = Number(item.cash_in || (isDeposit ? item.amount : 0) || 0);
      const outAmt = Number(item.cash_out || (isWithdrawal ? item.amount : 0) || 0);

      if (isDeposit && isPos) {
        posTotal += inAmt;
        posCount++;
      } else if (isDeposit) {
        custTotal += inAmt;
        custCount++;
      } else if (isWithdrawal) {
        outflowTotal += outAmt;
        outflowCount++;
      }
    }

    let filteredInflow = 0;
    let filteredOutflow = 0;

    for (const item of filteredEntries) {
      if (item.is_non_cash_memo || item.transaction_type === 'MEMO' || item.source === 'BANK_MEMO') {
        continue;
      }
      const isDeposit = item.transaction_type === 'DEPOSIT' || Number(item.cash_in || 0) > 0 || (item.entry_type && item.entry_type.includes('SALE'));
      const isWithdrawal = item.transaction_type === 'WITHDRAWAL' || Number(item.cash_out || 0) > 0 || item.source === 'OUTFLOW';

      if (isDeposit) {
        filteredInflow += Number(item.cash_in || item.amount || 0);
      } else if (isWithdrawal) {
        filteredOutflow += Number(item.cash_out || item.amount || 0);
      }
    }

    return {
      posTotal: Math.round(posTotal * 100) / 100,
      posCount,
      custTotal: Math.round(custTotal * 100) / 100,
      custCount,
      outflowTotal: Math.round(outflowTotal * 100) / 100,
      outflowCount,
      filteredInflow: Math.round(filteredInflow * 100) / 100,
      filteredOutflow: Math.round(filteredOutflow * 100) / 100,
      netFilteredTotal: Math.round((filteredInflow - filteredOutflow) * 100) / 100,
    };
  }, [entries, filteredEntries]);

  const selectOnly = (type: 'POS' | 'CUST' | 'OUTFLOW') => {
    setFilterPos(type === 'POS');
    setFilterCust(type === 'CUST');
    setFilterOutflows(type === 'OUTFLOW');
  };

  const selectAll = () => {
    setFilterPos(true);
    setFilterCust(true);
    setFilterOutflows(true);
  };

  const periodLabel = filter === 'today' ? 'today' : filter === 'yesterday' ? 'yesterday' : 'this period';

  const handleDownloadPdf = () => {
    if (filter === 'custom' && (!customStartDate || !customEndDate)) {
      toast.error('Please select both start and end dates first.');
      return;
    }

    const periodTitleMap: Record<FilterType, string> = {
      today: 'Today',
      yesterday: 'Yesterday',
      this_month: 'This Month',
      custom: 'Custom Range',
      all: 'All-Time History',
    };

    const dateRangeLabel =
      startKey && endKey
        ? startKey === endKey
          ? startKey
          : `${startKey} to ${endKey}`
        : '';

    const fileSuffix =
      startKey && endKey
        ? startKey === endKey
          ? startKey
          : `${startKey}_to_${endKey}`
        : 'all-time';

    const pdfEntries: CashPdfEntryInput[] = filteredEntries.map((item) => {
      const isMemo = Boolean(item.is_non_cash_memo || item.transaction_type === 'MEMO' || item.source === 'BANK_MEMO');
      const isDeposit =
        !isMemo &&
        (item.transaction_type === 'DEPOSIT' ||
          Number(item.cash_in || 0) > 0 ||
          (Boolean(item.entry_type) && item.entry_type.includes('SALE')));

      const rawDate = item.is_owner_cash_inflow && item.date ? item.date : (item.created_at || item.date);
      const parsedDate = rawDate ? new Date(rawDate) : null;
      const dateLabel =
        typeof rawDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(rawDate)
          ? rawDate.slice(0, 10)
          : parsedDate && !Number.isNaN(parsedDate.getTime())
            ? toLocalDateKey(parsedDate)
            : String(rawDate || '').slice(0, 10) || '-';

      const amount = isMemo
        ? Number(item.amount || 0)
        : isDeposit
          ? Number(item.cash_in || item.amount || 0)
          : Number(item.cash_out || item.amount || 0);

      return {
        date: dateLabel,
        direction: isMemo ? 'MEMO' : isDeposit ? 'INFLOW' : 'OUTFLOW',
        description: item.description || (isMemo ? 'Bank Settlement (Non-Cash)' : isDeposit ? 'Cash Inflow' : 'Cash Outflow'),
        amount: Math.round(Math.abs(amount) * 100) / 100,
      };
    });

    downloadCashInflowOutflowPdf({
      periodTitle: periodTitleMap[filter],
      dateRangeLabel,
      totalInflow: stats.filteredInflow,
      totalOutflow: stats.filteredOutflow,
      netCashFlow: stats.netFilteredTotal,
      entries: pdfEntries,
      fileName: `cash-inflow-outflow-${fileSuffix}.pdf`,
    });
  };

  // Dynamic Owner Insight Text
  const getOwnerInsight = () => {
    if (filterPos && !filterCust && !filterOutflows) {
      return `We made Rs. ${stats.posTotal.toLocaleString()} strictly from walk-in POS ${periodLabel}.`;
    }
    if (!filterPos && filterCust && !filterOutflows) {
      return `We collected Rs. ${stats.custTotal.toLocaleString()} strictly from customer payments ${periodLabel}.`;
    }
    if (!filterPos && !filterCust && filterOutflows) {
      return `Total cash outflows were Rs. ${stats.outflowTotal.toLocaleString()} ${periodLabel}.`;
    }
    if (filterPos && filterCust && !filterOutflows) {
      return `Total gross cash collections: Rs. ${(stats.posTotal + stats.custTotal).toLocaleString()} ${periodLabel} (POS: Rs. ${stats.posTotal.toLocaleString()} + Customer: Rs. ${stats.custTotal.toLocaleString()}).`;
    }
    return `Net drawer cash flow ${periodLabel}: Rs. ${stats.netFilteredTotal.toLocaleString()} (Inflows: +Rs. ${stats.filteredInflow.toLocaleString()}, Outflows: -Rs. ${stats.filteredOutflow.toLocaleString()}).`;
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-3 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-200">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-5xl overflow-hidden border border-slate-200 flex flex-col h-[92vh] max-h-[94vh] dark:bg-[#121520] dark:border-[#23283B]">
        {/* Header */}
        <div className="px-4 py-2.5 bg-gradient-to-r from-emerald-600 to-teal-700 text-white flex items-center justify-between shrink-0 dark:from-[#092218] dark:to-[#0c2e22] dark:border-b dark:border-emerald-500/30">
          <div className="flex items-center gap-2.5">
            <div className="p-1.5 bg-white/10 rounded-lg dark:bg-emerald-950/60 dark:border dark:border-emerald-500/40">
              <DollarSign className="w-5 h-5 text-white dark:text-emerald-400" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-bold leading-tight">Cash Drawer Audit Ledger</h2>
              <p className="text-[11px] text-emerald-100 dark:text-emerald-300/80 font-medium leading-tight">
                Audit of physical cash sales, customer payments & outflows
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {canManageCashInflow && (
              <button
                type="button"
                onClick={openAddCashModal}
                title="Add Opening Cash (Galla) or Owner Cash Deposit"
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-bold text-xs shadow-xs transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                <span>Add Cash</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleDownloadPdf}
              disabled={isLoading}
              title="Download Cash Inflow & Outflow PDF"
              aria-label="Download Cash Inflow & Outflow PDF"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/15 hover:bg-white/25 text-white border border-white/25 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
            >
              <FileDown className="w-3.5 h-3.5" />
              <span>PDF</span>
            </button>
            <button
              onClick={onClose}
              className="p-1 text-white/80 hover:text-white hover:bg-white/10 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Period Selector Bar */}
        <div className="px-3.5 py-2 bg-emerald-50/80 border-b border-emerald-100 flex flex-wrap items-center justify-between gap-2 shrink-0 dark:bg-[#0c181f] dark:border-[#23283B]">
          <div className="flex flex-wrap items-center gap-2">
            <Calendar className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
            <span className="text-xs font-bold text-emerald-900 dark:text-emerald-300">Period:</span>
            <select
              value={filter}
              onChange={(e) => setFilter(e.target.value as FilterType)}
              className="text-xs bg-white border border-emerald-300 rounded-lg px-2.5 py-1 font-bold text-emerald-900 focus:outline-none cursor-pointer dark:bg-[#161925] dark:border-[#2D3349] dark:text-white"
            >
              <option value="today">Today (Shift Audit)</option>
              <option value="yesterday">Yesterday</option>
              <option value="this_month">This Month</option>
              <option value="custom">Custom Date Range</option>
              <option value="all">All-Time History</option>
            </select>

            {filter === 'custom' && (
              <div className="flex items-center gap-1.5 ml-1">
                <input
                  type="date"
                  value={customStartDate}
                  onChange={(e) => setCustomStartDate(e.target.value)}
                  className="text-xs bg-white border border-emerald-300 rounded-lg px-2 py-1 font-medium text-emerald-900 focus:outline-none dark:bg-[#161925] dark:border-[#2D3349] dark:text-white"
                />
                <span className="text-xs text-emerald-700 dark:text-emerald-400 font-bold">to</span>
                <input
                  type="date"
                  value={customEndDate}
                  onChange={(e) => setCustomEndDate(e.target.value)}
                  className="text-xs bg-white border border-emerald-300 rounded-lg px-2 py-1 font-medium text-emerald-900 focus:outline-none dark:bg-[#161925] dark:border-[#2D3349] dark:text-white"
                />
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
            <span className="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-900 border border-emerald-300 font-mono flex items-center gap-1 dark:bg-[#092218] dark:border-emerald-500/60 dark:text-emerald-300">
              <TrendingUp className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
              Inflow: Rs. {stats.filteredInflow.toLocaleString()}
            </span>
            <span className="px-2 py-0.5 rounded-md bg-rose-100 text-rose-900 border border-rose-300 font-mono flex items-center gap-1 dark:bg-[#25101a] dark:border-rose-500/60 dark:text-rose-300">
              <TrendingDown className="w-3 h-3 text-rose-600 dark:text-rose-400" />
              Outflow: Rs. {stats.filteredOutflow.toLocaleString()}
            </span>
            <span className="px-2.5 py-0.5 rounded-md bg-slate-900 text-white font-mono flex items-center gap-1 shadow-xs dark:bg-[#161925] dark:border dark:border-[#2D3349]">
              <DollarSign className="w-3 h-3 text-emerald-400" />
              Net Drawer: Rs. {stats.netFilteredTotal.toLocaleString()}
            </span>
          </div>
        </div>

        {/* 3-Way Cash Segregation Filters */}
        <div className="px-3.5 py-1.5 bg-slate-50 border-b border-slate-200 shrink-0 space-y-1.5 dark:bg-[#0F111A] dark:border-[#23283B]">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
              <span className="text-[11px] font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wide">
                Cash Segregation Filters:
              </span>
            </div>

            <div className="flex items-center gap-1 flex-wrap">
              <button
                onClick={() => selectOnly('POS')}
                className={`text-[10px] font-bold px-2 py-0.5 rounded-md border transition cursor-pointer ${
                  filterPos && !filterCust && !filterOutflows
                    ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs dark:bg-emerald-600 dark:border-emerald-500'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100 dark:bg-[#161925] dark:text-slate-300 dark:border-[#23283B] hover:dark:bg-[#1e2337]'
                }`}
              >
                Only POS
              </button>
              <button
                onClick={() => selectOnly('CUST')}
                className={`text-[10px] font-bold px-2 py-0.5 rounded-md border transition cursor-pointer ${
                  !filterPos && filterCust && !filterOutflows
                    ? 'bg-blue-600 text-white border-blue-600 shadow-xs dark:bg-blue-600 dark:border-blue-500'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100 dark:bg-[#161925] dark:text-slate-300 dark:border-[#23283B] hover:dark:bg-[#1e2337]'
                }`}
              >
                Only Customer
              </button>
              <button
                onClick={() => selectOnly('OUTFLOW')}
                className={`text-[10px] font-bold px-2 py-0.5 rounded-md border transition cursor-pointer ${
                  !filterPos && !filterCust && filterOutflows
                    ? 'bg-rose-600 text-white border-rose-600 shadow-xs dark:bg-rose-600 dark:border-rose-500'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100 dark:bg-[#161925] dark:text-slate-300 dark:border-[#23283B] hover:dark:bg-[#1e2337]'
                }`}
              >
                Only Outflows
              </button>
              <button
                onClick={selectAll}
                className="text-[10px] font-semibold text-slate-500 hover:text-slate-800 px-1.5 py-0.5 rounded hover:bg-slate-200 transition cursor-pointer dark:text-slate-400 hover:dark:text-white hover:dark:bg-[#1e2337]"
              >
                Reset
              </button>
            </div>
          </div>

          {/* 3 Compact Toggle Checkboxes */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {/* Filter 1: Inflow: POS */}
            <button
              type="button"
              onClick={() => setFilterPos((v) => !v)}
              className={`flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg border text-left transition-all cursor-pointer ${
                filterPos
                  ? 'bg-emerald-50/90 border-emerald-400 ring-1 ring-emerald-500/20 text-emerald-950 dark:bg-[#092218] dark:border-emerald-400 dark:ring-emerald-500/30 dark:text-white'
                  : 'bg-white border-slate-200 text-slate-400 opacity-60 hover:opacity-100 dark:bg-[#161925] dark:border-[#23283B] dark:text-slate-500'
              }`}
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <input
                  type="checkbox"
                  checked={filterPos}
                  onChange={() => {}}
                  className="w-3.5 h-3.5 text-emerald-600 rounded border-slate-300 pointer-events-none shrink-0"
                />
                <ShoppingBag className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="text-[11px] font-bold truncate">Inflow: POS</span>
              </div>
              <div className="text-right shrink-0 flex items-center gap-1.5">
                <span className="text-[11px] font-bold font-mono tabular-nums whitespace-nowrap text-emerald-700 dark:text-emerald-300">
                  Rs. {stats.posTotal.toLocaleString()}
                </span>
                <span className="text-[10px] text-slate-400 dark:text-slate-500">({stats.posCount})</span>
              </div>
            </button>

            {/* Filter 2: Inflow: Customer Payments */}
            <button
              type="button"
              onClick={() => setFilterCust((v) => !v)}
              className={`flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg border text-left transition-all cursor-pointer ${
                filterCust
                  ? 'bg-blue-50/90 border-blue-400 ring-1 ring-blue-500/20 text-blue-950 dark:bg-[#0c1b2b] dark:border-sky-400 dark:ring-sky-500/30 dark:text-white'
                  : 'bg-white border-slate-200 text-slate-400 opacity-60 hover:opacity-100 dark:bg-[#161925] dark:border-[#23283B] dark:text-slate-500'
              }`}
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <input
                  type="checkbox"
                  checked={filterCust}
                  onChange={() => {}}
                  className="w-3.5 h-3.5 text-blue-600 rounded border-slate-300 pointer-events-none shrink-0"
                />
                <Users className="w-3 h-3 text-blue-600 dark:text-sky-400 shrink-0" />
                <span className="text-[11px] font-bold truncate">Inflow: Customer</span>
              </div>
              <div className="text-right shrink-0 flex items-center gap-1.5">
                <span className="text-[11px] font-bold font-mono tabular-nums whitespace-nowrap text-blue-700 dark:text-sky-300">
                  Rs. {stats.custTotal.toLocaleString()}
                </span>
                <span className="text-[10px] text-slate-400 dark:text-slate-500">({stats.custCount})</span>
              </div>
            </button>

            {/* Filter 3: Outflows */}
            <button
              type="button"
              onClick={() => setFilterOutflows((v) => !v)}
              className={`flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg border text-left transition-all cursor-pointer ${
                filterOutflows
                  ? 'bg-rose-50/90 border-rose-400 ring-1 ring-rose-500/20 text-rose-950 dark:bg-[#25101a] dark:border-pink-500 dark:ring-pink-500/30 dark:text-white'
                  : 'bg-white border-slate-200 text-slate-400 opacity-60 hover:opacity-100 dark:bg-[#161925] dark:border-[#23283B] dark:text-slate-500'
              }`}
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <input
                  type="checkbox"
                  checked={filterOutflows}
                  onChange={() => {}}
                  className="w-3.5 h-3.5 text-rose-600 rounded border-slate-300 pointer-events-none shrink-0"
                />
                <ArrowUpRight className="w-3 h-3 text-rose-600 dark:text-pink-400 shrink-0" />
                <span className="text-[11px] font-bold truncate">Outflows</span>
              </div>
              <div className="text-right shrink-0 flex items-center gap-1.5">
                <span className="text-[11px] font-bold font-mono tabular-nums whitespace-nowrap text-rose-700 dark:text-pink-300">
                  (Rs. {stats.outflowTotal.toLocaleString()})
                </span>
                <span className="text-[10px] text-slate-400 dark:text-slate-500">({stats.outflowCount})</span>
              </div>
            </button>
          </div>
        </div>

        {/* Ledger Table View */}
        <div className="flex-1 min-h-0 px-3.5 py-2 flex flex-col">
          {isLoading ? (
            <div className="py-12 text-center text-emerald-600 dark:text-emerald-400 font-medium animate-pulse">
              Loading cash ledger statement...
            </div>
          ) : filteredEntries.length === 0 ? (
            <div className="py-12 text-center text-slate-400 font-medium bg-slate-50 rounded-xl border border-dashed border-slate-200 dark:bg-[#121520] dark:border-[#23283B] dark:text-slate-400">
              No transactions match the selected filters.
            </div>
          ) : (
            <div className="flex-1 min-h-0 overflow-y-auto overflow-x-auto rounded-xl border border-slate-200 shadow-2xs dark:border-[#23283B]">
              <table className="w-full text-xs text-left border-separate border-spacing-0">
                <thead className="text-slate-600 font-semibold uppercase tracking-wider dark:text-slate-400">
                  <tr>
                    <th className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 dark:bg-[#0F111A] dark:border-[#23283B] px-3 py-2 w-8"></th>
                    <th className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 dark:bg-[#0F111A] dark:border-[#23283B] px-3 py-2">Date & Time</th>
                    <th className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 dark:bg-[#0F111A] dark:border-[#23283B] px-3 py-2">Category</th>
                    <th className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 dark:bg-[#0F111A] dark:border-[#23283B] px-3 py-2">Description</th>
                    <th className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 dark:bg-[#0F111A] dark:border-[#23283B] px-3 py-2 text-right">Amount (PKR)</th>
                  </tr>
                </thead>
                <tbody className="text-slate-700 dark:text-slate-200 [&>tr>td]:border-b [&>tr>td]:border-slate-100 dark:[&>tr>td]:border-[#23283B] [&>tr:last-child>td]:border-b-0">
                  {filteredEntries.flatMap((item) => {
                    const isExpanded = !!expandedRows[item.id];
                    const hasLineItems = Array.isArray(item.order_details) && item.order_details.length > 0;
                    const isRefund = item.entry_type === 'CUSTOMER REFUND' || Number(item.amount) < 0;

                    const formatLocalRowDate = (raw: string | undefined) => {
                      if (!raw) return '';
                      const s = String(raw);
                      if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
                        const [y, m, d] = s.slice(0, 10).split('-').map(Number);
                        return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
                      }
                      return new Date(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
                    };
                    const dateStr = item.is_owner_cash_inflow && item.date
                      ? formatLocalRowDate(item.date)
                      : item.date
                        ? formatLocalRowDate(item.date)
                        : formatLocalRowDate(item.created_at);

                    const isOwnerCash = Boolean(item.is_owner_cash_inflow || item.entry_type === 'OWNER CASH INFLOW');
                    const isMemo = Boolean(item.is_non_cash_memo || item.transaction_type === 'MEMO' || item.source === 'BANK_MEMO');
                    const isDeposit = !isMemo && (item.transaction_type === 'DEPOSIT' || Number(item.cash_in || 0) > 0 || (item.entry_type && item.entry_type.includes('SALE')));
                    const isPos = item.source === 'POS' || item.source_type === 'POS' || (item.entry_type ? /\bPOS\b/i.test(item.entry_type) : false);
                    const isWithdrawal = !isMemo && (item.transaction_type === 'WITHDRAWAL' || Number(item.cash_out || 0) > 0 || item.source === 'OUTFLOW');

                    const amountVal = isMemo
                      ? Number(item.amount || 0)
                      : isDeposit
                        ? Number(item.cash_in || item.amount || 0)
                        : Number(item.cash_out || item.amount || 0);

                    return [
                      /* Parent Row */
                      <tr
                        key={item.id}
                        onClick={() => toggleRow(item.id)}
                        className={`transition-colors cursor-pointer ${
                          isMemo
                            ? 'bg-indigo-50/40 hover:bg-indigo-50/80 dark:bg-indigo-950/20 dark:hover:bg-indigo-950/40'
                            : isOwnerCash
                              ? 'bg-amber-50/35 hover:bg-amber-50/75 dark:bg-amber-950/15 dark:hover:bg-amber-950/30'
                              : 'hover:bg-slate-50/80 dark:hover:bg-[#1A1E2E]'
                        }`}
                      >
                        <td className="px-3 py-2 text-center">
                          {hasLineItems ? (
                            isExpanded ? (
                              <ChevronDown className="w-4 h-4 text-emerald-600 dark:text-emerald-400 inline" />
                            ) : (
                              <ChevronRight className="w-4 h-4 text-slate-400 inline" />
                            )
                          ) : (
                            <span className="w-4 h-4 inline-block" />
                          )}
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-600 whitespace-nowrap dark:text-slate-400">
                          {dateStr}
                        </td>
                        <td className="px-3 py-2 font-bold whitespace-nowrap">
                          {isMemo ? (
                            <span className="px-2 py-0.5 rounded text-[10px] bg-indigo-100 text-indigo-800 border border-indigo-200 font-semibold inline-flex items-center gap-1 dark:bg-indigo-950/60 dark:text-indigo-300 dark:border-indigo-500/50">
                              BANK TRANSFER
                            </span>
                          ) : isOwnerCash ? (
                            <span className="px-2 py-0.5 rounded text-[10px] bg-amber-100 text-amber-900 border border-amber-300 font-bold inline-flex items-center gap-1 dark:bg-amber-950/70 dark:text-amber-300 dark:border-amber-500/50">
                              <Wallet className="w-2.5 h-2.5 text-amber-700 dark:text-amber-400" />
                              OWNER CASH INFLOW
                            </span>
                          ) : isDeposit && isPos ? (
                            <span className="px-2 py-0.5 rounded text-[10px] bg-emerald-100 text-emerald-800 border border-emerald-200 font-semibold inline-flex items-center gap-1 dark:bg-emerald-950/60 dark:text-emerald-400 dark:border-emerald-500/50">
                              <ShoppingBag className="w-2.5 h-2.5" />
                              POS SALE
                            </span>
                          ) : isDeposit ? (
                            item.entry_type === 'OWNER CAPITAL' ? (
                              <span className="px-2 py-0.5 rounded text-[10px] bg-purple-100 text-purple-800 border border-purple-200 font-semibold inline-flex items-center gap-1 dark:bg-purple-950/60 dark:text-purple-300 dark:border-purple-500/50">
                                <Sparkles className="w-2.5 h-2.5 text-purple-600 dark:text-purple-400" />
                                OWNER CAPITAL
                              </span>
                            ) : item.entry_type === 'CUSTOMER ADVANCE' ? (
                              <span className="px-2 py-0.5 rounded text-[10px] bg-amber-100 text-amber-800 border border-amber-200 font-semibold inline-flex items-center gap-1 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-500/50">
                                <ArrowDownLeft className="w-2.5 h-2.5 text-amber-600 dark:text-amber-400" />
                                CUSTOMER ADVANCE
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded text-[10px] bg-blue-100 text-blue-800 border border-blue-200 font-semibold inline-flex items-center gap-1 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-500/50">
                                <Users className="w-2.5 h-2.5" />
                                CUSTOMER INFLOW
                              </span>
                            )
                          ) : (
                            <span className="px-2 py-0.5 rounded text-[10px] bg-rose-100 text-rose-800 border border-rose-200 font-semibold inline-flex items-center gap-1 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-500/50">
                              <ArrowUpRight className="w-2.5 h-2.5" />
                              {item.entry_type || 'OUTFLOW'}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 font-medium text-slate-800 dark:text-white">
                          <div className="flex items-center justify-between gap-2">
                            <div>
                              <span>{item.description}</span>
                              {isOwnerCash && (
                                <span className="ml-2 text-[10px] font-semibold text-amber-700 dark:text-amber-300/90">
                                  • Non-Sale ({item.created_by_label || 'Owner'})
                                </span>
                              )}
                            </div>
                            {isOwnerCash && canManageCashInflow && (
                              <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                                <button
                                  type="button"
                                  onClick={(e) => openEditCashModal(item, e)}
                                  title="Edit Owner Cash Inflow"
                                  aria-label="Edit Owner Cash Inflow"
                                  className="p-1 rounded-md text-amber-700 hover:bg-amber-100 border border-transparent hover:border-amber-300 transition-colors cursor-pointer dark:text-amber-300 dark:hover:bg-amber-900/40"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setDeletingInflow(item);
                                  }}
                                  title="Delete Owner Cash Inflow"
                                  aria-label="Delete Owner Cash Inflow"
                                  className="p-1 rounded-md text-rose-600 hover:bg-rose-100 border border-transparent hover:border-rose-300 transition-colors cursor-pointer dark:text-rose-400 dark:hover:bg-rose-900/40"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-bold whitespace-nowrap">
                          {isMemo ? (
                            <span className="text-indigo-700 dark:text-indigo-300" title="Credited to Bank Account (Not counted in Cash Inflow)">
                              Rs. {amountVal.toLocaleString()} (Via Bank)
                            </span>
                          ) : isDeposit ? (
                            <span className="text-emerald-600 dark:text-emerald-400">
                              +Rs. {amountVal.toLocaleString()}
                            </span>
                          ) : (
                            <span className="text-rose-600 dark:text-rose-400">
                              -Rs. {amountVal.toLocaleString()}
                            </span>
                          )}
                        </td>
                      </tr>,

                      /* Expanded Child Row */
                      isExpanded && (
                        <tr key={`detail-${item.id}`} className="bg-slate-50/80 border-b border-slate-200 dark:bg-[#0c0e14] dark:border-[#23283B]">
                          <td colSpan={5} className="p-3">
                            <div className="bg-white border border-slate-200 rounded-xl p-3 shadow-inner space-y-2 dark:bg-[#161925] dark:border-[#23283B]">
                              <div className="text-xs font-bold text-slate-700 flex items-center justify-between border-b border-slate-100 pb-2 dark:text-slate-200 dark:border-[#23283B]">
                                <span className="flex items-center gap-1.5 text-emerald-800 dark:text-emerald-400">
                                  <ShoppingBag className="w-4 h-4 text-emerald-600" />
                                  Line-Item Receipt Breakdown ({item.order_details.length} item{item.order_details.length > 1 ? 's' : ''})
                                </span>
                                <span className="text-[11px] text-slate-400 font-mono dark:text-slate-500">Order Drill-Down</span>
                              </div>

                              {item.order_details.length === 0 ? (
                                <div className="text-xs text-slate-400 italic py-2">
                                  No specific product line-items associated with this transaction.
                                </div>
                              ) : (
                                <table className="w-full text-xs text-left">
                                  <thead className="bg-slate-50 text-slate-600 font-semibold uppercase text-[10px] tracking-wider border-b border-slate-200 dark:bg-[#0F111A] dark:text-slate-400 dark:border-[#23283B]">
                                    <tr>
                                      <th className="py-2 px-3">Product Name</th>
                                      <th className="py-2 px-3 text-right">Quantity / KG</th>
                                      <th className="py-2 px-3 text-right">Price per Unit (PKR)</th>
                                      <th className="py-2 px-3 text-right">Line Total (PKR)</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100 text-slate-700">
                                    {item.order_details.map((detail, idx) => {
                                      const qtyStr = detail.net_kg
                                        ? `${Number(detail.net_kg).toLocaleString()} KG`
                                        : `${Number(detail.qty).toLocaleString()}`;
                                      const price = Number(detail.price || 0);
                                      const total = Number(detail.total || (Number(detail.qty || detail.net_kg || 0) * price));

                                      return (
                                        <tr key={idx} className="hover:bg-slate-50/50 dark:hover:bg-[#1A1E2E]">
                                          <td className="py-2 px-3 font-semibold text-slate-900 dark:text-white">
                                            {detail.product_name}
                                          </td>
                                          <td className="py-2 px-3 text-right font-mono font-medium dark:text-slate-300">
                                            {qtyStr}
                                          </td>
                                          <td className="py-2 px-3 text-right font-mono text-slate-600 dark:text-slate-400">
                                            Rs. {price.toLocaleString()}
                                          </td>
                                          <td className="py-2 px-3 text-right font-mono font-bold text-emerald-600 dark:text-emerald-400">
                                            Rs. {total.toLocaleString()}
                                          </td>
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              )}
                            </div>
                          </td>
                        </tr>
                      ),
                    ];
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Dynamic Filtered Total & Owner Insight Bar */}
        <div className="px-3.5 py-2 bg-gradient-to-r from-emerald-50 via-teal-50 to-slate-50 border-t border-emerald-200 shrink-0 dark:from-[#092218] dark:via-[#0c1e28] dark:to-[#121520] dark:border-emerald-500/30">
          <div className="flex flex-col sm:flex-row items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="p-1 rounded-lg bg-emerald-600 text-white shadow-2xs dark:bg-emerald-500/20 dark:border dark:border-emerald-400/80 dark:text-emerald-400">
                <Sparkles className="w-3.5 h-3.5" />
              </span>
              <div>
                <span className="text-[10px] font-bold text-emerald-800 uppercase tracking-wider block leading-tight dark:text-emerald-400">
                  Owner Cash Insights
                </span>
                <p className="text-[11px] font-bold text-slate-900 dark:text-slate-100 leading-tight">
                  {getOwnerInsight()}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <div className="text-right">
                <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block leading-tight dark:text-slate-400">
                  Dynamic Filtered Total ({filteredEntries.length} items)
                </span>
                <span className={`text-sm font-black font-mono tabular-nums ${
                  stats.netFilteredTotal >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'
                }`}>
                  {stats.netFilteredTotal >= 0 ? `+Rs. ${stats.netFilteredTotal.toLocaleString()}` : `-Rs. ${Math.abs(stats.netFilteredTotal).toLocaleString()}`}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Modal Action Footer */}
        <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex justify-between items-center shrink-0 dark:bg-[#0F111A] dark:border-[#23283B]">
          <button
            onClick={() => refetch()}
            className="px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-semibold text-xs rounded-xl transition flex items-center gap-1.5 cursor-pointer shadow-2xs dark:bg-[#161925] dark:border-[#2D3349] dark:text-slate-200 hover:dark:bg-[#1E2438]"
          >
            <RefreshCw className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            Refresh Statement
          </button>
          <button
            onClick={onClose}
            className="px-4 py-1.5 bg-slate-800 hover:bg-slate-900 text-white font-bold text-xs rounded-xl shadow-xs transition-all cursor-pointer dark:bg-[#1E2438] dark:border dark:border-[#2D3349] hover:dark:bg-[#28304a] dark:text-white"
          >
            Close Audit Statement
          </button>
        </div>
      </div>

      {/* Add / Edit Owner Cash Inflow Modal */}
      {isInflowModalOpen && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-950/65 backdrop-blur-xs"
          onClick={() => !isSavingInflow && setIsInflowModalOpen(false)}
        >
          <div
            className="bg-white dark:bg-[#161925] rounded-2xl border border-amber-200 dark:border-amber-500/30 shadow-2xl w-full max-w-md overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 bg-gradient-to-r from-amber-500 to-amber-600 text-slate-950 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Wallet className="w-5 h-5" />
                <div>
                  <h3 className="text-sm font-black">
                    {editingInflow ? 'Edit Owner Cash Inflow' : 'Add Cash (Opening Galla / Deposit)'}
                  </h3>
                  <p className="text-[11px] font-semibold text-slate-900/80">
                    Recorded by {user?.name || 'Owner'} • Cash Drawer Only
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isSavingInflow}
                onClick={() => setIsInflowModalOpen(false)}
                className="p-1 rounded-lg hover:bg-black/10 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveCashInflow} className="p-5 space-y-4">
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-900 font-medium dark:bg-amber-950/30 dark:border-amber-500/30 dark:text-amber-200">
                Adds directly to <strong>Cash in Drawer (Galla)</strong> & Audit Ledger only. Does <strong>not</strong> affect Sales, Profit/Loss, COGS, or Customer/Party ledgers.
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                  Amount (PKR) <span className="text-rose-500">*</span>
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={inflowAmount}
                  onChange={(e) => setInflowAmount(e.target.value)}
                  placeholder="e.g. 5000"
                  className="w-full px-3 py-2 text-sm font-bold font-mono rounded-xl border border-slate-300 dark:border-[#2D3349] dark:bg-[#0F111A] dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    Date (Local) <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="date"
                    required
                    value={inflowDate}
                    onChange={(e) => setInflowDate(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-bold rounded-xl border border-slate-300 dark:border-[#2D3349] dark:bg-[#0F111A] dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    Type / Category <span className="text-rose-500">*</span>
                  </label>
                  <select
                    value={inflowCategory}
                    onChange={(e) => setInflowCategory(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-bold rounded-xl border border-slate-300 dark:border-[#2D3349] dark:bg-[#0F111A] dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500 cursor-pointer"
                  >
                    {OWNER_CASH_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                  Note / Description (Optional)
                </label>
                <textarea
                  rows={2}
                  value={inflowNote}
                  onChange={(e) => setInflowNote(e.target.value)}
                  placeholder="e.g. Morning change for drawer / cash float..."
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-[#2D3349] dark:bg-[#0F111A] dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500 resize-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-[#23283B]">
                <button
                  type="button"
                  disabled={isSavingInflow}
                  onClick={() => setIsInflowModalOpen(false)}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 dark:bg-[#0F111A] dark:text-slate-300 dark:hover:bg-[#1E2438] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingInflow}
                  className="px-4 py-2 rounded-xl text-xs font-black bg-amber-500 hover:bg-amber-400 text-slate-950 shadow-sm transition-colors cursor-pointer disabled:opacity-50"
                >
                  {isSavingInflow ? 'Saving...' : editingInflow ? 'Update Cash Entry' : 'Save Cash Inflow'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deletingInflow && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-950/65 backdrop-blur-xs"
          onClick={() => !isDeletingInflow && setDeletingInflow(null)}
        >
          <div
            className="bg-white dark:bg-[#161925] rounded-2xl border border-rose-200 dark:border-rose-500/40 shadow-2xl w-full max-w-sm overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 bg-rose-600 text-white flex items-center gap-2">
              <AlertTriangle className="w-5 h-5" />
              <h3 className="text-sm font-black">Confirm Delete Cash Inflow</h3>
            </div>
            <div className="p-5 space-y-3">
              <p className="text-xs text-slate-600 dark:text-slate-300">
                Deleting this entry will atomically deduct{' '}
                <strong className="font-mono text-rose-600 dark:text-rose-400">
                  Rs. {Number(deletingInflow.cash_in || deletingInflow.amount || 0).toLocaleString()}
                </strong>{' '}
                from your <strong>Cash in Drawer (Galla)</strong> balance.
              </p>
              <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#0F111A] border border-slate-200 dark:border-[#23283B] text-xs">
                <div className="font-bold text-slate-800 dark:text-white">{deletingInflow.description}</div>
                <div className="text-[11px] text-slate-500 font-mono mt-0.5">{String(deletingInflow.date || '').slice(0, 10)}</div>
              </div>
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={isDeletingInflow}
                  onClick={() => setDeletingInflow(null)}
                  className="px-3.5 py-1.5 rounded-xl text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 dark:bg-[#0F111A] dark:text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isDeletingInflow}
                  onClick={handleConfirmDeleteInflow}
                  className="px-4 py-1.5 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white shadow-xs cursor-pointer disabled:opacity-50"
                >
                  {isDeletingInflow ? 'Deleting...' : 'Delete & Reverse Balance'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default CashBookModal;
