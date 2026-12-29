import { useState, useMemo, useEffect, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Edit2, Trash2, RotateCcw, AlertTriangle, ChevronLeft, ChevronRight, RefreshCw, ArrowDownLeft } from 'lucide-react';
import {
  getCustomers,
  deactivateCustomer,
  restoreCustomer,
  permanentDeleteCustomer,
} from '../../services/customers.service';
import { toast } from 'sonner';
import { Customer } from '../../types/customer.types';
import { useAuthStore } from '../../store/auth.store';
import CustomerFormModal from './CustomerFormModal';
import { LogAdvanceDepositModal } from '../../components/Modals/LogAdvanceDepositModal';
import { ProcessCashRefundModal } from '../../components/Modals/ProcessCashRefundModal';
import { CascadingFilterBar } from '../../components/CascadingFilterBar';
import { useCascadingFilters } from '../../hooks/useCascadingFilters';
import { useErpSync } from '../../utils/erpSyncBus';

const LIMIT = 100;

function formatRs(n: number | string) {
  return `Rs. ${Number(n).toLocaleString('en-PK', { minimumFractionDigits: 0 })}`;
}

function formatLocalDateTime(dt?: string | null): string {
  if (!dt) return '—';
  const parsed = new Date(dt);
  if (Number.isNaN(parsed.getTime())) return String(dt);
  const y = parsed.getFullYear();
  const m = String(parsed.getMonth() + 1).padStart(2, '0');
  const d = String(parsed.getDate()).padStart(2, '0');
  const hh = String(parsed.getHours()).padStart(2, '0');
  const mm = String(parsed.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}`;
}

export default function CustomersListPage() {
  const { user, hasPermission } = useAuthStore();
  const userRole = (user?.roleName || user?.role || '').toUpperCase();
  const isCashier = userRole === 'CASHIER';
  const isOwnerOrAdmin = userRole === 'OWNER' || userRole === 'ADMIN';
  const canWrite = !isCashier && (isOwnerOrAdmin || hasPermission('customers:write'));
  const canDelete = isOwnerOrAdmin || userRole === 'ACCOUNTANT' || isCashier || hasPermission('customers:delete');
  const canCreate = canWrite || isCashier;
  const actorLabel = user?.name ? `${user.name}${userRole ? ` (${userRole})` : ''}` : 'User';
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [activeTab, setActiveTab] = useState<'CREDIT' | 'CASH' | 'DELETED'>('CREDIT');
  const [softDeleteTarget, setSoftDeleteTarget] = useState<Customer | null>(null);
  const [permDeleteTarget, setPermDeleteTarget] = useState<Customer | null>(null);
  const page = Math.max(1, Number(searchParams.get('page')) || 1);
  const setPage = useCallback((next: number | ((prev: number) => number)) => {
    setSearchParams((prevParams) => {
      const current = Math.max(1, Number(prevParams.get('page')) || 1);
      const resolved = typeof next === 'function' ? next(current) : next;
      const updated = new URLSearchParams(prevParams);
      if (resolved <= 1) {
        updated.delete('page');
      } else {
        updated.set('page', String(resolved));
      }
      return updated;
    }, { replace: true });
  }, [setSearchParams]);
  const [modalOpen, setModalOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Customer | undefined>();
  const [advanceModalOpen, setAdvanceModalOpen] = useState(false);
  const [advanceTargetCustomer, setAdvanceTargetCustomer] = useState<Customer | null>(null);
  const [refundModalOpen, setRefundModalOpen] = useState(false);
  const [refundTargetCustomer, setRefundTargetCustomer] = useState<Customer | null>(null);

  // 1. Fetch all customers for filter dropdowns (names & cities across ALL pages for active tab)
  const { data: allCustomersData } = useQuery({
    queryKey: ['customers', 'filterOptions', activeTab],
    queryFn: () =>
      getCustomers(
        activeTab === 'DELETED'
          ? { limit: 5000, is_deleted: true }
          : { limit: 5000, customer_type: activeTab }
      ),
    staleTime: 30000,
  });
  const allCustomers = allCustomersData?.data ?? [];

  const normalizedAllCustomers = useMemo(() => {
    return allCustomers.map((c) => ({
      ...c,
      city: c.city || null,
      name: c.name || '',
      invoice_number: null,
    }));
  }, [allCustomers]);

  // Phase 1: Cascading filters hook populated from ALL customers
  const {
    selectedCity,
    selectedName,
    setSelectedCity,
    setSelectedName,
    availableCities,
    availableNames,
    resetFilters,
  } = useCascadingFilters(normalizedAllCustomers);

  const [nameInput, setNameInput] = useState('');
  const [debouncedNameInput, setDebouncedNameInput] = useState('');

  useEffect(() => {
    const trimmed = nameInput.trim();
    const timer = setTimeout(() => {
      setDebouncedNameInput((prev) => {
        if (prev !== trimmed) {
          setPage(1);
        }
        return trimmed;
      });
    }, 250);
    return () => clearTimeout(timer);
  }, [nameInput]);

  const handleCityChange = (city: string | null) => {
    if (selectedCity === city && debouncedNameInput === '') return;
    setSelectedCity(city);
    setNameInput('');
    setDebouncedNameInput('');
    setPage(1);
  };

  const handleNameChange = (name: string | null) => {
    if (selectedName === name && debouncedNameInput === '') return;
    setSelectedName(name);
    setNameInput('');
    setDebouncedNameInput('');
    setPage(1);
  };

  const handleNameInputChange = (text: string) => {
    setNameInput(text);
    if (selectedName) {
      setSelectedName(null);
    }
  };

  const handleResetFilters = () => {
    resetFilters();
    setNameInput('');
    setDebouncedNameInput('');
    setPage(1);
  };

  const activeSearch = selectedName || debouncedNameInput || undefined;

  // 2. Fetch paginated customers with search and city filter applied at backend level
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['customers', page, activeTab, activeSearch, selectedCity],
    queryFn: () =>
      getCustomers(
        activeTab === 'DELETED'
          ? {
              page,
              limit: LIMIT,
              is_deleted: true,
              search: activeSearch,
              city: selectedCity || undefined,
            }
          : {
              page,
              limit: LIMIT,
              customer_type: activeTab,
              search: activeSearch,
              city: selectedCity || undefined,
            }
      ),
  });

  useErpSync(() => {
    refetch();
  });

  const deactivateMutation = useMutation({
    mutationFn: (id: string) => deactivateCustomer(id, actorLabel),
    onSuccess: () => {
      toast.success('Customer moved to Deleted archive');
      setSoftDeleteTarget(null);
      qc.invalidateQueries({ queryKey: ['customers'] });
      qc.invalidateQueries({ queryKey: ['reports'] });
    },
    onError: (err: any) => toast.error(err?.response?.data?.error || err?.message || 'Failed to delete customer'),
  });

  const restoreMutation = useMutation({
    mutationFn: (id: string) => restoreCustomer(id),
    onSuccess: () => {
      toast.success('Customer restored to active directory');
      qc.invalidateQueries({ queryKey: ['customers'] });
      qc.invalidateQueries({ queryKey: ['reports'] });
    },
    onError: (err: any) => toast.error(err?.response?.data?.error || err?.message || 'Failed to restore customer'),
  });

  const permDeleteMutation = useMutation({
    mutationFn: (id: string) => permanentDeleteCustomer(id),
    onSuccess: () => {
      toast.success('Customer permanently deleted');
      setPermDeleteTarget(null);
      qc.invalidateQueries({ queryKey: ['customers'] });
    },
    onError: (err: any) => toast.error(err?.response?.data?.error || err?.message || 'Permanent delete failed'),
  });

  const customers = data?.data ?? [];
  const meta = data?.meta;

  const filteredTableRows = customers;

  const openCreate = () => {
    setEditTarget(undefined);
    setModalOpen(true);
  };
  const openEdit = (c: Customer) => {
    if (isCashier || !canWrite) return;
    setEditTarget(c);
    setModalOpen(true);
  };
  const closeModal = () => {
    setModalOpen(false);
    setEditTarget(undefined);
  };
  const canShowAddButton = canWrite || (canCreate && activeTab === 'CREDIT');

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Page Header */}
      <div className="border-b border-gray-200 bg-white px-6 py-5">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Customers</h1>
            <p className="mt-0.5 text-sm text-gray-500">
              {meta ? `${meta.total.toLocaleString()} customers` : 'Loading…'}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={() => refetch()}
              className="rounded-lg border border-gray-300 p-2 text-gray-500 hover:bg-gray-50 transition"
              title="Refresh"
            >
              <RefreshCw className="h-4 w-4" />
            </button>
            {canShowAddButton && (
              <button
                onClick={openCreate}
                className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-amber-400 via-amber-500 to-amber-600 hover:from-amber-500 hover:to-amber-700 px-4 py-2.5 text-sm font-bold text-slate-950 shadow-md shadow-amber-500/20 active:scale-95 transition cursor-pointer"
              >
                <Plus className="h-4 w-4 text-slate-950" />
                Add Customer
              </button>
            )}
          </div>
        </div>

        {/* Master List Segment Tabs */}
        <div className="flex border-b border-gray-200 mt-5 space-x-6">
          <button
            onClick={() => {
              setActiveTab('CREDIT');
              setNameInput('');
              setDebouncedNameInput('');
              setPage(1);
            }}
            className={`pb-3 text-sm font-semibold border-b-2 transition ${
              activeTab === 'CREDIT'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
            }`}
          >
            Credit Accounts (Udhaar)
          </button>
          <button
            onClick={() => {
              setActiveTab('CASH');
              setNameInput('');
              setDebouncedNameInput('');
              setPage(1);
            }}
            className={`pb-3 text-sm font-semibold border-b-2 transition ${
              activeTab === 'CASH'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
            }`}
          >
            Cash Customers
          </button>
          {isOwnerOrAdmin && (
            <button
              onClick={() => {
                setActiveTab('DELETED');
                setNameInput('');
                setDebouncedNameInput('');
                setPage(1);
              }}
              className={`pb-3 text-sm font-semibold border-b-2 transition ${
                activeTab === 'DELETED'
                  ? 'border-rose-600 text-rose-600'
                  : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
              }`}
            >
              Deleted
            </button>
          )}
        </div>

        {/* Cascading Filter Bar */}
        <div className="mt-4">
          <CascadingFilterBar
            selectedCity={selectedCity}
            selectedName={selectedName}
            onCityChange={handleCityChange}
            onNameChange={handleNameChange}
            onNameInputChange={handleNameInputChange}
            availableCities={availableCities}
            availableNames={availableNames}
            onReset={handleResetFilters}
            showInvoice={false}
            nameLabel="Customer Name"
            namePlaceholder="Filter by customer name…"
          />
        </div>
      </div>

      {/* Table */}
      <div className="px-6 py-4">
        <div className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
          <table className="w-full text-sm">
            <thead>
              {activeTab === 'DELETED' ? (
                <tr className="border-b border-gray-100 bg-rose-50/40 text-left">
                  <th className="px-4 py-3 font-semibold text-gray-600">Code</th>
                  <th className="px-4 py-3 font-semibold text-gray-600">Name</th>
                  <th className="px-4 py-3 font-semibold text-gray-600">City</th>
                  <th className="px-4 py-3 font-semibold text-gray-600 text-right">Last Outstanding</th>
                  <th className="px-4 py-3 font-semibold text-gray-600 text-right">Last Advance</th>
                  <th className="px-4 py-3 font-semibold text-gray-600">Deleted Date</th>
                  <th className="px-4 py-3 font-semibold text-gray-600">Deleted By</th>
                  <th className="px-4 py-3 font-semibold text-gray-600 text-center">Status</th>
                  <th className="px-4 py-3 font-semibold text-gray-600 text-right">Actions</th>
                </tr>
              ) : (
                <tr className="border-b border-gray-100 bg-gray-50 text-left">
                  <th className="px-4 py-3 font-semibold text-gray-600">Code</th>
                  <th className="px-4 py-3 font-semibold text-gray-600">Name</th>
                  <th className="px-4 py-3 font-semibold text-gray-600">City</th>
                  {!isCashier && (
                    <>
                      <th className="px-4 py-3 font-semibold text-gray-600 text-right">Outstanding</th>
                      <th className="px-4 py-3 font-semibold text-gray-600 text-right">Advance (Credit)</th>
                    </>
                  )}
                  <th className="px-4 py-3 font-semibold text-gray-600 text-center">Status</th>
                  {(canWrite || canDelete) && (
                    <th className="px-4 py-3 font-semibold text-gray-600 text-right">Actions</th>
                  )}
                </tr>
              )}
            </thead>
            <tbody>
              {isLoading && (
                <tr>
                  <td colSpan={activeTab === 'DELETED' ? 9 : (canWrite || canDelete ? 7 : 6)} className="py-16 text-center text-gray-400">
                    Loading customers…
                  </td>
                </tr>
              )}
              {isError && (
                <tr>
                  <td colSpan={activeTab === 'DELETED' ? 9 : (canWrite || canDelete ? 7 : 6)} className="py-16 text-center text-red-500">
                    Failed to load customers.{' '}
                    <button onClick={() => refetch()} className="underline">Retry</button>
                  </td>
                </tr>
              )}
              {!isLoading && !isError && filteredTableRows.length === 0 && (
                <tr>
                  <td colSpan={activeTab === 'DELETED' ? 9 : (canWrite || canDelete ? 7 : 6)} className="py-16 text-center text-gray-400">
                    {activeTab === 'DELETED'
                      ? 'No deleted customers in archive.'
                      : selectedCity || selectedName
                        ? 'No customers match the active cascading filters. Try resetting filters.'
                        : 'No customers yet. Add your first one.'}
                  </td>
                </tr>
              )}
              {filteredTableRows.map((c, idx) => {
                const displayOutstanding = Number(
                  activeTab === 'DELETED'
                    ? (c.deleted_snapshot?.outstandingAtDelete ?? c.outstanding_balance ?? 0)
                    : (c.outstanding_balance ?? 0)
                );
                const displayAdvance = Number(
                  activeTab === 'DELETED'
                    ? (c.deleted_snapshot?.advanceAtDelete ?? c.advance_credit ?? 0)
                    : (c.advance_credit ?? 0)
                );
                const snapCode = c.deleted_snapshot?.code || c.code;
                const snapName = c.deleted_snapshot?.name || c.name;
                const snapCity = c.deleted_snapshot?.city ?? c.city;

                if (activeTab === 'DELETED') {
                  return (
                    <tr
                      key={c.id}
                      className={`border-b border-gray-50 transition hover:bg-rose-50/30 ${
                        idx % 2 === 0 ? 'bg-white' : 'bg-gray-50/50'
                      }`}
                    >
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => navigate(`/customers/${c.id}`)}
                          className="inline-block rounded-md bg-gray-100 px-2 py-0.5 text-xs font-mono font-semibold text-gray-700 hover:bg-gray-200 transition cursor-pointer"
                        >
                          {snapCode}
                        </button>
                      </td>
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => navigate(`/customers/${c.id}`)}
                          className="font-semibold text-gray-900 hover:text-blue-600 hover:underline cursor-pointer text-left transition"
                        >
                          {snapName}
                        </button>
                      </td>
                      <td className="px-4 py-3 text-gray-600">{snapCity ?? '—'}</td>
                      <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap">
                        <span className={displayOutstanding > 0 ? 'text-red-600 font-bold' : 'text-gray-400'}>
                          {formatRs(displayOutstanding)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap">
                        <span className={displayAdvance > 0 ? 'text-amber-600 font-bold' : 'text-gray-400'}>
                          {formatRs(displayAdvance)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-xs text-gray-600 whitespace-nowrap">
                        {formatLocalDateTime(c.deleted_at)}
                      </td>
                      <td className="px-4 py-3 text-xs text-gray-700 whitespace-nowrap">
                        {c.deleted_by || '—'}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <span className="inline-block rounded-full bg-rose-100 text-rose-700 px-2.5 py-0.5 text-xs font-semibold">
                          Deleted
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => restoreMutation.mutate(c.id)}
                            disabled={restoreMutation.isPending}
                            className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 transition cursor-pointer disabled:opacity-50"
                            title="Restore customer to active list"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            Restore
                          </button>
                          <button
                            type="button"
                            onClick={() => setPermDeleteTarget(c)}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-100 transition cursor-pointer"
                            title="Delete permanently (Owner only)"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Delete Permanently
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                }

                return (
                  <tr
                    key={c.id}
                    className={`border-b border-gray-50 transition hover:bg-blue-50/40 ${
                      idx % 2 === 0 ? 'bg-white' : 'bg-gray-50/50'
                    }`}
                  >
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => navigate(`/customers/${c.id}`)}
                        className="inline-block rounded-md bg-blue-50 px-2 py-0.5 text-xs font-mono font-semibold text-blue-700 hover:bg-blue-100 hover:text-blue-900 transition cursor-pointer"
                        title="View Customer Profile & Statement of Account"
                      >
                        {c.code}
                      </button>
                    </td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => navigate(`/customers/${c.id}`)}
                        className="font-semibold text-gray-900 hover:text-blue-600 hover:underline cursor-pointer text-left transition"
                        title="View Customer Profile & Statement of Account"
                      >
                        {c.name}
                      </button>
                    </td>
                    <td className="px-4 py-3 text-gray-600">{c.city ?? '—'}</td>
                    {!isCashier && (
                      <>
                        <td className="px-4 py-3 text-right">
                          <span
                            className={`font-semibold ${
                              displayOutstanding > 0 ? 'text-red-600 font-bold' : 'text-gray-400'
                            }`}
                          >
                            {formatRs(displayOutstanding)}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="flex items-center justify-end gap-2">
                            <span
                              className={`font-semibold ${
                                displayAdvance > 0 ? 'text-amber-600 font-bold' : 'text-gray-400'
                              }`}
                            >
                              {formatRs(displayAdvance)}
                            </span>
                            {displayAdvance > 0 && canWrite && (
                              <button
                                onClick={() => {
                                  setRefundTargetCustomer(c);
                                  setRefundModalOpen(true);
                                }}
                                className="inline-flex items-center gap-1 rounded-md bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 px-2.5 py-1 text-xs font-bold transition shadow-2xs cursor-pointer"
                                title="Issue Cash Refund from Advance Wallet"
                              >
                                <ArrowDownLeft className="w-3.5 h-3.5 text-red-600" />
                                Refund
                              </button>
                            )}
                          </div>
                        </td>
                      </>
                    )}
                    <td className="px-4 py-3 text-center">
                    <span
                      className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-medium ${
                        c.is_active
                          ? 'bg-green-100 text-green-700'
                          : 'bg-gray-100 text-gray-500'
                      }`}
                    >
                      {c.is_active ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  {(canWrite || canDelete) && (
                    <td className="px-4 py-3 text-right">
                      <div className="flex justify-end gap-2">
                        {canWrite && (
                          <button
                            onClick={() => openEdit(c)}
                            className="rounded-lg border border-gray-200 p-1.5 text-gray-500 hover:border-blue-400 hover:text-blue-600 transition"
                            title="Edit"
                          >
                            <Edit2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {canDelete && c.is_active && c.name !== 'Walk-in Cash Customer' && (
                          <button
                            onClick={() => setSoftDeleteTarget(c)}
                            className="rounded-lg border border-gray-200 p-1.5 text-gray-500 hover:border-red-400 hover:text-red-600 transition cursor-pointer"
                            title="Move to Deleted Archive"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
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

        {/* Pagination */}
        {meta && meta.totalPages > 1 && (
          <div className="mt-4 flex items-center justify-between text-sm text-gray-600">
            <span>
              Showing {(page - 1) * LIMIT + 1}–{Math.min(page * LIMIT, meta.total)} of{' '}
              {meta.total}
            </span>
            <div className="flex items-center gap-2">
              <button
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
                className="rounded-lg border border-gray-200 p-1.5 disabled:opacity-40 hover:bg-gray-50 transition"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="font-medium">Page {page} / {meta.totalPages}</span>
              <button
                disabled={page >= meta.totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="rounded-lg border border-gray-200 p-1.5 disabled:opacity-40 hover:bg-gray-50 transition"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {modalOpen && (
        <CustomerFormModal customer={editTarget} onClose={closeModal} />
      )}

      <LogAdvanceDepositModal
        isOpen={advanceModalOpen}
        entityType="customer"
        customer={advanceTargetCustomer}
        onClose={() => {
          setAdvanceModalOpen(false);
          setAdvanceTargetCustomer(null);
        }}
        onSuccess={() => qc.invalidateQueries({ queryKey: ['customers'] })}
      />

      <ProcessCashRefundModal
        isOpen={refundModalOpen}
        entityType="customer"
        customer={refundTargetCustomer}
        onClose={() => {
          setRefundModalOpen(false);
          setRefundTargetCustomer(null);
        }}
        onSuccess={() => qc.invalidateQueries({ queryKey: ['customers'] })}
      />

      {/* Soft Delete Confirmation Modal */}
      {softDeleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-xl max-w-md w-full p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-full bg-amber-100 text-amber-600 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-gray-900">Delete Customer?</h3>
                <p className="text-sm text-gray-600 mt-1">
                  Move <span className="font-semibold">{softDeleteTarget.name}</span> ({softDeleteTarget.code}) to the{' '}
                  <span className="font-semibold">Deleted</span> archive?
                </p>
              </div>
            </div>

            {(Number(softDeleteTarget.outstanding_balance || 0) > 0 ||
              Number(softDeleteTarget.advance_credit || 0) > 0) && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 space-y-1">
                <p className="font-bold">Active Balance Warning:</p>
                {Number(softDeleteTarget.outstanding_balance || 0) > 0 && (
                  <p>Outstanding Receivable: <span className="font-bold">{formatRs(softDeleteTarget.outstanding_balance)}</span></p>
                )}
                {Number(softDeleteTarget.advance_credit || 0) > 0 && (
                  <p>Advance Credit: <span className="font-bold">{formatRs(softDeleteTarget.advance_credit || 0)}</span></p>
                )}
                <p className="text-amber-800 pt-1">
                  This customer will be excluded from active receivables and new-invoice dropdowns, while historical invoices stay preserved.
                </p>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setSoftDeleteTarget(null)}
                className="px-4 py-2 rounded-lg border border-gray-200 text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => deactivateMutation.mutate(softDeleteTarget.id)}
                disabled={deactivateMutation.isPending}
                className="px-4 py-2 rounded-lg bg-rose-600 text-white text-sm font-semibold hover:bg-rose-700 disabled:opacity-50"
              >
                {deactivateMutation.isPending ? 'Deleting...' : 'Move to Deleted Archive'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Owner-Only Permanent Delete Confirmation Modal */}
      {permDeleteTarget && isOwnerOrAdmin && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-5 space-y-4 border border-rose-200">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-full bg-rose-100 text-rose-600 shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-rose-900">Delete Permanently?</h3>
                <p className="text-sm text-gray-600 mt-1">
                  Permanently remove <span className="font-semibold">{permDeleteTarget.name}</span> ({permDeleteTarget.code})? This action{' '}
                  <span className="font-bold text-rose-700">cannot be undone</span>.
                </p>
                <p className="text-xs text-gray-500 mt-2">
                  Historical sales invoices &amp; receipts will retain the customer&apos;s Code &amp; Name snapshot so past reports never break.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPermDeleteTarget(null)}
                className="px-4 py-2 rounded-lg border border-gray-200 text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => permDeleteMutation.mutate(permDeleteTarget.id)}
                disabled={permDeleteMutation.isPending}
                className="px-4 py-2 rounded-lg bg-rose-700 text-white text-sm font-semibold hover:bg-rose-800 disabled:opacity-50"
              >
                {permDeleteMutation.isPending ? 'Deleting...' : 'Delete Permanently'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
