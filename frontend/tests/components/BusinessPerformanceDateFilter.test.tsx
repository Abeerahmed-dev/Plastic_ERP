import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BusinessPerformanceRow } from '../../src/components/Reports/BusinessPerformanceRow';
import { getLocalDateRange, toLocalDateString } from '../../src/utils/dateRange';
import api from '../../src/services/api';
import { expensesService } from '../../src/services/expenses.service';

describe('Financial Reports Time-Bound Date Filtering (PKT / Local Calendar)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Simulate 2026-12-29 00:22:18 local time (which in UTC+5 is 2026-12-28T19:22:18Z)
    vi.setSystemTime(new Date(2026, 11, 29, 0, 22, 18));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('computes exact local YYYY-MM-DD dates for yesterday, today, last_7_days, and this_month without UTC day-shift', () => {
    const now = new Date(2026, 11, 29, 0, 22, 18);

    expect(toLocalDateString(now)).toBe('2026-12-29');
    expect(getLocalDateRange('yesterday', undefined, undefined, now)).toEqual({
      startDate: '2026-12-28',
      endDate: '2026-12-28',
    });
    expect(getLocalDateRange('today', undefined, undefined, now)).toEqual({
      startDate: '2026-12-29',
      endDate: '2026-12-29',
    });
    expect(getLocalDateRange('last_7_days', undefined, undefined, now)).toEqual({
      startDate: '2026-12-23',
      endDate: '2026-12-29',
    });
    expect(getLocalDateRange('this_month', undefined, undefined, now)).toEqual({
      startDate: '2026-12-01',
      endDate: '2026-12-29',
    });
  });

  it('queries P&L and Operational Expenses Ledger with exact 2026-12-28 when Yesterday is selected on Dec 29', async () => {
    const apiGetSpy = vi.spyOn(api, 'get').mockResolvedValue({
      data: {
        data: {
          total_sales: 100000,
          total_cogs: 70000,
          gross_profit: 30000,
          total_expenses: 5000,
          net_profit: 25000,
          net_profit_margin_percent: 0.25,
        },
      },
    } as any);

    const getExpensesSpy = vi.spyOn(expensesService, 'getExpenses').mockResolvedValue([
      {
        id: 'exp-28',
        amount: 5000,
        category: 'Logistics',
        description: 'CHILLI LOGISTICS',
        expense_date: '2026-12-28T00:00:00.000Z',
        payment_method: 'CASH',
        created_at: '2026-12-28T10:00:00.000Z',
      },
    ]);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <BusinessPerformanceRow />
        </QueryClientProvider>
      </MemoryRouter>
    );

    const select = screen.getByRole('combobox');
    fireEvent.change(select, { target: { value: 'yesterday' } });

    await waitFor(() => {
      expect(apiGetSpy).toHaveBeenCalledWith('/reports/pnl', {
        params: { startDate: '2026-12-28', endDate: '2026-12-28' },
      });
    });

    fireEvent.click(screen.getByText('Total Expenses'));

    await waitFor(() => {
      expect(getExpensesSpy).toHaveBeenCalledWith({
        startDate: '2026-12-28',
        endDate: '2026-12-28',
      });
    });

    await waitFor(() => {
      expect(screen.getByText('2026-12-28')).toBeInTheDocument();
      expect(screen.queryByText(/2026-12-28T00:00:00\.000Z/)).not.toBeInTheDocument();
    });
  });
});
