import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Landmark,
  Wallet,
  ArrowRightLeft,
  Calendar,
  Pencil,
  Trash2,
  X,
  AlertTriangle,
  RefreshCw,
} from 'lucide-react';
import {
  bankAccountsService,
  BankAccount,
  CashToBankTransfer,
} from '../../services/bank-accounts.service';
import { toast } from 'sonner';

function getLocalYYYYMMDD(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function toLocalYMD(dateStr: string): string {
  if (!dateStr) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr;
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return String(dateStr).slice(0, 10);
  const y = parsed.getFullYear();
  const m = String(parsed.getMonth() + 1).padStart(2, '0');
  const d = String(parsed.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatDisplayDate(dateStr: string): string {
  if (!dateStr) return '—';
  const ymd = toLocalYMD(dateStr);
  const [y, m, d] = ymd.split('-');
  if (!y || !m || !d) return dateStr;
  return `${d}/${m}/${y}`;
}

export const CashBankPage: React.FC = () => {
  const [cashBalance, setCashBalance] = useState<number>(0);
  const [bankAccounts, setBankAccounts] = useState<BankAccount[]>([]);
  const [transfers, setTransfers] = useState<CashToBankTransfer[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);

  // Transfer Form State
  const [direction, setDirection] = useState<'CASH_TO_BANK' | 'BANK_TO_CASH'>('CASH_TO_BANK');
  const [amount, setAmount] = useState<string>('');
  const [selectedBankId, setSelectedBankId] = useState<string>('');
  const [date, setDate] = useState<string>(getLocalYYYYMMDD);
  const [note, setNote] = useState<string>('');

  // Edit Modal State
  const [editingTransfer, setEditingTransfer] = useState<CashToBankTransfer | null>(null);
  const [editDirection, setEditDirection] = useState<'CASH_TO_BANK' | 'BANK_TO_CASH'>('CASH_TO_BANK');
  const [editAmount, setEditAmount] = useState<string>('');
  const [editBankId, setEditBankId] = useState<string>('');
  const [editDate, setEditDate] = useState<string>('');
  const [editNote, setEditNote] = useState<string>('');
  const [savingEdit, setSavingEdit] = useState<boolean>(false);

  // Delete Modal State
  const [deletingTransfer, setDeletingTransfer] = useState<CashToBankTransfer | null>(null);
  const [deleting, setDeleting] = useState<boolean>(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [cash, banks, history] = await Promise.all([
        bankAccountsService.getCashDrawerBalance(),
        bankAccountsService.getBankAccounts(),
        bankAccountsService.listCashToBankTransfers(),
      ]);
      setCashBalance(Number(cash?.balance) || 0);
      setBankAccounts(banks || []);
      setTransfers(history || []);
      if (banks && banks.length > 0 && !selectedBankId) {
        setSelectedBankId(banks[0].id);
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to load Cash & Bank data');
    } finally {
      setLoading(false);
    }
  }, [selectedBankId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const selectedBank = useMemo(
    () => bankAccounts.find((b) => b.id === selectedBankId) || null,
    [bankAccounts, selectedBankId]
  );

  const totalBankBalance = useMemo(
    () => bankAccounts.reduce((sum, b) => sum + (Number(b.current_balance) || 0), 0),
    [bankAccounts]
  );

  const transferredToday = useMemo(() => {
    const today = getLocalYYYYMMDD();
    return transfers
      .filter((t) => toLocalYMD(t.transaction_date) === today)
      .reduce((sum, t) => sum + (Number(t.amount) || 0), 0);
  }, [transfers]);

  const handleTransferSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const numAmount = Number(amount);
    if (!Number.isFinite(numAmount) || numAmount <= 0) {
      toast.error('Please enter a valid amount greater than 0');
      return;
    }
    if (!selectedBankId) {
      toast.error('Please select a destination bank account');
      return;
    }
    if (!date) {
      toast.error('Please select a date');
      return;
    }

    setSubmitting(true);
    try {
      await bankAccountsService.transferFunds({
        from_account_id: direction === 'CASH_TO_BANK' ? 'CASH_DRAWER' : selectedBankId,
        to_account_id: direction === 'CASH_TO_BANK' ? selectedBankId : 'CASH_DRAWER',
        amount: numAmount,
        date,
        notes: note.trim() || undefined,
      });
      toast.success(
        direction === 'CASH_TO_BANK'
          ? `Transferred Rs. ${numAmount.toLocaleString()} from Cash Drawer to Bank`
          : `Transferred Rs. ${numAmount.toLocaleString()} from Bank to Cash Drawer`
      );
      setAmount('');
      setNote('');
      await loadData();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Transfer failed');
    } finally {
      setSubmitting(false);
    }
  };

  const openEditModal = (t: CashToBankTransfer) => {
    setEditingTransfer(t);
    setEditDirection(t.direction || 'CASH_TO_BANK');
    setEditAmount(String(t.amount));
    setEditBankId(t.bank_account_id);
    setEditDate(toLocalYMD(t.transaction_date));
    setEditNote(t.description || '');
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTransfer) return;
    const numAmount = Number(editAmount);
    if (!Number.isFinite(numAmount) || numAmount <= 0) {
      toast.error('Amount must be greater than 0');
      return;
    }
    if (!editBankId) {
      toast.error('Bank account is required');
      return;
    }

    setSavingEdit(true);
    try {
      await bankAccountsService.updateCashToBankTransfer(editingTransfer.id, {
        direction: editDirection,
        bank_account_id: editBankId,
        amount: numAmount,
        transaction_date: editDate,
        description: editNote.trim() || undefined,
      });
      toast.success('Transfer updated and balances reconciled');
      setEditingTransfer(null);
      await loadData();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to update transfer');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deletingTransfer) return;
    setDeleting(true);
    try {
      await bankAccountsService.deleteCashToBankTransfer(deletingTransfer.id);
      toast.success('Transfer deleted and cash/bank balances rolled back');
      setDeletingTransfer(null);
      await loadData();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to delete transfer');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2.5">
            <Landmark className="w-6 h-6 text-indigo-600" />
            Cash &amp; Bank
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Transfer physical cash from drawer to bank accounts with automatic ledger reconciliation
          </p>
        </div>
        <button
          type="button"
          onClick={loadData}
          disabled={loading}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors disabled:opacity-50"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Cash in Drawer
            </span>
            <Wallet className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="text-2xl font-bold text-slate-900 mt-2 tabular-nums">
            Rs. {cashBalance.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}
          </p>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              {selectedBank ? `${selectedBank.bank_name} Balance` : 'Total Bank Balance'}
            </span>
            <Landmark className="w-4 h-4 text-indigo-600" />
          </div>
          <p className="text-2xl font-bold text-slate-900 mt-2 tabular-nums">
            Rs.{' '}
            {(selectedBank ? Number(selectedBank.current_balance) || 0 : totalBankBalance).toLocaleString(
              undefined,
              { minimumFractionDigits: 0, maximumFractionDigits: 2 }
            )}
          </p>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Transferred Today
            </span>
            <ArrowRightLeft className="w-4 h-4 text-amber-600" />
          </div>
          <p className="text-2xl font-bold text-slate-900 mt-2 tabular-nums">
            Rs. {transferredToday.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}
          </p>
        </div>
      </div>

      {/* Transfer Form */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
            <ArrowRightLeft className="w-4 h-4 text-indigo-600" />
            {direction === 'CASH_TO_BANK'
              ? 'Cash Drawer → Bank Account Transfer'
              : 'Bank Account → Cash Drawer Transfer'}
          </h2>
          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5">
            <button
              type="button"
              onClick={() => setDirection('CASH_TO_BANK')}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                direction === 'CASH_TO_BANK'
                  ? 'bg-white text-indigo-700 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Cash → Bank
            </button>
            <button
              type="button"
              onClick={() => setDirection('BANK_TO_CASH')}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                direction === 'BANK_TO_CASH'
                  ? 'bg-white text-amber-700 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Bank → Cash
            </button>
          </div>
        </div>
        <form onSubmit={handleTransferSubmit} className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
          <div className="md:col-span-3">
            <label className="block text-xs font-semibold text-slate-600 mb-1.5">
              Amount (Rs.) *
            </label>
            <input
              type="number"
              step="0.01"
              min="0.01"
              required
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="e.g. 50000"
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 tabular-nums"
            />
          </div>

          <div className="md:col-span-3">
            <label className="block text-xs font-semibold text-slate-600 mb-1.5">
              {direction === 'CASH_TO_BANK' ? 'Destination Bank Account *' : 'Source Bank Account *'}
            </label>
            <select
              required
              value={selectedBankId}
              onChange={(e) => setSelectedBankId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="">Select bank account...</option>
              {bankAccounts.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.bank_name} — {b.account_title}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2">
            <label className="block text-xs font-semibold text-slate-600 mb-1.5">
              Date *
            </label>
            <div className="relative">
              <input
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
          </div>

          <div className="md:col-span-2">
            <label className="block text-xs font-semibold text-slate-600 mb-1.5">
              Note / Reference
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Optional note..."
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>

          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={submitting}
              className="w-full px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 transition-colors disabled:opacity-50"
            >
              {submitting ? 'Transferring...' : 'Transfer'}
            </button>
          </div>
        </form>
      </div>

      {/* Transaction History */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900">Transfer History</h2>
          <span className="text-xs font-medium text-slate-500">{transfers.length} records</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-4 py-3 font-semibold">Date</th>
                <th className="px-4 py-3 font-semibold">Direction</th>
                <th className="px-4 py-3 font-semibold text-right">Amount</th>
                <th className="px-4 py-3 font-semibold">Bank Account</th>
                <th className="px-4 py-3 font-semibold">Note / Reference</th>
                <th className="px-4 py-3 font-semibold">Created By</th>
                <th className="px-4 py-3 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {transfers.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-400">
                    {loading ? 'Loading transfers...' : 'No cash/bank transfers recorded yet.'}
                  </td>
                </tr>
              ) : (
                transfers.map((t) => (
                  <tr key={t.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="px-4 py-3 whitespace-nowrap text-slate-700">
                      <span className="inline-flex items-center gap-1.5">
                        <Calendar className="w-3.5 h-3.5 text-slate-400" />
                        {formatDisplayDate(t.transaction_date)}
                      </span>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {t.direction === 'BANK_TO_CASH' ? (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-800">
                          Bank → Cash
                        </span>
                      ) : (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-indigo-100 text-indigo-800">
                          Cash → Bank
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-right font-semibold text-slate-900 tabular-nums">
                      Rs. {Number(t.amount).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-slate-700">
                      <span className="font-medium">{t.bank_name}</span>
                      {t.account_title ? (
                        <span className="text-slate-400 text-xs ml-1.5">({t.account_title})</span>
                      ) : null}
                    </td>
                    <td className="px-4 py-3 text-slate-600 max-w-xs truncate">
                      {t.description || '—'}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-slate-600">
                      {t.created_by_name || 'System'}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditModal(t)}
                          title="Edit Transfer"
                          className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeletingTransfer(t)}
                          title="Delete Transfer"
                          className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Edit Modal */}
      {editingTransfer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-xl max-w-md w-full p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-bold text-slate-900">Edit Cash-to-Bank Transfer</h3>
              <button
                type="button"
                onClick={() => setEditingTransfer(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleEditSubmit} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Direction *</label>
                <select
                  value={editDirection}
                  onChange={(e) => setEditDirection(e.target.value as 'CASH_TO_BANK' | 'BANK_TO_CASH')}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                >
                  <option value="CASH_TO_BANK">Cash Drawer → Bank</option>
                  <option value="BANK_TO_CASH">Bank → Cash Drawer</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Amount (Rs.) *</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={editAmount}
                  onChange={(e) => setEditAmount(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Destination Bank *</label>
                <select
                  required
                  value={editBankId}
                  onChange={(e) => setEditBankId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                >
                  {bankAccounts.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.bank_name} — {b.account_title}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Date *</label>
                <input
                  type="date"
                  required
                  value={editDate}
                  onChange={(e) => setEditDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Note / Reference</label>
                <input
                  type="text"
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingTransfer(null)}
                  className="px-4 py-2 rounded-lg border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50"
                >
                  {savingEdit ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deletingTransfer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-xl max-w-sm w-full p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-full bg-rose-100 text-rose-600 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">Delete Transfer?</h3>
                <p className="text-sm text-slate-600 mt-1">
                  This will roll back{' '}
                  <span className="font-semibold">
                    Rs. {Number(deletingTransfer.amount).toLocaleString()}
                  </span>{' '}
                  {deletingTransfer.direction === 'BANK_TO_CASH' ? (
                    <>
                      from <span className="font-semibold">Cash in Drawer</span> back into{' '}
                      <span className="font-semibold">{deletingTransfer.bank_name}</span>.
                    </>
                  ) : (
                    <>
                      from <span className="font-semibold">{deletingTransfer.bank_name}</span> back into{' '}
                      <span className="font-semibold">Cash in Drawer</span>.
                    </>
                  )}
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setDeletingTransfer(null)}
                className="px-4 py-2 rounded-lg border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteConfirm}
                disabled={deleting}
                className="px-4 py-2 rounded-lg bg-rose-600 text-white text-sm font-semibold hover:bg-rose-700 disabled:opacity-50"
              >
                {deleting ? 'Deleting...' : 'Delete & Roll Back'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
