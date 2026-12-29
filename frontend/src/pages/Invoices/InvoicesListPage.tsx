import { useState, useMemo, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Plus, FileText, RotateCcw, ShoppingCart, Printer, ArrowLeft, UserCheck, ShieldCheck, User, Clock, Edit2, Lock } from 'lucide-react';
import { invoicesService } from '../../services/invoices.service';
import { posService } from '../../services/pos.service';
import { offlineVaultService, OFFLINE_VAULT_CHANGED_EVENT, OfflineInvoiceRecord } from '../../services/offline-vault.service';
import { useAuthStore } from '../../store/auth.store';
import { InvoiceFormModal } from './InvoiceFormModal';
import { InvoicePOSModal } from './InvoicePOSModal';
import { HeldInvoicesModal } from './HeldInvoicesModal';
import { ProcessReturnModal } from './ProcessReturnModal';
import InvoiceDetailModal, { InvoiceDetailData } from '../../components/InvoiceDetailModal';
import { CascadingFilterBar } from '../../components/CascadingFilterBar';
import { useCascadingFilters } from '../../hooks/useCascadingFilters';
import { RecordPaymentModal } from '../../components/Modals/RecordPaymentModal';
import { getCustomers } from '../../services/customers.service';
import { Pagination } from '../../components/Common/Pagination';
import { printThermalReceipt } from '../../utils/printThermal';
import { useErpSync } from '../../utils/erpSyncBus';
import { A4InvoicePrintPortal, prepareInvoiceForPrint } from '../../components/print';
import { productsService } from '../../services/products.service';
import { toast } from '../../utils/toast';

interface InvoicesListPageProps {
  defaultType?: 'erp' | 'pos' | 'all';
}

export default function InvoicesListPage({ defaultType }: InvoicesListPageProps = {}) {
  const { user, hasPermission } = useAuthStore();
  const userRole = (user?.roleName || user?.role || '').toUpperCase();
  const isCashier = userRole === 'CASHIER';
  const isOwner = userRole === 'OWNER' || userRole === 'ADMIN';
  const isOwnerOrAccountant = isOwner || userRole === 'ACCOUNTANT';

  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const typeParam = searchParams.get('type');

  const initialTab = (defaultType || (typeParam === 'pos' ? 'pos' : typeParam === 'all' ? 'all' : 'erp')) as 'erp' | 'pos' | 'all';
  const [activeTab, setActiveTab] = useState<'erp' | 'pos' | 'all'>(
    ['erp', 'pos', 'all'].includes(initialTab) ? initialTab : 'erp'
  );

  useEffect(() => {
    if (defaultType && defaultType !== activeTab) {
      setActiveTab(defaultType);
    } else if (typeParam && ['erp', 'pos', 'all'].includes(typeParam) && typeParam !== activeTab) {
      setActiveTab(typeParam as 'erp' | 'pos' | 'all');
    }
  }, [defaultType, typeParam, activeTab]);

  const [currentPage, setCurrentPage] = useState(1);
  const PAGE_SIZE = 20;
  const [selectedRoleFilter, setSelectedRoleFilter] = useState<'ALL' | 'ADMIN' | 'CASHIER'>('ALL');
  const [selectedStatus, setSelectedStatus] = useState<string>('All');
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [selectedStartDate, setSelectedStartDate] = useState<string>('');
  const [selectedEndDate, setSelectedEndDate] = useState<string>('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [useClassicModal, setUseClassicModal] = useState(false);
  const [isHeldModalOpen, setIsHeldModalOpen] = useState(false);
  const [resumedHeldData, setResumedHeldData] = useState<any>(null);
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [detailModalInvoice, setDetailModalInvoice] = useState<InvoiceDetailData | null>(null);
  const [isDetailModalOpen, setIsDetailModalOpen] = useState(false);
  const [editModalInvoice, setEditModalInvoice] = useState<any | null>(null);
  const [printingInvoiceId, setPrintingInvoiceId] = useState<string | null>(null);
  const [invoiceToPrint, setInvoiceToPrint] = useState<any | null>(null);
  const [printCopyMode, setPrintCopyMode] = useState<'ORIGINAL' | 'DUPLICATE' | 'BOTH'>('ORIGINAL');

  const { data: allProducts = [] } = useQuery({
    queryKey: ['products'],
    queryFn: () => productsService.getProducts(),
    staleTime: 5 * 60 * 1000,
  });

  const [returnInvoiceId, setReturnInvoiceId] = useState<string | null>(null);
  const [isReturnModalOpen, setIsReturnModalOpen] = useState(false);

  const canWrite = isCashier || isOwner || hasPermission('customers:write') || hasPermission('sales:write');
  const canEditInvoices = isOwner || userRole === 'ACCOUNTANT';

  const { data: serverInvoices = [], isLoading, refetch } = useQuery({
    queryKey: ['invoices'],
    queryFn: invoicesService.getInvoices,
  });

  const [offlineRecords, setOfflineRecords] = useState<OfflineInvoiceRecord[]>([]);

  useEffect(() => {
    const loadOffline = () => {
      offlineVaultService.getOfflineInvoices()
        .then((recs) => setOfflineRecords(recs))
        .catch(() => setOfflineRecords([]));
    };
    loadOffline();
    window.addEventListener(OFFLINE_VAULT_CHANGED_EVENT, loadOffline);
    return () => window.removeEventListener(OFFLINE_VAULT_CHANGED_EVENT, loadOffline);
  }, []);

  const invoices = useMemo(() => {
    const serverOfflineIds = new Set(
      (serverInvoices || [])
        .map((inv: any) => inv?.offline_id)
        .filter((oid: any) => typeof oid === 'string' && oid.length > 0)
    );

    const offlineDisplayRows = [...offlineRecords]
      .filter((rec) => !serverOfflineIds.has(rec.id))
      .sort((a, b) => Number(b.timestamp || 0) - Number(a.timestamp || 0))
      .map((rec) => {
        const preview = rec.printable_preview || {};
        const fallbackInvNum = rec.record_type === 'POS' ? `POS-OFF-${rec.id.slice(0, 6)}` : `INV-OFF-${rec.id.slice(0, 6)}`;
        return {
          ...preview,
          id: rec.id,
          is_offline_pending: true,
          sync_error: rec.sync_error,
          invoice_number: preview.invoice_number || rec.local_bill_number || fallbackInvNum,
          customer_id: rec.customer_id || preview.customer_id || 'WALK-IN',
          customer_name: preview.customer_name || rec.customer_name || rec.walk_in_customer_name || 'Walk-In Customer',
          walk_in_customer_name: preview.walk_in_customer_name ?? rec.walk_in_customer_name ?? null,
          subtotal: preview.subtotal ?? rec.subtotal ?? 0,
          discount: preview.discount ?? rec.discount ?? 0,
          delivery_charge: preview.delivery_charge ?? rec.delivery_charges ?? 0,
          slip_charges: preview.slip_charges ?? rec.slip_charges ?? 0,
          total_amount: preview.total_amount ?? rec.total_amount ?? 0,
          paid_amount: preview.paid_amount ?? rec.amount_paid ?? 0,
          payment_method: preview.payment_method ?? rec.payment_method,
          supplier_id: preview.supplier_id ?? rec.supplier_id ?? null,
          supplier_name: preview.supplier_name ?? rec.supplier_name ?? null,
          supplier_city: preview.supplier_city ?? rec.supplier_city ?? null,
          counterparty_name: preview.counterparty_name ?? rec.counterparty_name ?? preview.supplier_name ?? rec.supplier_name ?? null,
          counterparty_city: preview.counterparty_city ?? rec.counterparty_city ?? preview.supplier_city ?? rec.supplier_city ?? null,
          date: preview.date || rec.payload?.date || new Date(rec.timestamp).toISOString().split('T')[0],
          created_at: preview.created_at || new Date(rec.timestamp).toISOString(),
          notes: rec.record_type === 'POS' ? 'POS Offline Sale' : (preview.notes || rec.payload?.notes || null),
          created_by_name: preview.created_by_name || rec.created_by_name || user?.name || 'Staff',
          created_by_role: preview.created_by_role || userRole || 'CASHIER',
          items: preview.items || rec.items || [],
        };
      });

    return [...offlineDisplayRows, ...serverInvoices];
  }, [offlineRecords, serverInvoices, user?.name, userRole]);

  const { data: allHeldOrders = [], isLoading: isLoadingHeldOrders, refetch: refetchHeldOrders } = useQuery({
    queryKey: ['posHeldOrders'],
    queryFn: () => posService.getHeldOrders(),
  });

  useErpSync(() => {
    refetch();
    refetchHeldOrders();
  });

  const erpHeldOrders = useMemo(() => {
    return allHeldOrders.filter((o) =>
      o.reference_note?.startsWith('[ERP]') ||
      (o.items && o.items.some((i: any) => i.selected_family_name || i.selected_variant_id))
    );
  }, [allHeldOrders]);

  const { data: customersResponse } = useQuery({
    queryKey: ['customers', 'all-for-invoices'],
    queryFn: () => getCustomers({ page: 1, limit: 5000 }),
    staleTime: 30000,
  });
  const customersList = customersResponse?.data || [];

  // Summary counts
  const { erpCount, posCount, allCount } = useMemo(() => {
    let erp = 0;
    let pos = 0;

    for (const inv of invoices) {
      const isPos = String(inv.invoice_number || '').startsWith('POS-') || (inv.notes && inv.notes.includes('POS'));
      if (isPos) {
        pos++;
      } else {
        erp++;
      }
    }

    return {
      erpCount: erp,
      posCount: pos,
      allCount: invoices.length,
    };
  }, [invoices]);

  // Filter invoices based on active tab
  const activeInvoices = useMemo(() => {
    if (activeTab === 'pos') {
      return invoices.filter((inv: any) =>
        String(inv.invoice_number || '').startsWith('POS-') || (inv.notes && inv.notes.includes('POS'))
      );
    }
    if (activeTab === 'erp') {
      return invoices.filter((inv: any) =>
        !String(inv.invoice_number || '').startsWith('POS-') && !(inv.notes && inv.notes.includes('POS'))
      );
    }
    return invoices;
  }, [invoices, activeTab]);

  // Role counts and filtering (Admin vs Cashier)
  const roleCounts = useMemo(() => {
    let admin = 0;
    let cashier = 0;
    for (const inv of activeInvoices) {
      const role = (inv.created_by_role || inv.creator?.role || 'ADMIN').toUpperCase();
      if (role === 'CASHIER') {
        cashier++;
      } else {
        admin++;
      }
    }
    return {
      all: activeInvoices.length,
      admin,
      cashier,
    };
  }, [activeInvoices]);

  const roleFilteredInvoices = useMemo(() => {
    if (selectedRoleFilter === 'ALL') return activeInvoices;
    return activeInvoices.filter((inv: any) => {
      const role = (inv.created_by_role || inv.creator?.role || 'ADMIN').toUpperCase();
      if (selectedRoleFilter === 'CASHIER') {
        return role === 'CASHIER';
      }
      return role === 'ADMIN' || role === 'OWNER';
    });
  }, [activeInvoices, selectedRoleFilter]);

  const normalizedInvoices = useMemo(() => {
    return roleFilteredInvoices.map((inv: any) => ({
      ...inv,
      city: inv.city || inv.customer_city || null,
      name: inv.walk_in_customer_name || inv.customer_name || inv.name || '',
      invoice_number: inv.invoice_number || '',
    }));
  }, [roleFilteredInvoices]);

  // Cascading filters hook (dynamically bound to filtered invoices)
  const {
    selectedCity,
    selectedName,
    selectedInvoice,
    setSelectedCity,
    setSelectedName,
    setSelectedInvoice,
    availableCities,
    availableNames,
    availableInvoices,
    resetFilters,
  } = useCascadingFilters(normalizedInvoices);

  const handleResetFilters = () => {
    resetFilters();
    setSelectedStatus('All');
    setSelectedDate('');
    setSelectedStartDate('');
    setSelectedEndDate('');
    setCurrentPage(1);
  };

  const handleOpenInvoice = async (invoiceOrId: any) => {
    const localMatch = typeof invoiceOrId === 'object'
      ? invoiceOrId
      : invoices.find((inv: any) => inv.id === invoiceOrId);

    if (localMatch?.is_offline_pending) {
      setDetailModalInvoice(prepareInvoiceForPrint(localMatch, allProducts) as any);
      setIsDetailModalOpen(true);
      return;
    }

    const id = typeof invoiceOrId === 'string' ? invoiceOrId : invoiceOrId?.id;
    try {
      const detail = await invoicesService.getInvoice(id);
      setDetailModalInvoice(detail as any);
      setIsDetailModalOpen(true);
    } catch (err) {
      console.error('Failed to fetch invoice details:', err);
    }
  };

  const handleInitiateReturn = (id: string) => {
    setReturnInvoiceId(id);
    setIsReturnModalOpen(true);
  };

  const handleOpenEdit = (inv: any) => {
    const isPosBill =
      String(inv?.invoice_number || '').startsWith('POS-') ||
      (inv?.notes && String(inv.notes).includes('POS')) ||
      activeTab === 'pos';
    if (isPosBill) {
      navigate(`/pos?edit=${encodeURIComponent(inv.id)}`);
      return;
    }
    setEditModalInvoice(inv);
    setUseClassicModal(false);
    setIsModalOpen(true);
  };

  const handlePrintThermal = async (invoice: any) => {
    try {
      setPrintingInvoiceId(invoice.id);
      let detail = invoice;
      if (!invoice.is_offline_pending) {
        detail = await invoicesService.getInvoice(invoice.id);
      }
      const items = (detail as any)?.items || [];
      await printThermalReceipt({
        invoice: detail,
        items,
        cashierName: (detail as any)?.creator?.name || (detail as any)?.created_by_name || user?.name || 'Cashier',
        customerName: (detail as any)?.walk_in_customer_name || (detail as any)?.customer_name || 'Walk-In Customer',
      });
    } catch (err) {
      console.error('Failed to print thermal receipt:', err);
    } finally {
      setPrintingInvoiceId(null);
    }
  };

  // Strict multi-condition filter before rendering
  const filteredTableRows = useMemo(() => {
    return normalizedInvoices.filter((row: any) => {
      const matchesCity = selectedCity ? row.city === selectedCity : true;
      const matchesName = selectedName ? row.name === selectedName : true;
      const matchesInvoice = selectedInvoice ? row.invoice_number === selectedInvoice : true;

      const isReturned =
        Boolean(row.has_returns) ||
        Number(row.returned_quantity || 0) > 0 ||
        (Array.isArray(row.linked_credit_notes) && row.linked_credit_notes.length > 0) ||
        Number(row.linked_returns_total || 0) > 0;

      let matchesStatus = true;
      if (selectedDate || selectedStartDate || selectedEndDate) {
        const rawD = row.date || row.created_at;
        let invDateStr = '';
        if (typeof rawD === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawD.trim())) {
          invDateStr = rawD.trim();
        } else {
          const dObj = rawD ? new Date(rawD) : null;
          invDateStr = dObj && !Number.isNaN(dObj.getTime())
            ? `${dObj.getFullYear()}-${String(dObj.getMonth() + 1).padStart(2, '0')}-${String(dObj.getDate()).padStart(2, '0')}`
            : String(rawD || '').slice(0, 10);
        }
        if (!invDateStr) return false;

        if (selectedDate && invDateStr !== selectedDate) return false;
        if (selectedStartDate || selectedEndDate) {
          const [fromDate, toDate] =
            selectedStartDate && selectedEndDate && selectedStartDate > selectedEndDate
              ? [selectedEndDate, selectedStartDate]
              : [selectedStartDate, selectedEndDate];
          if (fromDate && invDateStr < fromDate) return false;
          if (toDate && invDateStr > toDate) return false;
        }
      }
      if (selectedStatus === 'Returned') {
        matchesStatus = isReturned;
      } else if (selectedStatus === 'Credit') {
        const isCashBill =
          Boolean(row.walk_in_customer_name) ||
          String(row.customer_name || '').toLowerCase().includes('walk-in') ||
          String(row.customer_code || '').toUpperCase() === 'CUST-WALKIN' ||
          String(row.customer_type || '').toUpperCase() === 'CASH';
        matchesStatus = !isCashBill;
      } else if (selectedStatus === 'Cash') {
        const isCashBill =
          Boolean(row.walk_in_customer_name) ||
          String(row.customer_name || '').toLowerCase().includes('walk-in') ||
          String(row.customer_code || '').toUpperCase() === 'CUST-WALKIN' ||
          String(row.customer_type || '').toUpperCase() === 'CASH';
        matchesStatus = isCashBill;
      }

      return matchesCity && matchesName && matchesInvoice && matchesStatus;
    });
  }, [normalizedInvoices, selectedCity, selectedName, selectedInvoice, selectedStatus, selectedDate, selectedStartDate, selectedEndDate]);

  const totalPages = Math.ceil(filteredTableRows.length / PAGE_SIZE) || 1;
  const paginatedInvoices = filteredTableRows.slice(
    (currentPage - 1) * PAGE_SIZE,
    currentPage * PAGE_SIZE
  );

  // Live sums computed strictly from filtered rows (separating Credit Notes / Returned from fresh billed totals)
  const filteredTotals = useMemo(() => {
    let matchedCount = filteredTableRows.length;
    let totalBilled = 0;
    let totalBalanceDue = 0;
    let returnedImpact = 0;
    let returnedCount = 0;

    for (const row of filteredTableRows) {
      const isCreditNote =
        (row as any).invoice_type === 'CREDIT_NOTE' ||
        String(row.invoice_number || '').startsWith('CN-') ||
        Number(row.total_amount) < 0;

      const rowReturns = Math.max(
        0,
        Number((row as any).total_returned_amount ?? (row as any).linked_returns_total ?? 0)
      );

      if (isCreditNote) {
        returnedImpact += Math.abs(Number(row.total_amount || 0));
        returnedCount += 1;
      } else {
        const netAmt = Number(row.total_amount || 0);
        const paidAmt = Number(row.paid_amount || 0);
        totalBilled += netAmt;
        totalBalanceDue += Math.max(0, netAmt - paidAmt);
        if (rowReturns > 0 || row.has_returns) {
          returnedImpact += rowReturns;
          returnedCount += 1;
        }
      }
    }

    return {
      matchedCount,
      totalBilled: Math.round(totalBilled * 100) / 100,
      totalBalanceDue: Math.round(totalBalanceDue * 100) / 100,
      returnedImpact: Math.round(returnedImpact * 100) / 100,
      returnedCount,
    };
  }, [filteredTableRows]);

  // Active (non-deleted) Credit Customers total unpaid market balance
  const totalMarketOutstanding = useMemo(() => {
    return customersList
      .filter((c) => !c.is_deleted && c.is_active !== false && c.customer_type !== 'CASH')
      .reduce((sum, c) => sum + Number(c.outstanding_balance ?? c.outstanding ?? 0), 0);
  }, [customersList]);

  const formatCurrency = (val: string | number) => {
    return new Intl.NumberFormat('en-PK', {
      style: 'currency',
      currency: 'PKR',
      minimumFractionDigits: 2,
    }).format(Number(val));
  };

  const renderCreatorBadge = (invoice: any) => {
    const role = (invoice.created_by_role || invoice.creator?.role || 'ADMIN').toUpperCase();
    const name = invoice.created_by_name || invoice.creator?.name || 'User';

    if (role === 'CASHIER') {
      return (
        <span className="ml-2 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-blue-100 text-blue-800 border border-blue-200" title={`Issued by Cashier: ${name}`}>
          Cashier
        </span>
      );
    }
    if (role === 'OWNER') {
      return (
        <span className="ml-2 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-purple-100 text-purple-800 border border-purple-200" title={`Issued by Owner: ${name}`}>
          Owner
        </span>
      );
    }
    return (
      <span className="ml-2 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200" title={`Issued by Admin: ${name}`}>
        Admin
      </span>
    );
  };

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      {/* Header section */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-6">
        <div className="flex items-start sm:items-center gap-3.5">
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
                {activeTab === 'pos'
                  ? 'POS Sale Invoices (Retail Counter)'
                  : activeTab === 'erp'
                    ? 'ERP Sales Invoices & Credit Notes'
                    : 'All Sales Invoices'}
              </h1>
              <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold border ${activeTab === 'pos'
                ? 'bg-amber-100 text-amber-900 border-amber-300'
                : activeTab === 'erp'
                  ? 'bg-blue-100 text-blue-900 border-blue-300'
                  : 'bg-slate-100 text-slate-800 border-slate-300'
                }`}>
                {activeTab === 'pos' ? `${posCount} POS Bills` : activeTab === 'erp' ? `${erpCount} ERP Invoices` : `${allCount} Total Invoices`}
              </span>
            </div>
            <p className="mt-1 text-sm text-slate-500">
              {activeTab === 'pos'
                ? 'Walk-in cash-and-carry retail counter sales history with instant thermal slip printing.'
                : activeTab === 'erp'
                  ? 'B2B commercial sales invoices, customer ledger balances, and strict invoice-anchored credit notes.'
                  : 'Unified view of commercial B2B sales and retail POS sales history.'}
            </p>
          </div>
        </div>

        {/* Action Buttons */}
        {activeTab === 'pos' ? (
          <Link
            to="/pos"
            className="inline-flex items-center gap-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white px-4 py-2.5 text-sm font-bold shadow-sm transition-all active:scale-95 group w-fit"
            title="Return to POS Billing Screen"
          >
            <ArrowLeft className="w-4 h-4 text-amber-400 transition-transform group-hover:-translate-x-1" />
            <span>Back to POS</span>
          </Link>
        ) : (
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => setIsPaymentModalOpen(true)}
              className="inline-flex items-center justify-center rounded-xl bg-white border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-700 shadow-xs hover:bg-slate-50 transition-all cursor-pointer"
            >
              <Plus className="-ml-1 mr-1.5 h-4 w-4 text-slate-500" />
              Record Payment
            </button>

            {canWrite && userRole !== 'ACCOUNTANT' && erpHeldOrders.length > 0 && (
              <button
                type="button"
                onClick={() => setIsHeldModalOpen(true)}
                className="inline-flex items-center justify-center rounded-xl bg-amber-50 border border-amber-300 px-3.5 py-2.5 text-sm font-bold text-amber-900 shadow-2xs hover:bg-amber-100 transition-all cursor-pointer"
                title="View and resume held wholesale invoices"
              >
                <Clock className="-ml-1 mr-1.5 h-4 w-4 text-amber-600" />
                Held Invoices ({erpHeldOrders.length})
              </button>
            )}

            {canWrite && userRole !== 'ACCOUNTANT' && (
              <button
                type="button"
                onClick={() => {
                  setResumedHeldData(null);
                  setIsModalOpen(true);
                }}
                className="inline-flex items-center justify-center rounded-xl bg-gradient-to-r from-amber-400 via-amber-500 to-amber-600 hover:from-amber-500 hover:to-amber-700 px-4 py-2.5 text-sm font-bold text-slate-950 shadow-md shadow-amber-500/20 active:scale-95 transition-all cursor-pointer"
              >
                <Plus className="-ml-1 mr-1.5 h-4 w-4 text-slate-950" />
                Create Invoice
              </button>
            )}
          </div>
        )}
      </div>

      {/* Role Filter Bar (Admin vs Cashier) */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-4 bg-white p-3 rounded-2xl border border-slate-200 shadow-2xs">
        <div className="flex items-center gap-2.5 flex-wrap">
          <span className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5 pl-1">
            <UserCheck className="w-4 h-4 text-slate-400" />
            Generated By:
          </span>
          <div className="inline-flex p-1 bg-slate-100 rounded-xl border border-slate-200/80">
            <button
              type="button"
              onClick={() => { setSelectedRoleFilter('ALL'); setCurrentPage(1); }}
              className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-all flex items-center gap-1.5 cursor-pointer ${selectedRoleFilter === 'ALL'
                ? 'bg-slate-900 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900 hover:bg-white/60 dark:text-slate-400 hover:dark:text-white hover:dark:bg-slate-800/60'
                }`}
            >
              <span>All</span>
              <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${selectedRoleFilter === 'ALL' ? 'bg-slate-800 text-slate-200' : 'bg-slate-200 text-slate-700'
                }`}>
                {roleCounts.all}
              </span>
            </button>
            <button
              type="button"
              onClick={() => { setSelectedRoleFilter('ADMIN'); setCurrentPage(1); }}
              className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-all flex items-center gap-1.5 cursor-pointer ${selectedRoleFilter === 'ADMIN'
                ? 'bg-purple-700 text-white shadow-xs'
                : 'text-slate-600 hover:text-purple-700 hover:bg-purple-50/60 dark:text-slate-400 hover:dark:text-purple-300 hover:dark:bg-purple-950/40'
                }`}
            >
              <ShieldCheck className="w-3.5 h-3.5 text-purple-300" />
              <span>Admin / Owner</span>
              <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${selectedRoleFilter === 'ADMIN' ? 'bg-purple-800 text-purple-100' : 'bg-purple-100 text-purple-800'
                }`}>
                {roleCounts.admin}
              </span>
            </button>
            <button
              type="button"
              onClick={() => { setSelectedRoleFilter('CASHIER'); setCurrentPage(1); }}
              className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-all flex items-center gap-1.5 cursor-pointer ${selectedRoleFilter === 'CASHIER'
                ? 'bg-blue-600 text-white shadow-xs'
                : 'text-slate-600 hover:text-blue-700 hover:bg-blue-50/60 dark:text-slate-400 hover:dark:text-blue-300 hover:dark:bg-blue-950/40'
                }`}
            >
              <User className="w-3.5 h-3.5 text-blue-300" />
              <span>Cashier</span>
              <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${selectedRoleFilter === 'CASHIER' ? 'bg-blue-700 text-blue-100' : 'bg-blue-100 text-blue-800'
                }`}>
                {roleCounts.cashier}
              </span>
            </button>
          </div>
        </div>

        {selectedRoleFilter !== 'ALL' && (
          <button
            type="button"
            onClick={() => { setSelectedRoleFilter('ALL'); setCurrentPage(1); }}
            className="text-xs text-slate-500 hover:text-slate-800 font-semibold underline underline-offset-2 flex items-center gap-1 cursor-pointer pr-1 self-start sm:self-center"
          >
            Show All Invoices
          </button>
        )}
      </div>

      {/* Cascading Filter Bar */}
      <div className="mb-6">
        <CascadingFilterBar
          selectedCity={selectedCity}
          selectedName={selectedName}
          selectedInvoice={selectedInvoice}
          selectedStatus={selectedStatus}
          onCityChange={(c) => { setSelectedCity(c); setCurrentPage(1); }}
          onNameChange={(n) => { setSelectedName(n); setCurrentPage(1); }}
          onInvoiceChange={(inv) => { setSelectedInvoice(inv); setCurrentPage(1); }}
          onStatusChange={(st) => { setSelectedStatus(st); setCurrentPage(1); }}
          availableCities={availableCities}
          availableNames={availableNames}
          availableInvoices={availableInvoices}
          statusOptions={['All', 'Credit', 'Cash', 'Returned']}
          showStatus={true}
          statusLabel="Status"
          showDate={true}
          selectedDate={selectedDate}
          onDateChange={(d) => { setSelectedDate(d); setCurrentPage(1); }}
          selectedStartDate={selectedStartDate}
          selectedEndDate={selectedEndDate}
          onDateRangeChange={(start, end) => {
            setSelectedStartDate(start);
            setSelectedEndDate(end);
            setCurrentPage(1);
          }}
          onReset={handleResetFilters}
          showInvoice={true}
          nameLabel={activeTab === 'pos' ? 'Walk-in / Customer' : 'Customer'}
          namePlaceholder={activeTab === 'pos' ? 'Filter by POS customer…' : 'Filter by customer…'}
        />
      </div>

      {/* Main Table Card */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50/50">
              <tr>
                <th className="px-6 py-4 text-left text-xs font-semibold text-slate-500 uppercase tracking-wider">
                  {activeTab === 'pos' ? 'POS Bill Number' : 'Invoice / Credit Note'}
                </th>
                <th className="px-6 py-4 text-left text-xs font-semibold text-slate-500 uppercase tracking-wider">
                  Customer
                </th>
                <th className="px-6 py-4 text-left text-xs font-semibold text-slate-500 uppercase tracking-wider">
                  Billed By
                </th>
                <th className="px-6 py-4 text-left text-xs font-semibold text-slate-500 uppercase tracking-wider">
                  Date
                </th>
                <th className="px-6 py-4 text-left text-xs font-semibold text-slate-500 uppercase tracking-wider">
                  Amount
                </th>
                {activeTab !== 'pos' && (
                  <th className="px-6 py-4 text-left text-xs font-semibold text-slate-500 uppercase tracking-wider">
                    Balance Due
                  </th>
                )}
                <th className="px-6 py-4 text-right text-xs font-semibold text-slate-500 uppercase tracking-wider">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {isLoading ? (
                <tr>
                  <td colSpan={activeTab === 'pos' ? 6 : 7} className="px-6 py-12 text-center text-sm text-slate-500">
                    <div className="flex flex-col items-center justify-center">
                      <div className="h-6 w-6 animate-spin rounded-full border-2 border-blue-600 border-t-transparent"></div>
                      <span className="mt-2">Loading invoices...</span>
                    </div>
                  </td>
                </tr>
              ) : filteredTableRows.length === 0 ? (
                <tr>
                  <td colSpan={activeTab === 'pos' ? 6 : 7} className="px-6 py-12 text-center text-sm text-slate-500">
                    {selectedCity || selectedName || selectedInvoice || selectedStatus !== 'All' || selectedDate || selectedStartDate || selectedEndDate
                      ? 'No invoices match the active cascading filters. Try resetting filters.'
                      : selectedRoleFilter !== 'ALL'
                        ? `No invoices generated by ${selectedRoleFilter === 'CASHIER' ? 'Cashier' : 'Admin / Owner'} found.`
                        : activeTab === 'pos'
                          ? 'No POS sale invoices found.'
                          : activeTab === 'erp'
                            ? 'No ERP sales invoices found.'
                            : 'No invoices found.'}
                  </td>
                </tr>
              ) : (
                paginatedInvoices.map((invoice) => {
                  const isPos = String(invoice.invoice_number || '').startsWith('POS-') || (invoice.notes && invoice.notes.includes('POS'));
                  const isCreditNote = (invoice as any).invoice_type === 'CREDIT_NOTE' || invoice.invoice_number?.startsWith('CN-') || Number(invoice.total_amount) < 0;
                  const hasReturns = Boolean(invoice.has_returns) || Number((invoice as any).returned_quantity || 0) > 0 || (Array.isArray((invoice as any).linked_credit_notes) && (invoice as any).linked_credit_notes.length > 0) || Number((invoice as any).linked_returns_total || 0) > 0;
                  const balanceDue = Math.max(0, Number(invoice.total_amount || 0) - Number(invoice.paid_amount || 0));
                  const isPrinting = printingInvoiceId === invoice.id;

                  return (
                    <tr
                      key={invoice.id}
                      className={`transition-colors ${isCreditNote
                        ? 'bg-red-50/70 border-l-4 border-l-red-500'
                        : isPos
                          ? 'hover:bg-amber-50/30 hover:dark:bg-[#1a1710]'
                          : 'hover:bg-slate-50/50 hover:dark:bg-[#151928]'
                        }`}
                    >
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="flex items-center">
                          <button
                            onClick={() => handleOpenInvoice(invoice.id)}
                            className="flex items-center text-left group p-1.5 -ml-1.5 rounded-xl hover:bg-purple-50 hover:dark:bg-purple-950/40 hover:dark:ring-1 hover:dark:ring-purple-500/30 transition-colors cursor-pointer"
                            title="Click to view detailed line items"
                          >
                            <div className={`h-10 w-10 flex-shrink-0 flex items-center justify-center rounded-xl group-hover:scale-105 transition-all shadow-xs ${isCreditNote
                              ? 'bg-red-100 text-red-700'
                              : isPos
                                ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-400'
                                : 'bg-purple-100 text-purple-700 dark:bg-purple-950/60 dark:text-purple-400'
                              }`}>
                              {isCreditNote ? (
                                <RotateCcw className="h-5 w-5" />
                              ) : isPos ? (
                                <ShoppingCart className="h-5 w-5" />
                              ) : (
                                <FileText className="h-5 w-5" />
                              )}
                            </div>
                            <div className="ml-3">
                              <div className={`text-sm font-bold font-mono group-hover:underline flex items-center gap-1.5 ${isCreditNote
                                ? 'text-red-900 group-hover:text-red-700 dark:text-rose-300 group-hover:dark:text-rose-200'
                                : isPos
                                  ? 'text-amber-950 group-hover:text-amber-700 dark:text-amber-300 group-hover:dark:text-amber-200'
                                  : 'text-slate-900 group-hover:text-purple-700 dark:text-white group-hover:dark:text-purple-300'
                                }`}>
                                <span>{invoice.invoice_number}</span>
                                {hasReturns && (
                                  <span
                                    className="ml-2 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-red-100 text-red-800 border border-red-200"
                                    title="Customer return processed for this sales invoice"
                                  >
                                    Returned
                                  </span>
                                )}
                                {isPos && (
                                  <span className="inline-flex items-center px-1.5 py-0.2 rounded text-[9px] font-black uppercase bg-amber-200/80 text-amber-900">
                                    POS
                                  </span>
                                )}
                                {(invoice as any).is_offline_pending && (
                                  <span
                                    className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300"
                                    title={(invoice as any).sync_error || 'Saved locally while offline — will sync automatically when connected'}
                                  >
                                    Pending Sync
                                  </span>
                                )}
                              </div>
                              <div className="text-[10px] text-purple-600 dark:text-purple-400 font-semibold opacity-0 group-hover:opacity-100 transition-opacity">
                                View details →
                              </div>
                            </div>
                          </button>
                          {isOwnerOrAccountant && renderCreatorBadge(invoice)}
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="text-sm font-medium text-slate-900 flex items-center gap-1.5">
                          {invoice.customer_id && !invoice.walk_in_customer_name && !(invoice as any).customer_deleted_permanent ? (
                            <Link
                              to={`/customers/${invoice.customer_id}`}
                              className="hover:text-blue-600 hover:underline transition-colors"
                              title="Open Customer Ledger & Credit History"
                            >
                              {invoice.customer_name}
                            </Link>
                          ) : (
                            <span>{invoice.walk_in_customer_name || invoice.customer_name}</span>
                          )}
                          {(invoice.walk_in_customer_name || invoice.customer_name?.toLowerCase().includes('walk-in')) && (
                            <span className="px-1.5 py-0.2 rounded text-[10px] font-semibold bg-slate-100 text-slate-600 border border-slate-200">
                              Walk-in
                            </span>
                          )}
                          {Boolean((invoice as any).customer_is_deleted) && (
                            <span className="px-1.5 py-0.2 rounded text-[10px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                              Deleted
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500">{invoice.customer_code}</div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span className="text-sm font-medium text-slate-800">
                            {invoice.creator?.name || invoice.created_by_name || 'System'}
                          </span>
                          {(() => {
                            const role = (invoice.created_by_role || invoice.creator?.role || 'ADMIN').toUpperCase();
                            if (role === 'CASHIER') {
                              return (
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-blue-100 text-blue-800 border border-blue-200">
                                  Cashier
                                </span>
                              );
                            }
                            if (role === 'OWNER') {
                              return (
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-purple-100 text-purple-800 border border-purple-200">
                                  Owner
                                </span>
                              );
                            }
                            return (
                              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
                                Admin
                              </span>
                            );
                          })()}
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="text-sm text-slate-900">
                          {new Date(invoice.date || invoice.created_at).toLocaleDateString('en-GB')}
                        </div>
                        {invoice.created_at && (
                          <div className="text-[10px] text-slate-400">
                            {new Date(invoice.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </div>
                        )}
                      </td>
                      <td className={`px-6 py-4 whitespace-nowrap text-sm font-medium ${isCreditNote ? 'text-red-700 font-bold font-mono' : 'text-slate-900 font-semibold'}`}>
                        {formatCurrency(invoice.total_amount)}
                      </td>
                      {activeTab !== 'pos' && (
                        <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-rose-600">
                          {formatCurrency(balanceDue)}
                        </td>
                      )}
                      <td className="px-6 py-4 whitespace-nowrap text-right text-xs">
                        <div className="flex items-center justify-end gap-1.5">
                          {isPos && (
                            <button
                              onClick={() => handlePrintThermal(invoice)}
                              disabled={isPrinting}
                              className="inline-flex items-center gap-1 text-xs font-bold text-amber-900 bg-amber-50 hover:bg-amber-100 px-2.5 py-1.5 rounded-lg border border-amber-200 transition-all active:scale-95 shadow-2xs cursor-pointer"
                              title="Print 80mm Thermal Slip"
                            >
                              <Printer className="w-3.5 h-3.5 text-amber-700" />
                              <span>{isPrinting ? 'Printing…' : 'Print Slip'}</span>
                            </button>
                          )}

                          {canEditInvoices && (() => {
                            const isEditLocked = isCreditNote || hasReturns;
                            return (
                              <button
                                type="button"
                                onClick={() => !isEditLocked && handleOpenEdit(invoice)}
                                disabled={isEditLocked}
                                className={`inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1.5 rounded-lg border transition-all shadow-2xs ${
                                  isEditLocked
                                    ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed opacity-70'
                                    : 'text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border-indigo-200 active:scale-95 cursor-pointer'
                                }`}
                                title={isEditLocked ? 'Returned invoices cannot be edited' : 'Edit Sales Invoice'}
                              >
                                {isEditLocked ? (
                                  <Lock className="w-3.5 h-3.5 text-slate-400" />
                                ) : (
                                  <Edit2 className="w-3.5 h-3.5 text-indigo-600" />
                                )}
                                <span>Edit</span>
                              </button>
                            );
                          })()}

                          <button
                            onClick={() => handleOpenInvoice(invoice.id)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 px-2.5 py-1.5 rounded-lg border border-slate-200 transition-all active:scale-95 shadow-2xs cursor-pointer"
                            title="View Full Invoice Details"
                          >
                            <FileText className="w-3.5 h-3.5 text-slate-500" />
                            <span>Details</span>
                          </button>

                          {!isCreditNote && !(invoice as any).is_offline_pending && canWrite && (
                            <button
                              onClick={() => handleInitiateReturn(invoice.id)}
                              className="inline-flex items-center gap-1 text-xs font-bold text-red-700 bg-red-50 hover:bg-red-100 px-2.5 py-1.5 rounded-lg border border-red-200 transition-all active:scale-95 shadow-2xs cursor-pointer"
                              title="Process Sales Return & Issue Credit Note"
                            >
                              <RotateCcw className="w-3.5 h-3.5 text-red-600" />
                              <span>Return</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
            {filteredTableRows.length > 0 && (
              <tfoot className="sticky bottom-0 z-10 border-t-2 border-slate-300 bg-slate-50/95 backdrop-blur-xs">
                <tr>
                  <td colSpan={4} className="px-6 py-3.5 text-xs font-bold uppercase tracking-wider text-slate-700">
                    Filtered Totals ({filteredTotals.matchedCount.toLocaleString()} {filteredTotals.matchedCount === 1 ? 'Invoice' : 'Invoices'})
                    {filteredTotals.returnedImpact > 0 && (
                      <span className="ml-3 inline-flex items-center px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-200 normal-case font-semibold">
                        Returns / CN: {formatCurrency(filteredTotals.returnedImpact)}
                      </span>
                    )}
                  </td>
                  <td className="px-6 py-3.5 whitespace-nowrap text-sm font-bold text-slate-900 tabular-nums">
                    {formatCurrency(filteredTotals.totalBilled)}
                  </td>
                  {activeTab !== 'pos' && (
                    <td className="px-6 py-3.5 whitespace-nowrap text-sm font-bold text-rose-700 tabular-nums">
                      {formatCurrency(filteredTotals.totalBalanceDue)}
                    </td>
                  )}
                  <td className="px-6 py-3.5 text-right text-xs font-semibold text-indigo-700 whitespace-nowrap">
                    Market Outstanding: {formatCurrency(totalMarketOutstanding)}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>

        {/* Pagination */}
        <Pagination
          currentPage={currentPage}
          totalPages={totalPages}
          totalItems={filteredTableRows.length}
          pageSize={PAGE_SIZE}
          onPageChange={setCurrentPage}
        />
      </div>

      {(() => {
        const handleInvoiceModalClose = () => {
          setIsModalOpen(false);
          setUseClassicModal(false);
          setResumedHeldData(null);
          setEditModalInvoice(null);
        };
        const handleInvoiceModalSuccess = async (
          createdInvoice?: any,
          copyMode?: 'ORIGINAL' | 'DUPLICATE' | 'BOTH'
        ) => {
          setIsModalOpen(false);
          setUseClassicModal(false);
          setResumedHeldData(null);
          setEditModalInvoice(null);
          refetch();
          refetchHeldOrders();
          if (createdInvoice) {
            if (copyMode) {
              setPrintCopyMode(copyMode);
            }
            let fullInvoice = createdInvoice;
            if (!fullInvoice.items || fullInvoice.items.length === 0) {
              try {
                fullInvoice = await invoicesService.getInvoice(createdInvoice.id);
              } catch (err) {
                console.error('Failed to fetch full created invoice:', err);
              }
            }
            const prepared = prepareInvoiceForPrint(fullInvoice, allProducts);
            setInvoiceToPrint(prepared);
          }
        };
        return useClassicModal ? (
          <InvoiceFormModal
            isOpen={isModalOpen}
            initialHeldData={resumedHeldData}
            onHeldDataConsumed={() => setResumedHeldData(null)}
            onClose={handleInvoiceModalClose}
            onSuccess={handleInvoiceModalSuccess}
          />
        ) : (
          <InvoicePOSModal
            isOpen={isModalOpen}
            initialHeldData={resumedHeldData}
            editInvoice={editModalInvoice}
            onHeldDataConsumed={() => setResumedHeldData(null)}
            onSwitchToClassic={() => setUseClassicModal(true)}
            onClose={handleInvoiceModalClose}
            onSuccess={handleInvoiceModalSuccess}
          />
        );
      })()}

      <HeldInvoicesModal
        isOpen={isHeldModalOpen}
        onClose={() => setIsHeldModalOpen(false)}
        heldOrders={erpHeldOrders}
        isLoading={isLoadingHeldOrders}
        onResume={(order) => {
          setResumedHeldData(order);
          setIsHeldModalOpen(false);
          setIsModalOpen(true);
        }}
        onDelete={async (id) => {
          await posService.deleteHeldOrder(id);
          refetchHeldOrders();
        }}
      />

      <InvoiceDetailModal
        isOpen={isDetailModalOpen}
        onClose={() => setIsDetailModalOpen(false)}
        invoice={detailModalInvoice}
        type="sales"
        onProcessReturn={(invId) => handleInitiateReturn(invId)}
      />

      {returnInvoiceId && (
        <ProcessReturnModal
          parentInvoiceId={returnInvoiceId}
          isOpen={isReturnModalOpen}
          onClose={() => {
            setIsReturnModalOpen(false);
            setReturnInvoiceId(null);
          }}
          onSuccess={() => {
            refetch();
          }}
        />
      )}

      <RecordPaymentModal
        isOpen={isPaymentModalOpen}
        onClose={() => setIsPaymentModalOpen(false)}
        type="CUSTOMER"
        entityType="customer"
        customers={customersList}
        onSuccess={() => {
          refetch();
        }}
      />

      {/* A4 Print Portal - Top Level, Never unmounted on modal close */}
      <A4InvoicePrintPortal
        invoice={invoiceToPrint}
        copyMode={printCopyMode}
        onAfterPrint={() => setInvoiceToPrint(null)}
      />
    </div>
  );
}
