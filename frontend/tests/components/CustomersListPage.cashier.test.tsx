import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import CustomersListPage from '../../src/pages/Customers/CustomersListPage';
import * as customersService from '../../src/services/customers.service';
import { useAuthStore } from '../../src/store/auth.store';

describe('CustomersListPage Cashier Add-Only Credit Customer Access', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    vi.restoreAllMocks();
    useAuthStore.setState({
      user: {
        id: 'cashier-1',
        name: 'Yasir Lodhi',
        email: 'yasir@example.com',
        role: 'CASHIER',
        roleName: 'CASHIER',
        permissions: ['customers:read'],
      } as any,
    });
    vi.spyOn(customersService, 'getCustomers').mockResolvedValue({
      data: [
        {
          id: 'cust-1',
          code: 'CUST-0001',
          name: 'Abdul Ahad Daro',
          city: 'Daro',
          customer_type: 'CREDIT',
          is_active: true,
          outstanding_balance: 5000,
          advance_credit: 0,
        } as any,
      ],
      meta: { total: 1, page: 1, limit: 100, totalPages: 1 },
    });
  });

  it('shows Add Customer button for Cashier on Credit tab while keeping Edit, Deactivate, and balances hidden', async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <CustomersListPage />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await screen.findByText('Abdul Ahad Daro');

    expect(screen.getByRole('button', { name: /Add Customer/i })).toBeInTheDocument();
    expect(screen.queryByTitle('Edit')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Deactivate')).not.toBeInTheDocument();
    expect(screen.queryByText('Outstanding')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Cash Customers/i }));
    expect(screen.queryByRole('button', { name: /Add Customer/i })).not.toBeInTheDocument();
  });

  it('allows Cashier to create a Credit-only customer with Opening Balance', async () => {
    const createSpy = vi.spyOn(customersService, 'createCustomer').mockResolvedValue({
      id: 'cust-new-1',
      code: 'CUST-0099',
      name: 'Bilal Traders',
      city: 'Lahore',
      customer_type: 'CREDIT',
    } as any);

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <CustomersListPage />
        </MemoryRouter>
      </QueryClientProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: /Add Customer/i }));

    const typeSelect = (await screen.findByLabelText(/Customer Type/i)) as HTMLSelectElement;
    expect(typeSelect).toBeDisabled();
    expect(typeSelect.value).toBe('CREDIT');
    expect(screen.queryByRole('option', { name: /Walk-in Cash Entity/i })).not.toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('Ahmed Traders'), {
      target: { value: 'Bilal Traders' },
    });
    fireEvent.change(screen.getByPlaceholderText('Karachi'), {
      target: { value: 'Lahore' },
    });
    fireEvent.change(screen.getByLabelText(/Opening Balance/i), {
      target: { value: '12500' },
    });

    const modalButtons = screen.getAllByRole('button', { name: /Add Customer/i });
    fireEvent.click(modalButtons[modalButtons.length - 1]);

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledTimes(1);
    });

    expect(createSpy.mock.calls[0][0]).toMatchObject({
      name: 'Bilal Traders',
      city: 'Lahore',
      customer_type: 'CREDIT',
      opening_balance: 12500,
      opening_advance: 0,
    });
  });

  it('allows Cashier to create a Credit-only customer with Opening Advance', async () => {
    const createSpy = vi.spyOn(customersService, 'createCustomer').mockResolvedValue({
      id: 'cust-new-2',
      code: 'CUST-0100',
      name: 'Usman Enterprises',
      city: 'Multan',
      customer_type: 'CREDIT',
    } as any);

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <CustomersListPage />
        </MemoryRouter>
      </QueryClientProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: /Add Customer/i }));

    fireEvent.change(await screen.findByPlaceholderText('Ahmed Traders'), {
      target: { value: 'Usman Enterprises' },
    });
    fireEvent.change(screen.getByPlaceholderText('Karachi'), {
      target: { value: 'Multan' },
    });
    fireEvent.change(screen.getByLabelText(/Opening Advance/i), {
      target: { value: '8000' },
    });

    const modalButtons = screen.getAllByRole('button', { name: /Add Customer/i });
    fireEvent.click(modalButtons[modalButtons.length - 1]);

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledTimes(1);
    });

    expect(createSpy.mock.calls[0][0]).toMatchObject({
      name: 'Usman Enterprises',
      city: 'Multan',
      customer_type: 'CREDIT',
      opening_balance: 0,
      opening_advance: 8000,
    });
  });
});
