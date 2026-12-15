import React from 'react';
import sabirLogo from '../../assets/sabirlogo.png';
import { getUrduProductName, getUrduText } from '../../utils/bilingual';
import { computeUnitTotals, getLineItemUnitLabel } from '../../utils/productUnit';
import { isContraPaymentMethod, resolveContraCounterparty } from '../../utils/contraFormatters';
import {
  formatReceiptAmount2,
  formatReceiptItemDisplay,
  formatReceiptReturnedQty,
  resolveReceiptReturnsSummary,
} from '../../utils/printThermal';

interface ThermalReceiptProps {
  data: any;
}

export const ThermalReceipt80mm: React.FC<ThermalReceiptProps> = ({ data }) => {
  if (!data) return null;

  const invoiceNumber = data.invoice_number || data.code || data.id || 'N/A';

  // Format Date and Time: e.g. 18-Oct-2026, 12:06 am
  const formatDateTime = (dateStr: string | Date | undefined | null) => {
    if (!dateStr) return 'N/A';
    try {
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return String(dateStr);
      const day = String(d.getDate()).padStart(2, '0');
      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const month = months[d.getMonth()];
      const year = d.getFullYear();
      let hours = d.getHours();
      const minutes = String(d.getMinutes()).padStart(2, '0');
      const ampm = hours >= 12 ? 'pm' : 'am';
      hours = hours % 12;
      hours = hours ? hours : 12;
      return `${day}-${month}-${year}, ${hours}:${minutes} ${ampm}`;
    } catch {
      return String(dateStr);
    }
  };

  const formatNumber = (val: number | string | undefined | null) => {
    const n = Number(val);
    if (isNaN(n)) return '0';
    return n.toLocaleString('en-PK', { maximumFractionDigits: 2 });
  };

  const customerName =
    data.walk_in_customer_name ||
    data.customer_name ||
    data.customer?.name ||
    (data.type === 'purchase' ? (data.supplier_name || 'Supplier') : 'Walk-In Customer');

  const cashierName =
    data.created_by_name ||
    data.creator?.name ||
    data.cashierName ||
    (data.created_by_role ? `${data.created_by_role}` : 'Owner');

  const dateValue = data.date || data.created_at || new Date().toISOString();

  // Normalize items array
  const rawItems: any[] = data.items || data.order_details || [];
  const items = rawItems.map((item) => {
    const { baseName, englishName: fullName } = formatReceiptItemDisplay(item);

    const qty = Number(item.quantity ?? item.qty ?? 1);
    const unit = getLineItemUnitLabel(item);
    const rate = Number(item.unit_price ?? item.price ?? 0);
    const total = Number(item.total_price ?? item.total ?? qty * rate);

    const urduBase = getUrduProductName(baseName, item.name_urdu || item.product_name_urdu, item.category);

    return {
      fullName,
      urduBase,
      qty,
      unit,
      rate,
      total,
    };
  });

  const subtotal = Number(data.subtotal ?? (data.total_amount + (data.discount || 0)));
  const discount = Number(data.discount || 0);
  const deliveryCharge = Number(data.delivery_charge || data.delivery_charges || 0);
  const slipCharges = Number(data.slip_charges || data.slipCharges || 0);
  const returnsSummary = resolveReceiptReturnsSummary(data);
  const hasReturns = returnsSummary.hasReturns;
  const netPayable = hasReturns
    ? returnsSummary.netTotalAfterReturn
    : Number(data.net_final_total ?? data.net_invoice_total ?? data.net_total ?? data.total_amount ?? 0);
  const cashTendered = Number(data.paid_amount ?? data.amount_paid ?? data.cash_tendered ?? netPayable);
  const {
    formattedTotalWeight,
    formattedTotalPieces,
    hasKgItems,
    hasPcsItems,
  } = computeUnitTotals(
    items.map((item) => ({ quantity: item.qty, unit: item.unit })),
    { convertBagsToKg: false, kgPrecision: 2 }
  );
  const balanceDue = Number(data.balance_due ?? Math.max(0, netPayable - cashTendered));
  const changeDue = Math.max(0, cashTendered - netPayable);

  const invoiceTypeTitle = data.type === 'purchase'
    ? 'PURCHASE BILL'
    : (data.invoice_type === 'CREDIT_NOTE' || invoiceNumber.startsWith('CN-'))
      ? 'CREDIT NOTE'
      : (data.invoice_type === 'DEBIT_NOTE' || invoiceNumber.startsWith('DN-'))
        ? 'DEBIT NOTE'
        : 'CASH RETAIL INVOICE';

  return (
    <div
      className="w-[80mm] mx-auto bg-white text-black p-0 m-0 font-mono text-[11px] leading-tight box-border print:w-[80mm] print:p-0"
      style={{ backgroundColor: '#ffffff', color: '#000000', colorScheme: 'light' }}
    >
      <div className="p-3">
        {/* Logo & Header */}
        <div className="text-center mb-2 flex flex-col items-center justify-center">
          <img
            src={sabirLogo}
            alt="SPS"
            className="h-12 w-auto object-contain mx-auto mb-1"
          />
          <h1 className="font-bold text-base tracking-wide uppercase leading-tight">
            SABIR PLASTIC
          </h1>
          <p className="text-[10px] text-gray-800 leading-tight mt-0.5">
            Manufacturers & Dealers of Plastic Materials
          </p>
          <div className="flex justify-center mt-2 mb-1">
            <div className="border border-black px-3 py-0.5 text-[10px] font-bold uppercase tracking-wider">
              {invoiceTypeTitle}
            </div>
          </div>
        </div>

        {/* Dotted Divider */}
        <div className="border-b border-dashed border-black my-2"></div>

        {/* Metadata Section */}
        <div className="space-y-1 text-[12px]">
          <div className="flex justify-between items-start">
            <span className="font-semibold">Invoice #:</span>
            <span className="font-bold font-sans text-right text-[13px]">{invoiceNumber}</span>
          </div>
          <div className="flex justify-between items-start">
            <span className="font-semibold">Date:</span>
            <span className="text-right">{formatDateTime(dateValue)}</span>
          </div>
          <div className="flex justify-between items-start">
            <span className="font-semibold">Customer:</span>
            <span className="text-right max-w-[48mm] break-words font-bold">
              <span>{customerName}</span>
              {customerName && !/[\u0600-\u06FF]/.test(customerName) && (
                <>
                  {' '}/{' '}
                  <span className="text-[11.5px] font-bold inline-block" style={{ unicodeBidi: 'isolate' }} dir="rtl">
                    {getUrduText(customerName)}
                  </span>
                </>
              )}
            </span>
          </div>
          {data.transport && String(data.transport).trim() !== '' && (
            <div className="flex justify-between items-start">
              <span className="font-semibold">Transport:</span>
              <span className="text-right max-w-[48mm] break-words">
                <span>{data.transport}</span>
                {!/[\u0600-\u06FF]/.test(String(data.transport)) && (
                  <>
                    {' '}/{' '}
                    <span className="text-[11.5px] font-bold inline-block" style={{ unicodeBidi: 'isolate' }} dir="rtl">
                      {getUrduText(String(data.transport))}
                    </span>
                  </>
                )}
              </span>
            </div>
          )}
          <div className="flex justify-between items-start">
            <span className="font-semibold">Cashier:</span>
            <span className="text-right">{cashierName}</span>
          </div>
        </div>

        {/* Dotted Divider */}
        <div className="border-b border-dashed border-black my-2"></div>

        {/* Items Table */}
        <table className="w-full text-[12px] mb-1 font-sans">
          <thead>
            <tr className="border-b border-black text-left">
              <th className="py-1 font-bold text-left">Item</th>
              <th className="py-1 font-bold text-center w-16">Qty</th>
              <th className="py-1 font-bold text-right w-12">Rate</th>
              <th className="py-1 font-bold text-right w-14">Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-dashed divide-gray-200">
            {items.map((item, idx) => (
              <tr key={idx} className="align-top">
                <td className="py-1.5 pr-1 font-bold break-words leading-snug text-[13px]">
                  <div>{item.fullName}</div>
                  {item.urduBase && (
                    <div className="text-[12px] font-bold text-black mt-0.5 text-left" style={{ direction: 'ltr', unicodeBidi: 'isolate' }}>
                      <span dir="rtl">{item.urduBase}</span>
                    </div>
                  )}
                </td>
                <td className="py-1.5 text-center whitespace-nowrap font-bold text-[12px]">
                  {item.qty} {item.unit}
                </td>
                <td className="py-1.5 text-right whitespace-nowrap font-bold text-[12px]">
                  {formatNumber(item.rate)}
                </td>
                <td className="py-1.5 text-right whitespace-nowrap font-extrabold text-[12px]">
                  {formatNumber(item.total)}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            {(hasKgItems || !hasPcsItems) && (
              <tr className="border-t border-dashed border-black font-bold text-[12px]">
                <td className="py-1 text-left">Total Weight:</td>
                <td className="py-1 text-center whitespace-nowrap">{formattedTotalWeight} KG</td>
                <td></td>
                <td></td>
              </tr>
            )}
            {hasPcsItems && (
              <tr className={`${hasKgItems ? '' : 'border-t border-dashed border-black '}font-bold text-[12px]`}>
                <td className="py-1 text-left">Total Pieces:</td>
                <td className="py-1 text-center whitespace-nowrap">{formattedTotalPieces} PCS</td>
                <td></td>
                <td></td>
              </tr>
            )}
          </tfoot>
        </table>

        {hasReturns && (
          <div className="border-y border-dashed border-black py-1 my-1.5 font-sans text-[11px]">
            <div className="font-black text-[11px] uppercase tracking-wide mb-1">
              RETURNED ITEMS (LESS)
            </div>
            <div className="divide-y divide-dotted divide-gray-400">
              {returnsSummary.returnedItems.map((ret, rIdx) => {
                const { englishName } = formatReceiptItemDisplay(ret);
                const unitLabel = getLineItemUnitLabel(ret);
                const qtyStr = formatReceiptReturnedQty(ret.returned_qty, unitLabel);
                return (
                  <div key={`${ret.product_id}-${rIdx}`} className="py-1">
                    <div className="font-extrabold text-[11.5px] leading-snug">{englishName}</div>
                    <div className="flex justify-between font-bold text-[10.5px]">
                      <span>Ret: {qtyStr} @ {formatReceiptAmount2(ret.unit_price)}</span>
                      <span className="font-black">-Rs. {formatReceiptAmount2(ret.return_amount)}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Totals Section */}
        <div className="space-y-1 text-[12px] pt-1 font-sans">
          <div className="flex justify-between">
            <span>Gross Subtotal:</span>
            <span className="font-semibold">Rs. {formatNumber(subtotal)}</span>
          </div>

          {discount > 0 && (
            <div className="flex justify-between text-gray-800">
              <span>Discount:</span>
              <span>-Rs. {formatNumber(discount)}</span>
            </div>
          )}

          {deliveryCharge > 0 && (
            <div className="flex justify-between text-gray-800">
              <span>Delivery / Freight:</span>
              <span>+Rs. {formatNumber(deliveryCharge)}</span>
            </div>
          )}

          <div className="border-t border-black pt-1 my-0.5"></div>

          {hasReturns ? (
            <>
              <div className="flex justify-between font-bold">
                <span>Gross Total:</span>
                <span>Rs. {formatReceiptAmount2(returnsSummary.grossTotal)}</span>
              </div>
              <div className="flex justify-between font-extrabold">
                <span>Less: Returned Amount:</span>
                <span>-Rs. {formatReceiptAmount2(returnsSummary.totalReturnedAmount)}</span>
              </div>
              <div className="flex justify-between font-extrabold text-[13px] py-0.5 border-t border-black mt-0.5 pt-1">
                <span>Net Total:</span>
                <span>Rs. {formatReceiptAmount2(returnsSummary.netTotalAfterReturn)}</span>
              </div>
            </>
          ) : (
            <div className="flex justify-between font-extrabold text-[13px] py-0.5">
              <span>NET PAYABLE:</span>
              <span>Rs. {formatNumber(netPayable)}</span>
            </div>
          )}

          <div className="border-b border-black pb-0.5 mb-1"></div>

          <div className="flex justify-between">
            <span>Cash Tendered:</span>
            <span>Rs. {formatNumber(cashTendered)}</span>
          </div>

          {isContraPaymentMethod(data.payment_method) && (() => {
            const { label } = resolveContraCounterparty(data, data.type === 'purchase' ? 'supplier' : 'customer');
            return (
              <div className="pt-1 border-t border-dashed border-gray-300">
                <div className="flex justify-between font-bold">
                  <span>Payment Method:</span>
                  <span>{String(data.payment_method).replace(/_/g, ' ')}</span>
                </div>
                {label && (
                  <div className="text-[11px] font-bold text-black mt-0.5">
                    {label}
                  </div>
                )}
              </div>
            );
          })()}

          {changeDue > 0 && (
            <div className="flex justify-between text-gray-800">
              <span>Change Due:</span>
              <span>Rs. {formatNumber(changeDue)}</span>
            </div>
          )}

          {balanceDue > 0 && (
            <div className="flex justify-between font-bold text-black">
              <span>Balance Due:</span>
              <span>Rs. {formatNumber(balanceDue)}</span>
            </div>
          )}
        </div>

        {/* Signatures */}
        <div className="flex justify-between items-end pt-6 pb-2 text-[10px]">
          <div className="text-center">
            <div className="text-gray-400 tracking-widest text-[9px]">....................</div>
            <div className="mt-0.5 font-medium">Customer Sign</div>
          </div>
          <div className="text-center">
            <div className="w-28 border-b-2 border-black mb-1"></div>
            <div className="font-bold">Authorized Sign</div>
          </div>
        </div>

        {/* Dotted Divider */}
        <div className="border-b border-dashed border-black my-2"></div>

        {/* Footer */}
        <div className="text-center space-y-1 mt-2">
          <p className="font-bold text-[11px]">Thank You For Your Business!</p>
          <p className="text-[10px] leading-relaxed font-sans px-1 text-center" dir="rtl">
            نوٹ: مال نہ ملنے کی صورت میں 15 دن میں رابطہ کریں اس کے بعد کمپنی ذمہ دار نہیں ہوگی۔ شکریہ
          </p>
          <p className="text-[9.5px] text-gray-900 tracking-tight">
            * This software is manufactured by PENTACORE SOLUTION  *
          </p>
        </div>
      </div>
    </div>
  );
};

export default ThermalReceipt80mm;
