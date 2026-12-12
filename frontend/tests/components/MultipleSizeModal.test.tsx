import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MultipleSizeModal } from '../../src/components/Modals/MultipleSizeModal';

describe('MultipleSizeModal', () => {
  const sampleProducts = [
    {
      id: 'p1',
      name: '24 PURE',
      size: '8X11',
      unit: 'KG',
      total_stock_kg: 100,
      sale_price: 350,
      fixed_retail_price_per_kg: 380,
    },
    {
      id: 'p2',
      name: '24 PURE',
      size: '10X14',
      unit: 'KG',
      total_stock_kg: 0,
      sale_price: 0,
      fixed_retail_price_per_kg: 0,
    },
    {
      id: 'p3',
      name: 'BARA TAPE',
      size: 'STANDARD',
      unit: 'PCS',
      total_stock_kg: 25,
      sale_price: 500,
      fixed_retail_price_per_kg: 520,
    },
  ];

  it('initializes all sizes with QTY=0 and unchecked, supports 0-stock & 0-rate, keyboard flow, uncheck reset, and Ctrl+Enter', async () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();

    render(
      <MultipleSizeModal
        isOpen={true}
        onClose={onClose}
        products={sampleProducts}
        mode="SALE"
        onConfirm={onConfirm}
      />,
    );

    const comboInput = document.getElementById('multi-size-product-select') as HTMLInputElement;
    fireEvent.focus(comboInput);
    fireEvent.change(comboInput, { target: { value: '24 PURE' } });
    fireEvent.keyDown(comboInput, { key: 'Enter' });

    const pick1 = document.getElementById('multi-size-pick-p1') as HTMLInputElement;
    const pick2 = document.getElementById('multi-size-pick-p2') as HTMLInputElement;
    const qty1 = document.getElementById('multi-size-qty-p1') as HTMLInputElement;
    const qty2 = document.getElementById('multi-size-qty-p2') as HTMLInputElement;
    const rate1 = document.getElementById('multi-size-rate-p1') as HTMLInputElement;
    const rate2 = document.getElementById('multi-size-rate-p2') as HTMLInputElement;

    // Default state: unchecked and QTY = '0'
    expect(pick1.checked).toBe(false);
    expect(pick2.checked).toBe(false);
    expect(qty1.value).toBe('0');
    expect(qty2.value).toBe('0');
    expect(pick2.disabled).toBe(false);

    // ArrowDown from pick1 -> pick2, ArrowUp -> pick1
    pick1.focus();
    fireEvent.keyDown(pick1, { key: 'ArrowDown' });
    await new Promise((r) => setTimeout(r, 40));
    expect(document.activeElement).toBe(pick2);

    fireEvent.keyDown(pick2, { key: 'ArrowUp' });
    await new Promise((r) => setTimeout(r, 40));
    expect(document.activeElement).toBe(pick1);

    // Enter on pick1 checks row and focuses qty1
    fireEvent.keyDown(pick1, { key: 'Enter' });
    await new Promise((r) => setTimeout(r, 40));
    expect(pick1.checked).toBe(true);
    expect(document.activeElement).toBe(qty1);

    // Enter qty1 -> Enter moves to rate1
    fireEvent.change(qty1, { target: { value: '5' } });
    fireEvent.keyDown(qty1, { key: 'Enter' });
    await new Promise((r) => setTimeout(r, 40));
    expect(document.activeElement).toBe(rate1);

    // Enter on rate1 moves to next unchecked checkbox (pick2, which has 0 stock & 0 rate)
    fireEvent.keyDown(rate1, { key: 'Enter' });
    await new Promise((r) => setTimeout(r, 40));
    expect(document.activeElement).toBe(pick2);

    // Unchecking pick1 resets qty1 back to '0'
    fireEvent.click(pick1);
    expect(pick1.checked).toBe(false);
    expect(qty1.value).toBe('0');

    // Re-check pick1 with qty=5, and also pick2 (0 stock, 0 rate) with qty=4
    fireEvent.change(qty1, { target: { value: '5' } });
    fireEvent.click(pick2);
    fireEvent.change(qty2, { target: { value: '4' } });
    expect(rate2.value).toBe('0');

    // Ctrl+Enter submits OK from anywhere inside modal
    fireEvent.keyDown(rate2, { key: 'Enter', ctrlKey: true });

    expect(onConfirm).toHaveBeenCalledTimes(1);
    const items = onConfirm.mock.calls[0][0];
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ quantity: 5, unit_price: 350 });
    expect(items[1]).toMatchObject({ quantity: 4, unit_price: 0 });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('uses retail rate in POS mode', () => {
    const onConfirm = vi.fn();
    render(
      <MultipleSizeModal
        isOpen={true}
        onClose={vi.fn()}
        products={sampleProducts}
        mode="POS"
        onConfirm={onConfirm}
      />,
    );

    const comboInput = document.getElementById('multi-size-product-select') as HTMLInputElement;
    fireEvent.focus(comboInput);
    fireEvent.change(comboInput, { target: { value: 'BARA TAPE' } });
    fireEvent.keyDown(comboInput, { key: 'Enter' });

    const qty3 = document.getElementById('multi-size-qty-p3') as HTMLInputElement;
    fireEvent.change(qty3, { target: { value: '3' } });

    fireEvent.click(screen.getByTestId('multiple-size-ok-btn'));
    expect(onConfirm).toHaveBeenCalledWith([
      expect.objectContaining({ quantity: 3, unit_price: 520 }),
    ]);
  });
});
