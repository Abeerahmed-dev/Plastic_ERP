import { useMemo, useState } from 'react';
import { SearchableCombobox, ComboboxOption } from './SearchableCombobox';
import { MapPin, User, FileText, RotateCcw, Filter, CheckCircle2, Calendar } from 'lucide-react';

export interface CascadingFilterBarProps {
  // State from useCascadingFilters
  selectedCity: string | null;
  selectedName: string | null;
  selectedInvoice?: string | null;
  selectedStatus?: string;

  // State setters from useCascadingFilters
  onCityChange: (city: string | null) => void;
  onNameChange: (name: string | null) => void;
  onNameInputChange?: (text: string) => void;
  onInvoiceChange?: (invoice: string | null) => void;
  onStatusChange?: (status: string) => void;

  // Memoized option arrays
  availableCities: (string | ComboboxOption)[];
  availableNames: (string | ComboboxOption)[];
  availableInvoices?: (string | ComboboxOption)[];
  statusOptions?: string[];

  // Optional reset handler
  onReset?: () => void;

  // Configuration
  showInvoice?: boolean;
  showStatus?: boolean;
  showDate?: boolean;
  selectedDate?: string;
  onDateChange?: (date: string) => void;
  selectedStartDate?: string;
  selectedEndDate?: string;
  onDateRangeChange?: (startDate: string, endDate: string) => void;
  cityLabel?: string;
  nameLabel?: string;
  invoiceLabel?: string;
  statusLabel?: string;
  cityPlaceholder?: string;
  namePlaceholder?: string;
  invoicePlaceholder?: string;
  className?: string;
}

function normalizeOptions(items?: (string | ComboboxOption)[]): ComboboxOption[] {
  if (!items || !Array.isArray(items)) return [];
  return items.map((item) => {
    if (typeof item === 'string') {
      return { value: item, label: item };
    }
    return item;
  });
}

/**
 * Phase 2: Reusable <CascadingFilterBar/> component
 * Renders horizontally aligned Searchable Comboboxes & Filters:
 * 1. City: Unrestricted
 * 2. Name: Fed by availableNames, disabled if empty due to upstream filtering
 * 3. Invoice #: Fed by availableInvoices, disabled if no name selected (conditionally rendered)
 * 4. Status: Dropdown filter for Unpaid, Partially Paid, Fully Paid, etc. (conditionally rendered)
 */
export function CascadingFilterBar({
  selectedCity,
  selectedName,
  selectedInvoice = null,
  selectedStatus = 'All',
  onCityChange,
  onNameChange,
  onNameInputChange,
  onInvoiceChange,
  onStatusChange,
  availableCities,
  availableNames,
  availableInvoices = [],
  statusOptions = ['All', 'Unpaid', 'Partially Paid', 'Fully Paid', 'Overpaid', 'Wallet Deposit', 'Dead'],
  onReset,
  showInvoice = false,
  showStatus = false,
  showDate = false,
  selectedDate = '',
  onDateChange,
  selectedStartDate = '',
  selectedEndDate = '',
  onDateRangeChange,
  cityLabel = 'City',
  nameLabel = 'Entity / Name',
  invoiceLabel = 'Invoice #',
  statusLabel = 'Filter by Status',
  cityPlaceholder = 'Filter by city…',
  namePlaceholder = 'Filter by name…',
  invoicePlaceholder = 'Filter by invoice #…',
  className = '',
}: CascadingFilterBarProps) {
  const cityOptions = useMemo(() => normalizeOptions(availableCities), [availableCities]);
  const nameOptions = useMemo(() => normalizeOptions(availableNames), [availableNames]);
  const invoiceOptions = useMemo(() => normalizeOptions(availableInvoices), [availableInvoices]);

  const isNameDisabled = nameOptions.length === 0;
  const isInvoiceDisabled = invoiceOptions.length === 0;

  const [isDateRangeMode, setIsDateRangeMode] = useState<boolean>(
    () => Boolean(selectedStartDate || selectedEndDate)
  );
  const effectiveRangeMode = Boolean(onDateRangeChange) && (isDateRangeMode || Boolean(selectedStartDate || selectedEndDate));

  const hasStatusFilter = Boolean(selectedStatus && selectedStatus !== 'All');
  const hasDateFilter = Boolean(
    (selectedDate && selectedDate.trim() !== '') ||
    (selectedStartDate && selectedStartDate.trim() !== '') ||
    (selectedEndDate && selectedEndDate.trim() !== '')
  );
  const hasActiveFilters = Boolean(selectedCity || selectedName || selectedInvoice || hasStatusFilter || hasDateFilter);
  const activeCount = [
    selectedCity,
    selectedName,
    selectedInvoice,
    hasDateFilter ? (selectedDate || `${selectedStartDate || '...'}..${selectedEndDate || '...'}`) : null,
    hasStatusFilter ? selectedStatus : null,
  ].filter(Boolean).length;

  const handleReset = () => {
    if (onStatusChange) onStatusChange('All');
    if (onDateChange) onDateChange('');
    if (onDateRangeChange) onDateRangeChange('', '');
    setIsDateRangeMode(false);
    if (onReset) onReset();
  };

  const handleToggleDateRange = () => {
    if (!onDateRangeChange) return;
    if (effectiveRangeMode) {
      setIsDateRangeMode(false);
      onDateRangeChange('', '');
    } else {
      setIsDateRangeMode(true);
      if (selectedDate) {
        onDateRangeChange(selectedDate, '');
        onDateChange?.('');
      }
    }
  };

  const gridColsClass =
    showInvoice && showStatus
      ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4'
      : showInvoice || showStatus
      ? 'grid-cols-1 sm:grid-cols-2 md:grid-cols-3'
      : 'grid-cols-1 sm:grid-cols-2';

  return (
    <div className={`w-full rounded-2xl border border-slate-200/90 bg-white p-4 shadow-sm transition-all ${className}`}>
      {/* Top Header Bar with Filter Indicator and Reset */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3 border-b border-slate-100">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
            <Filter className="h-4 w-4" />
          </div>
          <span className="text-xs font-bold uppercase tracking-wider text-slate-700">
            Cascading Filters
          </span>
          {hasActiveFilters && (
            <span className="inline-flex items-center gap-1 rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-semibold text-blue-800">
              <CheckCircle2 className="h-3 w-3 text-blue-600" />
              {activeCount} active
            </span>
          )}
        </div>

        {hasActiveFilters && onReset && (
          <button
            type="button"
            onClick={handleReset}
            className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 hover:text-red-600 transition cursor-pointer"
            title="Clear all filters"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset Filters
          </button>
        )}
      </div>

      {/* Single-Row Filters: Customer -> City -> Invoice # -> Date/Range -> Status */}
      <div className={`flex flex-wrap ${effectiveRangeMode ? '2xl:flex-nowrap' : 'lg:flex-nowrap'} items-end gap-2.5`}>
        {/* 1. Customer / Name */}
        <div className="flex flex-col gap-1 w-full sm:flex-[1.5] min-w-[180px]">
          <label className="flex items-center gap-1.5 text-xs font-medium text-slate-600">
            <User className="h-3.5 w-3.5 text-slate-400" />
            <span>{nameLabel}</span>
            {nameOptions.length > 0 && (
              <span className="text-[10px] text-slate-400 font-mono">({nameOptions.length})</span>
            )}
          </label>
          <SearchableCombobox
            value={selectedName || ''}
            onChange={(val) => onNameChange(val || null)}
            onInputChange={onNameInputChange}
            options={nameOptions}
            placeholder={
              isNameDisabled
                ? selectedCity
                  ? 'No entities in this city'
                  : 'No names available'
                : namePlaceholder
            }
            disabled={isNameDisabled}
            allowCustom={true}
            hideCustomBadge={true}
            customOptionLabel={(q) => `Search "${q}"`}
            className="w-full"
          />
        </div>

        {/* 2. City */}
        <div className="flex flex-col gap-1 w-full sm:flex-1 min-w-[150px]">
          <label className="flex items-center gap-1.5 text-xs font-medium text-slate-600">
            <MapPin className="h-3.5 w-3.5 text-slate-400" />
            <span>{cityLabel}</span>
            {cityOptions.length > 0 && (
              <span className="text-[10px] text-slate-400 font-mono">({cityOptions.length})</span>
            )}
          </label>
          <SearchableCombobox
            value={selectedCity || ''}
            onChange={(val) => onCityChange(val || null)}
            options={cityOptions}
            placeholder={cityPlaceholder}
            disabled={false}
            className="w-full"
          />
        </div>

        {/* 3. Invoice # (Compact) */}
        {showInvoice && (
          <div className="flex flex-col gap-1 w-full sm:w-[165px] shrink-0">
            <label className="flex items-center gap-1.5 text-xs font-medium text-slate-600">
              <FileText className="h-3.5 w-3.5 text-slate-400" />
              <span>{invoiceLabel}</span>
              {selectedName && invoiceOptions.length > 0 && (
                <span className="text-[10px] text-slate-400 font-mono">({invoiceOptions.length})</span>
              )}
            </label>
            <SearchableCombobox
              value={selectedInvoice || ''}
              onChange={(val) => onInvoiceChange && onInvoiceChange(val || null)}
              options={invoiceOptions}
              placeholder={
                invoiceOptions.length === 0
                  ? 'No invoices available'
                  : invoicePlaceholder
              }
              disabled={isInvoiceDisabled}
              className="w-full"
            />
          </div>
        )}

        {/* 4. Date / Date Range (Compact) */}
        {showDate && (
          <div className={`flex flex-col gap-1 shrink-0 ${effectiveRangeMode ? 'w-full sm:w-auto' : 'w-full sm:w-[145px]'}`}>
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-1 text-xs font-medium text-slate-600">
                <Calendar className="h-3.5 w-3.5 text-slate-400" />
                <span>{effectiveRangeMode ? 'Date Range' : 'Date'}</span>
              </label>
              {onDateRangeChange && (
                <button
                  type="button"
                  onClick={handleToggleDateRange}
                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold border transition cursor-pointer ${
                    effectiveRangeMode
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-slate-100 text-slate-600 border-slate-200 hover:bg-slate-200'
                  }`}
                  title={effectiveRangeMode ? 'Switch to single date' : 'Filter by date range (From - To)'}
                >
                  {effectiveRangeMode ? 'Single' : 'Range'}
                </button>
              )}
            </div>
            {effectiveRangeMode ? (
              <div className="flex items-center gap-1.5">
                <input
                  type="date"
                  aria-label="From date"
                  value={selectedStartDate}
                  max={selectedEndDate || undefined}
                  onChange={(e) => onDateRangeChange?.(e.target.value, selectedEndDate)}
                  className="w-full sm:w-[134px] h-10 rounded-xl border border-slate-200 bg-white px-2 py-2 text-xs font-semibold text-slate-800 shadow-2xs hover:border-slate-300 focus:border-blue-500 focus:ring-2 focus:ring-blue-100 transition outline-none"
                />
                <span className="text-[11px] font-bold text-slate-400 shrink-0">to</span>
                <input
                  type="date"
                  aria-label="To date"
                  value={selectedEndDate}
                  min={selectedStartDate || undefined}
                  onChange={(e) => onDateRangeChange?.(selectedStartDate, e.target.value)}
                  className="w-full sm:w-[134px] h-10 rounded-xl border border-slate-200 bg-white px-2 py-2 text-xs font-semibold text-slate-800 shadow-2xs hover:border-slate-300 focus:border-blue-500 focus:ring-2 focus:ring-blue-100 transition outline-none"
                />
              </div>
            ) : (
              <input
                type="date"
                aria-label="Filter by date"
                value={selectedDate}
                onChange={(e) => onDateChange?.(e.target.value)}
                className="w-full h-10 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold text-slate-800 shadow-2xs hover:border-slate-300 focus:border-blue-500 focus:ring-2 focus:ring-blue-100 transition outline-none"
              />
            )}
          </div>
        )}

        {/* 5. Status (Compact) */}
        {showStatus && (
          <div className="flex flex-col gap-1 w-full sm:w-[125px] shrink-0">
            <label className="flex items-center gap-1.5 text-xs font-medium text-slate-600">
              <CheckCircle2 className="h-3.5 w-3.5 text-slate-400" />
              <span>{statusLabel}</span>
              {hasStatusFilter && (
                <span className="px-1.5 py-0.2 rounded text-[10px] font-bold bg-blue-100 text-blue-700">
                  {selectedStatus}
                </span>
              )}
            </label>
            <div className="relative">
              <select
                id="status-filter-select"
                value={selectedStatus || 'All'}
                onChange={(e) => onStatusChange && onStatusChange(e.target.value)}
                className="w-full h-10 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold text-slate-800 shadow-2xs hover:border-slate-300 focus:border-blue-500 focus:ring-2 focus:ring-blue-100 transition outline-none cursor-pointer"
              >
                {statusOptions.map((opt) => (
                  <option key={opt} value={opt} className="text-slate-800">
                    {opt}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default CascadingFilterBar;
