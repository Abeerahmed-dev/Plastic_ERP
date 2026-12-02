import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { InvoicePOSModal } from '../../src/pages/Invoices/InvoicePOSModal';
import * as customersService from '../../src/services/customers.service';
import * as suppliersService from '../../src/services/suppliers.service';
import { invoicesService } from '../../src/services/invoices.service';
import { productsService } from '../../src/services/products.service';
import { bankAccountsService } from '../../src/services/bank-accounts.service';
import { posService } from '../../src/services/pos.service';

describe('InvoicePOSModal (POS-style Wholesale & Cash Sales Invoice)', () => {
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
          phone: '03001234567',
        } as any,
        {
          id: 'cust-cash-1',
          code: 'CUST-002',
          name: 'Saved Cash Buyer',
          customer_type: 'CASH',
          phone: '03009998887',
        } as any,
      ],
      meta: { total: 2, page: 1, limit: 5000, totalPages: 1 },
    });
    vi.spyOn(suppliersService, 'getSuppliers').mockResolvedValue({
      data: [
        {
          id: 'sup-1',
          code: 'SUP-0001',
          name: 'Al-Rehman Polymers',
          city: 'Lahore',
          outstanding_payable: 75000,
          is_active: true,
        } as any,
      ],
      meta: { total: 1, page: 1, limit: 5000, totalPages: 1 },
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
      {
        id: 'prod-12x14',
        name: 'abid gold',
        size: '12x14',
        bag_weight_kg: 25,
        sale_price: 220,
        total_stock_kg: 300,
      } as any,
    ]);
    vi.spyOn(bankAccountsService, 'getBankAccounts').mockResolvedValue([]);
    vi.spyOn(posService, 'getHeldOrders').mockResolvedValue([]);
  });

  it('creates a Credit Invoice from POS-style product card grid with transport and wholesale cart item', async () => {
    const createInvoiceSpy = vi.spyOn(invoicesService, 'createInvoice').mockResolvedValue({
      id: 'inv-credit-1',
      invoice_number: 'INV-00100',
    } as any);

    render(
      <QueryClientProvider client={queryClient}>
        <InvoicePOSModal isOpen={true} onClose={vi.fn()} onSuccess={vi.fn()} />
      </QueryClientProvider>
    );

    const custInput = screen.getByPlaceholderText('Type to search credit customer...');
    fireEvent.focus(custInput);
    fireEvent.click(await screen.findByText('Lahore Plastics Credit'));

    const transportInput = screen.getByPlaceholderText(/Carrier, Truck No/i);
    fireEvent.change(transportInput, { target: { value: 'Bilal Goods' } });

    const prodCard = await screen.findByText(/abid gold \(4x18\)/i);
    fireEvent.click(prodCard);

    fireEvent.click(screen.getByRole('button', { name: /Save and Print Invoice/i }));

    await waitFor(() => {
      expect(createInvoiceSpy).toHaveBeenCalledTimes(1);
    });

    expect(createInvoiceSpy.mock.calls[0][0]).toMatchObject({
      customer_id: 'cust-credit-1',
      transport: 'Bilal Goods',
      slip_charges: 0,
      items: [
        expect.objectContaining({
          product_id: 'prod-4x18',
          quantity: 1,
          unit_price: 200,
          total_price: 200,
        }),
      ],
    });
  });

  it('creates a Cash Invoice settled via Direct to Supplier using SupplierPickerModal', async () => {
    const createInvoiceSpy = vi.spyOn(invoicesService, 'createInvoice').mockResolvedValue({
      id: 'inv-cash-dts-1',
      invoice_number: 'INV-00101',
      payment_method: 'DIRECT_TO_SUPPLIER',
    } as any);

    render(
      <QueryClientProvider client={queryClient}>
        <InvoicePOSModal isOpen={true} onClose={vi.fn()} onSuccess={vi.fn()} />
      </QueryClientProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: /Cash Invoice/i }));

    const cashInput = screen.getByPlaceholderText('Search cash customer or type walk-in name...');
    fireEvent.focus(cashInput);
    fireEvent.change(cashInput, { target: { value: 'Walk-in Wholesale Buyer' } });

    const prodCard = await screen.findByText(/abid gold \(4x18\)/i);
    fireEvent.click(prodCard);

    const paymentSelect = document.getElementById('invoice-payment-account') as HTMLSelectElement;
    fireEvent.change(paymentSelect, { target: { value: 'DIRECT_TO_SUPPLIER' } });

    const searchInput = await screen.findByPlaceholderText(/Search supplier by name/i);
    fireEvent.change(searchInput, { target: { value: 'Al-Rehman' } });
    fireEvent.click(await screen.findByRole('button', { name: /Al-Rehman Polymers/i }));

    fireEvent.click(screen.getByRole('button', { name: /Save and Print Invoice/i }));

    await waitFor(() => {
      expect(createInvoiceSpy).toHaveBeenCalledTimes(1);
    });

    expect(createInvoiceSpy.mock.calls[0][0]).toMatchObject({
      walk_in_customer_name: 'Walk-in Wholesale Buyer',
      payment_method: 'DIRECT_TO_SUPPLIER',
      supplier_id: 'sup-1',
    });
  });

  it('supports keyboard product + size selection via ProductSizeFilter and switches cart size variant', async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <InvoicePOSModal isOpen={true} onClose={vi.fn()} onSuccess={vi.fn()} />
      </QueryClientProvider>
    );

    const productInput = await screen.findByPlaceholderText('Search or select product...');
    fireEvent.focus(productInput);
    fireEvent.change(productInput, { target: { value: 'abid gold' } });
    fireEvent.keyDown(productInput, { key: 'Enter' });

    const sizeInput = document.getElementById('pos-invoice-size-search') as HTMLInputElement;
    fireEvent.focus(sizeInput);
    fireEvent.change(sizeInput, { target: { value: '12x14' } });
    fireEvent.keyDown(sizeInput, { key: 'Enter' });

    const sizeSelect = await screen.findByLabelText('Size for abid gold') as HTMLSelectElement;
    expect(sizeSelect.value).toBe('prod-12x14');

    fireEvent.change(sizeSelect, { target: { value: 'prod-4x18' } });
    expect((await screen.findByLabelText('Size for abid gold') as HTMLSelectElement).value).toBe('prod-4x18');
  });

  it('auto-focuses customer combobox for immediate keyboard selection in both Credit and Cash modes', async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <InvoicePOSModal isOpen={true} onClose={vi.fn()} onSuccess={vi.fn()} />
      </QueryClientProvider>
    );

    const creditCustomerInput = screen.getByPlaceholderText('Type to search credit customer...');
    expect(creditCustomerInput).toHaveFocus();
    await screen.findByText('Lahore Plastics Credit');
    fireEvent.keyDown(creditCustomerInput, { key: 'Enter' });
    await waitFor(() => {
      expect(creditCustomerInput).toHaveValue('Lahore Plastics Credit');
    });

    fireEvent.click(screen.getByRole('button', { name: /Cash Invoice/i }));

    const cashCustomerInput = screen.getByPlaceholderText('Search cash customer or type walk-in name...');
    expect(cashCustomerInput).toHaveFocus();
    await screen.findByText('Saved Cash Buyer');
    fireEvent.keyDown(cashCustomerInput, { key: 'Enter' });
    await waitFor(() => {
      expect(cashCustomerInput).toHaveValue('Saved Cash Buyer');
    });
  });
});
