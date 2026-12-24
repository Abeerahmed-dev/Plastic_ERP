import { getUrduProductName, getUrduText } from './bilingual';
import { computeUnitTotals, getLineItemUnitLabel } from './productUnit';

const WHATSAPP_ICON_SVG = `<svg viewBox="0 0 24 24" width="10" height="10" style="display: inline-block; vertical-align: middle; flex-shrink: 0;" fill="#000000" aria-label="WhatsApp"><path d="M12.031 2c-5.516 0-9.969 4.453-9.969 9.969 0 1.766.469 3.484 1.344 5l-1.406 5.156 5.281-1.375c1.469.797 3.109 1.219 4.75 1.219 5.516 0 9.969-4.453 9.969-9.969S17.547 2 12.031 2zm5.813 14.125c-.25.703-1.438 1.344-2 1.422-.531.078-1.203.109-1.938-.125-.453-.141-1.031-.328-1.766-.641-3.094-1.344-5.109-4.469-5.266-4.672-.156-.203-1.266-1.688-1.266-3.219s.797-2.281 1.078-2.594c.281-.313.609-.391.813-.391.203 0 .406 0 .594.016.188.016.438-.078.688.516.25.609.859 2.094.938 2.25.078.156.125.344.031.547-.094.203-.156.328-.313.5-.156.172-.328.391-.469.531-.156.156-.328.328-.141.641.188.313.844 1.391 1.813 2.25 1.25 1.109 2.297 1.453 2.609 1.609.313.156.5.125.688-.078.188-.203.797-.922 1.016-1.234.219-.313.422-.266.719-.156.297.109 1.875.891 2.188 1.047.313.156.516.234.594.359.078.125.078.734-.172 1.438z" /></svg>`;

export interface ThermalReceiptData {
  invoice: any;
  items: any[];
  cashierName: string;
  customerName?: string;
  isDuplicate?: boolean;
  printBoth?: boolean;
}

export function getNextSequentialBillNumber(invoice?: any): string | number {
  if (invoice?.bill_number !== undefined && invoice?.bill_number !== null) {
    return invoice.bill_number;
  }
  if (invoice?.bill_no !== undefined && invoice?.bill_no !== null) {
    return invoice.bill_no;
  }

  const raw = String(invoice?.invoice_number || invoice?.code || '');
  const match = raw.match(/^POS-(\d+)$/i) || raw.match(/^(\d+)$/);
  if (match) {
    const n = parseInt(match[1], 10);
    if (!isNaN(n) && n < 1000000000) {
      if (invoice) invoice.bill_number = n;
      return n;
    }
  }

  // Persistent sequence in localStorage for thermal prints
  try {
    const key = 'pos_bill_print_seq';
    const cur = parseInt(localStorage.getItem(key) || '0', 10);
    const next = (isNaN(cur) ? 0 : cur) + 1;
    localStorage.setItem(key, String(next));
    if (invoice) invoice.bill_number = next;
    return next;
  } catch {
    return 1;
  }
}

export interface ReceiptReturnedItem {
  product_id: string;
  product_name: string;
  name_urdu?: string | null;
  category?: string | null;
  size_variant: string;
  base_unit?: string;
  selected_unit?: string;
  returned_qty: number;
  unit_price: number;
  return_amount: number;
}

export interface ResolvedReceiptReturnsSummary {
  hasReturns: boolean;
  returnedItems: ReceiptReturnedItem[];
  totalReturnedAmount: number;
  grossTotal: number;
  netTotalAfterReturn: number;
}

export function formatReceiptItemDisplay(item: any): { baseName: string; sizePart: string; englishName: string } {
  const rawEnglishName = String(item.productName || item.product_name || item.product?.name || 'Item').trim();
  const explicitSize = String(
    item.size_variant || item.product_size || item.size || item.variant_size || ''
  ).trim();

  let baseName = rawEnglishName;
  let sizePart = explicitSize;

  const parenMatch = rawEnglishName.match(/^(.*?)\s*\(([^)]+)\)$/);
  if (parenMatch) {
    baseName = parenMatch[1].trim();
    if (!sizePart) {
      sizePart = parenMatch[2].trim();
    }
  } else if (!sizePart && rawEnglishName.includes(' - ')) {
    const idx = rawEnglishName.lastIndexOf(' - ');
    baseName = rawEnglishName.substring(0, idx).trim();
    sizePart = rawEnglishName.substring(idx + 3).trim();
  } else if (sizePart && rawEnglishName.endsWith(` - ${sizePart}`)) {
    baseName = rawEnglishName.slice(0, -(` - ${sizePart}`.length)).trim();
  }

  baseName = baseName.replace(/\s*\([^)]*\)$/, '').trim() || rawEnglishName;

  const englishName = sizePart ? `${baseName} (${sizePart})` : rawEnglishName.replace(/([^\s])\(([^)]+)\)$/, '$1 ($2)');

  return { baseName, sizePart, englishName };
}

export function formatReceiptAmount2(val: number): string {
  const n = Number(val || 0);
  if (isNaN(n)) return '0.00';
  return n.toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function formatReceiptReturnedQty(qty: number, unitLabel: string): string {
  const absQty = Math.abs(Number(qty || 0));
  if (unitLabel.toUpperCase() === 'PCS') {
    return `${Math.round(absQty)} PCS`;
  }
  return `${absQty.toFixed(2)} ${unitLabel}`;
}

export function resolveReceiptReturnsSummary(invoice: any): ResolvedReceiptReturnsSummary {
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const grossTotal = round2(Number(
    invoice?.original_grand_total ??
    invoice?.grand_total ??
    invoice?.original_total ??
    invoice?.returns_summary?.original_grand_total ??
    invoice?.returns_summary?.gross_total ??
    invoice?.total_amount ??
    0
  ));

  const apiSummary = invoice?.returns_summary;
  if (apiSummary && typeof apiSummary === 'object') {
    const items: ReceiptReturnedItem[] = Array.isArray(apiSummary.returned_items)
      ? apiSummary.returned_items.map((r: any) => ({
        product_id: r.product_id || '',
        product_name: r.product_name || 'Item',
        name_urdu: r.name_urdu || r.product_name_urdu || null,
        category: r.category || null,
        size_variant: String(r.size_variant || r.product_size || r.size || '').trim(),
        base_unit: r.base_unit,
        selected_unit: r.selected_unit,
        returned_qty: round2(Math.abs(Number(r.returned_qty ?? r.quantity ?? 0))),
        unit_price: round2(Math.abs(Number(r.unit_price || 0))),
        return_amount: round2(Math.abs(Number(r.return_amount ?? 0))),
      }))
      : [];
    const totalReturnedAmount = round2(
      invoice?.total_returned_amount !== undefined
        ? Number(invoice.total_returned_amount)
        : apiSummary.total_returned_amount !== undefined
          ? Number(apiSummary.total_returned_amount)
          : items.reduce((sum, r) => sum + r.return_amount, 0)
    );
    const hasReturns = (Boolean(apiSummary.has_returns) && items.length > 0) || totalReturnedAmount > 0;
    const netTotalAfterReturn = round2(
      invoice?.net_final_total !== undefined
        ? Number(invoice.net_final_total)
        : Math.max(0, grossTotal - totalReturnedAmount)
    );
    return {
      hasReturns,
      returnedItems: items,
      totalReturnedAmount,
      grossTotal,
      netTotalAfterReturn,
    };
  }

  // Fallback for cached invoice objects that have credit_notes but not returns_summary
  const creditNotes = Array.isArray(invoice?.credit_notes) ? invoice.credit_notes : [];
  const returnedItems: ReceiptReturnedItem[] = creditNotes.flatMap((cn: any) =>
    (cn.items || []).map((ci: any) => {
      const returnedQty = round2(Math.abs(Number(ci.quantity || 0)));
      const unitPrice = round2(Math.abs(Number(ci.unit_price || 0)));
      const rawAmount =
        ci.total_price !== undefined && ci.total_price !== null
          ? Math.abs(Number(ci.total_price))
          : returnedQty * unitPrice;
      return {
        product_id: ci.product_id || '',
        product_name: ci.product_name || 'Item',
        name_urdu: ci.product_name_urdu || ci.name_urdu || null,
        category: ci.category || null,
        size_variant: String(ci.size_variant || ci.product_size || ci.size || '').trim(),
        base_unit: ci.base_unit,
        selected_unit: ci.selected_unit,
        returned_qty: returnedQty,
        unit_price: unitPrice,
        return_amount: round2(rawAmount),
      };
    })
  );
  const totalReturnedAmount = round2(
    invoice?.total_returned_amount !== undefined
      ? Number(invoice.total_returned_amount)
      : invoice?.linked_returns_total !== undefined
        ? Number(invoice.linked_returns_total)
        : returnedItems.reduce((sum, r) => sum + r.return_amount, 0)
  );
  const hasReturns = returnedItems.length > 0 || totalReturnedAmount > 0;
  return {
    hasReturns,
    returnedItems,
    totalReturnedAmount,
    grossTotal,
    netTotalAfterReturn: round2(
      invoice?.net_final_total !== undefined
        ? Number(invoice.net_final_total)
        : Math.max(0, grossTotal - totalReturnedAmount)
    ),
  };
}

export async function printThermalReceipt(data: ThermalReceiptData) {
  const { invoice, items, cashierName, customerName, isDuplicate = false, printBoth = false } = data;
  if (!invoice) return;

  const isRefund = Number(invoice.total_amount) < 0;
  const billNumber = getNextSequentialBillNumber(invoice);
  const invoiceDate = invoice.created_at || invoice.date ? new Date(invoice.created_at || invoice.date).toLocaleString('en-PK', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }) : new Date().toLocaleString();

  const subtotal = Number(invoice.subtotal || invoice.total_amount || 0);
  const discount = Number(invoice.discount || 0);
  const deliveryCharge = Number(invoice.delivery_charge ?? invoice.delivery_charges ?? invoice.deliveryCharges ?? 0);
  const slipCharges = Number(invoice.slip_charges ?? invoice.slipCharges ?? 0);
  void slipCharges;
  const totalAmount = Number(invoice.total_amount || 0);
  const returnsSummary = resolveReceiptReturnsSummary(invoice);
  const hasReturns = returnsSummary.hasReturns;

  // Separate Weight (KG) & Piece (PCS) totals calculation
  const {
    formattedTotalWeight,
    formattedTotalPieces,
    hasKgItems,
    hasPcsItems,
  } = computeUnitTotals(items, {
    convertBagsToKg: true,
    kgPrecision: 2,
    preserveReturnSign: true,
  });

  // Payment method & tender calculation
  const paymentMethod = String(invoice.payment_method || invoice.paymentMethod || 'CASH').toUpperCase();
  const isSplit = paymentMethod === 'SPLIT' || (Number(invoice.split_cash_amount) > 0 && Number(invoice.split_bank_amount) > 0);
  const isBank = !isSplit && (paymentMethod === 'BANK' || paymentMethod === 'BANK_TRANSFER' || !!invoice.bank_name);
  const isCheque = !isSplit && paymentMethod === 'CHEQUE';
  const isDirectToSupplier = !isSplit && paymentMethod === 'DIRECT_TO_SUPPLIER';
  const bankNameStr = '';
  const supplierNameRaw = (invoice.counterparty_name || invoice.supplier_name || '').trim();
  const supplierCityRaw = (invoice.counterparty_city ?? invoice.supplier_city ?? '').trim();
  const supplierCounterpartyLabel = supplierNameRaw
    ? (supplierCityRaw ? `${supplierNameRaw} (${supplierCityRaw})` : supplierNameRaw)
    : '';

  const splitCash = Number(invoice.split_cash_amount ?? invoice.cash_tendered ?? 0);
  const splitBank = Number(invoice.split_bank_amount ?? 0);

  const paidAmount = Number(invoice.paid_amount ?? invoice.amount_paid ?? 0);
  const effectiveTotal = hasReturns ? returnsSummary.netTotalAfterReturn : totalAmount;
  const cashTendered = isSplit ? splitCash : (isBank || isCheque || isDirectToSupplier ? paidAmount : Number(invoice.cash_tendered ?? paidAmount));
  const balanceDue = Number(invoice.balance_due ?? Math.max(0, effectiveTotal - paidAmount));
  const changeReturn = isBank || isCheque || isDirectToSupplier ? 0 : Number(invoice.change_returned ?? Math.max(0, (isSplit ? (splitCash + splitBank) : cashTendered) - effectiveTotal));

  // Safe printable width for Black Copper BC-86AC: 66mm
  // Column distribution: 52% Item & Urdu, 14% Qty, 17% Rate, 17% Total
  const itemsHtml = items.map((item) => {
    const isItemReturn = item.isReturn || item.quantity < 0;
    const displayQty = isItemReturn ? -Math.abs(item.quantity) : item.quantity;
    const lineTotal = displayQty * item.unit_price;
    const { baseName, englishName } = formatReceiptItemDisplay(item);

    const urduBase = getUrduProductName(baseName, item.name_urdu || item.product_name_urdu, item.category);
    const unitLabel = getLineItemUnitLabel(item);

    return `
      <tr style="vertical-align: top; border-bottom: 1px dotted #bbb;">
        <td style="padding: 3px 1px; width: 48%; text-align: left; vertical-align: top;">
          <div style="font-family: Tahoma, Verdana, Arial, sans-serif; font-weight: 800; font-size: 12.5px; line-height: 1.25; letter-spacing: 0.2px; text-align: left; color: #000;">
            ${isItemReturn ? '[REFUND] ' : ''}${englishName}
          </div>
          ${urduBase ? `
            <div style="font-size: 12px; font-weight: bold; color: #000; text-align: left; line-height: 1.3; margin-top: 1px; direction: ltr; unicode-bidi: isolate;">
              <span dir="rtl" style="font-family: 'Segoe UI', Tahoma, Arial, sans-serif;">${urduBase}</span>
            </div>
          ` : ''}
        </td>
        <td style="padding: 3px 1px; width: 18%; text-align: center; vertical-align: top; font-family: Tahoma, Arial, sans-serif; font-size: 11px; font-weight: 700; white-space: nowrap;">
          ${displayQty} ${unitLabel}
        </td>
        <td style="padding: 3px 1px; width: 17%; text-align: right; vertical-align: top; font-family: Tahoma, Arial, sans-serif; font-size: 11.5px; font-weight: 700;">
          ${Number(item.unit_price).toLocaleString()}
        </td>
        <td style="padding: 3px 3px 3px 1px; width: 17%; text-align: right; vertical-align: top; font-family: Tahoma, Arial, sans-serif; font-weight: 800; font-size: 11.5px;">
          ${lineTotal.toLocaleString()}
        </td>
      </tr>
    `;
  }).join('');

  const returnedItemsHtml = hasReturns
    ? `
      <div style="border-top: 1.5px dashed #000; border-bottom: 1.5px dashed #000; padding: 3px 0; margin: 4px 0; font-family: Tahoma, Arial, sans-serif;">
        <div style="font-size: 11px; font-weight: 900; text-transform: uppercase; letter-spacing: 0.3px; margin-bottom: 2px;">
          RETURNED ITEMS (LESS)
        </div>
        ${returnsSummary.returnedItems.map((ret) => {
      const { englishName } = formatReceiptItemDisplay(ret);
      const unitLabel = getLineItemUnitLabel(ret);
      const qtyStr = formatReceiptReturnedQty(ret.returned_qty, unitLabel);
      return `
            <div style="padding: 2px 0; border-top: 1px dotted #999; font-size: 11px;">
              <div style="font-weight: 800; line-height: 1.25;">${englishName}</div>
              <div class="flex" style="font-weight: 700; font-size: 10.5px; margin-top: 1px;">
                <span>Ret: ${qtyStr} @ ${formatReceiptAmount2(ret.unit_price)}</span>
                <span style="font-weight: 900;">-Rs. ${formatReceiptAmount2(ret.return_amount)}</span>
              </div>
            </div>
          `;
    }).join('')}
      </div>
    `
    : '';

  const renderSlipSection = (asDuplicate: boolean) => `
    <div class="single-slip" style="width: 100%;">
      <!-- Header -->
      <div class="text-center" style="margin-bottom: 3px;">
        <h1 style="font-size: 15px; font-weight: 900; letter-spacing: 0.5px; text-transform: uppercase; margin-bottom: 3px; font-family: 'Arial Black', Arial, sans-serif;">SABIR PLASTIC STORE</h1>
        
        <!-- Address & Phones Box -->
        <div style="border: 1.5px solid #000; border-radius: 4px; padding: 3px 2px; margin-bottom: 4px; text-align: center; box-sizing: border-box;">
          <div style="font-size: 10.5px; font-weight: bold; color: #000; line-height: 1.2;">Tower Market, Hyderabad</div>
          <div style="font-size: 8.8px; font-weight: bold; color: #000; line-height: 1.25; margin-top: 1.5px; letter-spacing: -0.15px; display: inline-flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 3px;">
            <span>022-2612107</span>
            <span>|</span>
            <span style="display: inline-flex; align-items: center; gap: 2px;">${WHATSAPP_ICON_SVG}<span>0333-2396918</span></span>
            <span>|</span>
            <span style="display: inline-flex; align-items: center; gap: 2px;">${WHATSAPP_ICON_SVG}<span>0333-2696653</span></span>
          </div>
        </div>

        <!-- Sale Bill / Original or Duplicate Bar -->
        ${asDuplicate ? `
          <svg width="100%" height="22" viewBox="0 0 200 22" style="display: block; width: 100%; height: 22px; margin-bottom: 4px; overflow: hidden;">
            <rect x="0" y="0" width="200" height="22" fill="#000000" />
            <text x="100" y="15" fill="#ffffff" font-family="Arial, Helvetica, sans-serif" font-weight="900" font-size="10.5" text-anchor="middle" letter-spacing="0.4">
              [ ${isRefund ? 'REFUND BILL' : 'SALE BILL'} | DUPLICATE COPY ]
            </text>
          </svg>
        ` : `
          <svg width="100%" height="22" viewBox="0 0 200 22" style="display: block; width: 100%; height: 22px; margin-bottom: 4px; overflow: hidden;">
            <!-- Outer Border -->
            <rect x="0.75" y="0.75" width="198.5" height="20.5" fill="#ffffff" stroke="#000000" stroke-width="1.5" />
            <!-- Solid Black Left Half -->
            <rect x="0" y="0" width="105" height="22" fill="#000000" />
            <!-- White SALE BILL Text -->
            <text x="52.5" y="15" fill="#ffffff" font-family="Arial, Helvetica, sans-serif" font-weight="900" font-size="11" text-anchor="middle" letter-spacing="0.5">
              ${isRefund ? 'REFUND BILL' : 'SALE BILL'}
            </text>
            <!-- Center Divider -->
            <line x1="105" y1="0" x2="105" y2="22" stroke="#000000" stroke-width="1.5" />
            <!-- Black Original Text -->
            <text x="152.5" y="15" fill="#000000" font-family="Arial, Helvetica, sans-serif" font-weight="900" font-size="10" text-anchor="middle">
              Original
            </text>
          </svg>
        `}
      </div>

      <!-- Invoice Details -->
      <div style="border-top: 1px dashed #000; border-bottom: 1px dashed #000; padding: 3.5px 0; margin-bottom: 4px; font-size: 11px; line-height: 1.4;">
        <div class="flex">
          <span style="font-weight: bold;">Bill No:</span>
          <span style="font-weight: 900; font-size: 13px; font-family: Tahoma, Arial, sans-serif;">${billNumber}</span>
        </div>
        <div class="flex">
          <span>Date:</span>
          <span style="font-weight: 600;">${invoiceDate}</span>
        </div>
        ${(() => {
          const displayCustomer = customerName || invoice.walk_in_customer_name || invoice.customer_name || 'Walk-in Customer';
          const urduCustomer = displayCustomer && !/[\u0600-\u06FF]/.test(displayCustomer) ? getUrduText(displayCustomer) : '';
          const displayTransport = invoice.transport && String(invoice.transport).trim() !== '' ? String(invoice.transport).trim() : '';
          const urduTransport = displayTransport && !/[\u0600-\u06FF]/.test(displayTransport) ? getUrduText(displayTransport) : '';
          return `
            <div class="flex" style="align-items: flex-start;">
              <span>Customer:</span>
              <span style="text-align: right; max-width: 72%; word-break: break-word; font-weight: bold;">
                ${displayCustomer}${urduCustomer ? ` / <span dir="rtl" style="font-size: 11px; font-weight: bold; font-family: 'Segoe UI', Tahoma, Arial, sans-serif; unicode-bidi: isolate; display: inline-block;">${urduCustomer}</span>` : ''}
              </span>
            </div>
            ${displayTransport ? `
            <div class="flex" style="align-items: flex-start;">
              <span>Transport:</span>
              <span style="text-align: right; max-width: 72%; word-break: break-word; font-weight: bold;">
                ${displayTransport}${urduTransport ? ` / <span dir="rtl" style="font-size: 11px; font-weight: bold; font-family: 'Segoe UI', Tahoma, Arial, sans-serif; unicode-bidi: isolate; display: inline-block;">${urduTransport}</span>` : ''}
              </span>
            </div>
            ` : ''}
          `;
        })()}
        <div class="flex">
          <span>Cashier:</span>
          <span style="font-weight: 600;">${cashierName}</span>
        </div>
      </div>

      <!-- Items Table (66mm width with safety right margin) -->
      <table style="width: 100%; table-layout: fixed; border-collapse: collapse; margin-bottom: 4px; font-size: 11px;">
        <thead>
          <tr style="border-bottom: 1.5px solid #000; font-weight: bold;">
            <th style="padding: 2.5px 1px; width: 48%; text-align: left;">Item</th>
            <th style="padding: 2.5px 1px; width: 18%; text-align: center;">Qty</th>
            <th style="padding: 2.5px 1px; width: 17%; text-align: right;">Rate</th>
            <th style="padding: 2.5px 3px 2.5px 1px; width: 17%; text-align: right;">Total</th>
          </tr>
        </thead>
        <tbody>
          ${itemsHtml}
          ${(hasKgItems || !hasPcsItems) ? `
            <tr style="border-top: 1px dashed #000; font-weight: bold; font-size: 11.5px;">
              <td style="padding: 3px 1px; width: 48%; text-align: left;">Total Weight:</td>
              <td style="padding: 3px 1px; width: 18%; text-align: center; white-space: nowrap;">${formattedTotalWeight} KG</td>
              <td style="padding: 3px 1px; width: 17%;"></td>
              <td style="padding: 3px 3px 3px 1px; width: 17%;"></td>
            </tr>
          ` : ''}
          ${hasPcsItems ? `
            <tr style="${hasKgItems ? '' : 'border-top: 1px dashed #000; '}font-weight: bold; font-size: 11.5px;">
              <td style="padding: 3px 1px; width: 48%; text-align: left;">Total Pieces:</td>
              <td style="padding: 3px 1px; width: 18%; text-align: center; white-space: nowrap;">${formattedTotalPieces} PCS</td>
              <td style="padding: 3px 1px; width: 17%;"></td>
              <td style="padding: 3px 3px 3px 1px; width: 17%;"></td>
            </tr>
          ` : ''}
        </tbody>
      </table>

      ${returnedItemsHtml}

      <!-- Financial Summary -->
      <div style="padding-top: 2px; margin-bottom: 4px; font-size: 11.5px; font-family: Tahoma, Arial, sans-serif;">
        ${asDuplicate ? `
          <div class="flex" style="margin-bottom: 2px; padding-right: 2px;">
            <span>Gross Subtotal:</span>
            <span style="font-weight: 700;">Rs. ${subtotal.toLocaleString()}</span>
          </div>
          ${discount > 0 ? `
            <div class="flex" style="margin-bottom: 2px; padding-right: 2px;">
              <span>Discount:</span>
              <span>- Rs. ${discount.toLocaleString()}</span>
            </div>
          ` : ''}
          ${deliveryCharge > 0 ? `
            <div class="flex" style="margin-bottom: 2px; padding-right: 2px;">
              <span>Delivery:</span>
              <span>+ Rs. ${deliveryCharge.toLocaleString()}</span>
            </div>
          ` : ''}
          ${hasReturns ? `
            <div class="flex" style="font-weight: 700; margin-bottom: 2px; padding-right: 2px; border-top: 1px dashed #000; padding-top: 2px;">
              <span>Gross Total:</span>
              <span>Rs. ${formatReceiptAmount2(returnsSummary.grossTotal)}</span>
            </div>
            <div class="flex" style="font-weight: 800; margin-bottom: 2px; padding-right: 2px;">
              <span>Less: Returned Amount:</span>
              <span>-Rs. ${formatReceiptAmount2(returnsSummary.totalReturnedAmount)}</span>
            </div>
            <div class="flex" style="font-weight: 900; font-size: 13px; border-top: 1.5px solid #000; border-bottom: 1.5px solid #000; padding: 3px 0; margin: 2.5px 0; padding-right: 2px;">
              <span>Net Total:</span>
              <span>Rs. ${formatReceiptAmount2(returnsSummary.netTotalAfterReturn)}</span>
            </div>
          ` : `
            <div class="flex" style="font-weight: 900; font-size: 13px; border-top: 1.5px solid #000; border-bottom: 1.5px solid #000; padding: 3px 0; margin: 2.5px 0; padding-right: 2px;">
              <span>${isRefund ? 'REFUND DUE:' : 'NET PAYABLE:'}</span>
              <span>Rs. ${Math.abs(totalAmount).toLocaleString()}</span>
            </div>
          `}
        ` : `
          <div class="flex" style="margin-bottom: 2px; padding-right: 2px;">
            <span>Gross Subtotal:</span>
            <span style="font-weight: 700;">Rs. ${subtotal.toLocaleString()}</span>
          </div>
          ${discount > 0 ? `
            <div class="flex" style="margin-bottom: 2px; padding-right: 2px;">
              <span>Discount:</span>
              <span>- Rs. ${discount.toLocaleString()}</span>
            </div>
          ` : ''}
          ${deliveryCharge > 0 ? `
            <div class="flex" style="margin-bottom: 2px; padding-right: 2px;">
              <span>Delivery:</span>
              <span>+ Rs. ${deliveryCharge.toLocaleString()}</span>
            </div>
          ` : ''}
          ${hasReturns ? `
            <div class="flex" style="font-weight: 700; margin-bottom: 2px; padding-right: 2px; border-top: 1px dashed #000; padding-top: 2px;">
              <span>Gross Total:</span>
              <span>Rs. ${formatReceiptAmount2(returnsSummary.grossTotal)}</span>
            </div>
            <div class="flex" style="font-weight: 800; margin-bottom: 2px; padding-right: 2px;">
              <span>Less: Returned Amount:</span>
              <span>-Rs. ${formatReceiptAmount2(returnsSummary.totalReturnedAmount)}</span>
            </div>
            <div class="flex" style="font-weight: 900; font-size: 13px; border-top: 1.5px solid #000; border-bottom: 1.5px solid #000; padding: 3px 0; margin: 2.5px 0; padding-right: 2px;">
              <span>Net Total:</span>
              <span>Rs. ${formatReceiptAmount2(returnsSummary.netTotalAfterReturn)}</span>
            </div>
          ` : `
            <div class="flex" style="font-weight: 900; font-size: 13px; border-top: 1.5px solid #000; border-bottom: 1.5px solid #000; padding: 3px 0; margin: 2.5px 0; padding-right: 2px;">
              <span>${isRefund ? 'REFUND DUE:' : 'NET PAYABLE:'}</span>
              <span>Rs. ${Math.abs(totalAmount).toLocaleString()}</span>
            </div>
          `}
          ${!isRefund ? `
            ${isSplit ? `
              <div class="flex" style="font-weight: 700; margin-bottom: 2px; padding-right: 2px;">
                <span>Payment Mode:</span>
                <span style="font-weight: bold;">Split (Cash + Bank)</span>
              </div>
              <div class="flex" style="font-weight: 700; margin-bottom: 2px; padding-right: 2px;">
                <span>Cash Paid / نقد:</span>
                <span style="font-weight: bold;">Rs. ${splitCash.toLocaleString()}</span>
              </div>
              <div class="flex" style="font-weight: 700; margin-bottom: 2px; padding-right: 2px;">
                <span>Bank Transfer${bankNameStr} / بینک:</span>
                <span style="font-weight: bold;">Rs. ${splitBank.toLocaleString()}</span>
              </div>
            ` : isBank ? `
              <div class="flex" style="font-weight: 700; margin-bottom: 2px; padding-right: 2px;">
                <span>Bank Transfer${bankNameStr}:</span>
                <span>Rs. ${paidAmount.toLocaleString()}</span>
              </div>
            ` : isCheque ? `
              <div class="flex" style="font-weight: 700; margin-bottom: 2px; padding-right: 2px;">
                <span>Cheque Payment${bankNameStr}:</span>
                <span>Rs. ${paidAmount.toLocaleString()}</span>
              </div>
            ` : isDirectToSupplier ? `
              <div class="flex" style="font-weight: 700; margin-bottom: 1px; padding-right: 2px;">
                <span>DIRECT TO SUPPLIER:</span>
                <span>Rs. ${paidAmount.toLocaleString()}</span>
              </div>
              ${supplierCounterpartyLabel ? `
              <div style="font-size: 11px; font-weight: 700; margin-bottom: 2px; padding-right: 2px;">
                ${supplierCounterpartyLabel}
              </div>
              ` : ''}
            ` : `
              <div class="flex" style="font-weight: 700; margin-bottom: 2px; padding-right: 2px;">
                <span>Cash Tendered:</span>
                <span>Rs. ${cashTendered.toLocaleString()}</span>
              </div>
            `}
            ${changeReturn > 0 ? `
              <div class="flex" style="font-weight: bold; font-size: 12px; background: #eee; padding: 2px 3px; border: 1px dashed #000; margin-top: 2px;">
                <span>Change Due:</span>
                <span>Rs. ${changeReturn.toLocaleString()}</span>
              </div>
            ` : ''}
            ${balanceDue > 0 ? `
              <div class="flex" style="font-weight: bold; font-size: 12px; border-top: 1px dashed #000; padding: 2.5px 0; margin-top: 2px;">
                <span>Balance Due / باقی:</span>
                <span>Rs. ${balanceDue.toLocaleString()}</span>
              </div>
            ` : ''}
          ` : ''}
        `}
      </div>

      <!-- Footer Notes -->
      <div style="text-align: center; font-size: 10px; margin-top: 2px; padding-top: 2.5px; ${asDuplicate ? '' : 'border-top: 1px dashed #000; '}line-height: 1.25;">
        ${asDuplicate ? '' : `
          <p style="font-weight: bold;">Thank You For Your Business!</p>
          <div style="border: 1.5px solid #000; border-radius: 4px; padding: 3px 4px; margin: 3px auto 2px auto; text-align: center; box-sizing: border-box;">
            <p style="font-size: 11px; font-weight: bold; color: #000; font-family: 'Segoe UI', Tahoma, Arial, sans-serif; text-align: center; line-height: 1.35; margin: 0;" dir="rtl">
              نوٹ: مال نہ ملنے کی صورت میں 15 دن میں رابطہ کریں اس کے بعد کمپنی ذمہ دار نہیں ہوگی۔ شکریہ
            </p>
          </div>
        `}
        <p style="font-size: 10px; color: #111; margin-top: 4px;">*software manufactured by PENTACORE SOLUTION </br> ph no 0335-3392443 / 0333-8200344*</p>
      </div>
    </div>
  `;

  // Remove existing print iframe if any
  const existingIframe = document.getElementById('thermal-print-frame');
  if (existingIframe) {
    existingIframe.remove();
  }
  const iframe = document.createElement('iframe');
  iframe.id = 'thermal-print-frame';
  iframe.style.position = 'fixed';
  iframe.style.top = '0';
  iframe.style.left = '0';
  iframe.style.width = '80mm';
  iframe.style.height = '1px';
  iframe.style.opacity = '0';
  iframe.style.pointerEvents = 'none';
  iframe.style.zIndex = '-9999';
  iframe.style.border = 'none';
  document.body.appendChild(iframe);

  const doc = iframe.contentWindow?.document;
  if (!doc) return;

  const html = `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8" />
        <title>${printBoth ? 'Receipt-Both' : (isDuplicate ? 'Duplicate' : 'Receipt')}-${billNumber}</title>
        <style>
          @page {
            margin: 0 !important;
          }
          * {
            box-sizing: border-box;
            margin: 0;
            padding: 0;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
            color-adjust: exact !important;
          }
          html, body {
            margin: 0 !important;
            padding: 0 !important;
            width: 100% !important;
            height: auto !important;
            min-height: 0 !important;
            background: #ffffff !important;
            color: #000000 !important;
            font-family: Tahoma, Arial, Helvetica, sans-serif;
            font-size: 12px;
            line-height: 1.3;
          }
          .receipt-container {
            width: 76mm;
            max-width: 76mm;
            margin: 0 !important;
            padding: 0;
            box-sizing: border-box;
          }
          .slip-page {
            width: 76mm;
            max-width: 76mm;
            margin: 0 !important;
            padding: 0mm 2mm 6mm 1mm;
            box-sizing: border-box;
            page-break-inside: avoid;
            break-inside: avoid;
          }
          tr {
            page-break-inside: avoid;
            break-inside: avoid;
          }
          .slip-page.has-next {
            page-break-after: always;
            break-after: page;
          }
          @media print {
            @page {
              margin: 0 !important;
            }
            * {
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
              color-adjust: exact !important;
            }
            html, body {
              margin: 0 !important;
              padding: 0 !important;
              width: 100% !important;
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
            }
            .receipt-container {
              margin: 0 !important;
              padding: 0 !important;
              width: 100% !important;
            }
            .slip-page {
              margin: 0 !important;
              padding: 2mm 2mm 6mm 1mm !important;
              width: 76mm !important;
              max-width: 76mm !important;
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
              page-break-inside: avoid !important;
              break-inside: avoid !important;
            }
            tr {
              page-break-inside: avoid !important;
              break-inside: avoid !important;
            }
            .slip-page.has-next {
              page-break-after: always !important;
              break-after: page !important;
            }
          }
          .text-center { text-align: center; }
          .flex { display: flex; justify-content: space-between; align-items: center; }
        </style>
      </head>
      <body>
        <div class="receipt-container">
          ${printBoth ? `
            <div class="slip-page has-next">
              ${renderSlipSection(false)}
            </div>
            <div class="slip-page">
              ${renderSlipSection(true)}
            </div>
          ` : `
            <div class="slip-page">
              ${renderSlipSection(isDuplicate)}
            </div>
          `}
        </div>
      </body>
    </html>
  `;

  doc.open();
  doc.write(html);
  doc.close();

  // Wait for images and fonts with short safety timeouts so offline mode never blocks win.print()
  await Promise.all(
    Array.from(doc.images).map((img) => {
      if (img.complete) return Promise.resolve();
      return new Promise<void>((res) => {
        let settled = false;
        const done = () => {
          if (!settled) {
            settled = true;
            res();
          }
        };
        img.onload = done;
        img.onerror = done;
        setTimeout(done, 250);
      });
    })
  );
  try {
    if ((doc as any).fonts?.ready) {
      await Promise.race([
        (doc as any).fonts.ready,
        new Promise<void>((res) => setTimeout(res, 150)),
      ]);
    }
  } catch { /* ignore font readiness errors */ }

  // Receipt ki asli height measure karein
  const slipPages = doc.querySelectorAll('.slip-page');
  let heightMm = 0;
  if (slipPages.length > 1) {
    const heights = Array.from(slipPages).map((el) => {
      const htmlEl = el as HTMLElement;
      return Math.ceil(Math.max(htmlEl.getBoundingClientRect().height || 0, htmlEl.scrollHeight || 0));
    });
    const maxHeightPx = Math.max(300, ...heights);
    heightMm = Math.ceil((maxHeightPx * 25.4) / 96) + 8; // 8mm safety
    iframe.style.height = `${maxHeightPx}px`;
  } else {
    const container = doc.querySelector('.receipt-container') as HTMLElement | null;
    const heightPx = Math.max(
      300,
      Math.ceil(Math.max(container?.getBoundingClientRect().height || 0, container?.scrollHeight || 0))
    );
    heightMm = Math.ceil((heightPx * 25.4) / 96) + 8; // 8mm safety
    iframe.style.height = `${heightPx}px`;
  }

  // Page ki exact measured height set karein taake thermal slip beech se cut na ho
  const pageStyle = doc.createElement('style');
  pageStyle.textContent = `@page { size: 80mm ${heightMm}mm; margin: 0 !important; }`;
  doc.head.appendChild(pageStyle);

  return new Promise<void>((resolve) => {
    let resolved = false;
    const finish = () => {
      if (!resolved) {
        resolved = true;
        resolve();
      }
    };

    const win = iframe.contentWindow;
    if (win) {
      win.onafterprint = finish;
      try {
        win.focus();
        win.print();
      } catch (err) {
        console.error('Thermal iframe print error:', err);
        try {
          window.print();
        } catch {
          // ignore
        }
      }
    } else {
      finish();
    }
    setTimeout(finish, 500);
  });
}
