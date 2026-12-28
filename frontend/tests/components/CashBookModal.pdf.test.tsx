import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CashBookModal } from '../../src/components/Reports/CashBookModal';
import api from '../../src/services/api';
import * as cashLedgerPdf from '../../src/utils/cashLedgerPdf';

function toLocalDateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

describe('CashBookModal Cash Inflow & Outflow PDF Export', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('exports Today or Yesterday cash inflow/outflow only (excluding order_details & insights)', async () => {
    const now = new Date();
    const todayKey = toLocalDateKey(now);
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const yesterdayKey = toLocalDateKey(yesterday);

    const mockEntries = [
      {
        id: 't-in',
        date: todayKey,
        created_at: `${todayKey}T10:00:00`,
        entry_type: 'POS SALE',
        source: 'POS',
        source_type: 'POS',
        transaction_type: 'DEPOSIT',
        description: 'Walk-in POS Sale: Walk-In Customer',
        amount: 750,
        cash_in: 750,
        cash_out: 0,
        order_details: [{ product_name: 'Secret Line Item', qty: 5, price: 150, total: 750 }],
      },
      {
        id: 't-out',
        date: todayKey,
        created_at: `${todayKey}T12:00:00`,
        entry_type: 'EXPENSE',
        source: 'OUTFLOW',
        source_type: 'OUTFLOW',
        transaction_type: 'WITHDRAWAL',
        description: 'Cash Expense: Tea',
        amount: 200,
        cash_in: 0,
        cash_out: 200,
        order_details: [],
      },
      {
        id: 'y-in',
        date: yesterdayKey,
        created_at: `${yesterdayKey}T14:00:00`,
        entry_type: 'CASH PAYMENT',
        source: 'CUSTOMER_PAYMENT',
        source_type: 'CUSTOMER_PAYMENT',
        transaction_type: 'DEPOSIT',
        description: 'Cash Payment from Ali Traders',
        amount: 5000,
        cash_in: 5000,
        cash_out: 0,
        order_details: [],
      },
    ];

    vi.spyOn(api, 'get').mockResolvedValue({ data: { data: mockEntries } } as any);
    const downloadSpy = vi
      .spyOn(cashLedgerPdf, 'downloadCashInflowOutflowPdf')
      .mockImplementation(() => {});

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <CashBookModal isOpen={true} onClose={vi.fn()} />
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Walk-in POS Sale: Walk-In Customer')).toBeInTheDocument();
    });

    const pdfBtn = screen.getByRole('button', { name: /Download Cash Inflow & Outflow PDF/i });
    fireEvent.click(pdfBtn);

    expect(downloadSpy).toHaveBeenCalledTimes(1);
    const todayCall = downloadSpy.mock.calls[0][0];
    expect(todayCall.periodTitle).toBe('Today');
    expect(todayCall.dateRangeLabel).toBe(todayKey);
    expect(todayCall.fileName).toBe(`cash-inflow-outflow-${todayKey}.pdf`);
    expect(todayCall.totalInflow).toBe(750);
    expect(todayCall.totalOutflow).toBe(200);
    expect(todayCall.netCashFlow).toBe(550);
    expect(todayCall.entries).toEqual([
      { date: todayKey, direction: 'INFLOW', description: 'Walk-in POS Sale: Walk-In Customer', amount: 750 },
      { date: todayKey, direction: 'OUTFLOW', description: 'Cash Expense: Tea', amount: 200 },
    ]);

    // Switch Period filter to Yesterday
    const select = screen.getByRole('combobox');
    fireEvent.change(select, { target: { value: 'yesterday' } });

    await waitFor(() => {
      expect(screen.getByText('Cash Payment from Ali Traders')).toBeInTheDocument();
    });

    fireEvent.click(pdfBtn);
    expect(downloadSpy).toHaveBeenCalledTimes(2);
    const yesterdayCall = downloadSpy.mock.calls[1][0];
    expect(yesterdayCall.periodTitle).toBe('Yesterday');
    expect(yesterdayCall.dateRangeLabel).toBe(yesterdayKey);
    expect(yesterdayCall.fileName).toBe(`cash-inflow-outflow-${yesterdayKey}.pdf`);
    expect(yesterdayCall.totalInflow).toBe(5000);
    expect(yesterdayCall.totalOutflow).toBe(0);
    expect(yesterdayCall.netCashFlow).toBe(5000);
    expect(yesterdayCall.entries).toEqual([
      { date: yesterdayKey, direction: 'INFLOW', description: 'Cash Payment from Ali Traders', amount: 5000 },
    ]);
  });

  it('builds valid multi-page PDF 1.4 bytes containing only cash inflow & outflow content', () => {
    const entries = Array.from({ length: 45 }, (_, idx) => ({
      date: '2026-12-28',
      direction: (idx % 2 === 0 ? 'INFLOW' : 'OUTFLOW') as 'INFLOW' | 'OUTFLOW',
      description: `Cash Entry #${idx + 1}`,
      amount: 100 + idx,
    }));

    const bytes = cashLedgerPdf.buildCashInflowOutflowPdfBytes({
      periodTitle: 'Today',
      dateRangeLabel: '2026-12-28',
      totalInflow: 2800,
      totalOutflow: 2600,
      netCashFlow: 200,
      entries,
    });

    const pdfText = new TextDecoder('latin1').decode(bytes);
    expect(pdfText.startsWith('%PDF-1.4')).toBe(true);
    expect(pdfText).toContain('Cash Inflow & Outflow Report');
    expect(pdfText).toContain('Today \\(2026-12-28\\)');
    expect(pdfText).toContain('TOTAL CASH INFLOW');
    expect(pdfText).toContain('TOTAL CASH OUTFLOW');
    expect(pdfText).toContain('Page 1 of 2');
    expect(pdfText).toContain('Page 2 of 2');
    expect(pdfText).toContain('xref');
    expect(pdfText.trim().endsWith('%%EOF')).toBe(true);
    expect(pdfText).not.toContain('Owner Cash Insights');
    expect(pdfText).not.toContain('Secret Line Item');
  });
});
