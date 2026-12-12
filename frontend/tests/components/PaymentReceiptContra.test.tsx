import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { PaymentReceiptModal } from '../../src/components/Modals/PaymentReceiptModal';
import { A4SalesInvoice } from '../../src/components/print/A4SalesInvoice';
import { ThermalReceipt80mm } from '../../src/components/print/ThermalReceipt80mm';

describe('Contra payment receipt & print counterparty formatting', () => {
  it('renders Supplier Name (City) directly below DIRECT TO SUPPLIER badge on customer receipt (Case A)', () => {
    render(
      <PaymentReceiptModal
        isOpen={true}
        onClose={vi.fn()}
        entityType="customer"
        entityName="JHANGIR"
        entityCode="CUST-0003"
        payment={{
          id: 'pay-1',
          reference: 'RCV-00002',
          reference_no: 'RCV-00002',
          date: '2026-12-10T00:00:00.000Z',
          type: 'ADVANCE_DEPOSIT',
          credit: 200000,
          payment_method: 'DIRECT_TO_SUPPLIER',
          counterparty_name: 'JHANGIR AUTOS',
          counterparty_city: 'Hyderabad',
          notes: 'Direct payment sent to JHANGIR AUTOS (Hyderabad)',
        }}
      />
    );

    expect(screen.getByText('DIRECT TO SUPPLIER')).toBeInTheDocument();
    expect(screen.getByTestId('contra-counterparty-label')).toHaveTextContent('JHANGIR AUTOS (Hyderabad)');
  });

  it('renders Customer Name (City) directly below CONTRA CUSTOMER badge and cleans legacy UUID notes (Case B)', () => {
    render(
      <PaymentReceiptModal
        isOpen={true}
        onClose={vi.fn()}
        entityType="supplier"
        entityName="JHANGIR AUTOS"
        entityCode="SUPP-0004"
        payment={{
          id: 'pay-2',
          reference: 'PAY-OUT-00005',
          reference_no: 'PAY-OUT-00005',
          date: '2026-12-10T00:00:00.000Z',
          type: 'PAYMENT',
          debit: 200000,
          payment_method: 'CONTRA_CUSTOMER',
          counterparty_name: 'LAKHAN',
          counterparty_city: 'RAWALPINDI',
          notes: 'Direct settlement received from customer ID: 45aba16f-8f01-4656-803f-3d6c19edb23f',
        }}
      />
    );

    expect(screen.getByText('CONTRA CUSTOMER')).toBeInTheDocument();
    expect(screen.getByTestId('contra-counterparty-label')).toHaveTextContent('LAKHAN (RAWALPINDI)');
    expect(screen.getByTestId('receipt-notes')).toHaveTextContent(
      'Direct settlement received from LAKHAN (RAWALPINDI)'
    );
    expect(screen.getByTestId('receipt-notes')).not.toHaveTextContent('45aba16f');
  });

  it('renders counterparty name without empty parentheses when city is null or empty', () => {
    render(
      <PaymentReceiptModal
        isOpen={true}
        onClose={vi.fn()}
        entityType="customer"
        entityName="JHANGIR"
        payment={{
          id: 'pay-3',
          reference: 'RCV-00003',
          date: '2026-12-10T00:00:00.000Z',
          type: 'PAYMENT',
          credit: 50000,
          payment_method: 'DIRECT_TO_SUPPLIER',
          supplier_name: 'Ayaz',
          supplier_city: null,
          notes: null,
        }}
      />
    );

    const subLabel = screen.getByTestId('contra-counterparty-label');
    expect(subLabel.textContent).toBe('Ayaz');
    expect(subLabel.textContent).not.toContain('()');
  });

  it('handles legacy contra entries without linked counterparty data gracefully', () => {
    render(
      <PaymentReceiptModal
        isOpen={true}
        onClose={vi.fn()}
        entityType="customer"
        entityName="JHANGIR"
        payment={{
          id: 'pay-legacy',
          reference: 'RCV-00001',
          date: '2026-12-01T00:00:00.000Z',
          type: 'ADVANCE_DEPOSIT',
          credit: 10000,
          payment_method: 'DIRECT_TO_SUPPLIER',
          notes: 'Advance Deposit to Wallet',
        }}
      />
    );

    expect(screen.getByText('DIRECT TO SUPPLIER')).toBeInTheDocument();
    expect(screen.queryByTestId('contra-counterparty-label')).toBeNull();
  });

  it('renders DIRECT TO SUPPLIER and counterparty Name (City) on A4 and Thermal print templates', () => {
    const contraInvoice = {
      invoice_number: 'INV-00088',
      date: '2026-12-10T10:00:00.000Z',
      customer_name: 'Walk-in Cash Customer',
      payment_method: 'DIRECT_TO_SUPPLIER',
      supplier_name: 'JHANGIR AUTOS',
      supplier_city: 'Hyderabad',
      status: 'PAID',
      subtotal: 12000,
      total_amount: 12000,
      amount_paid: 12000,
      balance_due: 0,
      items: [
        {
          product_name: 'Shopping Bag',
          size: '4x18',
          quantity: 10,
          selected_unit: 'KG',
          unit_price: 1200,
          total_price: 12000,
        },
      ],
    };

    const { unmount } = render(<A4SalesInvoice data={{ ...contraInvoice, type: 'sales' }} />);
    expect(screen.getByText('DIRECT TO SUPPLIER')).toBeInTheDocument();
    expect(screen.getByText('JHANGIR AUTOS (Hyderabad)')).toBeInTheDocument();
    unmount();

    render(<ThermalReceipt80mm data={{ ...contraInvoice, type: 'sales' }} />);
    expect(screen.getByText('DIRECT TO SUPPLIER')).toBeInTheDocument();
    expect(screen.getByText('JHANGIR AUTOS (Hyderabad)')).toBeInTheDocument();
  });
});
