import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { A4SalesInvoice } from '../../src/components/print/A4SalesInvoice';

const baseInvoice = {
  invoice_number: 'INV-00010',
  date: '2026-11-28T10:00:00.000Z',
  customer_name: 'Ali Traders',
  customer_phone: '0300-1234567',
  supplier_name: 'Sabir Supplier',
  supplier_phone: '0321-7654321',
  transport: 'Bilal Goods',
  status: 'UNPAID',
  subtotal: 5000,
  total_amount: 5000,
  amount_paid: 0,
  balance_due: 5000,
  items: [
    {
      product_name: 'Shopping Bag',
      size_label: '4x18',
      qty_kg: 10,
      price_per_kg: 500,
      line_total: 5000,
    },
  ],
};

describe('A4SalesInvoice phone visibility', () => {
  it('hides customer phone on sales invoices while keeping customer name and transport', () => {
    render(<A4SalesInvoice data={{ ...baseInvoice, type: 'sales' }} />);

    expect(screen.getByText('Ali Traders')).toBeInTheDocument();
    expect(screen.getByText('Bilal Goods')).toBeInTheDocument();
    expect(screen.queryByText('0300-1234567')).toBeNull();
  });

  it('still shows supplier phone on purchase invoices when provided', () => {
    render(<A4SalesInvoice data={{ ...baseInvoice, type: 'purchase', invoice_type: 'PURCHASE' }} />);

    expect(screen.getByText('Sabir Supplier')).toBeInTheDocument();
    expect(screen.getByText('0321-7654321')).toBeInTheDocument();
    expect(screen.queryByTestId('a4-returned-items-section')).toBeNull();
  });

  it('reconciles INV-00020 totals without Rs. 4 drift and renders Returned Items without return ref', () => {
    render(
      <A4SalesInvoice
        data={{
          invoice_number: 'INV-00020',
          date: '2026-12-15',
          customer_name: 'LAKHAN (RAWALPINDI)',
          items: [
            { product_name: 'ABID GOLD', size: '8X11', quantity: 25, selected_unit: 'KG', unit_price: 380, total_price: 9500 },
            { product_name: 'BARA TAPE', size: 'STANDARD', quantity: 9, selected_unit: 'PCS', unit_price: 500, total_price: 4500 },
            { product_name: '24 PURE', size: '10X14', quantity: 30, selected_unit: 'KG', unit_price: 410, total_price: 12300 },
          ],
          subtotal: 26300,
          total_amount: 26304,
          net_final_total: 17804,
          linked_returns_total: 8500,
          paid_amount: 0,
          credit_notes: [
            {
              id: 'cn-1',
              invoice_number: 'CN-00099',
              total_amount: -8500,
              items: [
                { product_name: 'ABID GOLD', size: '8X11', quantity: 5, selected_unit: 'KG', unit_price: 380, total_price: 1900 },
                { product_name: 'BARA TAPE', size: 'STANDARD', quantity: 5, selected_unit: 'PCS', unit_price: 500, total_price: 2500 },
                { product_name: '24 PURE', size: '10X14', quantity: 10, selected_unit: 'KG', unit_price: 410, total_price: 4100 },
              ],
            },
          ],
        }}
      />,
    );

    expect(screen.queryByTestId('a4-returned-items-section')).toBeNull();
    expect(screen.queryByText('CN-00099')).toBeNull();
    expect(screen.getByText('Previous Balance:')).toBeInTheDocument();
    expect(screen.getByText('Rs. 26,300.00')).toBeInTheDocument();
    expect(screen.getByText('Returned: 5 KG — - Rs. 1,900.00')).toBeInTheDocument();
    expect(screen.getByText('Returned: 5 PCS — - Rs. 2,500.00')).toBeInTheDocument();
    expect(screen.getByText('Returned: 10 KG — - Rs. 4,100.00')).toBeInTheDocument();
    expect(screen.getAllByText('Rs. 17,800.00').length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText('Rs. 17,804.00')).toBeNull();
  });
});
