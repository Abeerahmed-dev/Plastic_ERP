import { useEffect, useMemo, useRef, useState } from 'react';
import { settingsService } from '../../services/settings.service';
import {
  AlertCircle,
  Banknote,
  Clock,
  CreditCard,
  Eye,
  Layers,
  Loader2,
  PauseCircle,
  Plus,
  Printer,
  Search,
  ShoppingCart,
  Split,
  Trash2,
  Wallet,
  X,
} from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { invoicesService } from '../../services/invoices.service';
import { getCustomers } from '../../services/customers.service';
import { getSuppliers } from '../../services/suppliers.service';
import { productsService } from '../../services/products.service';
import { bankAccountsService } from '../../services/bank-accounts.service';
import { posService, POSHeldOrder } from '../../services/pos.service';
import { offlineVaultService } from '../../services/offline-vault.service';
import { offlineMasterCache } from '../../services/offline-master-cache.service';
import { useAuthStore } from '../../store/auth.store';
import {
  generateUuidV4,
  getLocalDateString,
  getNextOfflineReference,
  isEffectivelyOffline,
  isOfflineOrNetworkError,
} from '../../utils/networkError';
import { SearchableCombobox, ComboboxOption } from '../../components/SearchableCombobox';
import { ProductSizeFilter } from '../../components/Common/ProductSizeFilter';
import { DateInput } from '../../components/DateInput';
import { HeldInvoicesModal } from './HeldInvoicesModal';
import { SupplierPickerModal } from '../../components/Modals/SupplierPickerModal';
import { MultipleSizeModal, MultipleSizeSelectedItem } from '../../components/Modals/MultipleSizeModal';
import { ReplaceCartConfirmModal } from '../../components/Modals/ReplaceCartConfirmModal';
import { toast, handleApiError } from '../../utils/toast';
import {
  compareProducts,
  formatProductTitle,
  formatSizeOnly,
  groupProductsByFamily,
} from '../../utils/productSorting';
import {
  invalidateSalesInvoiceQueries,
  invalidateSupplierPaymentQueries,
} from '../../utils/querySync';
import { erpSyncBus } from '../../utils/erpSyncBus';
import { computeUnitTotals, getProductUnit, isWholeNumberQty } from '../../utils/productUnit';
import { A4InvoicePreviewModal, prepareInvoiceForPrint } from '../../components/print';

interface SplitPaymentRow {
  payment_account_id: string;
  amount: number | '';
}

interface WholesaleCartItem {
  product_id: string;
  name: string;
  size: string;
  unit: 'KG' | 'PCS';
  name_urdu?: string | null;
  category?: string;
  stock_kg: number;
  quantity: number | string;
  unit_price: number | string;
  total: number | string;
}

interface InvoicePOSModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (createdInvoice?: any, printCopyMode?: 'ORIGINAL' | 'DUPLICATE' | 'BOTH') => void;
  initialHeldData?: POSHeldOrder | null;
  onHeldDataConsumed?: () => void;
  onSwitchToClassic?: () => void;
  editInvoice?: any | null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const deepClone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

function toLocalYMDString(dateStr?: string | null): string {
  if (!dateStr) return getLocalDateString();
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr).trim())) return String(dateStr).trim();
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return getLocalDateString();
  const y = parsed.getFullYear();
  const m = String(parsed.getMonth() + 1).padStart(2, '0');
  const d = String(parsed.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export const InvoicePOSModal = ({
  isOpen,
  onClose,
  onSuccess,
  initialHeldData,
  onHeldDataConsumed,
  editInvoice,
}: InvoicePOSModalProps) => {
  const qc = useQueryClient();
  const { user } = useAuthStore();
  const isEditMode = Boolean(editInvoice);
  const [editLoading, setEditLoading] = useState(false);
  const [editOriginalCustomerId, setEditOriginalCustomerId] = useState('');
  const [editAlreadyPaid, setEditAlreadyPaid] = useState(0);
  const [editOriginalItems, setEditOriginalItems] = useState<Array<{ product_id: string; net_kg: number }>>([]);
  const [isUpdatingEdit, setIsUpdatingEdit] = useState(false);

  const [invoiceMode, setInvoiceMode] = useState<'CREDIT' | 'CASH'>('CREDIT');
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [walkInName, setWalkInName] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(getLocalDateString());
  const [transport, setTransport] = useState('');
  const [notes, setNotes] = useState('');

  const [cart, setCart] = useState<WholesaleCartItem[]>([]);
  const [productQuery, setProductQuery] = useState('');
  const [sizeQuery, setSizeQuery] = useState('');
  const [highlightedProductIndex, setHighlightedProductIndex] = useState(0);
  const productSearchInputRef = useRef<HTMLInputElement | null>(null);

  const [discount, setDiscount] = useState<number | ''>(0);
  const [deliveryCharge, setDeliveryCharge] = useState<number | ''>(0);
  const [slipCharges, setSlipCharges] = useState<number | ''>(0);

  const [applyAdvance, setApplyAdvance] = useState(false);
  const [advanceAppliedAmount, setAdvanceAppliedAmount] = useState('0');

  const [paymentAccountId, setPaymentAccountId] = useState<string>('CASH_DRAWER');
  const [selectedSupplierId, setSelectedSupplierId] = useState<string>('');
  const [isSupplierPickerOpen, setIsSupplierPickerOpen] = useState(false);
  const [isSplitPayment, setIsSplitPayment] = useState(false);
  const [splitRows, setSplitRows] = useState<SplitPaymentRow[]>([
    { payment_account_id: 'CASH_DRAWER', amount: '' },
    { payment_account_id: '', amount: '' },
  ]);

  const [printCopyMode, setPrintCopyMode] = useState<'ORIGINAL' | 'DUPLICATE' | 'BOTH'>('ORIGINAL');
  const [isHolding, setIsHolding] = useState(false);
  const [isHeldModalOpen, setIsHeldModalOpen] = useState(false);
  const [pendingResumeOrder, setPendingResumeOrder] = useState<POSHeldOrder | null>(null);
  const resumingOrderIdsRef = useRef<Set<string>>(new Set());
  const wasOpenRef = useRef<boolean>(false);
  const lastConsumedHeldIdRef = useRef<string | null>(null);
  const [isMultipleSizeOpen, setIsMultipleSizeOpen] = useState(false);
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);

  const { data: customersResponse } = useQuery({
    queryKey: ['customers', 'all-for-invoice-form'],
    queryFn: () => getCustomers({ limit: 5000 }),
  });

  const { data: bankAccounts = [] } = useQuery({
    queryKey: ['bank-accounts'],
    queryFn: () => bankAccountsService.getBankAccounts(),
  });

  const { data: suppliersResponse } = useQuery({
    queryKey: ['suppliers', 'all-for-invoice-form'],
    queryFn: () => getSuppliers({ limit: 5000 }),
    enabled: isOpen,
  });
  const suppliers = suppliersResponse?.data || [];

  const {
    data: products = [],
    isLoading: isProductsLoading,
    refetch: refetchProducts,
  } = useQuery({
    queryKey: ['products'],
    queryFn: () => productsService.getProducts(),
    enabled: isOpen,
  });

  const { data: allHeldOrders = [], isLoading: isLoadingHeldOrders } = useQuery({
    queryKey: ['posHeldOrders'],
    queryFn: () => posService.getHeldOrders(),
    enabled: isOpen,
  });

  const erpHeldOrders = useMemo(() => {
    return allHeldOrders.filter(
      (o) =>
        o.reference_note?.startsWith('[ERP]') ||
        (o.items && o.items.some((i: any) => i.selected_family_name || i.selected_variant_id))
    );
  }, [allHeldOrders]);

  const deleteHeldOrderMutation = useMutation({
    mutationFn: (id: string) => posService.deleteHeldOrder(id),
    onMutate: async (id: string) => {
      qc.setQueryData<POSHeldOrder[]>(['posHeldOrders'], (old) =>
        Array.isArray(old) ? old.filter((o) => o.id !== id) : old
      );
    },
    onSettled: (_data, _err, id) => {
      resumingOrderIdsRef.current.delete(id);
      qc.invalidateQueries({ queryKey: ['posHeldOrders'] });
    },
  });

  const sortedProducts = useMemo(() => [...products].sort(compareProducts), [products]);

  const filteredProducts = useMemo(() => {
    const pq = productQuery.trim().toLowerCase();
    const sq = sizeQuery.trim().toLowerCase();
    return sortedProducts.filter((p) => {
      if (pq && !(p.name || '').trim().toLowerCase().includes(pq)) return false;
      if (sq && !(p.size || '').trim().toLowerCase().includes(sq)) return false;
      return true;
    });
  }, [sortedProducts, productQuery, sizeQuery]);

  const groupedProducts = useMemo(() => groupProductsByFamily(products || []), [products]);

  const isCashCustomer = invoiceMode === 'CASH';
  const effectiveWalkIn = walkInName.trim();
  const hasHoldCustomer = isCashCustomer ? true : Boolean(selectedCustomerId);

  const selectedCustomer = useMemo(
    () => customersResponse?.data.find((c: any) => c.id === selectedCustomerId),
    [customersResponse?.data, selectedCustomerId]
  );
  const walletBalance = Number(
    selectedCustomer?.advance_credit || (selectedCustomer as any)?.advance_wallet || 0
  );

  const filteredCustomers = useMemo(() => {
    const list = customersResponse?.data || [];
    return list.filter((c: any) =>
      invoiceMode === 'CREDIT' ? c.customer_type === 'CREDIT' : c.customer_type === 'CASH'
    );
  }, [customersResponse?.data, invoiceMode]);

  const customerOptions: ComboboxOption[] = useMemo(() => {
    return filteredCustomers.map((c: any) => ({
      value: c.id,
      label: `${c.name}${c.city ? ` (${c.city})` : ''}`,
      badge: c.customer_type === 'CASH' ? 'CASH' : c.code || undefined,
      subLabel:
        [
          c.customer_type === 'CASH' ? '💵 Cash Customer' : '📋 Credit Customer',
          c.phone,
          c.address,
        ]
          .filter(Boolean)
          .join(' • ') || undefined,
    }));
  }, [filteredCustomers]);

  const subtotal = useMemo(() => {
    return round2(
      cart.reduce((acc, item) => {
        const line =
          item.total !== '' && item.total !== undefined
            ? Number(item.total)
            : round2(Number(item.quantity || 0) * Number(item.unit_price || 0));
        return acc + (Number(line) || 0);
      }, 0)
    );
  }, [cart]);

  const discountNum = round2(Math.max(0, Number(discount) || 0));
  const deliveryChargeNum = round2(Math.max(0, Number(deliveryCharge) || 0));
  const { data: additionalCharges } = useQuery({
    queryKey: ['additional-charges'],
    queryFn: () => settingsService.getAdditionalCharges(),
  });
  const slipChargesNum = isEditMode
    ? round2(Math.max(0, Number(slipCharges) || 0))
    : round2(Math.max(0, Number(additionalCharges?.slip_charges ?? 2)));
  const total = Math.max(0, round2(subtotal - discountNum)) + deliveryChargeNum + slipChargesNum;
  const editBelowPaidError =
    isEditMode &&
    !isCashCustomer &&
    selectedCustomerId === editOriginalCustomerId &&
    total + 0.001 < editAlreadyPaid;

  const cartUnitTotals = useMemo(
    () =>
      computeUnitTotals(
        cart.map((item) => ({ quantity: item.quantity, selected_unit: item.unit, base_unit: item.unit })),
        { convertBagsToKg: false, kgPrecision: 2 }
      ),
    [cart]
  );

  const cartQtySummary = [
    cartUnitTotals.hasKgItems ? `${cartUnitTotals.formattedTotalWeight} KG` : null,
    cartUnitTotals.hasPcsItems ? `${cartUnitTotals.formattedTotalPieces} PCS` : null,
  ]
    .filter(Boolean)
    .join(' + ') || '0 KG';

  const splitTotalAllocated = round2(
    splitRows.reduce((sum, r) => sum + (Number(r.amount) || 0), 0)
  );
  const splitDiff = round2(total - splitTotalAllocated);
  const hasInvalidSplitRow = splitRows.some(
    (r) => !r.payment_account_id || r.amount === '' || Number(r.amount) <= 0
  );
  const isSplitBalanced =
    isCashCustomer && isSplitPayment ? Math.abs(splitDiff) <= 0.01 && !hasInvalidSplitRow : true;

  const isCartValid =
    cart.length > 0 && cart.every((it) => Number(it.quantity) > 0 && Number(it.unit_price) >= 0);

  const previewInvoiceData = useMemo(() => {
    if (!isPreviewOpen) return null;
    const resolvedSupplier = selectedSupplierId
      ? suppliers.find((s: any) => s.id === selectedSupplierId)
      : undefined;
    const resolvedPaidAmount = isCashCustomer
      ? total
      : Math.min(total, applyAdvance ? round2(Number(advanceAppliedAmount || 0)) : 0);
    const resolvedBalanceDue = Math.max(0, round2(total - resolvedPaidAmount));
    const resolvedStatus =
      resolvedBalanceDue <= 0 && total > 0
        ? 'PAID'
        : resolvedPaidAmount > 0
          ? 'PARTIAL'
          : 'UNPAID';

    return prepareInvoiceForPrint(
      {
        invoice_number: 'PREVIEW',
        date: invoiceDate || getLocalDateString(),
        created_by_name: user?.name || 'admin',
        customer_id: selectedCustomerId || undefined,
        customer_name: selectedCustomer?.name,
        customer_code: selectedCustomer?.code,
        customer_phone: selectedCustomer?.phone,
        customer_city: selectedCustomer?.city,
        walk_in_customer_name:
          isCashCustomer && !selectedCustomerId.trim()
            ? effectiveWalkIn || 'Walk-In Customer'
            : undefined,
        transport: transport.trim() || undefined,
        notes: notes.trim() || undefined,
        subtotal,
        discount: discountNum,
        delivery_charge: deliveryChargeNum,
        slip_charges: slipChargesNum,
        total_amount: total,
        paid_amount: resolvedPaidAmount,
        status: resolvedStatus,
        payment_method: isCashCustomer
          ? isSplitPayment
            ? 'SPLIT'
            : paymentAccountId === 'CASH_DRAWER'
              ? 'CASH'
              : paymentAccountId === 'DIRECT_TO_SUPPLIER'
                ? 'DIRECT_TO_SUPPLIER'
                : 'BANK_TRANSFER'
          : 'CREDIT',
        supplier_id:
          isCashCustomer && !isSplitPayment && paymentAccountId === 'DIRECT_TO_SUPPLIER'
            ? selectedSupplierId
            : null,
        supplier_name: resolvedSupplier?.name,
        supplier_city: resolvedSupplier?.city,
        counterparty_name: resolvedSupplier?.name,
        counterparty_city: resolvedSupplier?.city,
        items: cart.map((i) => {
          const qty = Number(i.quantity || 0);
          const rate = round2(Number(i.unit_price || 0));
          const lineTotal =
            i.total !== undefined && i.total !== ''
              ? round2(Number(i.total))
              : round2(qty * rate);
          return {
            product_id: i.product_id,
            product_name: i.name,
            name_urdu: i.name_urdu,
            size: i.size,
            size_variant: i.size,
            quantity: qty,
            selected_unit: i.unit,
            unit_price: rate,
            total_price: lineTotal,
          };
        }),
      },
      products
    );
  }, [
    isPreviewOpen,
    selectedSupplierId,
    suppliers,
    isCashCustomer,
    total,
    applyAdvance,
    advanceAppliedAmount,
    invoiceDate,
    user?.name,
    selectedCustomerId,
    selectedCustomer,
    effectiveWalkIn,
    transport,
    notes,
    subtotal,
    discountNum,
    deliveryChargeNum,
    slipChargesNum,
    isSplitPayment,
    paymentAccountId,
    cart,
    products,
  ]);

  const focusField = (id: string, select = false) => {
    setTimeout(() => {
      const el = document.getElementById(id) as HTMLInputElement | HTMLElement | null;
      if (el) {
        el.focus();
        if (select && 'select' in el && typeof (el as HTMLInputElement).select === 'function') {
          (el as HTMLInputElement).select();
        }
      }
    }, 55);
  };

  const addProductToCart = (prod: any, focusCartInput = true) => {
    const unitPrice = Number(prod.sale_price || 0);
    const liveStock = Number(prod.total_stock_kg ?? prod.current_stock ?? 0);
    const prodUnit = getProductUnit(prod);

    setCart((prev) => {
      const existingIdx = prev.findIndex((it) => it.product_id === prod.id);
      if (existingIdx >= 0) {
        return prev.map((it, idx) => {
          if (idx !== existingIdx) return it;
          const nextQty = round2((Number(it.quantity) || 0) + 1);
          const rate = Number(it.unit_price || 0);
          return {
            ...it,
            quantity: nextQty,
            total: round2(nextQty * rate),
          };
        });
      }

      return [
        ...prev,
        {
          product_id: prod.id,
          name: prod.name,
          size: prod.size || 'Standard',
          unit: prodUnit,
          name_urdu: prod.name_urdu || null,
          category: prod.category_name || prod.category || '',
          stock_kg: liveStock,
          quantity: 1,
          unit_price: unitPrice,
          total: round2(1 * unitPrice),
        },
      ];
    });

    if (focusCartInput) {
      focusField(`inv-cart-qty-${prod.id}`, true);
    }
  };

  const handleMultipleSizeConfirm = (selectedItems: MultipleSizeSelectedItem[]) => {
    setCart((prev) => {
      const next = [...prev];
      for (const entry of selectedItems) {
        const prod = entry.product;
        const qty = round2(Math.max(0, Number(entry.quantity) || 0));
        if (qty <= 0) continue;
        const rate = round2(Math.max(0, Number(entry.unit_price) || 0));
        const prodUnit = getProductUnit(prod);
        const liveStock = Number(prod.total_stock_kg ?? prod.current_stock ?? 0);
        const existingIdx = next.findIndex((it) => it.product_id === prod.id);
        if (existingIdx >= 0) {
          const mergedQty = round2((Number(next[existingIdx].quantity) || 0) + qty);
          next[existingIdx] = {
            ...next[existingIdx],
            quantity: mergedQty,
            unit_price: rate,
            total: round2(mergedQty * rate),
          };
        } else {
          next.push({
            product_id: prod.id,
            name: prod.name,
            size: prod.size || 'Standard',
            unit: prodUnit,
            name_urdu: prod.name_urdu || null,
            category: prod.category_name || prod.category || '',
            stock_kg: liveStock,
            quantity: qty,
            unit_price: rate,
            total: round2(qty * rate),
          });
        }
      }
      return next;
    });
    focusField('pos-invoice-product-search', true);
  };

  const switchCartItemVariant = (oldProductId: string, newProductId: string) => {
    if (oldProductId === newProductId) return;
    const newProd = products.find((p) => p.id === newProductId);
    if (!newProd) return;

    const newRate = Number(newProd.sale_price || 0);
    const newStock = Number(newProd.total_stock_kg ?? newProd.current_stock ?? 0);
    const newUnit = getProductUnit(newProd);

    setCart((prev) => {
      const sourceItem = prev.find((it) => it.product_id === oldProductId);
      if (!sourceItem) return prev;
      const existingTarget = prev.find((it) => it.product_id === newProductId);
      const sourceQty = Number(sourceItem.quantity) || 1;

      if (existingTarget) {
        return prev
          .filter((it) => it.product_id !== oldProductId)
          .map((it) => {
            if (it.product_id !== newProductId) return it;
            const combinedQty = round2((Number(it.quantity) || 0) + sourceQty);
            const rate = Number(it.unit_price || 0);
            return {
              ...it,
              quantity: combinedQty,
              total: round2(combinedQty * rate),
            };
          });
      }

      return prev.map((it) =>
        it.product_id === oldProductId
          ? {
              ...it,
              product_id: newProd.id,
              name: newProd.name,
              size: newProd.size || 'Standard',
              unit: newUnit,
              name_urdu: newProd.name_urdu || null,
              category: newProd.category_name || newProd.category || '',
              stock_kg: newStock,
              quantity: sourceQty,
              unit_price: newRate,
              total: round2(sourceQty * newRate),
            }
          : it
      );
    });

    focusField(`inv-cart-qty-${newProductId}`, true);
  };

  const handleCartFieldKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    cartIdx: number,
    productId: string,
    field: 'qty' | 'rate' | 'total'
  ) => {
    if ((e.altKey && e.key === 'Delete') || (e.ctrlKey && e.key === 'Backspace')) {
      e.preventDefault();
      const remaining = cart.filter((it) => it.product_id !== productId);
      removeCartItem(productId);
      if (remaining.length > 0) {
        const nextItem = remaining[Math.min(cartIdx, remaining.length - 1)];
        focusField(`inv-cart-${field}-${nextItem.product_id}`, true);
      } else {
        focusField('pos-invoice-product-search', true);
      }
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.shiftKey) {
        focusField('invoice-discount', true);
        return;
      }
      if (field === 'qty') {
        focusField(`inv-cart-rate-${productId}`, true);
      } else if (field === 'rate') {
        focusField(`inv-cart-total-${productId}`, true);
      } else {
        focusField('pos-invoice-product-search', true);
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (cartIdx < cart.length - 1) {
        focusField(`inv-cart-${field}-${cart[cartIdx + 1].product_id}`, true);
      } else {
        focusField('invoice-discount', true);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (cartIdx > 0) {
        focusField(`inv-cart-${field}-${cart[cartIdx - 1].product_id}`, true);
      } else {
        focusField('pos-invoice-product-search', true);
      }
    }
  };

  const updateCartQty = (productId: string, val: string) => {
    setCart((prev) =>
      prev.map((it) => {
        if (it.product_id !== productId) return it;
        const parsed = parseFloat(val);
        if (val === '' || isNaN(parsed)) {
          return { ...it, quantity: val };
        }
        const rate = Number(it.unit_price || 0);
        return {
          ...it,
          quantity: val,
          total: round2(parsed * rate),
        };
      })
    );
  };

  const updateCartRate = (productId: string, val: string) => {
    setCart((prev) =>
      prev.map((it) => {
        if (it.product_id !== productId) return it;
        const parsed = parseFloat(val);
        if (val === '' || isNaN(parsed)) {
          return { ...it, unit_price: val };
        }
        const qty = Number(it.quantity || 0);
        return {
          ...it,
          unit_price: val,
          total: round2(qty * parsed),
        };
      })
    );
  };

  const updateCartLineTotal = (productId: string, val: string) => {
    setCart((prev) =>
      prev.map((it) => {
        if (it.product_id !== productId) return it;
        const parsed = parseFloat(val);
        if (val === '' || isNaN(parsed)) {
          return { ...it, total: val };
        }
        const qty = Number(it.quantity || 0);
        const nextRate = qty > 0 ? round2(parsed / qty) : 0;
        return {
          ...it,
          total: val,
          unit_price: nextRate,
        };
      })
    );
  };

  const removeCartItem = (productId: string) => {
    setCart((prev) => prev.filter((it) => it.product_id !== productId));
  };

  const toggleSplitMode = () => {
    setIsSplitPayment((prev) => {
      const next = !prev;
      if (next) {
        const half = round2(total / 2);
        const remainder = round2(total - half);
        const defaultFirst =
          paymentAccountId && paymentAccountId !== 'DIRECT_TO_SUPPLIER'
            ? paymentAccountId
            : 'CASH_DRAWER';
        const secondBank =
          bankAccounts.find((b: any) => b.is_active && b.id !== defaultFirst)?.id ||
          bankAccounts[0]?.id ||
          '';
        setSplitRows([
          { payment_account_id: defaultFirst, amount: half > 0 ? half : '' },
          { payment_account_id: secondBank, amount: remainder > 0 ? remainder : '' },
        ]);
      }
      return next;
    });
  };

  const handleSplitRowChange = (
    index: number,
    field: 'payment_account_id' | 'amount',
    value: any
  ) => {
    setSplitRows((prev) => {
      const updated = prev.map((row, i) => (i === index ? { ...row, [field]: value } : row));
      if (field === 'amount' && index === 0 && updated.length === 2) {
        const row0Amt = value === '' ? 0 : Number(value);
        if (!isNaN(row0Amt)) {
          const remaining = Math.max(0, round2(total - row0Amt));
          updated[1] = {
            ...updated[1],
            amount: value === '' ? '' : remaining > 0 ? remaining : 0,
          };
        }
      }
      return updated;
    });
  };

  const addSplitRow = () => {
    const existingIds = new Set(splitRows.map((r) => r.payment_account_id));
    const nextUnusedBank =
      bankAccounts.find((b: any) => b.is_active && !existingIds.has(b.id))?.id ||
      bankAccounts[0]?.id ||
      'CASH_DRAWER';
    const currentSum = round2(splitRows.reduce((sum, r) => sum + (Number(r.amount) || 0), 0));
    const remaining = Math.max(0, round2(total - currentSum));
    setSplitRows((prev) => [
      ...prev,
      { payment_account_id: nextUnusedBank, amount: remaining > 0 ? remaining : '' },
    ]);
  };

  const removeSplitRow = (index: number) => {
    if (splitRows.length <= 2) return;
    setSplitRows((prev) => prev.filter((_, i) => i !== index));
  };

  const resetInvoiceFormState = () => {
    setInvoiceMode('CREDIT');
    setSelectedCustomerId('');
    setWalkInName('');
    setInvoiceDate(getLocalDateString());
    setTransport('');
    setNotes('');
    setCart([]);
    setProductQuery('');
    setSizeQuery('');
    setHighlightedProductIndex(0);
    setDiscount(0);
    setDeliveryCharge(0);
    setSlipCharges(0);
    setApplyAdvance(false);
    setAdvanceAppliedAmount('0');
    setPaymentAccountId('CASH_DRAWER');
    setSelectedSupplierId('');
    setIsSupplierPickerOpen(false);
    setIsSplitPayment(false);
    setSplitRows([
      { payment_account_id: 'CASH_DRAWER', amount: '' },
      { payment_account_id: '', amount: '' },
    ]);
    setPrintCopyMode('ORIGINAL');
  };

  const applyResumedHeldInvoice = (orderSnapshot: POSHeldOrder) => {
    const order = deepClone(orderSnapshot);
    if (!order?.id || resumingOrderIdsRef.current.has(order.id)) {
      return;
    }
    resumingOrderIdsRef.current.add(order.id);

    // 1. Completely reset all active state first so nothing bleeds from the previous bill
    resetInvoiceFormState();

    // 2. Load ONLY the deep-cloned items and metadata belonging to held invoice H
    const erpMeta = deepClone((order.items?.[0] as any)?._erp_meta || {});
    const paymentMethodUpper = String(order.payment_method || '').toUpperCase();
    const inferredWalkIn = erpMeta.walk_in_customer_name ?? (order as any).walk_in_customer_name ?? '';
    const isCashOrder = erpMeta.invoiceMode
      ? erpMeta.invoiceMode === 'CASH'
      : paymentMethodUpper === 'CASH' ||
        paymentMethodUpper === 'SPLIT' ||
        paymentMethodUpper === 'BANK_TRANSFER' ||
        paymentMethodUpper === 'BANK' ||
        paymentMethodUpper === 'DIRECT_TO_SUPPLIER' ||
        Boolean(inferredWalkIn) ||
        (!order.customer_id && Boolean(order.customer_name));

    const restoredWalkIn =
      isCashOrder && !order.customer_id ? inferredWalkIn || order.customer_name || '' : '';

    setInvoiceMode(isCashOrder ? 'CASH' : 'CREDIT');
    setSelectedCustomerId(order.customer_id || '');
    setWalkInName(restoredWalkIn);
    setInvoiceDate(erpMeta.date || (order as any).date || getLocalDateString());
    setDiscount(Number(order.discount) || 0);
    setDeliveryCharge(Number(erpMeta.delivery_charge ?? (order as any).delivery_charge ?? 0));
    setSlipCharges(Number(erpMeta.slip_charges ?? (order as any).slip_charges ?? 0));
    setNotes(erpMeta.notes ?? (order as any).notes ?? '');
    setTransport(erpMeta.transport ?? (order as any).transport ?? '');
    setApplyAdvance(false);
    setAdvanceAppliedAmount('0');

    const restoredCart: WholesaleCartItem[] = deepClone(order.items || [])
      .filter((it: any) => Boolean(it.product_id))
      .map((it: any) => {
        const matchedProd = products.find((p) => p.id === it.product_id);
        const rawFam = (it.selected_family_name || it.productName || it.name || '').trim();
        const group = groupedProducts[rawFam.toLowerCase()];
        const name = matchedProd?.name || group?.name || rawFam || 'Product';
        const size = matchedProd?.size || it.size_variant || it.size || 'Standard';
        const qty = Number(it.quantity) || 0;
        const rate = Number(it.unit_price) || 0;
        const lineTotal = Number(it.total_price ?? it.total) || round2(qty * rate);
        return {
          product_id: it.product_id,
          name,
          size,
          unit: matchedProd ? getProductUnit(matchedProd) : (it.selected_unit === 'PCS' ? 'PCS' : 'KG'),
          name_urdu: matchedProd?.name_urdu || null,
          category: matchedProd?.category_name || matchedProd?.category || '',
          stock_kg: Number(matchedProd?.total_stock_kg ?? matchedProd?.current_stock ?? 0),
          quantity: qty,
          unit_price: rate,
          total: lineTotal,
        };
      });
    setCart(restoredCart);

    if (
      erpMeta.printCopyMode &&
      ['ORIGINAL', 'DUPLICATE', 'BOTH'].includes(erpMeta.printCopyMode)
    ) {
      setPrintCopyMode(erpMeta.printCopyMode);
    }

    const restoredSplits =
      Array.isArray(erpMeta.payment_splits) && erpMeta.payment_splits.length > 0
        ? deepClone(erpMeta.payment_splits)
        : Array.isArray((order as any).payment_splits) && (order as any).payment_splits.length > 0
          ? deepClone((order as any).payment_splits)
          : null;

    if (restoredSplits) {
      setIsSplitPayment(true);
      setSplitRows(restoredSplits);
      setSelectedSupplierId('');
    } else {
      setIsSplitPayment(false);
      const restoredAccountId =
        erpMeta.payment_account_id || (order as any).payment_account_id || order.bank_account_id;
      setPaymentAccountId(restoredAccountId || 'CASH_DRAWER');
      setSelectedSupplierId(erpMeta.supplier_id || (order as any).supplier_id || '');
    }

    deleteHeldOrderMutation.mutate(order.id);
    setPendingResumeOrder(null);
    setIsHeldModalOpen(false);
    toast.info(`Held invoice for ${order.customer_name || restoredWalkIn || 'Customer'} resumed!`);
  };

  const resumeHeldInvoice = (order: POSHeldOrder) => {
    const exactOrder = erpHeldOrders.find((o) => o.id === order.id) || order;
    if (!exactOrder?.id || resumingOrderIdsRef.current.has(exactOrder.id)) return;
    const isolatedOrder = deepClone(exactOrder);

    if (cart.length > 0) {
      setPendingResumeOrder(isolatedOrder);
      return;
    }

    applyResumedHeldInvoice(isolatedOrder);
  };

  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      lastConsumedHeldIdRef.current = null;
      return;
    }

    const freshlyOpened = !wasOpenRef.current;
    wasOpenRef.current = true;

    if (freshlyOpened) {
      refetchProducts();
    }

    if (initialHeldData && initialHeldData.id !== lastConsumedHeldIdRef.current) {
      lastConsumedHeldIdRef.current = initialHeldData.id;
      applyResumedHeldInvoice(deepClone(initialHeldData));
      onHeldDataConsumed?.();
      focusField('pos-invoice-customer-combobox');
    } else if (freshlyOpened && editInvoice) {
      resetInvoiceFormState();
      const hydrateEdit = (detail: any) => {
        const isCashOrder =
          Boolean(detail.walk_in_customer_name) ||
          String(detail.customer_type || '').toUpperCase() === 'CASH' ||
          ['CUST-WALKIN', 'WALK-IN'].includes(String(detail.customer_code || '').toUpperCase()) ||
          String(detail.customer_name || '').toLowerCase().includes('walk-in') ||
          String(detail.invoice_number || '').startsWith('POS-');
        setInvoiceMode(isCashOrder ? 'CASH' : 'CREDIT');
        setSelectedCustomerId(detail.customer_id || '');
        setEditOriginalCustomerId(detail.customer_id || '');
        setWalkInName(detail.walk_in_customer_name || '');
        setInvoiceDate(toLocalYMDString(detail.date || detail.created_at));
        setDiscount(Number(detail.discount || 0));
        setDeliveryCharge(Number(detail.delivery_charge ?? detail.delivery_charges ?? 0));
        setSlipCharges(Number(detail.slip_charges || 0));
        setNotes(detail.notes || '');
        setTransport(detail.transport || '');
        setEditAlreadyPaid(round2(Number(detail.paid_amount ?? detail.amount_paid ?? 0)));

        // Hydrate Cash Settlement method/bank/splits/direct-to-supplier when editing
        const linkedPmts: any[] = Array.isArray(detail.payments) ? detail.payments : [];
        if (linkedPmts.length > 1) {
          setIsSplitPayment(true);
          setSplitRows(
            linkedPmts.map((p: any) => ({
              payment_account_id: p.payment_method === 'DIRECT_TO_SUPPLIER'
                ? 'DIRECT_TO_SUPPLIER'
                : p.bank_account_id
                  ? String(p.bank_account_id)
                  : 'CASH_DRAWER',
              amount: Number(p.amount || 0),
            }))
          );
          setSelectedSupplierId('');
        } else if (linkedPmts.length === 1) {
          const p = linkedPmts[0];
          setIsSplitPayment(false);
          if (String(p.payment_method || '').toUpperCase() === 'DIRECT_TO_SUPPLIER') {
            setPaymentAccountId('DIRECT_TO_SUPPLIER');
            setSelectedSupplierId(p.contra_supplier_id || detail.supplier_id || '');
          } else if (p.bank_account_id) {
            setPaymentAccountId(String(p.bank_account_id));
            setSelectedSupplierId('');
          } else {
            setPaymentAccountId('CASH_DRAWER');
            setSelectedSupplierId('');
          }
        } else {
          setIsSplitPayment(false);
          const fallbackMethod = String(detail.payment_method || '').toUpperCase();
          if (fallbackMethod === 'DIRECT_TO_SUPPLIER') {
            setPaymentAccountId('DIRECT_TO_SUPPLIER');
            setSelectedSupplierId(detail.supplier_id || '');
          } else {
            setPaymentAccountId(detail.bank_account_id ? String(detail.bank_account_id) : 'CASH_DRAWER');
            setSelectedSupplierId('');
          }
        }

        const rawItems = Array.isArray(detail.items) ? detail.items : [];
        setEditOriginalItems(
          rawItems.map((it: any) => ({
            product_id: it.product_id,
            net_kg: Number(it.net_kg_processed ?? it.quantity ?? 0),
          }))
        );
        const restoredCart: WholesaleCartItem[] = rawItems
          .filter((it: any) => Boolean(it.product_id))
          .map((it: any) => {
            const matchedProd = products.find((p) => p.id === it.product_id);
            const qty = Number(it.quantity) || 0;
            const rate = Number(it.unit_price ?? it.price) || 0;
            const lineTotal = Number(it.total_price ?? it.total) || round2(qty * rate);
            return {
              product_id: it.product_id,
              name: matchedProd?.name || it.product_name || 'Product',
              size: matchedProd?.size || it.size_variant || it.size || 'Standard',
              unit: matchedProd ? getProductUnit(matchedProd) : it.selected_unit === 'PCS' ? 'PCS' : 'KG',
              name_urdu: matchedProd?.name_urdu || it.product_name_urdu || null,
              category: matchedProd?.category_name || matchedProd?.category || '',
              stock_kg: Number(matchedProd?.total_stock_kg ?? matchedProd?.current_stock ?? 0),
              quantity: qty,
              unit_price: rate,
              total: lineTotal,
            };
          });
        setCart(restoredCart);
      };

      if (editInvoice.is_offline_pending || (Array.isArray(editInvoice.items) && editInvoice.items.length > 0)) {
        hydrateEdit(editInvoice);
      } else {
        setEditLoading(true);
        invoicesService
          .getInvoice(editInvoice.id)
          .then((detail) => hydrateEdit(detail))
          .catch((err) => {
            console.error('Failed to load invoice for edit:', err);
            toast.error('Failed to load invoice details');
            onClose();
          })
          .finally(() => setEditLoading(false));
      }
    } else if (freshlyOpened && !initialHeldData) {
      setEditOriginalCustomerId('');
      setEditAlreadyPaid(0);
      setEditOriginalItems([]);
      resetInvoiceFormState();
      focusField('pos-invoice-customer-combobox');
    }
  }, [isOpen, initialHeldData, editInvoice]);

  const buildOfflinePrintableInvoice = (cleanData: any, offlineId: string, localBillNo: string) => {
    const resolvedWalkIn = cleanData.walk_in_customer_name || null;
    const resolvedCustomerName = resolvedWalkIn || selectedCustomer?.name || 'Customer';
    const paidAmt = isCashCustomer ? total : cleanData.advance_applied_amount || 0;

    const printableItems = (cleanData.items || []).map((item: any) => {
      const prod = products.find((p) => p.id === item.product_id);
      return {
        product_id: item.product_id,
        product_name: prod?.name || 'Product',
        product_name_urdu: prod?.name_urdu,
        product_code: prod?.code,
        size: item.size || prod?.size || 'Standard',
        category: prod?.category_name || prod?.category,
        bag_weight_kg: Number(prod?.bag_weight_kg || 25),
        quantity: Number(item.quantity || 0),
        selected_unit: item.selected_unit || 'KG',
        unit_price: Number(item.unit_price || 0),
        total_price: Number(item.total_price ?? item.total ?? 0),
      };
    });

    return {
      id: offlineId,
      offline_id: offlineId,
      is_offline_pending: true,
      invoice_number: localBillNo,
      invoice_type: 'SALE',
      date: cleanData.date,
      created_at: new Date().toISOString(),
      customer_id: cleanData.customer_id || 'WALK-IN',
      customer_name: resolvedCustomerName,
      walk_in_customer_name: resolvedWalkIn,
      customer_code: selectedCustomer?.code || (resolvedWalkIn ? 'WALK-IN' : undefined),
      customer_phone: selectedCustomer?.phone,
      customer_city: selectedCustomer?.city,
      transport: cleanData.transport || null,
      subtotal,
      discount: discountNum,
      delivery_charge: deliveryChargeNum,
      slip_charges: slipChargesNum,
      total_amount: total,
      paid_amount: paidAmt,
      cash_tendered: isCashCustomer ? total : 0,
      change_returned: 0,
      balance_due: Math.max(0, total - paidAmt),
      status: paidAmt >= total ? 'PAID' : paidAmt > 0 ? 'PARTIAL' : 'UNPAID',
      payment_method: cleanData.payment_method,
      payment_splits: cleanData.payment_splits,
      supplier_id: cleanData.supplier_id || null,
      supplier_name: cleanData.supplier_id
        ? suppliers.find((s: any) => s.id === cleanData.supplier_id)?.name || undefined
        : undefined,
      supplier_city: cleanData.supplier_id
        ? suppliers.find((s: any) => s.id === cleanData.supplier_id)?.city || null
        : null,
      counterparty_name: cleanData.supplier_id
        ? suppliers.find((s: any) => s.id === cleanData.supplier_id)?.name || undefined
        : undefined,
      counterparty_city: cleanData.supplier_id
        ? suppliers.find((s: any) => s.id === cleanData.supplier_id)?.city || null
        : null,
      notes: cleanData.notes || null,
      created_by_name: user?.name || 'Staff',
      created_by_role: user?.roleName || user?.role || 'ADMIN',
      items: printableItems,
      type: 'sales',
    };
  };

  const saveInvoiceOffline = async (cleanData: any, offlineId: string) => {
    const localBillNo = getNextOfflineReference('INV');
    const printableInvoice = buildOfflinePrintableInvoice(cleanData, offlineId, localBillNo);

    await offlineVaultService.saveOfflineSaleInvoice(cleanData, printableInvoice, offlineId);
    void offlineMasterCache.adjustCachedProductStock(cleanData.items);

    qc.setQueryData(['products'], (oldList: any) => {
      if (!Array.isArray(oldList)) return oldList;
      return oldList.map((prod: any) => {
        const soldItems = (cleanData.items || []).filter((it: any) => it.product_id === prod.id);
        if (soldItems.length === 0) return prod;
        const soldKg = soldItems.reduce((s: number, it: any) => s + Number(it.quantity || 0), 0);
        const curKg = Number(prod.total_stock_kg ?? prod.current_stock ?? 0);
        const nextKg = Math.max(0, Math.round((curKg - soldKg) * 1000) / 1000);
        return { ...prod, total_stock_kg: nextKg, current_stock: nextKg };
      });
    });

    toast.warning('Offline Sync Pending: Sale invoice saved in local vault!');
    onSuccess(printableInvoice, printCopyMode);
    onClose();
  };

  const mutation = useMutation({
    mutationFn: (data: any) => invoicesService.createInvoice(data),
    onSuccess: (createdInvoice: any) => {
      invalidateSalesInvoiceQueries(qc);
      if (
        createdInvoice?.payment_method === 'DIRECT_TO_SUPPLIER' ||
        (invoiceMode === 'CASH' && !isSplitPayment && paymentAccountId === 'DIRECT_TO_SUPPLIER')
      ) {
        invalidateSupplierPaymentQueries(qc);
      }
      erpSyncBus.emit('invoice', { invoice: createdInvoice });
      toast.success('Sales invoice created and saved successfully!');

      const resolvedWalkIn =
        createdInvoice.walk_in_customer_name ||
        (invoiceMode === 'CASH' && !selectedCustomerId ? effectiveWalkIn : null);
      const resolvedCustomerName =
        resolvedWalkIn || createdInvoice.customer_name || selectedCustomer?.name || 'Customer';

      const fullCreatedInvoice = {
        ...createdInvoice,
        customer_name: resolvedCustomerName,
        walk_in_customer_name: resolvedWalkIn || null,
        customer_code:
          createdInvoice.customer_code ||
          selectedCustomer?.code ||
          (resolvedWalkIn ? 'WALK-IN' : undefined),
        customer_phone: createdInvoice.customer_phone || selectedCustomer?.phone,
        customer_city: createdInvoice.customer_city || selectedCustomer?.city,
        supplier_id: createdInvoice.supplier_id ?? (paymentAccountId === 'DIRECT_TO_SUPPLIER' ? selectedSupplierId : null),
        supplier_name: createdInvoice.supplier_name || (paymentAccountId === 'DIRECT_TO_SUPPLIER' ? suppliers.find((s: any) => s.id === selectedSupplierId)?.name : undefined),
        supplier_city: createdInvoice.supplier_city ?? (paymentAccountId === 'DIRECT_TO_SUPPLIER' ? (suppliers.find((s: any) => s.id === selectedSupplierId)?.city || null) : null),
        counterparty_name: createdInvoice.counterparty_name || createdInvoice.supplier_name || (paymentAccountId === 'DIRECT_TO_SUPPLIER' ? suppliers.find((s: any) => s.id === selectedSupplierId)?.name : undefined),
        counterparty_city: createdInvoice.counterparty_city ?? createdInvoice.supplier_city ?? (paymentAccountId === 'DIRECT_TO_SUPPLIER' ? (suppliers.find((s: any) => s.id === selectedSupplierId)?.city || null) : null),
        transport: createdInvoice.transport ?? (transport.trim() || null),
        type: 'sales',
      };

      onSuccess(fullCreatedInvoice, printCopyMode);
      onClose();
    },
  });

  const handleHoldInvoice = async () => {
    if (!hasHoldCustomer) {
      toast.error('Please select a customer before holding the invoice.');
      return;
    }
    if (cart.length === 0) {
      toast.error('Please add at least one product before holding the invoice.');
      return;
    }

    try {
      setIsHolding(true);
      const timeStr = new Date().toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      });
      const resolvedWalkIn =
        isCashCustomer && !selectedCustomerId && effectiveWalkIn ? effectiveWalkIn : '';
      const currentCustName =
        resolvedWalkIn ||
        selectedCustomer?.name ||
        (isCashCustomer ? 'Walk-In Customer' : 'Customer');
      const refNote = `[ERP] Sale - ${currentCustName} (${timeStr})`;

      const erpMeta = {
        invoiceMode,
        walk_in_customer_name: resolvedWalkIn || undefined,
        delivery_charge: deliveryChargeNum,
        slip_charges: slipChargesNum,
        notes: notes || '',
        transport: transport.trim() || '',
        date: invoiceDate || getLocalDateString(),
        due_date: '',
        payment_account_id: isCashCustomer
          ? isSplitPayment
            ? splitRows[0]?.payment_account_id
            : paymentAccountId
          : undefined,
        supplier_id:
          isCashCustomer && !isSplitPayment && paymentAccountId === 'DIRECT_TO_SUPPLIER'
            ? selectedSupplierId
            : undefined,
        payment_splits:
          isCashCustomer && isSplitPayment
            ? splitRows.map((r) => ({
                payment_account_id: r.payment_account_id,
                amount: Number(r.amount) || 0,
              }))
            : undefined,
        printCopyMode,
      };

      const heldItems = deepClone(cart).map((i, idx) => ({
        product_id: i.product_id,
        selected_family_name: i.name,
        selected_variant_id: i.product_id,
        selected_unit: i.unit,
        quantity: Number(i.quantity) || 0,
        unit_price: Number(i.unit_price) || 0,
        total: Number(i.total) || round2(Number(i.quantity || 0) * Number(i.unit_price || 0)),
        total_price:
          Number(i.total) || round2(Number(i.quantity || 0) * Number(i.unit_price || 0)),
        productName: formatProductTitle(i.name, i.size),
        size: i.size,
        size_variant: i.size,
        ...(idx === 0 ? { _erp_meta: deepClone(erpMeta) } : {}),
      }));

      const resolvedBankAccountId =
        isCashCustomer &&
        !isSplitPayment &&
        paymentAccountId &&
        paymentAccountId !== 'CASH_DRAWER' &&
        paymentAccountId !== 'DIRECT_TO_SUPPLIER'
          ? paymentAccountId
          : null;

      const heldPayload = {
        reference_note: refNote,
        customer_id: isCashCustomer && !selectedCustomerId ? null : selectedCustomerId || null,
        customer_name: currentCustName,
        items: heldItems,
        subtotal,
        discount: discountNum,
        delivery_charges: deliveryChargeNum,
        delivery_charge: deliveryChargeNum,
        slip_charges: slipChargesNum,
        total_amount: total,
        payment_method: isCashCustomer
          ? isSplitPayment
            ? 'SPLIT'
            : paymentAccountId === 'CASH_DRAWER'
              ? 'CASH'
              : paymentAccountId === 'DIRECT_TO_SUPPLIER'
                ? 'DIRECT_TO_SUPPLIER'
                : 'BANK_TRANSFER'
          : 'CREDIT',
        bank_account_id: resolvedBankAccountId,
        supplier_id:
          isCashCustomer && !isSplitPayment && paymentAccountId === 'DIRECT_TO_SUPPLIER'
            ? selectedSupplierId || null
            : null,
        split_cash_amount:
          isCashCustomer && isSplitPayment
            ? splitRows
                .filter((r) => r.payment_account_id === 'CASH_DRAWER')
                .reduce((s, r) => s + (Number(r.amount) || 0), 0)
            : null,
        split_bank_amount:
          isCashCustomer && isSplitPayment
            ? splitRows
                .filter((r) => r.payment_account_id !== 'CASH_DRAWER')
                .reduce((s, r) => s + (Number(r.amount) || 0), 0)
            : null,
      };

      await posService.createHeldOrder(heldPayload);
      qc.invalidateQueries({ queryKey: ['posHeldOrders'] });
      toast.success('Invoice held successfully!');
      onClose();
    } catch (err: any) {
      handleApiError(err);
    } finally {
      setIsHolding(false);
    }
  };

  const handleFinalizeSubmit = async () => {
    try {
      if (!isCartValid) {
        toast.error('Please add at least one product with valid quantity and price.');
        return;
      }

      const invalidPcsItem = cart.find((it) => it.unit === 'PCS' && !isWholeNumberQty(Number(it.quantity)));
      if (invalidPcsItem) {
        toast.error(`"${invalidPcsItem.name}" is sold in Pieces (PCS), so quantity must be a whole number.`);
        return;
      }

      if (invoiceMode === 'CREDIT') {
        if (!selectedCustomerId.trim()) {
          toast.error('Please select a credit customer.');
          focusField('pos-invoice-customer-combobox');
          return;
        }
      } else {
        const hasCustomerId = Boolean(selectedCustomerId.trim());
        const hasWalkInName = Boolean(effectiveWalkIn);
        if (!hasCustomerId && !hasWalkInName) {
          toast.error('Please select a cash customer or type a walk-in name.');
          focusField('pos-invoice-customer-combobox');
          return;
        }

        if (isSplitPayment) {
          if (!isSplitBalanced) {
            toast.error('Split payment total must equal the invoice Grand Total.');
            return;
          }
          if (
            splitRows.some((r) => !r.payment_account_id || r.amount === '' || Number(r.amount) <= 0)
          ) {
            toast.error('Every split payment row must have an account and amount > 0.');
            return;
          }
        } else {
          if (!paymentAccountId) {
            toast.error('Please select a payment account to settle the cash invoice.');
            return;
          }
          if (paymentAccountId === 'DIRECT_TO_SUPPLIER' && !selectedSupplierId) {
            toast.error('Please select a target supplier for Direct to Supplier payment.');
            setIsSupplierPickerOpen(true);
            return;
          }
        }
      }

      const cleanSplits =
        isCashCustomer && isSplitPayment
          ? splitRows.map((r) => ({
              payment_account_id: r.payment_account_id,
              amount: round2(Number(r.amount)),
            }))
          : undefined;

      const offlineId = generateUuidV4();
      const offlineTimestamp = Date.now();

      const cleanData = {
        customer_id: selectedCustomerId.trim() ? selectedCustomerId.trim() : undefined,
        walk_in_customer_name:
          isCashCustomer && !selectedCustomerId.trim() && effectiveWalkIn
            ? effectiveWalkIn
            : undefined,
        date: invoiceDate || getLocalDateString(),
        due_date: undefined,
        transport: transport.trim() ? transport.trim() : undefined,
        notes: notes.trim() ? notes.trim() : undefined,
        discount: discountNum,
        delivery_charge: deliveryChargeNum,
        slip_charges: slipChargesNum,
        advance_applied_amount:
          !isCashCustomer && applyAdvance ? round2(Number(advanceAppliedAmount || 0)) : 0,
        payment_splits: cleanSplits,
        payment_account_id: isCashCustomer
          ? isSplitPayment
            ? cleanSplits?.[0]?.payment_account_id
            : paymentAccountId
          : undefined,
        payment_method: isCashCustomer
          ? isSplitPayment
            ? 'SPLIT'
            : paymentAccountId === 'CASH_DRAWER'
              ? 'CASH'
              : paymentAccountId === 'DIRECT_TO_SUPPLIER'
                ? 'DIRECT_TO_SUPPLIER'
                : 'BANK_TRANSFER'
          : undefined,
        supplier_id:
          isCashCustomer && !isSplitPayment && paymentAccountId === 'DIRECT_TO_SUPPLIER'
            ? selectedSupplierId
            : undefined,
        offline_id: offlineId,
        offline_timestamp: offlineTimestamp,
        items: cart.map((i) => {
          const qty = Number(i.quantity || 0);
          const rate = round2(Number(i.unit_price || 0));
          const lineTotal =
            i.total !== undefined && i.total !== '' ? round2(Number(i.total)) : round2(qty * rate);
          const prod = products.find((p) => p.id === i.product_id);
          const resolvedSize = (prod?.size || formatSizeOnly(prod, i.name) || i.size || 'Standard').trim();
          return {
            product_id: i.product_id,
            size: resolvedSize,
            quantity: qty,
            selected_unit: prod ? getProductUnit(prod) : i.unit || 'KG',
            unit_price: rate,
            total: lineTotal,
            total_price: lineTotal,
          };
        }),
      };

      if (isEditMode && editInvoice) {
        if (editBelowPaidError) {
          toast.error(`New Grand Total (Rs. ${total.toLocaleString()}) cannot be less than Already Paid Amount (Rs. ${editAlreadyPaid.toLocaleString()}).`);
          return;
        }
        setIsUpdatingEdit(true);
        try {
          if (editInvoice.is_offline_pending) {
            await offlineVaultService.updateOfflineInvoice(editInvoice.id, {
              customer_id: cleanData.customer_id,
              customer_name: cleanData.walk_in_customer_name || selectedCustomer?.name || editInvoice.customer_name,
              walk_in_customer_name: cleanData.walk_in_customer_name ?? null,
              discount: cleanData.discount,
              delivery_charges: cleanData.delivery_charge,
              subtotal,
              total_amount: total,
              items: cleanData.items,
              payload: cleanData,
            });
            const printableUpdated = buildOfflinePrintableInvoice(
              cleanData,
              editInvoice.id,
              editInvoice.invoice_number
            );
            toast.success('Offline invoice updated in local queue');
            onSuccess(printableUpdated, printCopyMode);
            onClose();
            return;
          }

          const stockDeltaMap = new Map<string, number>();
          for (const oi of editOriginalItems) {
            if (oi.product_id) {
              stockDeltaMap.set(oi.product_id, (stockDeltaMap.get(oi.product_id) || 0) + oi.net_kg);
            }
          }
          for (const ni of cleanData.items) {
            stockDeltaMap.set(ni.product_id, (stockDeltaMap.get(ni.product_id) || 0) - ni.quantity);
          }
          const stockDeltas = Array.from(stockDeltaMap.entries())
            .filter(([, d]) => d !== 0)
            .map(([product_id, delta_kg]) => ({ product_id, delta_kg }));

          const updatedInvoice = await invoicesService.updateInvoice(
            editInvoice.id,
            {
              customer_id: cleanData.customer_id || null,
              walk_in_customer_name: cleanData.walk_in_customer_name || null,
              date: cleanData.date,
              discount: cleanData.discount,
              delivery_charge: cleanData.delivery_charge,
              slip_charges: cleanData.slip_charges,
              transport: cleanData.transport || null,
              notes: cleanData.notes || null,
              payment_account_id: cleanData.payment_account_id || null,
              payment_method: cleanData.payment_method || null,
              supplier_id: cleanData.supplier_id || null,
              payment_splits: cleanData.payment_splits || null,
              items: cleanData.items,
            },
            stockDeltas
          );

          await invalidateSalesInvoiceQueries(qc);
          await invalidateSupplierPaymentQueries(qc);
          await Promise.all([
            qc.invalidateQueries({ queryKey: ['reports'] }),
            qc.invalidateQueries({ queryKey: ['bank-accounts'] }),
            qc.invalidateQueries({ queryKey: ['cash-book'] }),
          ]);
          erpSyncBus.emit('invoice', { invoice: updatedInvoice });

          if ((updatedInvoice as any)?._offline_queued) {
            toast.info('Edit queued offline — will sync when connected');
            onSuccess(
              buildOfflinePrintableInvoice(cleanData, editInvoice.id, editInvoice.invoice_number),
              printCopyMode
            );
          } else {
            toast.success(`Invoice ${editInvoice.invoice_number} updated & reconciled!`);
            onSuccess(updatedInvoice, printCopyMode);
          }
          onClose();
          return;
        } finally {
          setIsUpdatingEdit(false);
        }
      }

      if (isEffectivelyOffline()) {
        await saveInvoiceOffline(cleanData, offlineId);
        return;
      }

      try {
        await mutation.mutateAsync(cleanData);
      } catch (err: any) {
        if (isOfflineOrNetworkError(err)) {
          await saveInvoiceOffline(cleanData, offlineId);
          return;
        }
        throw err;
      }
    } catch (err: any) {
      handleApiError(err);
    }
  };

  const holdRef = useRef(handleHoldInvoice);
  const submitRef = useRef(handleFinalizeSubmit);
  useEffect(() => {
    holdRef.current = handleHoldInvoice;
    submitRef.current = handleFinalizeSubmit;
  });

  useEffect(() => {
    if (!isOpen) return;
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (isSupplierPickerOpen || isHeldModalOpen || isPreviewOpen || Boolean(pendingResumeOrder)) return;

      // Save & Print Invoice: Ctrl+Enter or F9
      if ((e.ctrlKey && e.key === 'Enter' && !e.shiftKey) || e.key === 'F9') {
        e.preventDefault();
        if (!mutation.isPending && !isHolding && isCartValid && isSplitBalanced) {
          submitRef.current();
        }
        return;
      }

      // Hold Invoice: Alt+H, F8, or Ctrl+Shift+Enter
      if (
        (e.altKey && (e.key === 'h' || e.key === 'H')) ||
        e.key === 'F8' ||
        (e.ctrlKey && e.shiftKey && e.key === 'Enter')
      ) {
        e.preventDefault();
        if (!mutation.isPending && !isHolding && hasHoldCustomer && cart.length > 0) {
          holdRef.current();
        }
        return;
      }

      // Held Bills List: Alt+B or F7
      if ((e.altKey && (e.key === 'b' || e.key === 'B')) || e.key === 'F7') {
        e.preventDefault();
        setIsHeldModalOpen(true);
        return;
      }

      // Cycle Print Copy Mode: Alt+P or F6
      if ((e.altKey && (e.key === 'p' || e.key === 'P')) || e.key === 'F6') {
        e.preventDefault();
        setPrintCopyMode((prev) =>
          prev === 'ORIGINAL' ? 'DUPLICATE' : prev === 'DUPLICATE' ? 'BOTH' : 'ORIGINAL'
        );
        return;
      }

      // Focus Product Search: Alt+S or F2
      if ((e.altKey && (e.key === 's' || e.key === 'S')) || e.key === 'F2') {
        e.preventDefault();
        focusField('pos-invoice-product-search', true);
        return;
      }

      // Focus Customer Combobox: Alt+U or F3
      if ((e.altKey && (e.key === 'u' || e.key === 'U')) || e.key === 'F3') {
        e.preventDefault();
        focusField('pos-invoice-customer-combobox', true);
        return;
      }

      // Focus Discount / Adjustments: Alt+A or F10
      if ((e.altKey && (e.key === 'a' || e.key === 'A')) || e.key === 'F10') {
        e.preventDefault();
        focusField('invoice-discount', true);
        return;
      }

      // Cycle Cash Settlement Account: Alt+M (in Cash Invoice mode)
      if (e.altKey && (e.key === 'm' || e.key === 'M') && isCashCustomer && !isSplitPayment) {
        e.preventDefault();
        const activeBanks = bankAccounts.filter((b: any) => b.is_active).map((b: any) => b.id);
        const cycle = ['CASH_DRAWER', ...activeBanks, 'DIRECT_TO_SUPPLIER'];
        const nextVal = cycle[(cycle.indexOf(paymentAccountId) + 1) % cycle.length] || 'CASH_DRAWER';
        setPaymentAccountId(nextVal);
        if (nextVal === 'DIRECT_TO_SUPPLIER' && !selectedSupplierId) {
          setIsSupplierPickerOpen(true);
        } else if (nextVal !== 'DIRECT_TO_SUPPLIER') {
          setSelectedSupplierId('');
        }
        return;
      }

      // Enter when idle focuses Product Search
      if (e.key === 'Enter' && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        const active = document.activeElement;
        const isEditingInput =
          active &&
          (active.tagName === 'INPUT' ||
            active.tagName === 'TEXTAREA' ||
            active.tagName === 'SELECT');
        if (!isEditingInput) {
          e.preventDefault();
          focusField('pos-invoice-product-search', true);
          return;
        }
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [
    isOpen,
    isSupplierPickerOpen,
    isHeldModalOpen,
    isPreviewOpen,
    mutation.isPending,
    isHolding,
    isCartValid,
    isSplitBalanced,
    hasHoldCustomer,
    cart.length,
    isCashCustomer,
    isSplitPayment,
    paymentAccountId,
    selectedSupplierId,
    bankAccounts,
    onClose,
  ]);

  if (!isOpen) return null;

  const isCashier = user?.role === 'CASHIER';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/65 backdrop-blur-xs p-2 sm:p-3">
      <div className="w-full h-full max-w-[1620px] rounded-2xl bg-slate-50 shadow-2xl border border-slate-200 flex flex-col overflow-hidden dark:bg-[#0b0d14] dark:border-[#23283B]">
        {/* Top Workspace Header */}
        <div className="bg-slate-900 text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 rounded-xl bg-blue-600/20 text-amber-400 border border-amber-500/30 shrink-0">
              <Layers className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-white leading-tight truncate">
                {isEditMode ? `Edit Sales Invoice — ${editInvoice?.invoice_number || ''}` : 'Create Sales Invoice'}
              </h2>
              <p className="text-[11px] text-amber-400/90 font-medium leading-none mt-0.5 truncate">
                {editLoading
                  ? 'Loading invoice line items...'
                  : isEditMode
                    ? 'Atomic Stock & Ledger Reversal • Save and Print'
                    : 'Strict KG Wholesale & Cash Billing Terminal'}
              </p>
            </div>
          </div>

          {/* Center: Mode Switcher + Held Bills */}
          <div className="flex items-center gap-2">
            <div className="flex items-center bg-slate-800 p-1 rounded-xl border border-slate-700">
              <button
                type="button"
                onClick={() => {
                  setInvoiceMode('CREDIT');
                  setSelectedCustomerId('');
                  setWalkInName('');
                  setIsSplitPayment(false);
                  setApplyAdvance(false);
                  setAdvanceAppliedAmount('0');
                  setSelectedSupplierId('');
                  focusField('pos-invoice-customer-combobox', true);
                }}
                className={`py-1.5 px-3 rounded-lg font-bold text-xs transition-all flex items-center gap-1.5 cursor-pointer ${
                  invoiceMode === 'CREDIT'
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'text-slate-300 hover:text-white hover:bg-slate-700/60'
                }`}
              >
                <CreditCard className="w-3.5 h-3.5" />
                <span>Credit Invoice</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setInvoiceMode('CASH');
                  setSelectedCustomerId('');
                  setWalkInName('');
                  setApplyAdvance(false);
                  setAdvanceAppliedAmount('0');
                  setPaymentAccountId('CASH_DRAWER');
                  setSelectedSupplierId('');
                  setIsSplitPayment(false);
                  focusField('pos-invoice-customer-combobox', true);
                }}
                className={`py-1.5 px-3 rounded-lg font-bold text-xs transition-all flex items-center gap-1.5 cursor-pointer ${
                  invoiceMode === 'CASH'
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-slate-300 hover:text-white hover:bg-slate-700/60'
                }`}
              >
                <Banknote className="w-3.5 h-3.5" />
                <span>Cash Invoice</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => setIsHeldModalOpen(true)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer ${
                erpHeldOrders.length > 0
                  ? 'bg-amber-500 text-slate-950 border-amber-400 hover:bg-amber-400'
                  : 'bg-slate-800 text-slate-200 border-slate-700 hover:bg-slate-700'
              }`}
              title="View and resume held wholesale invoices"
            >
              <Clock className="w-3.5 h-3.5" />
              <span>Held Bills ({erpHeldOrders.length})</span>
            </button>
          </div>

          {/* Right: Live A4 Preview + Close */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setIsPreviewOpen(true)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition cursor-pointer"
              title="Preview A4 invoice to check remaining page space"
            >
              <Eye className="w-3.5 h-3.5 text-sky-400" />
              <span>Preview</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white transition cursor-pointer"
              aria-label="Close invoice modal"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Main 2-Column Body (POS Style) */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* LEFT: Customer, Date, Transport + Product Search & Cards Grid */}
          <div className="flex-1 flex flex-col p-3 sm:p-4 border-r border-slate-200 overflow-hidden dark:border-[#1e2235]">
            {/* Top Row: Invoice Date -> Multiple Size -> Customer / Party Name -> Transport */}
            <div className="flex flex-wrap md:flex-nowrap items-end gap-2.5 mb-2.5 shrink-0">
              <div className="w-full md:w-[138px] shrink-0">
                <label className="text-[11px] font-bold text-slate-700 block mb-0.5 dark:text-slate-300">
                  Invoice Date *
                </label>
                <DateInput
                  id="pos-invoice-date"
                  value={invoiceDate}
                  onChange={setInvoiceDate}
                  disabled={true}
                  className="block w-full rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold bg-slate-100 text-slate-600 cursor-not-allowed dark:bg-[#121520] dark:border-[#23283B] dark:text-slate-400"
                />
              </div>

              <div className="shrink-0">
                <button
                  type="button"
                  tabIndex={-1}
                  data-testid="sales-multiple-size-btn"
                  onClick={() => setIsMultipleSizeOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-bold shadow-xs transition cursor-pointer whitespace-nowrap"
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>Multiple Size</span>
                </button>
              </div>

              <div className="w-full md:flex-[2] min-w-[220px]">
                <label className="text-[11px] font-bold text-slate-700 block mb-0.5 dark:text-slate-300">
                  {invoiceMode === 'CREDIT' ? 'Credit Customer *' : 'Cash Customer / Walk-In'}
                </label>
                {invoiceMode === 'CREDIT' ? (
                  <SearchableCombobox
                    key="credit-customer-combobox"
                    id="pos-invoice-customer-combobox"
                    autoFocus={true}
                    options={customerOptions}
                    value={selectedCustomerId}
                    onChange={(val) => {
                      setSelectedCustomerId(val);
                      setApplyAdvance(false);
                      setAdvanceAppliedAmount('0');
                    }}
                    onSelectNext={() => focusField('pos-invoice-transport', true)}
                    onTabNext={() => focusField('pos-invoice-transport', true)}
                    placeholder="Type to search credit customer..."
                    className="w-full text-xs font-semibold"
                  />
                ) : (
                  <SearchableCombobox
                    key="cash-customer-combobox"
                    id="pos-invoice-customer-combobox"
                    autoFocus={true}
                    options={customerOptions}
                    value={selectedCustomerId}
                    customValue={walkInName}
                    allowCustom={true}
                    customOptionLabel={(txt) => `Walk-In Customer: "${txt}"`}
                    hideCustomBadge={true}
                    onInputChange={(txt) => {
                      if (selectedCustomerId) {
                        const currentLabel =
                          customerOptions.find((o) => o.value === selectedCustomerId)?.label || '';
                        if (txt === currentLabel) return;
                        setSelectedCustomerId('');
                      }
                      setWalkInName(txt);
                    }}
                    onChange={(val) => {
                      setSelectedCustomerId(val);
                      if (val) setWalkInName('');
                    }}
                    onCustomSelect={(txt) => {
                      const trimmed = txt.trim();
                      if (trimmed) {
                        setSelectedCustomerId('');
                      }
                      setWalkInName(trimmed);
                    }}
                    onSelectNext={() => focusField('pos-invoice-transport', true)}
                    onTabNext={() => focusField('pos-invoice-transport', true)}
                    placeholder="Search cash customer or type walk-in name..."
                    className="w-full text-xs font-semibold"
                  />
                )}
              </div>

              <div className="w-full md:flex-1 min-w-[160px]">
                <label className="text-[11px] font-bold text-slate-700 block mb-0.5 dark:text-slate-300">
                  Transport (optional)
                </label>
                <input
                  id="pos-invoice-transport"
                  type="text"
                  value={transport}
                  onChange={(e) => setTransport(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      focusField('pos-invoice-product-search', true);
                    }
                  }}
                  placeholder="e.g. Carrier, Truck No, Bilte..."
                  className="block w-full rounded-xl border border-slate-300 px-3 py-1.5 text-xs font-semibold bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 dark:bg-[#161925] dark:border-[#2D3349] dark:text-white"
                />
              </div>
            </div>

            {invoiceMode === 'CASH' && !selectedCustomerId && effectiveWalkIn && (
              <p className="text-[11px] text-emerald-700 font-semibold mb-2 px-1 shrink-0">
                Using Walk-In Cash Name: <strong>&quot;{effectiveWalkIn}&quot;</strong>
              </p>
            )}

            {/* Cascading Product & Size Search */}
            <div className="mb-2.5 shrink-0">
              <ProductSizeFilter
                products={sortedProducts}
                productQuery={productQuery}
                sizeQuery={sizeQuery}
                onProductChange={(val) => {
                  setProductQuery(val);
                  setHighlightedProductIndex(0);
                }}
                onSizeChange={(val) => {
                  setSizeQuery(val);
                  setHighlightedProductIndex(0);
                }}
                onClear={() => {
                  setProductQuery('');
                  setSizeQuery('');
                  setHighlightedProductIndex(0);
                  focusField('pos-invoice-product-search', true);
                }}
                onEnterSingleMatch={() => {
                  if (filteredProducts.length === 1) {
                    const picked = filteredProducts[0];
                    addProductToCart(picked, true);
                    setProductQuery('');
                    setSizeQuery('');
                    setHighlightedProductIndex(0);
                  }
                }}
                onSelectAndAddToCart={(productName: string, size?: string) => {
                  const cleanName = (productName || '').trim().toLowerCase();
                  const cleanSize = (size || '').trim().toLowerCase();
                  let matchedProduct = sortedProducts.find((p) => {
                    const pName = (p.name || '').trim().toLowerCase();
                    const pSize = (p.size || '').trim().toLowerCase();
                    const pSizeOnly = formatSizeOnly(p, p.name).toLowerCase();
                    return pName === cleanName && (pSize === cleanSize || pSizeOnly === cleanSize);
                  });
                  if (!matchedProduct && cleanSize) {
                    matchedProduct = sortedProducts.find((p) => {
                      const pName = (p.name || '').trim().toLowerCase();
                      const pSize = (p.size || '').trim().toLowerCase();
                      return pName === cleanName && pSize.includes(cleanSize);
                    });
                  }
                  if (!matchedProduct) {
                    matchedProduct = sortedProducts.find(
                      (p) => (p.name || '').trim().toLowerCase() === cleanName
                    );
                  }
                  if (matchedProduct) {
                    addProductToCart(matchedProduct, true);
                  } else {
                    focusField('pos-invoice-product-search', true);
                  }
                  setProductQuery('');
                  setSizeQuery('');
                  setHighlightedProductIndex(0);
                }}
                productInputId="pos-invoice-product-search"
                sizeInputId="pos-invoice-size-search"
                productInputRef={productSearchInputRef}
                showLabels={false}
                className="w-full"
              />
            </div>

            {/* Product Visual Grid */}
            <div className="flex-1 overflow-y-auto pr-1">
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-2.5 p-1">
                {filteredProducts.map((p, idx) => {
                  const displayPrice = Number(p.sale_price || 0);
                  const stockKg = Number(p.total_stock_kg ?? p.current_stock ?? 0);
                  const cardUnit = getProductUnit(p);
                  const isOutOfStock = stockKg <= 0;
                  const isHighlighted = idx === highlightedProductIndex;

                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        addProductToCart(p);
                        setProductQuery('');
                        setSizeQuery('');
                        setHighlightedProductIndex(0);
                      }}
                      className={`border rounded-xl p-2.5 flex flex-col justify-between text-left transition-all duration-150 group min-h-[105px] max-h-[122px] overflow-hidden cursor-pointer ${
                        isHighlighted ? 'ring-2 ring-amber-500 scale-[1.01] ' : ''
                      }${
                        isOutOfStock
                          ? 'border-amber-300/80 bg-amber-50/40 hover:border-amber-500 shadow-2xs hover:-translate-y-0.5 dark:bg-amber-950/20 dark:border-amber-900/40'
                          : 'bg-white border-slate-300/80 shadow-sm hover:border-blue-500 hover:shadow-md hover:-translate-y-0.5 dark:bg-[#121520] dark:border-[#23283B]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1 w-full mb-0.5">
                        <span
                          className={`text-[9px] font-bold px-1.5 py-0.5 rounded truncate max-w-[55%] ${
                            isOutOfStock
                              ? 'text-amber-800 bg-amber-100/80 dark:bg-amber-900/40 dark:text-amber-300'
                              : 'text-slate-500 bg-slate-100 dark:bg-slate-800 dark:text-slate-400'
                          }`}
                        >
                          {p.category_name || p.category || 'Item'}
                        </span>
                        <span
                          className={`text-[9px] font-bold px-1.5 py-0.5 rounded shrink-0 ${
                            isOutOfStock
                              ? 'bg-amber-500 text-white uppercase'
                              : stockKg > 10
                                ? 'text-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 dark:text-emerald-400'
                                : 'text-amber-700 bg-amber-50 dark:bg-amber-950/40 dark:text-amber-400'
                          }`}
                        >
                          {stockKg} {cardUnit}
                        </span>
                      </div>

                      <div className="my-auto py-0.5">
                        <p className="font-bold text-xs line-clamp-2 leading-snug text-slate-800 group-hover:text-blue-600 dark:text-slate-100">
                          {formatProductTitle(p.name, p.size)}
                        </p>
                        {p.name_urdu && (
                          <p className="text-[10px] font-medium truncate mt-0.5 text-slate-400" dir="rtl">
                            {p.name_urdu}
                          </p>
                        )}
                      </div>

                      <div className="flex items-end justify-between pt-1 border-t border-slate-100 mt-0.5 w-full dark:border-[#1e2235]">
                        <div>
                          <span className="text-[8px] font-semibold uppercase block leading-none text-slate-400">
                            Rate
                          </span>
                          <span className="font-black text-xs leading-tight text-blue-600 dark:text-blue-400">
                            Rs. {displayPrice}
                            <span className="text-[9px] font-medium ml-0.5 text-slate-500">/{cardUnit}</span>
                          </span>
                        </div>
                        <div className="w-5 h-5 rounded-md bg-blue-50 text-blue-600 group-hover:bg-blue-600 group-hover:text-white flex items-center justify-center text-[11px] font-black transition-colors">
                          +
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {filteredProducts.length === 0 && !isProductsLoading && (
                <div className="py-10 text-center text-slate-400 text-xs font-medium bg-white rounded-xl border border-dashed border-slate-200 mt-2 dark:bg-[#121520] dark:border-[#23283B]">
                  No products found{productQuery || sizeQuery ? ` matching "${productQuery}${sizeQuery ? ` (${sizeQuery})` : ''}"` : ''}.
                </div>
              )}
              {isProductsLoading && (
                <div className="py-10 text-center text-slate-400 text-xs font-medium">
                  Loading products...
                </div>
              )}
            </div>
          </div>

          {/* RIGHT: Wholesale Cart + Settlement & Actions Sidebar */}
          <div className="w-[370px] xl:w-[400px] h-full min-h-0 flex flex-col bg-white z-10 shrink-0 dark:bg-[#0c101c] dark:border-l dark:border-[#1e2235]">
            {/* Slim Cart Header */}
            <div className="px-3 py-1.5 border-b border-slate-100 bg-slate-50/80 flex items-center justify-between shrink-0 dark:bg-[#111524] dark:border-[#1e2235]">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5 dark:text-slate-300">
                <ShoppingCart className="w-3.5 h-3.5 text-blue-600 dark:text-sky-400" />
                <span>Items ({cart.length})</span>
              </span>
              <span className="text-[11px] font-bold font-mono text-slate-600 dark:text-slate-400">
                {cartQtySummary} • Sub: Rs. {subtotal.toLocaleString()}
              </span>
            </div>

            {/* Cart Items List (Guaranteed min height so items never vanish) */}
            <div className="flex-1 min-h-[190px] overflow-y-auto px-3 py-1.5 flex flex-col divide-y divide-slate-100 dark:divide-[#1e2235]">
              {cart.length === 0 ? (
                <div className="text-center text-slate-400 my-auto py-8">
                  <ShoppingCart className="w-10 h-10 mx-auto text-slate-300 mb-2 dark:text-slate-600" />
                  <p className="font-semibold text-slate-600 text-xs dark:text-slate-400">
                    No items selected
                  </p>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Click product cards on the left to build this invoice.
                  </p>
                </div>
              ) : (
                cart.map((item, cartIdx) => {
                  const qtyNum = Number(item.quantity) || 0;
                  const shortfall = Math.max(0, round2(qtyNum - Math.max(0, item.stock_kg)));
                  const familyVariants =
                    groupedProducts[item.name.trim().toLowerCase()]?.variants || [];
                  return (
                    <div
                      key={item.product_id}
                      className={`py-2 transition-all ${
                        shortfall > 0 ? 'bg-amber-50/60 -mx-1.5 px-1.5 rounded-lg dark:bg-amber-950/30' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5 mb-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-bold text-xs text-slate-900 truncate dark:text-white">
                            {familyVariants.length > 1 ? item.name : formatProductTitle(item.name, item.size)}
                          </span>
                          {familyVariants.length > 1 && (
                            <select
                              aria-label={`Size for ${item.name}`}
                              value={item.product_id}
                              onChange={(e) => switchCartItemVariant(item.product_id, e.target.value)}
                              className="text-[10px] font-bold rounded border border-slate-300 bg-slate-50 px-1 py-0.5 text-slate-700 cursor-pointer dark:bg-[#161925] dark:border-[#2D3349] dark:text-slate-200 shrink-0"
                            >
                              {familyVariants.map((v) => (
                                <option key={v.id} value={v.id}>
                                  {formatSizeOnly(v, item.name) || v.size || 'Standard'}
                                </option>
                              ))}
                            </select>
                          )}
                          {shortfall > 0 && (
                            <span
                              className="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-amber-100 border border-amber-300 text-amber-800 shrink-0"
                              title={`Shortfall: ${shortfall} ${item.unit} backordered`}
                            >
                              Backorder {shortfall}{item.unit}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => removeCartItem(item.product_id)}
                          className="text-slate-400 hover:text-red-600 p-0.5 transition cursor-pointer shrink-0"
                          title="Remove item"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      {/* 3-column unit-aware row: Qty (KG/PCS) | Rate/Unit | Total (PKR) */}
                      <div className="grid grid-cols-12 gap-1.5 items-end">
                        <div className="col-span-4">
                          <label className="text-[9px] font-semibold text-slate-500 block leading-none mb-0.5">
                            Qty ({item.unit})
                          </label>
                          <input
                            id={`inv-cart-qty-${item.product_id}`}
                            type="number"
                            step={item.unit === 'PCS' ? 1 : 'any'}
                            min={item.unit === 'PCS' ? 1 : 0.01}
                            value={item.quantity}
                            onFocus={(e) => e.target.select()}
                            onChange={(e) => updateCartQty(item.product_id, e.target.value)}
                            onKeyDown={(e) => handleCartFieldKeyDown(e, cartIdx, item.product_id, 'qty')}
                            className="w-full text-center text-xs font-bold border border-slate-300 rounded py-1 px-1 bg-white dark:bg-[#161925] dark:border-[#2D3349] dark:text-white"
                          />
                        </div>
                        <div className="col-span-4">
                          <label className="text-[9px] font-semibold text-slate-500 block leading-none mb-0.5">
                            Rate/{item.unit}
                          </label>
                          <input
                            id={`inv-cart-rate-${item.product_id}`}
                            type="number"
                            step="0.01"
                            min={0}
                            value={item.unit_price}
                            onFocus={(e) => e.target.select()}
                            onChange={(e) => updateCartRate(item.product_id, e.target.value)}
                            onKeyDown={(e) => handleCartFieldKeyDown(e, cartIdx, item.product_id, 'rate')}
                            className="w-full text-right text-xs font-bold border border-slate-300 rounded py-1 px-1 bg-white font-mono dark:bg-[#161925] dark:border-[#2D3349] dark:text-white"
                          />
                        </div>
                        <div className="col-span-4">
                          <label className="text-[9px] font-semibold text-slate-500 block leading-none mb-0.5">
                            Total (Rs)
                          </label>
                          <input
                            id={`inv-cart-total-${item.product_id}`}
                            type="number"
                            step="0.01"
                            min={0}
                            value={item.total}
                            onFocus={(e) => e.target.select()}
                            onChange={(e) => updateCartLineTotal(item.product_id, e.target.value)}
                            onKeyDown={(e) => handleCartFieldKeyDown(e, cartIdx, item.product_id, 'total')}
                            className="w-full text-right text-xs font-black border border-blue-200 bg-blue-50/30 rounded py-1 px-1.5 text-slate-900 font-mono dark:bg-[#161925] dark:border-[#2D3349] dark:text-white"
                            title="Lump sum line total"
                          />
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Scrollable Checkout Details + Pinned Action Footer */}
            <div className="bg-slate-50 border-t border-slate-200 flex flex-col max-h-[60%] min-h-0 dark:bg-[#0c101c] dark:border-[#1e2235]">
              <div className="px-3 pt-2 pb-1.5 overflow-y-auto flex flex-col gap-1.5 min-h-0">
                {/* 3-Col Adjustments (Discount, Delivery, compact Slip Rs) */}
                <div className="grid grid-cols-12 gap-1.5">
                  <div className="col-span-5">
                    <label className="text-[10px] font-semibold text-slate-500 block mb-0.5 truncate">
                      Discount
                    </label>
                    <input
                      id="invoice-discount"
                      type="number"
                      min={0}
                      step="0.01"
                      value={discount === '' ? '' : discount}
                      onFocus={(e) => e.target.select()}
                      onChange={(e) =>
                        setDiscount(e.target.value === '' ? '' : Math.max(0, parseFloat(e.target.value) || 0))
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          focusField('invoice-delivery', true);
                        }
                      }}
                      onBlur={() => {
                        if (discount === '') setDiscount(0);
                      }}
                      disabled={isCashier}
                      className="w-full text-right text-xs font-bold rounded-md py-1 px-1.5 bg-white border border-slate-300 disabled:bg-slate-100 dark:bg-[#161925] dark:border-[#2D3349] dark:text-white"
                      placeholder="0"
                    />
                  </div>
                  <div className="col-span-4">
                    <label className="text-[10px] font-semibold text-slate-500 block mb-0.5 truncate">
                      Delivery (Rs)
                    </label>
                    <input
                      id="invoice-delivery"
                      type="number"
                      min={0}
                      step="0.01"
                      value={deliveryCharge === '' ? '' : deliveryCharge}
                      onFocus={(e) => e.target.select()}
                      onChange={(e) =>
                        setDeliveryCharge(
                          e.target.value === '' ? '' : Math.max(0, parseFloat(e.target.value) || 0)
                        )
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          focusField('invoice-slip', true);
                        }
                      }}
                      onBlur={() => {
                        if (deliveryCharge === '') setDeliveryCharge(0);
                      }}
                      className="w-full text-right text-xs font-bold rounded-md py-1 px-1.5 bg-white border border-slate-300 dark:bg-[#161925] dark:border-[#2D3349] dark:text-white"
                      placeholder="0"
                    />
                  </div>
                </div>

                {/* Credit Mode: Wallet Advance Application (Create mode only) */}
                {!isEditMode && !isCashCustomer && walletBalance > 0 && selectedCustomerId && (
                  <div className="p-2 rounded-lg border border-amber-200 bg-amber-50/90 space-y-1">
                    <div className="flex items-center justify-between text-[11px] font-bold text-amber-900">
                      <span className="flex items-center gap-1">
                        <Wallet className="w-3.5 h-3.5 text-amber-600" />
                        Advance Available: Rs. {walletBalance.toLocaleString()}
                      </span>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={applyAdvance}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setApplyAdvance(checked);
                            setAdvanceAppliedAmount(
                              checked ? Math.min(total, walletBalance).toString() : '0'
                            );
                          }}
                          className="h-3.5 w-3.5 rounded text-amber-600 cursor-pointer"
                        />
                        <span>Apply</span>
                      </label>
                    </div>
                    {applyAdvance && (
                      <div className="flex items-center justify-between gap-2 pt-1 border-t border-amber-200/70">
                        <span className="text-[10px] font-semibold text-amber-800">Applied (Rs):</span>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          max={Math.min(total, walletBalance)}
                          value={advanceAppliedAmount}
                          onChange={(e) => {
                            const val = Number(e.target.value) || 0;
                            setAdvanceAppliedAmount(Math.min(val, walletBalance).toString());
                          }}
                          className="w-28 rounded border border-amber-300 px-2 py-0.5 text-xs text-right font-mono font-bold text-amber-900 bg-white"
                        />
                      </div>
                    )}
                  </div>
                )}

                {/* Cash Mode: Single / Split Payment Settlement */}
                {isCashCustomer && (
                  <div className="p-2 rounded-xl border border-emerald-300 bg-emerald-50/70 space-y-1.5 dark:bg-emerald-950/20 dark:border-emerald-800/50">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-black uppercase tracking-wide text-emerald-800 dark:text-emerald-300">
                        Cash Settlement
                      </span>
                      <button
                        type="button"
                        onClick={toggleSplitMode}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-bold bg-white hover:bg-emerald-100 text-emerald-800 border border-emerald-300 cursor-pointer"
                      >
                        <Split className="w-3 h-3 text-emerald-600" />
                        <span>{isSplitPayment ? 'Single Account' : '+ Split Payment'}</span>
                      </button>
                    </div>

                    {isSplitPayment ? (
                      <div className="space-y-1.5 pt-1 border-t border-emerald-200/80">
                        {splitRows.map((row, rIdx) => (
                          <div key={rIdx} className="grid grid-cols-12 gap-1 items-center">
                            <select
                              value={row.payment_account_id}
                              onChange={(e) =>
                                handleSplitRowChange(rIdx, 'payment_account_id', e.target.value)
                              }
                              className="col-span-7 text-[11px] font-bold rounded-md py-1 px-1.5 border border-emerald-300 bg-white text-slate-900"
                            >
                              <option value="">-- Account --</option>
                              <option value="CASH_DRAWER">💵 Cash in Drawer</option>
                              {bankAccounts
                                .filter((b: any) => b.is_active)
                                .map((b: any) => (
                                  <option key={b.id} value={b.id}>
                                    🏦 {b.bank_name}
                                  </option>
                                ))}
                            </select>
                            <input
                              type="number"
                              step="0.01"
                              min={0.01}
                              value={row.amount}
                              onFocus={(e) => e.target.select()}
                              onChange={(e) =>
                                handleSplitRowChange(rIdx, 'amount', e.target.value)
                              }
                              placeholder="Amount"
                              className="col-span-4 text-right text-xs font-mono font-bold rounded-md py-1 px-1.5 border border-emerald-300 bg-white"
                            />
                            {splitRows.length > 2 && (
                              <button
                                type="button"
                                onClick={() => removeSplitRow(rIdx)}
                                className="col-span-1 text-red-500 hover:text-red-700 text-xs font-bold cursor-pointer"
                              >
                                ×
                              </button>
                            )}
                          </div>
                        ))}
                        <div className="flex items-center justify-between text-[10px]">
                          <button
                            type="button"
                            onClick={addSplitRow}
                            className="inline-flex items-center gap-0.5 text-emerald-700 font-bold hover:underline cursor-pointer"
                          >
                            <Plus className="w-3 h-3" /> Add Account
                          </button>
                          <span
                            className={`font-bold ${
                              Math.abs(splitDiff) <= 0.01 ? 'text-emerald-700' : 'text-amber-700'
                            }`}
                          >
                            {Math.abs(splitDiff) <= 0.01
                              ? 'Balanced'
                              : splitDiff > 0
                                ? `Remaining: Rs. ${splitDiff.toLocaleString()}`
                                : `Over by: Rs. ${Math.abs(splitDiff).toLocaleString()}`}
                          </span>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        <select
                          id="invoice-payment-account"
                          value={paymentAccountId}
                          onChange={(e) => {
                            const val = e.target.value;
                            setPaymentAccountId(val);
                            if (val === 'DIRECT_TO_SUPPLIER') {
                              if (!selectedSupplierId) {
                                setIsSupplierPickerOpen(true);
                              }
                            } else {
                              setSelectedSupplierId('');
                            }
                          }}
                          className="w-full text-xs font-bold rounded-lg py-1.5 px-2 border border-emerald-300 bg-white text-slate-900 cursor-pointer"
                        >
                          <option value="CASH_DRAWER">💵 Cash in Drawer (Cash Register)</option>
                          {bankAccounts
                            .filter((b: any) => b.is_active)
                            .map((b: any) => (
                              <option key={b.id} value={b.id}>
                                🏦 {b.bank_name} — {b.account_title} ({b.account_number})
                              </option>
                            ))}
                          <option value="DIRECT_TO_SUPPLIER">
                            🤝 Direct to Supplier (Tripartite)
                          </option>
                        </select>

                        {paymentAccountId === 'DIRECT_TO_SUPPLIER' && (() => {
                          const chosenSupplier = suppliers.find(
                            (s: any) => s.id === selectedSupplierId
                          );
                          return (
                            <button
                              id="invoice-supplier-picker-btn"
                              type="button"
                              onClick={() => setIsSupplierPickerOpen(true)}
                              className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-indigo-300 bg-indigo-50/90 hover:bg-indigo-100/70 text-left transition cursor-pointer"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="text-[10px] font-bold text-indigo-800 leading-tight">
                                  Supplier
                                  {chosenSupplier
                                    ? ` • Payable: Rs. ${Number(chosenSupplier.outstanding_payable || 0).toLocaleString()}`
                                    : ' *'}
                                </div>
                                <div
                                  className={`text-xs font-bold truncate ${
                                    chosenSupplier ? 'text-slate-900' : 'text-indigo-500'
                                  }`}
                                >
                                  {chosenSupplier
                                    ? `${chosenSupplier.name}${chosenSupplier.city ? ` (${chosenSupplier.city})` : ''}`
                                    : 'Choose Target Supplier...'}
                                </div>
                              </div>
                              <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded bg-white text-indigo-700 border border-indigo-200 shrink-0">
                                <Search className="w-3 h-3" />
                                {chosenSupplier ? 'Change' : 'Select'}
                              </span>
                            </button>
                          );
                        })()}
                      </div>
                    )}
                  </div>
                )}

                {/* Compact Notes Input */}
                <input
                  id="invoice-notes"
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      if (!mutation.isPending && !isHolding && isCartValid && isSplitBalanced) {
                        handleFinalizeSubmit();
                      }
                    }
                  }}
                  placeholder="Optional invoice notes... (Ctrl+Enter / F9 to Save & Print)"
                  className="w-full text-xs rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500 dark:bg-[#161925] dark:border-[#2D3349] dark:text-white"
                />
              </div>

              {/* Pinned Bottom Totals + Print Copy Mode + Actions */}
              <div className="px-3 pb-2.5 pt-1.5 border-t border-slate-200 bg-white shrink-0 flex flex-col gap-1.5 dark:bg-[#0c101c] dark:border-[#1e2235]">
                {isEditMode && (
                  <div className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-300">
                    <span>
                      Already Paid:{' '}
                      <strong className="text-slate-900 dark:text-white">
                        Rs. {(isCashCustomer ? total : selectedCustomerId !== editOriginalCustomerId ? 0 : editAlreadyPaid).toLocaleString()}
                      </strong>
                    </span>
                    <span>
                      Balance Due:{' '}
                      <strong className="text-rose-600">
                        Rs. {Math.max(0, round2(total - (isCashCustomer ? total : selectedCustomerId !== editOriginalCustomerId ? 0 : editAlreadyPaid))).toLocaleString()}
                      </strong>
                    </span>
                  </div>
                )}
                {editBelowPaidError && (
                  <div className="rounded-lg bg-rose-50 border border-rose-200 px-2.5 py-1 text-[11px] font-semibold text-rose-700 flex items-center gap-1">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>Grand Total cannot be less than Already Paid (Rs. {editAlreadyPaid.toLocaleString()}).</span>
                  </div>
                )}
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-800 dark:text-white">
                    Grand Total
                  </span>
                  <span className="text-base font-black font-mono text-blue-600 dark:text-sky-400">
                    Rs. {total.toLocaleString()}
                  </span>
                </div>

                {/* A4 Print Mode Selector */}
                <div className="flex items-center justify-between gap-2 bg-slate-100/80 px-2.5 py-1 rounded-lg border border-slate-200 dark:bg-[#121520] dark:border-[#23283B]">
                  <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                    Print:
                  </span>
                  <div className="flex items-center gap-2.5">
                    {(['ORIGINAL', 'DUPLICATE', 'BOTH'] as const).map((mode) => (
                      <label
                        key={mode}
                        className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-800 cursor-pointer dark:text-slate-200"
                      >
                        <input
                          type="checkbox"
                          checked={printCopyMode === mode}
                          onChange={() => setPrintCopyMode(mode)}
                          className="w-3.5 h-3.5 rounded accent-amber-500 cursor-pointer"
                        />
                        <span>
                          {mode === 'ORIGINAL'
                            ? 'Original'
                            : mode === 'DUPLICATE'
                              ? 'Duplicate'
                              : 'Both'}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-12 gap-1.5">
                  <button
                    type="button"
                    onClick={handleHoldInvoice}
                    disabled={mutation.isPending || isHolding || !hasHoldCustomer || cart.length === 0}
                    className="col-span-4 py-2 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-800 border border-slate-300 font-bold text-xs flex items-center justify-center gap-1 disabled:opacity-50 cursor-pointer"
                  >
                    {isHolding ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <PauseCircle className="w-3.5 h-3.5 text-amber-600" />
                    )}
                    <span>Hold Invoice</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleFinalizeSubmit}
                    disabled={
                      mutation.isPending ||
                      isUpdatingEdit ||
                      editLoading ||
                      isHolding ||
                      !isCartValid ||
                      editBelowPaidError ||
                      (isCashCustomer && isSplitPayment && !isSplitBalanced)
                    }
                    className="col-span-8 py-2 rounded-xl bg-gradient-to-r from-amber-400 via-amber-500 to-amber-600 hover:from-amber-500 hover:to-amber-700 text-slate-950 font-bold text-xs sm:text-sm shadow-md shadow-amber-500/20 disabled:opacity-50 cursor-pointer flex items-center justify-center gap-1.5"
                  >
                    {mutation.isPending || isUpdatingEdit ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Saving &amp; Printing...</span>
                      </>
                    ) : (
                      <>
                        <Printer className="w-4 h-4" />
                        <span>Save and Print Invoice</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Held Invoices Modal */}
      <HeldInvoicesModal
        isOpen={isHeldModalOpen}
        onClose={() => {
          setPendingResumeOrder(null);
          setIsHeldModalOpen(false);
        }}
        heldOrders={erpHeldOrders}
        isLoading={isLoadingHeldOrders}
        onResume={resumeHeldInvoice}
        onDelete={(id) => deleteHeldOrderMutation.mutate(id)}
        isDeleting={deleteHeldOrderMutation.isPending}
      />

      {/* Confirmation Dialog Before Replacing Non-Empty Cart */}
      <ReplaceCartConfirmModal
        isOpen={Boolean(pendingResumeOrder)}
        heldBillLabel={pendingResumeOrder?.reference_note || pendingResumeOrder?.customer_name || undefined}
        onCancel={() => setPendingResumeOrder(null)}
        onConfirm={() => {
          if (pendingResumeOrder) {
            applyResumedHeldInvoice(pendingResumeOrder);
          }
        }}
      />

      {/* Searchable Target Supplier Picker Modal */}
      <SupplierPickerModal
        isOpen={isSupplierPickerOpen}
        onClose={() => setIsSupplierPickerOpen(false)}
        suppliers={suppliers}
        selectedSupplierId={selectedSupplierId}
        onSelect={(supplier) => setSelectedSupplierId(supplier.id)}
      />

      {/* Multiple Size Selection Modal */}
      <MultipleSizeModal
        isOpen={isMultipleSizeOpen}
        onClose={() => setIsMultipleSizeOpen(false)}
        products={products}
        mode="SALE"
        onConfirm={handleMultipleSizeConfirm}
      />

      {/* Live A4 Invoice Preview Modal */}
      <A4InvoicePreviewModal
        isOpen={isPreviewOpen}
        onClose={() => setIsPreviewOpen(false)}
        invoiceData={previewInvoiceData}
        copyMode={printCopyMode}
      />
    </div>
  );
};
