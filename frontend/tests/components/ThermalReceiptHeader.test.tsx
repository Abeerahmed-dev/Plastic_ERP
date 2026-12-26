import { render, screen, within } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ReceiptPrinter } from '../../src/pages/POS/ReceiptPrinter';
import { ThermalReceipt80mm } from '../../src/components/print/ThermalReceipt80mm';
import { A4SalesInvoice } from '../../src/components/print/A4SalesInvoice';
import { printThermalReceipt } from '../../src/utils/printThermal';

describe('POS Thermal Slip Header (No SPS Logo + WhatsApp Icons)', () => {
  afterEach(() => {
    document.getElementById('thermal-print-frame')?.remove();
    vi.restoreAllMocks();
  });

  const sampleInvoice = {
    invoice_number: 'POS-101',
    date: '2026-12-25T10:00:00.000Z',
    customer_name: 'Walk-in Customer',
    subtotal: 500,
    total_amount: 500,
    paid_amount: 500,
    balance_due: 0,
    items: [
      { product_name: 'HD Bag', size: '10x15', quantity: 2, selected_unit: 'KG', unit_price: 250, total_price: 500 },
    ],
  };

  it('omits SPS logo and adds WhatsApp icons to last two numbers in ReceiptPrinter', () => {
    render(
      <ReceiptPrinter
        invoice={sampleInvoice}
        items={sampleInvoice.items}
        cashierName="Cashier"
      />
    );

    const receiptEl = document.getElementById('thermal-pos-receipt')!;
    expect(receiptEl).toBeTruthy();
    expect(receiptEl.querySelectorAll('img')).toHaveLength(0);
    expect(within(receiptEl).getByText('SABIR PLASTIC STORE')).toBeInTheDocument();

    const whatsappIcons = within(receiptEl).getAllByLabelText('WhatsApp');
    expect(whatsappIcons).toHaveLength(2);
    expect(whatsappIcons[0].closest('span')?.parentElement).toHaveTextContent('0333-0395916');
    expect(whatsappIcons[1].closest('span')?.parentElement).toHaveTextContent('0333-0696653');

    const landlineSpan = within(receiptEl).getByText('022-2612107');
    expect(landlineSpan.querySelector('[aria-label="WhatsApp"]')).toBeNull();
  });

  it('omits SPS logo in ThermalReceipt80mm', () => {
    const { container } = render(<ThermalReceipt80mm data={sampleInvoice} />);
    expect(container.querySelectorAll('img')).toHaveLength(0);
    expect(screen.getByText('SABIR PLASTIC')).toBeInTheDocument();
  });

  it('omits SPS logo and renders WhatsApp icons on last two numbers in printThermalReceipt iframe', async () => {
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tagName: string, options?: any) => {
      const el = origCreateElement(tagName, options);
      if (tagName.toLowerCase() === 'iframe') {
        Object.defineProperty(el, 'contentWindow', {
          configurable: true,
          get() {
            const doc = (this as HTMLIFrameElement).contentDocument;
            return doc ? { document: doc, focus: vi.fn(), print: vi.fn(), onafterprint: null } : null;
          },
        });
      }
      return el;
    });

    await printThermalReceipt({
      invoice: sampleInvoice,
      items: sampleInvoice.items,
      cashierName: 'Cashier',
    });

    const iframe = document.getElementById('thermal-print-frame') as HTMLIFrameElement;
    expect(iframe).toBeTruthy();
    const doc = iframe.contentDocument!;
    expect(doc.querySelectorAll('img')).toHaveLength(0);

    const whatsappIcons = doc.querySelectorAll('svg[aria-label="WhatsApp"]');
    expect(whatsappIcons).toHaveLength(2);
    expect(whatsappIcons[0].parentElement?.textContent?.trim()).toBe('0333-0395916');
    expect(whatsappIcons[1].parentElement?.textContent?.trim()).toBe('0333-0696653');

    const spans = Array.from(doc.querySelectorAll('span'));
    const landline = spans.find((s) => s.textContent?.trim() === '022-2612107');
    expect(landline).toBeTruthy();
    expect(landline!.querySelector('svg[aria-label="WhatsApp"]')).toBeNull();

    const styleTexts = Array.from(doc.head.querySelectorAll('style')).map((s) => s.textContent || '');
    const lastStyle = styleTexts[styleTexts.length - 1] || '';
    expect(lastStyle).toMatch(/@page\s*\{\s*size:\s*80mm\s+\d+mm;\s*margin:\s*0\s*!important;\s*\}/);
    expect(lastStyle).not.toContain('80mm auto');
    expect(doc.querySelector('tfoot')).toBeNull();
  });

  it('renders updated WhatsApp numbers with icons in A4SalesInvoice', () => {
    render(<A4SalesInvoice data={{ ...sampleInvoice, type: 'sales' }} />);
    const whatsappIcons = screen.getAllByLabelText('WhatsApp');
    expect(whatsappIcons).toHaveLength(2);
    expect(whatsappIcons[0].closest('span')).toHaveTextContent('0333-0395916');
    expect(whatsappIcons[1].closest('span')).toHaveTextContent('0333-0696653');
    expect(screen.getByText('022-2612107')).toBeInTheDocument();
  });
});
