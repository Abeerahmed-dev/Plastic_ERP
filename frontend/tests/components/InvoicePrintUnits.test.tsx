import { render, screen, within } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { A4SalesInvoice } from '../../src/components/print/A4SalesInvoice';
import { ThermalReceipt80mm } from '../../src/components/print/ThermalReceipt80mm';
import { computeUnitTotals } from '../../src/utils/productUnit';

describe('KG & PCS Invoice Print Separation (A4 & Thermal)', () => {
  const baseInvoice = {
    invoice_number: 'INV-0101',
    date: '2026-12-10T10:00:00.000Z',
    customer_name: 'Bilal Traders',
    subtotal: 2500,
    total_amount: 2500,
    paid_amount: 2500,
    balance_due: 0,
  };

  it('shows only Total Weight for KG-only invoices in A4 and Thermal', () => {
    const kgData = {
      ...baseInvoice,
      items: [
        { product_name: 'HD Bag', size: '10x15', quantity: 25, selected_unit: 'KG', unit_price: 100, total_price: 2500 },
      ],
    };

    const { unmount } = render(<A4SalesInvoice data={kgData} />);
    const a4WeightRow = screen.getByText('Total Weight:').closest('tr')!;
    expect(within(a4WeightRow).getByText('25')).toBeInTheDocument();
    expect(within(a4WeightRow).getByText('KG')).toBeInTheDocument();
    expect(screen.queryByText('Total Pieces:')).not.toBeInTheDocument();
    expect(screen.queryByText('Total Bags:')).not.toBeInTheDocument();
    unmount();

    render(<ThermalReceipt80mm data={kgData} />);
    const thermalWeightRow = screen.getByText('Total Weight:').closest('tr')!;
    expect(within(thermalWeightRow).getByText('25 KG')).toBeInTheDocument();
    expect(screen.queryByText('Total Pieces:')).not.toBeInTheDocument();
  });

  it('shows only Total Pieces (hiding Total Weight and Total Bags) for PCS-only invoices', () => {
    const pcsData = {
      ...baseInvoice,
      items: [
        { product_name: 'Crate Lid', size: 'Large', quantity: 10, selected_unit: 'PCS', unit_price: 250, total_price: 2500 },
      ],
    };

    const { unmount } = render(<A4SalesInvoice data={pcsData} />);
    const a4PcsRow = screen.getByText('Total Pieces:').closest('tr')!;
    expect(within(a4PcsRow).getByText('10')).toBeInTheDocument();
    expect(within(a4PcsRow).getByText('PCS')).toBeInTheDocument();
    expect(screen.queryByText('Total Weight:')).not.toBeInTheDocument();
    expect(screen.queryByText('Total Bags:')).not.toBeInTheDocument();
    unmount();

    render(<ThermalReceipt80mm data={pcsData} />);
    const thermalPcsRow = screen.getByText('Total Pieces:').closest('tr')!;
    expect(within(thermalPcsRow).getByText('10 PCS')).toBeInTheDocument();
    expect(screen.queryByText('Total Weight:')).not.toBeInTheDocument();
  });

  it('shows separate Total Weight and Total Pieces rows for mixed KG + PCS invoices', () => {
    const mixedData = {
      ...baseInvoice,
      subtotal: 4000,
      total_amount: 4000,
      paid_amount: 4000,
      items: [
        { product_name: 'Poly Film', size: '12x18', quantity: 12.5, selected_unit: 'KG', unit_price: 200, total_price: 2500 },
        { product_name: 'Bucket Handle', size: 'Std', quantity: 6, selected_unit: 'PCS', unit_price: 250, total_price: 1500 },
      ],
    };

    const { unmount } = render(<A4SalesInvoice data={mixedData} />);
    const a4WeightRow = screen.getByText('Total Weight:').closest('tr')!;
    const a4PcsRow = screen.getByText('Total Pieces:').closest('tr')!;
    expect(within(a4WeightRow).getByText('12.5')).toBeInTheDocument();
    expect(within(a4WeightRow).getByText('KG')).toBeInTheDocument();
    expect(within(a4PcsRow).getByText('6')).toBeInTheDocument();
    expect(within(a4PcsRow).getByText('PCS')).toBeInTheDocument();
    unmount();

    render(<ThermalReceipt80mm data={mixedData} />);
    const thermalWeightRow = screen.getByText('Total Weight:').closest('tr')!;
    const thermalPcsRow = screen.getByText('Total Pieces:').closest('tr')!;
    expect(within(thermalWeightRow).getByText('12.5 KG')).toBeInTheDocument();
    expect(within(thermalPcsRow).getByText('6 PCS')).toBeInTheDocument();
  });

  it('separates KG and PCS cleanly in computeUnitTotals including Bag conversion for KG items', () => {
    const summary = computeUnitTotals([
      { quantity: 2, selected_unit: 'Bag', bag_weight_kg: 25 },
      { quantity: 3.5, selected_unit: 'KG' },
      { quantity: 8, selected_unit: 'PCS' },
    ]);

    expect(summary.hasKgItems).toBe(true);
    expect(summary.hasPcsItems).toBe(true);
    expect(summary.totalWeightKg).toBe(53.5);
    expect(summary.totalPieces).toBe(8);
  });
});
