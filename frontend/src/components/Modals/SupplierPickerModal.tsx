import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Search, Users, X } from 'lucide-react';
import type { Supplier } from '../../types/supplier.types';

interface SupplierPickerModalProps {
  isOpen: boolean;
  onClose: () => void;
  suppliers: Supplier[];
  selectedSupplierId: string;
  onSelect: (supplier: Supplier) => void;
}

export function SupplierPickerModal({
  isOpen,
  onClose,
  suppliers,
  selectedSupplierId,
  onSelect,
}: SupplierPickerModalProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const activeSuppliers = useMemo(
    () => suppliers.filter((s) => s.is_active !== false),
    [suppliers]
  );

  const filteredSuppliers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return activeSuppliers;
    return activeSuppliers.filter((s) => {
      const nameMatch = (s.name || '').toLowerCase().includes(q);
      const codeMatch = (s.code || '').toLowerCase().includes(q);
      const cityMatch = (s.city || '').toLowerCase().includes(q);
      const phoneMatch = (s.phone || '').toLowerCase().includes(q);
      return nameMatch || codeMatch || cityMatch || phoneMatch;
    });
  }, [activeSuppliers, searchQuery]);

  useEffect(() => {
    if (!isOpen) return;
    setSearchQuery('');
    const currentIdx = selectedSupplierId
      ? activeSuppliers.findIndex((s) => s.id === selectedSupplierId)
      : 0;
    setHighlightedIndex(currentIdx >= 0 ? currentIdx : 0);

    const frame = requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [isOpen, selectedSupplierId, activeSuppliers]);

  useEffect(() => {
    setHighlightedIndex((prev) => {
      if (filteredSuppliers.length === 0) return 0;
      return Math.min(prev, filteredSuppliers.length - 1);
    });
  }, [filteredSuppliers.length]);

  useEffect(() => {
    if (!isOpen) return;
    rowRefs.current[highlightedIndex]?.scrollIntoView?.({ block: 'nearest' });
  }, [highlightedIndex, isOpen]);

  if (!isOpen) return null;

  const handleChoose = (supplier: Supplier) => {
    onSelect(supplier);
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      setHighlightedIndex((prev) =>
        filteredSuppliers.length > 0 ? Math.min(prev + 1, filteredSuppliers.length - 1) : 0
      );
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      setHighlightedIndex((prev) => Math.max(prev - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      const target = filteredSuppliers[highlightedIndex];
      if (target) {
        handleChoose(target);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Select Target Supplier"
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden flex flex-col max-h-[82vh] dark:bg-[#161925] dark:border-[#2D3349]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-100 dark:border-[#2D3349]">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/50 dark:text-indigo-400">
              <Users className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Select Target Supplier (Tripartite)
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Payment deducts directly from selected supplier&apos;s payable ledger
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition cursor-pointer dark:hover:bg-[#23273A] dark:hover:text-slate-200"
            aria-label="Close supplier picker"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Search Input */}
        <div className="px-4 py-3 border-b border-slate-100 bg-slate-50/70 dark:bg-[#11131D] dark:border-[#2D3349]">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchInputRef}
              id="supplier-picker-search"
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setHighlightedIndex(0);
              }}
              onKeyDown={handleKeyDown}
              placeholder="Search supplier by name, code, city, or phone..."
              className="w-full pl-9 pr-8 py-2 text-sm rounded-xl border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 dark:bg-[#1A1D2B] dark:border-[#2D3349] dark:text-white dark:placeholder-slate-500"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setHighlightedIndex(0);
                  searchInputRef.current?.focus();
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer dark:hover:text-slate-200"
                aria-label="Clear supplier search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Scrollable List */}
        <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-[#23273A] min-h-[220px]">
          {filteredSuppliers.length === 0 ? (
            <div className="py-12 px-4 text-center text-sm text-slate-400 dark:text-slate-500">
              No matching suppliers found.
            </div>
          ) : (
            filteredSuppliers.map((supplier, idx) => {
              const isSelected = supplier.id === selectedSupplierId;
              const isHighlighted = idx === highlightedIndex;
              const payable = Number(supplier.outstanding_payable || 0);

              return (
                <button
                  key={supplier.id}
                  ref={(el) => {
                    rowRefs.current[idx] = el;
                  }}
                  type="button"
                  onMouseEnter={() => setHighlightedIndex(idx)}
                  onClick={() => handleChoose(supplier)}
                  className={`w-full px-4 py-2.5 text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                    isHighlighted
                      ? 'bg-indigo-50 dark:bg-indigo-950/50'
                      : 'hover:bg-slate-50 dark:hover:bg-[#1D2132]'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-sm text-slate-900 truncate dark:text-white">
                        {supplier.name}
                      </span>
                      {supplier.code && (
                        <span className="text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 dark:bg-[#23273A] dark:text-slate-300 shrink-0">
                          {supplier.code}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                      {supplier.city || 'No city'}
                      {supplier.phone ? ` • ${supplier.phone}` : ''}
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5 shrink-0">
                    <div className="text-right">
                      <div className="text-[10px] uppercase tracking-wider text-slate-400 dark:text-slate-500 font-semibold">
                        Payable
                      </div>
                      <div
                        className={`text-xs font-mono font-bold ${
                          payable > 0
                            ? 'text-indigo-700 dark:text-indigo-300'
                            : 'text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        Rs. {payable.toLocaleString()}
                      </div>
                    </div>
                    {isSelected && (
                      <Check className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500 dark:bg-[#11131D] dark:border-[#2D3349] dark:text-slate-400">
          <span>
            Showing {filteredSuppliers.length} of {activeSuppliers.length} suppliers
          </span>
          <span className="font-mono">↑↓ Navigate • Enter Select • Esc Close</span>
        </div>
      </div>
    </div>
  );
}
