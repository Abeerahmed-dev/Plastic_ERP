import React, { useState, useEffect, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { X, Plus, Trash2, AlertTriangle, Save, FileEdit } from 'lucide-react';
import { toast } from 'sonner';
import { invoicesService } from '../../services/invoices.service';
import { getCustomers } from '../../services/customers.service';
import { productsService } from '../../services/products.service';
import { offlineVaultService } from '../../services/offline-vault.service';

interface EditSalesInvoiceModalProps {
  isOpen: boolean;
  invoice: any | null;
  onClose: () => void;
  onSuccess: () => void;
}

interface EditableItemRow {
  product_id: string;
  product_name: string;
  size: string;
  quantity: string;
  selected_unit: string;
  unit_price: string;
}

function toLocalYMD(dateStr?: string | null): string {
  if (!dateStr) {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) return dateStr.trim();
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return String(dateStr).slice(0, 10);
  return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
}

export const EditSalesInvoiceModal: React.FC<EditSalesInvoiceModalProps> = ({
  isOpen,
  invoice,
  onClose,
  onSuccess,
}) => {
  const qc = useQueryClient();

  const [loadingDetail, setLoadingDetail] = useState(false);
  const [saving, setSaving] = useState(false);
  const [customerId, setCustomerId] = useState<string>('');
  const [walkInName, setWalkInName] = useState<string>('');
  const [invoiceDate, setInvoiceDate] = useState<string>('');
  const [transport, setTransport] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [discount, setDiscount] = useState<string>('0');
  const [deliveryCharge, setDeliveryCharge] = useState<string>('0');
  const [slipCharges, setSlipCharges] = useState<number>(0);
  const [alreadyPaid, setAlreadyPaid] = useState<number>(0);
  const [originalCustomerId, setOriginalCustomerId] = useState<string>('');
  const [originalItems, setOriginalItems] = useState<Array<{ product_id: string; net_kg: number }>>([]);
  const [items, setItems] = useState<EditableItemRow[]>([]);

  const { data: customersResp } = useQuery({
    queryKey: ['customers', 'all-for-invoice-edit'],
    queryFn: () => getCustomers({ page: 1, limit: 5000 }),
    enabled: isOpen,
    staleTime: 30000,
  });
  const customers = useMemo(() => customersResp?.data || [], [customersResp]);

  const { data: products = [] } = useQuery({
    queryKey: ['products', 'all-for-invoice-edit'],
    queryFn: () => productsService.getProducts(),
    enabled: isOpen,
    staleTime: 30000,
  });

  const finishedProducts = useMemo(
    () => products.filter((p: any) => !p.is_deleted && p.is_active !== false),
    [products]
  );

  useEffect(() => {
    if (!isOpen || !invoice) return;

    const hydrateFromRecord = (detail: any) => {
      const custId = detail.customer_id || '';
      setCustomerId(custId);
      setOriginalCustomerId(custId);
      setWalkInName(detail.walk_in_customer_name || '');
      setInvoiceDate(toLocalYMD(detail.date || detail.created_at));
      setTransport(detail.transport || '');
      setNotes(detail.notes || '');
      setDiscount(String(Number(detail.discount || 0)));
      setDeliveryCharge(String(Number(detail.delivery_charge ?? detail.delivery_charges ?? 0)));
      setSlipCharges(Number(detail.slip_charges || 0));
      setAlreadyPaid(Math.round(Number(detail.paid_amount || detail.amount_paid || 0) * 100) / 100);

      const rawItems = Array.isArray(detail.items) ? detail.items : [];
      setOriginalItems(
        rawItems.map((it: any) => ({
          product_id: it.product_id,
          net_kg: Number(it.net_kg_processed ?? it.quantity ?? 0),
        }))
      );
      setItems(
        rawItems.map((it: any) => ({
          product_id: it.product_id || '',
          product_name: it.product_name || '',
          size: it.size || it.size_variant || 'Standard',
          quantity: String(Number(it.quantity || 0)),
          selected_unit: it.selected_unit || 'KG',
          unit_price: String(Number(it.unit_price ?? it.price ?? 0)),
        }))
      );
    };

    if (invoice.is_offline_pending) {
      hydrateFromRecord(invoice);
      return;
    }

    setLoadingDetail(true);
    invoicesService
      .getInvoice(invoice.id)
      .then((detail) => {
        hydrateFromRecord(detail);
      })
      .catch((err) => {
        console.error('Failed to fetch invoice detail for edit:', err);
        toast.error('Failed to load invoice details');
        onClose();
      })
      .finally(() => setLoadingDetail(false));
  }, [isOpen, invoice, onClose]);

  const selectedCustomerObj = useMemo(
    () => customers.find((c) => c.id === customerId) || null,
    [customers, customerId]
  );

  const isCashCustomer = useMemo(() => {
    if (!selectedCustomerObj && walkInName.trim() !== '') return true;
    return selectedCustomerObj?.customer_type === 'CASH';
  }, [selectedCustomerObj, walkInName]);

  const subtotal = useMemo(() => {
    return items.reduce((sum, row) => {
      const q = Number(row.quantity || 0);
      const r = Number(row.unit_price || 0);
      if (!Number.isFinite(q) || !Number.isFinite(r)) return sum;
      return Math.round((sum + q * r) * 100) / 100;
    }, 0);
  }, [items]);

  const discountNum = Math.max(0, Number(discount || 0) || 0);
  const deliveryNum = Math.max(0, Number(deliveryCharge || 0) || 0);
  const grandTotal = Math.round((Math.max(0, subtotal - discountNum) + deliveryNum + slipCharges) * 100) / 100;
  const customerChanged = customerId !== originalCustomerId;
  const effectivePaid = isCashCustomer ? grandTotal : customerChanged ? 0 : alreadyPaid;
  const balanceDue = Math.max(0, Math.round((grandTotal - effectivePaid) * 100) / 100);

  const belowPaidError = !isCashCustomer && !customerChanged && grandTotal + 0.001 < alreadyPaid;

  const handleProductChange = (idx: number, prodId: string) => {
    const prod = finishedProducts.find((p: any) => p.id === prodId);
    setItems((prev) =>
      prev.map((row, i) =>
        i === idx
          ? {
              ...row,
              product_id: prodId,
              product_name: prod?.name || '',
              size: prod?.size || 'Standard',
              selected_unit: prod?.base_unit === 'PCS' ? 'PCS' : row.selected_unit || 'KG',
              unit_price: row.unit_price && Number(row.unit_price) > 0 ? row.unit_price : String(Number((prod as any)?.selling_price || (prod as any)?.sale_price || (prod as any)?.unit_price || 0)),
            }
          : row
      )
    );
  };

  const handleAddItem = () => {
    const defaultProd = finishedProducts[0];
    setItems((prev) => [
      ...prev,
      {
        product_id: defaultProd?.id || '',
        product_name: defaultProd?.name || '',
        size: defaultProd?.size || 'Standard',
        quantity: '1',
        selected_unit: defaultProd?.base_unit === 'PCS' ? 'PCS' : 'KG',
        unit_price: String(Number((defaultProd as any)?.selling_price || (defaultProd as any)?.sale_price || (defaultProd as any)?.unit_price || 0)),
      },
    ]);
  };

  const handleRemoveItem = (idx: number) => {
    setItems((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invoice) return;

    if (!customerId && !walkInName.trim()) {
      toast.error('Please select a Customer or enter Walk-in Name');
      return;
    }
    if (!invoiceDate) {
      toast.error('Invoice Date is required');
      return;
    }

    const validItems = items
      .map((it) => ({
        product_id: it.product_id,
        size: it.size || 'Standard',
        quantity: Number(it.quantity || 0),
        selected_unit: it.selected_unit || 'KG',
        unit_price: Number(it.unit_price || 0),
      }))
      .filter((it) => it.product_id && it.quantity > 0);

    if (validItems.length === 0) {
      toast.error('At least one line item with quantity > 0 is required');
      return;
    }

    if (belowPaidError) {
      toast.error(`New Grand Total (Rs. ${grandTotal.toLocaleString()}) cannot be less than Already Paid Amount (Rs. ${alreadyPaid.toLocaleString()}).`);
      return;
    }

    setSaving(true);
    try {
      if (invoice.is_offline_pending) {
        await offlineVaultService.updateOfflineInvoice(invoice.id, {
          customer_id: customerId || undefined,
          customer_name: selectedCustomerObj?.name || walkInName || invoice.customer_name,
          walk_in_customer_name: isCashCustomer ? walkInName.trim() || null : null,
          discount: discountNum,
          delivery_charges: deliveryNum,
          subtotal,
          total_amount: grandTotal,
          items: validItems,
          payload: {
            customer_id: customerId || undefined,
            walk_in_customer_name: isCashCustomer ? walkInName.trim() || null : null,
            date: invoiceDate,
            discount: discountNum,
            delivery_charge: deliveryNum,
            slip_charges: slipCharges,
            transport: transport.trim() || null,
            notes: notes.trim() || null,
            items: validItems,
          },
        });
        toast.success('Offline invoice updated in local queue');
      } else {
        // Compute stock deltas for offline cache consistency
        const stockDeltaMap = new Map<string, number>();
        for (const oi of originalItems) {
          if (oi.product_id) {
            stockDeltaMap.set(oi.product_id, (stockDeltaMap.get(oi.product_id) || 0) + oi.net_kg);
          }
        }
        for (const ni of validItems) {
          stockDeltaMap.set(ni.product_id, (stockDeltaMap.get(ni.product_id) || 0) - ni.quantity);
        }
        const stockDeltas = Array.from(stockDeltaMap.entries())
          .filter(([, delta]) => delta !== 0)
          .map(([product_id, delta_kg]) => ({ product_id, delta_kg }));

        const res = await invoicesService.updateInvoice(
          invoice.id,
          {
            customer_id: customerId || null,
            walk_in_customer_name: isCashCustomer ? walkInName.trim() || null : null,
            date: invoiceDate,
            discount: discountNum,
            delivery_charge: deliveryNum,
            slip_charges: slipCharges,
            transport: transport.trim() || null,
            notes: notes.trim() || null,
            items: validItems,
          },
          stockDeltas
        );

        if ((res as any)?._offline_queued) {
          toast.info('Edit queued offline — will sync & reconcile automatically when connected');
        } else {
          toast.success(`Invoice ${invoice.invoice_number} updated and reconciled`);
        }
      }

      await Promise.all([
        qc.invalidateQueries({ queryKey: ['invoices'] }),
        qc.invalidateQueries({ queryKey: ['customers'] }),
        qc.invalidateQueries({ queryKey: ['products'] }),
        qc.invalidateQueries({ queryKey: ['reports'] }),
      ]);
      onSuccess();
      onClose();
    } catch (err: any) {
      toast.error(err?.response?.data?.error || err?.response?.data?.message || err?.message || 'Failed to update invoice');
    } finally {
      setSaving(false);
    }
  };

  if (!isOpen || !invoice) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4">
      <div className="bg-white rounded-2xl shadow-2xl max-w-4xl w-full max-h-[92vh] flex flex-col overflow-hidden border border-slate-200">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-indigo-100 text-indigo-700">
              <FileEdit className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-900">
                Edit Sales Invoice — {invoice.invoice_number}
              </h2>
              <p className="text-xs text-slate-500">
                Updates reverse previous stock &amp; customer balance atomically before applying changes
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-200/60 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {loadingDetail ? (
          <div className="p-12 text-center text-slate-500 text-sm">Loading invoice details...</div>
        ) : (
          <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-5">
            {/* Top Fields */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Customer *
                </label>
                <select
                  value={customerId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setCustomerId(nextId);
                    const nextCust = customers.find((c) => c.id === nextId);
                    if (nextCust?.customer_type !== 'CASH') {
                      setWalkInName('');
                    }
                  }}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  required
                >
                  <option value="">Select Customer...</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.code}) {c.customer_type === 'CASH' ? '[Cash]' : ''}
                    </option>
                  ))}
                </select>
                {isCashCustomer && (
                  <input
                    type="text"
                    value={walkInName}
                    onChange={(e) => setWalkInName(e.target.value)}
                    placeholder="Optional Walk-in customer name"
                    className="mt-2 w-full px-3 py-1.5 rounded-lg border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Invoice Date *
                </label>
                <input
                  type="date"
                  required
                  value={invoiceDate}
                  onChange={(e) => setInvoiceDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Transport / Bilte
                </label>
                <input
                  type="text"
                  value={transport}
                  onChange={(e) => setTransport(e.target.value)}
                  placeholder="Optional carrier / truck no."
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            </div>

            {customerChanged && alreadyPaid > 0 && !isCashCustomer && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <span>
                  Changing customer unlinks prior payment allocations (Rs. {alreadyPaid.toLocaleString()}) so the previous customer keeps their payment credit, and applies the full new Balance Due to the selected customer.
                </span>
              </div>
            )}

            {/* Line Items Table */}
            <div className="border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-600">
                  Invoice Line Items ({items.length})
                </span>
                <button
                  type="button"
                  onClick={handleAddItem}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 transition cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Item
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50/70 text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="px-3 py-2 text-left">Product</th>
                      <th className="px-3 py-2 text-left w-24">Size</th>
                      <th className="px-3 py-2 text-right w-24">Qty</th>
                      <th className="px-3 py-2 text-left w-20">Unit</th>
                      <th className="px-3 py-2 text-right w-28">Rate (Rs.)</th>
                      <th className="px-3 py-2 text-right w-28">Line Total</th>
                      <th className="px-3 py-2 text-center w-12">Del</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {items.map((row, idx) => {
                      const lineTotal = Math.round((Number(row.quantity || 0) * Number(row.unit_price || 0)) * 100) / 100;
                      return (
                        <tr key={idx}>
                          <td className="px-3 py-2">
                            <select
                              value={row.product_id}
                              onChange={(e) => handleProductChange(idx, e.target.value)}
                              className="w-full px-2 py-1.5 rounded border border-slate-300 bg-white text-xs"
                              required
                            >
                              <option value="">Select product...</option>
                              {finishedProducts.map((p: any) => (
                                <option key={p.id} value={p.id}>
                                  {p.name} ({p.size || 'Standard'})
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="px-3 py-2">
                            <input
                              type="text"
                              value={row.size}
                              onChange={(e) =>
                                setItems((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, size: e.target.value } : r))
                                )
                              }
                              className="w-full px-2 py-1.5 rounded border border-slate-300 text-xs"
                              required
                            />
                          </td>
                          <td className="px-3 py-2">
                            <input
                              type="number"
                              step="0.001"
                              min="0.001"
                              value={row.quantity}
                              onChange={(e) =>
                                setItems((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, quantity: e.target.value } : r))
                                )
                              }
                              className="w-full px-2 py-1.5 rounded border border-slate-300 text-xs text-right tabular-nums"
                              required
                            />
                          </td>
                          <td className="px-3 py-2">
                            <select
                              value={row.selected_unit}
                              onChange={(e) =>
                                setItems((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, selected_unit: e.target.value } : r))
                                )
                              }
                              className="w-full px-2 py-1.5 rounded border border-slate-300 bg-white text-xs"
                            >
                              <option value="KG">KG</option>
                              <option value="PCS">PCS</option>
                              <option value="Bag">Bag</option>
                            </select>
                          </td>
                          <td className="px-3 py-2">
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={row.unit_price}
                              onChange={(e) =>
                                setItems((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, unit_price: e.target.value } : r))
                                )
                              }
                              className="w-full px-2 py-1.5 rounded border border-slate-300 text-xs text-right tabular-nums"
                              required
                            />
                          </td>
                          <td className="px-3 py-2 text-right font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                            Rs. {lineTotal.toLocaleString('en-PK', { minimumFractionDigits: 2 })}
                          </td>
                          <td className="px-3 py-2 text-center">
                            <button
                              type="button"
                              onClick={() => handleRemoveItem(idx)}
                              disabled={items.length <= 1}
                              className="p-1 text-slate-400 hover:text-rose-600 disabled:opacity-30 cursor-pointer"
                              title="Remove item"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Notes + Summary */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Invoice Notes / Remarks
                </label>
                <textarea
                  rows={4}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Optional invoice notes..."
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2.5 text-sm">
                <div className="flex justify-between text-slate-600">
                  <span>Subtotal:</span>
                  <span className="font-semibold tabular-nums">
                    Rs. {subtotal.toLocaleString('en-PK', { minimumFractionDigits: 2 })}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <span className="text-slate-600">Discount (Rs.):</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={discount}
                    onChange={(e) => setDiscount(e.target.value)}
                    className="w-32 px-2.5 py-1 rounded border border-slate-300 text-right tabular-nums text-sm bg-white"
                  />
                </div>
                <div className="flex items-center justify-between gap-4">
                  <span className="text-slate-600">Delivery / Bardana (Rs.):</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={deliveryCharge}
                    onChange={(e) => setDeliveryCharge(e.target.value)}
                    className="w-32 px-2.5 py-1 rounded border border-slate-300 text-right tabular-nums text-sm bg-white"
                  />
                </div>
                {slipCharges > 0 && (
                  <div className="flex justify-between text-slate-600">
                    <span>Slip Charges:</span>
                    <span className="tabular-nums">Rs. {slipCharges.toLocaleString('en-PK', { minimumFractionDigits: 2 })}</span>
                  </div>
                )}
                <div className="border-t border-slate-200 pt-2 flex justify-between text-base font-bold text-slate-900">
                  <span>Grand Total:</span>
                  <span className="tabular-nums">
                    Rs. {grandTotal.toLocaleString('en-PK', { minimumFractionDigits: 2 })}
                  </span>
                </div>
                <div className="flex justify-between text-xs text-slate-600">
                  <span>Already Paid Amount:</span>
                  <span className="font-semibold tabular-nums">
                    Rs. {effectivePaid.toLocaleString('en-PK', { minimumFractionDigits: 2 })}
                  </span>
                </div>
                <div className="flex justify-between text-sm font-bold text-rose-700">
                  <span>Balance Due:</span>
                  <span className="tabular-nums">
                    Rs. {balanceDue.toLocaleString('en-PK', { minimumFractionDigits: 2 })}
                  </span>
                </div>

                {belowPaidError && (
                  <div className="rounded-lg border border-rose-300 bg-rose-50 p-2.5 text-xs font-semibold text-rose-700 flex items-start gap-1.5">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>New Grand Total cannot be less than Already Paid Amount.</span>
                  </div>
                )}
              </div>
            </div>

            {/* Footer */}
            <div className="flex justify-end gap-3 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50 transition"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving || belowPaidError}
                className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-indigo-600 text-white text-sm font-bold hover:bg-indigo-700 disabled:opacity-50 transition cursor-pointer"
              >
                <Save className="w-4 h-4" />
                {saving ? 'Saving & Reconciling...' : 'Save Invoice Changes'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
