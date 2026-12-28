export type DateRangeFilterOption = 'this_month' | 'today' | 'yesterday' | 'last_7_days' | 'custom';

/**
 * Formats a Date into local YYYY-MM-DD without UTC conversion,
 * preventing timezone offsets (e.g. UTC+5) from shifting calendar dates backward.
 */
export function toLocalDateString(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Computes local YYYY-MM-DD start/end bounds for time-bound reporting filters.
 */
export function getLocalDateRange(
  filterOption: DateRangeFilterOption,
  customStartDate?: string,
  customEndDate?: string,
  now: Date = new Date()
): { startDate?: string; endDate?: string } {
  if (filterOption === 'today') {
    const todayStr = toLocalDateString(now);
    return { startDate: todayStr, endDate: todayStr };
  }

  if (filterOption === 'yesterday') {
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const yesterdayStr = toLocalDateString(yesterday);
    return { startDate: yesterdayStr, endDate: yesterdayStr };
  }

  if (filterOption === 'last_7_days') {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
    return {
      startDate: toLocalDateString(start),
      endDate: toLocalDateString(now),
    };
  }

  if (filterOption === 'this_month') {
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    return {
      startDate: toLocalDateString(start),
      endDate: toLocalDateString(now),
    };
  }

  if (filterOption === 'custom') {
    return {
      startDate: customStartDate || undefined,
      endDate: customEndDate || undefined,
    };
  }

  return {};
}
