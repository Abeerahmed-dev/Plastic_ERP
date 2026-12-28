import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { InvoicePOSModal } from '../../src/pages/Invoices/InvoicePOSModal';
import * as customersService from '../../src/services/customers.service';
import * as suppliersService from '../../src/services/suppliers.service';
import { productsService } from '../../src/services/products.service';
import { bankAccountsService } from '../../src/services/bank-accounts.service';
import { posService } from '../../src/services/pos.service';
import { settingsService } from '../../src/services/settings.service';

describe('InvoicePOSModal A4 Live Preview (replaces Classic Form)', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    vi.restoreAllMocks();
    vi.spyOn(customersService, 'getCustomers').mockResolvedValue({
      data: [
        {
          id: 'cust-credit-1',
          code: 'CUST-001',
          name: 'Lahore Plastics Credit',
          customer_type: 'CREDIT',
          city: 'Lahore',
          phone: '03001234567',
        } as any,
      ],
      meta: { total: 1, page: 1, limit: 5000, totalPages: 1 },
    });
    vi.spyOn(suppliersService, 'getSuppliers').mockResolvedValue({
      data: [],
      meta: { total: 0, page: 1, limit: 5000, totalPages: 1 },
    });
    vi.spyOn(productsService, 'getProducts').mockResolvedValue([
      {
        id: 'prod-4x18',
        name: 'abid gold',
        size: '4x18',
        bag_weight_kg: 25,
        sale_price: 200,
        total_stock_kg: 500,
      } as any,
    ]);
    vi.spyOn(bankAccountsService, 'getBankAccounts').mockResolvedValue([]);
    vi.spyOn(posService, 'getHeldOrders').mockResolvedValue([]);
    vi.spyOn(settingsService, 'getAdditionalCharges').mockResolvedValue({ slip_charges: 2 } as any);
  });

  it('replaces Classic Form with Preview button and renders exact A4SalesInvoice with page boundary without saving or closing cart', async () => {
    const onClose = vi.fn();
    const onSwitchToClassic = vi.fn();

    render(
      <QueryClientProvider client={queryClient}>
        <InvoicePOSModal
          isOpen={true}
          onClose={onClose}
          onSuccess={vi.fn()}
          onSwitchToClassic={onSwitchToClassic}
        />
      </QueryClientProvider>
    );

    expect(screen.queryByRole('button', { name: /Classic Form/i })).not.toBeInTheDocument();
    const previewBtn = screen.getByRole('button', { name: /^Preview$/i });
    expect(previewBtn).toBeInTheDocument();

    const custInput = screen.getByPlaceholderText('Type to search credit customer...');
    fireEvent.focus(custInput);
    fireEvent.click(await screen.findByText('Lahore Plastics Credit (Lahore)'));

    const transportInput = screen.getByPlaceholderText(/Carrier, Truck No/i);
    fireEvent.change(transportInput, { target: { value: 'Bilal Goods' } });

    const prodCard = await screen.findByText(/abid gold \(4x18\)/i);
    fireEvent.click(prodCard);

    fireEvent.click(previewBtn);

    const dialog = await screen.findByRole('dialog', { name: /A4 Invoice Preview/i });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText('SABIR PLASTIC STORE')).toBeInTheDocument();
    expect(screen.getByText('End of Page 1 (A4 Limit)')).toBeInTheDocument();
    expect(screen.getByText(/Lahore Plastics Credit \(Lahore\)/i)).toBeInTheDocument();
    expect(screen.getByText('Bilal Goods')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /A4 Invoice Preview/i })).not.toBeInTheDocument();
    });

    expect(onClose).not.toHaveBeenCalled();
    expect(onSwitchToClassic).not.toHaveBeenCalled();
    expect(screen.getByText(/Save and Print Invoice/i)).toBeInTheDocument();
  });
});
