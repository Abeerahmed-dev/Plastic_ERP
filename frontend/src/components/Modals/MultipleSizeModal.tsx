import { useEffect, useMemo, useState } from 'react';
import { Layers, X, Check, Package } from 'lucide-react';
import { SearchableCombobox, ComboboxOption } from '../SearchableCombobox';
import { groupProductsByFamily } from '../../utils/productSorting';
import { getProductUnit } from '../../utils/productUnit';

export interface MultipleSizeSelectedItem {
  product: any;
  quantity: number;
  unit_price: number;
}

export interface MultipleSizeModalProps {
  isOpen: boolean;
  onClose: () => void;
  products: any[];
  mode?: 'SALE' | 'POS';
  onConfirm: (items: MultipleSizeSelectedItem[]) => void;
}

interface RowDraft {
  checked: boolean;
  quantity: string;
  rate: string;
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function MultipleSizeModal({
  isOpen,
  onClose,
  products,
  mode = 'SALE',
  onConfirm,
}: MultipleSizeModalProps) {
  const [selectedFamilyKey, setSelectedFamilyKey] = useState<string>('');
  const [rowDrafts, setRowDrafts] = useState<Record<string, RowDraft>>({});
  const [focusedRowId, setFocusedRowId] = useState<string | null>(null);

  const groupedProducts = useMemo(() => groupProductsByFamily(products || []), [products]);

  const familyOptions: ComboboxOption[] = useMemo(() => {
    return Object.entries(groupedProducts)
      .sort((a, b) => a[1].name.localeCompare(b[1].name))
      .map(([key, group]) => ({
        value: key,
        label: group.name,
        subLabel: `${group.variants.length} size${group.variants.length === 1 ? '' : 's'}`,
      }));
  }, [groupedProducts]);

  const activeVariants = useMemo(() => {
    if (!selectedFamilyKey || !groupedProducts[selectedFamilyKey]) return [];
    return groupedProducts[selectedFamilyKey].variants;
  }, [selectedFamilyKey, groupedProducts]);

  const getDefaultRate = (prod: any): number => {
    if (mode === 'POS') {
      const retail = Number(prod.fixed_retail_price_per_kg || prod.sale_price || 0);
      return retail > 0 ? retail : Number(prod.sale_price || 0);
    }
    return Number(prod.sale_price || 0);
  };

  // Reset modal state whenever opened
  useEffect(() => {
    if (isOpen) {
      setSelectedFamilyKey('');
      setRowDrafts({});
      setFocusedRowId(null);
    }
  }, [isOpen]);

  // Initialize drafts with QTY = '0' and unchecked whenever product family changes
  useEffect(() => {
    if (!selectedFamilyKey || !groupedProducts[selectedFamilyKey]) {
      setRowDrafts({});
      setFocusedRowId(null);
      return;
    }
    const nextDrafts: Record<string, RowDraft> = {};
    for (const prod of groupedProducts[selectedFamilyKey].variants) {
      nextDrafts[prod.id] = {
        checked: false,
        quantity: '0',
        rate: String(getDefaultRate(prod)),
      };
    }
    setRowDrafts(nextDrafts);
  }, [selectedFamilyKey, groupedProducts, mode]);

  const focusCheckbox = (prodId: string) => {
    setTimeout(() => {
      const el = document.getElementById(`multi-size-pick-${prodId}`) as HTMLInputElement | null;
      if (el) {
        el.focus();
      }
    }, 30);
  };

  const focusQtyInput = (prodId: string) => {
    setTimeout(() => {
      const el = document.getElementById(`multi-size-qty-${prodId}`) as HTMLInputElement | null;
      if (el) {
        el.focus();
        el.select();
      }
    }, 30);
  };

  const focusRateInput = (prodId: string) => {
    setTimeout(() => {
      const el = document.getElementById(`multi-size-rate-${prodId}`) as HTMLInputElement | null;
      if (el) {
        el.focus();
        el.select();
      }
    }, 30);
  };

  // Find next unchecked PICK checkbox after `fromIndex` (wrapping to first remaining unchecked, or OK button)
  const focusNextUncheckedCheckbox = (fromIndex: number, draftsOverride?: Record<string, RowDraft>) => {
    const drafts = draftsOverride || rowDrafts;
    const total = activeVariants.length;
    if (total === 0) return;

    for (let i = fromIndex + 1; i < total; i++) {
      const v = activeVariants[i];
      if (!drafts[v.id]?.checked) {
        focusCheckbox(v.id);
        return;
      }
    }
    for (let i = 0; i <= fromIndex; i++) {
      const v = activeVariants[i];
      if (!drafts[v.id]?.checked) {
        focusCheckbox(v.id);
        return;
      }
    }

    // All sizes are checked -> focus OK button
    setTimeout(() => {
      const okBtn = document.querySelector('[data-testid="multiple-size-ok-btn"]') as HTMLButtonElement | null;
      okBtn?.focus();
    }, 30);
  };

  const selectedEntries: MultipleSizeSelectedItem[] = useMemo(() => {
    const items: MultipleSizeSelectedItem[] = [];
    for (const prod of activeVariants) {
      const draft = rowDrafts[prod.id];
      if (!draft || !draft.checked) continue;
      const qty = Number(draft.quantity);
      if (!Number.isFinite(qty) || qty <= 0) continue;
      const rate = Math.max(0, Number(draft.rate) || 0);
      items.push({
        product: prod,
        quantity: round2(qty),
        unit_price: round2(rate),
      });
    }
    return items;
  }, [activeVariants, rowDrafts]);

  const summary = useMemo(() => {
    let totalQty = 0;
    let totalAmount = 0;
    for (const item of selectedEntries) {
      totalQty += item.quantity;
      totalAmount += item.quantity * item.unit_price;
    }
    return {
      count: selectedEntries.length,
      totalQty: round2(totalQty),
      totalAmount: round2(totalAmount),
    };
  }, [selectedEntries]);

  const handleConfirm = () => {
    if (selectedEntries.length === 0) return;
    onConfirm(selectedEntries);
    onClose();
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4"
      data-testid="multiple-size-modal"
      onKeyDownCapture={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          if (selectedEntries.length > 0) {
            handleConfirm();
          }
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="bg-white dark:bg-[#161925] rounded-2xl border border-slate-200 dark:border-[#23283B] shadow-2xl w-full max-w-2xl overflow-hidden flex flex-col max-h-[85vh]">
        {/* Header */}
        <div className="px-5 py-3.5 bg-gradient-to-r from-orange-500 to-amber-500 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="p-1.5 rounded-lg bg-white/20">
              <Layers className="w-4 h-4 text-white" />
            </div>
            <div>
              <h3 className="text-sm font-black tracking-tight">Multiple Size Selection</h3>
              <p className="text-[11px] text-orange-50 font-medium">
                Select a product, pick sizes with Enter/Space, enter Qty &amp; Rate, and press Ctrl+Enter or OK
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Multiple Size Modal"
            className="p-1.5 rounded-lg hover:bg-white/20 text-white transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Product Selector */}
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#23283B] bg-slate-50/70 dark:bg-[#121520] shrink-0">
          <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
            Select Product *
          </label>
          <SearchableCombobox
            id="multi-size-product-select"
            autoFocus={true}
            options={familyOptions}
            value={selectedFamilyKey}
            onChange={(val) => {
              setSelectedFamilyKey(val);
            }}
            onSelectNext={() => {
              // Move focus to the first unchecked PICK checkbox
              if (activeVariants.length > 0) {
                const firstUnchecked = activeVariants.find((v) => !rowDrafts[v.id]?.checked) || activeVariants[0];
                if (firstUnchecked) focusCheckbox(firstUnchecked.id);
              } else {
                // In case state just updated from onChange on the same tick
                setTimeout(() => {
                  const firstPick = document.querySelector<HTMLInputElement>('[id^="multi-size-pick-"]');
                  firstPick?.focus();
                }, 40);
              }
            }}
            placeholder="Search or select a product..."
            className="w-full text-xs font-semibold"
          />
        </div>

        {/* Sizes Table */}
        <div className="flex-1 overflow-y-auto px-5 py-3">
          {!selectedFamilyKey ? (
            <div className="py-12 text-center text-slate-400 dark:text-slate-500 flex flex-col items-center gap-2">
              <Package className="w-8 h-8 opacity-40" />
              <p className="text-xs font-medium">Choose a product above to view all available sizes.</p>
            </div>
          ) : activeVariants.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              No sizes found for this product.
            </div>
          ) : (
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#23283B] text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-2 pr-2 w-10 text-center">Pick</th>
                  <th className="py-2 px-2">Size</th>
                  <th className="py-2 px-2 whitespace-nowrap">Stock</th>
                  <th className="py-2 px-2 w-28 text-right">Qty</th>
                  <th className="py-2 px-2 w-28 text-right">Rate (Rs)</th>
                  <th className="py-2 pl-2 text-right whitespace-nowrap">Subtotal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#23283B]/70">
                {activeVariants.map((prod, idx) => {
                  const unit = getProductUnit(prod);
                  const stock = Number(prod.total_stock_kg ?? prod.current_stock ?? 0);
                  const draft = rowDrafts[prod.id] || {
                    checked: false,
                    quantity: '0',
                    rate: String(getDefaultRate(prod)),
                  };
                  const qtyNum = Number(draft.quantity) || 0;
                  const rateNum = Number(draft.rate) || 0;
                  const rowTotal = round2(Math.max(0, qtyNum) * Math.max(0, rateNum));
                  const isFocusedRow = focusedRowId === prod.id;

                  return (
                    <tr
                      key={prod.id}
                      className={`transition-colors ${
                        isFocusedRow
                          ? 'bg-orange-100/70 dark:bg-orange-950/40 ring-1 ring-inset ring-orange-400/70'
                          : draft.checked
                          ? 'bg-orange-50/70 dark:bg-orange-950/20'
                          : 'hover:bg-slate-50 dark:hover:bg-[#1c2030]/60'
                      }`}
                    >
                      <td className="py-2 pr-2 text-center">
                        <input
                          id={`multi-size-pick-${prod.id}`}
                          type="checkbox"
                          checked={draft.checked}
                          aria-label={`Select size ${prod.size || 'Standard'}`}
                          onFocus={() => setFocusedRowId(prod.id)}
                          onBlur={() => setFocusedRowId((curr) => (curr === prod.id ? null : curr))}
                          onChange={(e) => {
                            const nextChecked = e.target.checked;
                            setRowDrafts((prev) => ({
                              ...prev,
                              [prod.id]: {
                                ...draft,
                                checked: nextChecked,
                                quantity: nextChecked ? draft.quantity : '0',
                              },
                            }));
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'ArrowDown') {
                              e.preventDefault();
                              const nextVar = activeVariants[idx + 1] || activeVariants[0];
                              if (nextVar) focusCheckbox(nextVar.id);
                            } else if (e.key === 'ArrowUp') {
                              e.preventDefault();
                              const prevVar = activeVariants[idx - 1] || activeVariants[activeVariants.length - 1];
                              if (prevVar) focusCheckbox(prevVar.id);
                            } else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
                              e.preventDefault();
                              setRowDrafts((prev) => ({
                                ...prev,
                                [prod.id]: {
                                  ...draft,
                                  checked: true,
                                },
                              }));
                              focusQtyInput(prod.id);
                            }
                          }}
                          className="w-4 h-4 rounded border-slate-300 text-orange-500 focus:ring-2 focus:ring-orange-500 focus:ring-offset-1 cursor-pointer"
                        />
                      </td>
                      <td className="py-2 px-2 font-bold text-slate-900 dark:text-white">
                        {prod.size || 'Standard'}
                      </td>
                      <td className="py-2 px-2 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            stock > 0
                              ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                              : 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300'
                          }`}
                        >
                          {stock.toLocaleString('en-PK')} {unit}
                        </span>
                      </td>
                      <td className="py-2 px-2">
                        <input
                          id={`multi-size-qty-${prod.id}`}
                          type="number"
                          min="0"
                          step={unit === 'PCS' ? '1' : '0.01'}
                          placeholder="0"
                          value={draft.quantity}
                          onFocus={(e) => e.target.select()}
                          onChange={(e) => {
                            const val = e.target.value;
                            const parsed = Number(val);
                            setRowDrafts((prev) => ({
                              ...prev,
                              [prod.id]: {
                                ...draft,
                                quantity: val,
                                checked: Number.isFinite(parsed) && parsed > 0 ? true : draft.checked && val === '',
                              },
                            }));
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
                              e.preventDefault();
                              const parsed = Number(draft.quantity);
                              if (Number.isFinite(parsed) && parsed > 0) {
                                setRowDrafts((prev) => ({
                                  ...prev,
                                  [prod.id]: {
                                    ...draft,
                                    checked: true,
                                  },
                                }));
                              }
                              focusRateInput(prod.id);
                            }
                          }}
                          className="w-full text-right text-xs font-bold rounded-lg border border-slate-300 dark:border-[#2D3349] bg-white dark:bg-[#121520] text-slate-900 dark:text-white px-2 py-1 focus:outline-none focus:ring-2 focus:ring-orange-500/30 focus:border-orange-500"
                        />
                      </td>
                      <td className="py-2 px-2">
                        <input
                          id={`multi-size-rate-${prod.id}`}
                          type="number"
                          min="0"
                          step="0.01"
                          value={draft.rate}
                          onFocus={(e) => e.target.select()}
                          onChange={(e) => {
                            const val = e.target.value;
                            setRowDrafts((prev) => ({
                              ...prev,
                              [prod.id]: {
                                ...draft,
                                rate: val,
                              },
                            }));
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
                              e.preventDefault();
                              focusNextUncheckedCheckbox(idx);
                            }
                          }}
                          className="w-full text-right text-xs font-bold rounded-lg border border-slate-300 dark:border-[#2D3349] bg-white dark:bg-[#121520] text-slate-900 dark:text-white px-2 py-1 font-mono focus:outline-none focus:ring-2 focus:ring-orange-500/30 focus:border-orange-500"
                        />
                      </td>
                      <td className="py-2 pl-2 text-right font-mono font-bold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                        Rs. {rowTotal.toLocaleString('en-PK')}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 bg-slate-50 dark:bg-[#121520] border-t border-slate-200 dark:border-[#23283B] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="text-xs text-slate-600 dark:text-slate-300 flex items-center gap-3">
            <span className="font-bold text-slate-900 dark:text-white">
              {summary.count} {summary.count === 1 ? 'size' : 'sizes'} selected
            </span>
            <span>•</span>
            <span>Qty: <strong>{summary.totalQty}</strong></span>
            <span>•</span>
            <span>Total: <strong className="text-orange-600 dark:text-orange-400">Rs. {summary.totalAmount.toLocaleString('en-PK')}</strong></span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-300 dark:border-[#2D3349] text-xs font-bold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1c2030] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={selectedEntries.length === 0}
              onClick={handleConfirm}
              data-testid="multiple-size-ok-btn"
              className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-xs font-black text-white shadow-sm disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              <span>OK</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
