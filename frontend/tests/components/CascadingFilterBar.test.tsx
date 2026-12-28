import { useState } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CascadingFilterBar } from '../../src/components/CascadingFilterBar';
import { SearchableCombobox } from '../../src/components/SearchableCombobox';
import InvoicesListPage from '../../src/pages/Invoices/InvoicesListPage';
import { invoicesService } from '../../src/services/invoices.service';
import { posService } from '../../src/services/pos.service';
import * as customersService from '../../src/services/customers.service';
import { productsService } from '../../src/services/products.service';

describe('CascadingFilterBar & SearchableCombobox', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('retains selected Page 2 party name instead of wiping it to null and fires onNameInputChange', () => {
    const onNameInputChange = vi.fn();
    const onNameChangeSpy = vi.fn();

    function Wrapper() {
      const [selectedCity, setSelectedCity] = useState<string | null>(null);
      const [selectedName, setSelectedName] = useState<string | null>(null);

      return (
        <div>
          <CascadingFilterBar
            selectedCity={selectedCity}
            selectedName={selectedName}
            onCityChange={setSelectedCity}
            onNameChange={(val) => {
              onNameChangeSpy(val);
              setSelectedName(val);
            }}
            onNameInputChange={onNameInputChange}
            availableCities={['Karachi', 'Lahore']}
            availableNames={['Alpha Traders', 'Zebra Plastics (Page 2)']}
            namePlaceholder="Filter by party name…"
          />
          <div data-testid="selected-name">{selectedName ?? 'NONE'}</div>
        </div>
      );
    }

    render(<Wrapper />);

    const nameInput = screen.getByPlaceholderText('Filter by party name…');
    fireEvent.focus(nameInput);
    fireEvent.change(nameInput, { target: { value: 'Zebra' } });

    expect(onNameInputChange).toHaveBeenCalledWith('Zebra');

    const optionBtn = screen.getByRole('button', { name: /Zebra Plastics \(Page 2\)/i });
    fireEvent.click(optionBtn);

    expect(onNameChangeSpy).toHaveBeenLastCalledWith('Zebra Plastics (Page 2)');
    expect(screen.getByTestId('selected-name').textContent).toBe('Zebra Plastics (Page 2)');
    expect(screen.queryByText('Saved')).toBeNull();
    expect(screen.queryByText('Walk-In')).toBeNull();
  });

  it('preserves Walk-In onCustomSelect contract when used by InvoiceFormModal', () => {
    const onChange = vi.fn();
    const onCustomSelect = vi.fn();

    render(
      <SearchableCombobox
        value=""
        customValue=""
        onChange={onChange}
        onCustomSelect={onCustomSelect}
        allowCustom={true}
        options={[{ value: 'cust-1', label: 'Saved Customer' }]}
        placeholder="Select customer..."
      />
    );

    const input = screen.getByPlaceholderText('Select customer...');
    fireEvent.focus(input);
    fireEvent.click(screen.getByRole('button', { name: /Saved Customer/i }));

    expect(onChange).toHaveBeenCalledWith('cust-1');
    expect(onCustomSelect).toHaveBeenCalledWith('');

    onChange.mockClear();
    onCustomSelect.mockClear();

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'Walk In Ali' } });
    fireEvent.click(screen.getByRole('button', { name: /Walk In Ali/i }));

    expect(onChange).toHaveBeenCalledWith('');
    expect(onCustomSelect).toHaveBeenCalledWith('Walk In Ali');
  });

  it('does not reset filters or reset Page 2 when clicking outside a closed filter combobox', () => {
    const onNameChangeSpy = vi.fn();

    function PaginatedWrapper() {
      const [page, setPage] = useState(2);
      const [selectedCity, setSelectedCity] = useState<string | null>(null);
      const [selectedName, setSelectedName] = useState<string | null>(null);
      const [navigatedTo, setNavigatedTo] = useState<string | null>(null);

      return (
        <div>
          <CascadingFilterBar
            selectedCity={selectedCity}
            selectedName={selectedName}
            onCityChange={(city) => {
              setSelectedCity(city);
              setPage(1);
            }}
            onNameChange={(name) => {
              onNameChangeSpy(name);
              setSelectedName(name);
              setPage(1);
            }}
            availableCities={['Karachi', 'Lahore']}
            availableNames={['Alpha Traders', 'Zebra Plastics']}
            namePlaceholder="Filter by party name…"
          />
          <div data-testid="current-page">{page}</div>
          <button
            type="button"
            onClick={() => setNavigatedTo('/suppliers/party-101')}
          >
            Page 2 Party Row
          </button>
          <div data-testid="navigated-to">{navigatedTo ?? 'NONE'}</div>
        </div>
      );
    }

    render(<PaginatedWrapper />);

    const partyRowBtn = screen.getByRole('button', { name: 'Page 2 Party Row' });
    fireEvent.mouseDown(partyRowBtn);
    fireEvent.mouseUp(partyRowBtn);
    fireEvent.click(partyRowBtn);

    expect(onNameChangeSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('current-page').textContent).toBe('2');
    expect(screen.getByTestId('navigated-to').textContent).toBe('/suppliers/party-101');
  });

  it('filters Sales Invoices in real time when selecting a date in CascadingFilterBar', async () => {
    vi.spyOn(invoicesService, 'getInvoices').mockResolvedValue([
      {
        id: 'inv-28',
        invoice_number: 'INV-00678',
        customer_id: 'cust-1',
        customer_name: 'WAZER KHAN TATHA',
        customer_code: 'CUST-0211',
        customer_city: 'Thatta',
        date: '2026-12-28T10:00:00.000Z',
        created_at: '2026-12-28T10:00:00.000Z',
        total_amount: 48552,
        paid_amount: 0,
        status: 'UNPAID',
        items: [],
      },
      {
        id: 'inv-09',
        invoice_number: 'INV-00501',
        customer_id: 'cust-2',
        customer_name: 'NADEEM TRADERS',
        customer_code: 'CUST-0102',
        customer_city: 'Hyderabad',
        date: '2026-12-09T10:00:00.000Z',
        created_at: '2026-12-09T10:00:00.000Z',
        total_amount: 12000,
        paid_amount: 12000,
        status: 'PAID',
        items: [],
      },
    ] as any);
    vi.spyOn(posService, 'getHeldOrders').mockResolvedValue([]);
    vi.spyOn(customersService, 'getCustomers').mockResolvedValue({ data: [], pagination: { total: 0, page: 1, limit: 5000, totalPages: 1 } } as any);
    vi.spyOn(productsService, 'getProducts').mockResolvedValue([]);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <InvoicesListPage />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('INV-00678')).toBeInTheDocument();
      expect(screen.getByText('INV-00501')).toBeInTheDocument();
    });

    const dateInput = container.querySelector('input[type="date"]') as HTMLInputElement;
    expect(dateInput).toBeTruthy();

    fireEvent.change(dateInput, { target: { value: '2026-12-09' } });

    await waitFor(() => {
      expect(screen.getByText('INV-00501')).toBeInTheDocument();
      expect(screen.queryByText('INV-00678')).toBeNull();
    });
    expect(screen.getByText('1 active')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Reset Filters/i }));
    await waitFor(() => {
      expect(screen.getByText('INV-00678')).toBeInTheDocument();
      expect(screen.getByText('INV-00501')).toBeInTheDocument();
    });
  });

  it('supports filtering Sales Invoices by a specific From-To date range in real time', async () => {
    vi.spyOn(invoicesService, 'getInvoices').mockResolvedValue([
      {
        id: 'inv-05',
        invoice_number: 'INV-00490',
        customer_id: 'cust-1',
        customer_name: 'EARLY PARTY',
        customer_code: 'CUST-001',
        customer_city: 'Karachi',
        date: '2026-12-05T10:00:00.000Z',
        created_at: '2026-12-05T10:00:00.000Z',
        total_amount: 1000,
        paid_amount: 1000,
        status: 'PAID',
        items: [],
      },
      {
        id: 'inv-09',
        invoice_number: 'INV-00501',
        customer_id: 'cust-2',
        customer_name: 'MID PARTY',
        customer_code: 'CUST-002',
        customer_city: 'Hyderabad',
        date: '2026-12-09T10:00:00.000Z',
        created_at: '2026-12-09T10:00:00.000Z',
        total_amount: 12000,
        paid_amount: 12000,
        status: 'PAID',
        items: [],
      },
      {
        id: 'inv-15',
        invoice_number: 'INV-00550',
        customer_id: 'cust-3',
        customer_name: 'RANGE END PARTY',
        customer_code: 'CUST-003',
        customer_city: 'Lahore',
        date: '2026-12-15T10:00:00.000Z',
        created_at: '2026-12-15T10:00:00.000Z',
        total_amount: 8000,
        paid_amount: 0,
        status: 'UNPAID',
        items: [],
      },
      {
        id: 'inv-28',
        invoice_number: 'INV-00678',
        customer_id: 'cust-4',
        customer_name: 'LATE PARTY',
        customer_code: 'CUST-004',
        customer_city: 'Thatta',
        date: '2026-12-28T10:00:00.000Z',
        created_at: '2026-12-28T10:00:00.000Z',
        total_amount: 48552,
        paid_amount: 0,
        status: 'UNPAID',
        items: [],
      },
    ] as any);
    vi.spyOn(posService, 'getHeldOrders').mockResolvedValue([]);
    vi.spyOn(customersService, 'getCustomers').mockResolvedValue({ data: [], pagination: { total: 0, page: 1, limit: 5000, totalPages: 1 } } as any);
    vi.spyOn(productsService, 'getProducts').mockResolvedValue([]);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <InvoicesListPage />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('INV-00490')).toBeInTheDocument();
      expect(screen.getByText('INV-00678')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Range' }));

    const fromInput = screen.getByLabelText('From date') as HTMLInputElement;
    const toInput = screen.getByLabelText('To date') as HTMLInputElement;

    fireEvent.change(fromInput, { target: { value: '2026-12-09' } });
    fireEvent.change(toInput, { target: { value: '2026-12-15' } });

    await waitFor(() => {
      expect(screen.getByText('INV-00501')).toBeInTheDocument();
      expect(screen.getByText('INV-00550')).toBeInTheDocument();
      expect(screen.queryByText('INV-00490')).toBeNull();
      expect(screen.queryByText('INV-00678')).toBeNull();
    });
    expect(screen.getByText('1 active')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Reset Filters/i }));
    await waitFor(() => {
      expect(screen.getByText('INV-00490')).toBeInTheDocument();
      expect(screen.getByText('INV-00678')).toBeInTheDocument();
    });
  });
});
