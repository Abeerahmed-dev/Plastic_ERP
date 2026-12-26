import { forwardRef } from 'react';
import { createPortal } from 'react-dom';
import { getUrduProductName } from '../../utils/bilingual';
import {
  formatReceiptAmount2,
  formatReceiptItemDisplay,
  formatReceiptReturnedQty,
  getNextSequentialBillNumber,
  resolveReceiptReturnsSummary,
} from '../../utils/printThermal';
import { computeUnitTotals, getLineItemUnitLabel } from '../../utils/productUnit';
import { formatCounterpartyLabel } from '../../utils/contraFormatters';

interface ReceiptProps {
  invoice: any;
  items: any[];
  cashierName: string;
  customerName?: string;
  isDuplicate?: boolean;
}

export const ReceiptPrinter = forwardRef<HTMLDivElement, ReceiptProps>(
  ({ invoice, items, cashierName, customerName, isDuplicate = false }, ref) => {
    if (!invoice) return null;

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
    const totalAmount = Number(invoice.total_amount || 0);
    const returnsSummary = resolveReceiptReturnsSummary(invoice);
    const hasReturns = returnsSummary.hasReturns;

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

    const paymentMethod = String(invoice.payment_method || invoice.paymentMethod || 'CASH').toUpperCase();
    const isSplit = paymentMethod === 'SPLIT' || (Number(invoice.split_cash_amount) > 0 && Number(invoice.split_bank_amount) > 0);
    const isBank = !isSplit && (paymentMethod === 'BANK' || paymentMethod === 'BANK_TRANSFER' || !!invoice.bank_name);
    const isCheque = !isSplit && paymentMethod === 'CHEQUE';
    const isDirectToSupplier = !isSplit && paymentMethod === 'DIRECT_TO_SUPPLIER';
    const bankNameStr = '';
    const supplierCounterpartyLabel = formatCounterpartyLabel(
      invoice.counterparty_name || invoice.supplier_name,
      invoice.counterparty_city ?? invoice.supplier_city
    );

    const splitCash = Number(invoice.split_cash_amount ?? invoice.cash_tendered ?? 0);
    const splitBank = Number(invoice.split_bank_amount ?? 0);

    const paidAmount = Number(invoice.paid_amount ?? invoice.amount_paid ?? 0);
    const effectiveTotal = hasReturns ? returnsSummary.netTotalAfterReturn : totalAmount;
    const cashTendered = isSplit ? splitCash : (isBank || isCheque || isDirectToSupplier ? paidAmount : Number(invoice.cash_tendered ?? paidAmount));
    const balanceDue = Number(invoice.balance_due ?? Math.max(0, effectiveTotal - paidAmount));
    const changeReturn = isBank || isCheque || isDirectToSupplier ? 0 : Number(invoice.change_returned ?? Math.max(0, (isSplit ? (splitCash + splitBank) : cashTendered) - effectiveTotal));

    const receiptContent = (
      <div
        ref={ref}
        id="thermal-pos-receipt"
        className="hidden print:block bg-white text-black p-1 font-mono text-xs leading-snug w-[75mm] max-w-[75mm] mx-auto"
        style={{ width: '75mm', maxWidth: '75mm', height: 'fit-content', backgroundColor: '#ffffff', color: '#000000', colorScheme: 'light' }}
      >
        <style>{`
          @media print {
            @page {
              size: 75mm auto;
              margin: 0mm !important;
            }
            html, html.dark, body, html.dark body {
              margin: 0 !important;
              padding: 0 !important;
              background: #ffffff !important;
              background-color: #ffffff !important;
              color: #000000 !important;
              color-scheme: light !important;
              width: 75mm !important;
              height: auto !important;
              min-height: 0 !important;
              max-height: fit-content !important;
              overflow: visible !important;
            }
            #root {
              display: none !important;
            }
            #thermal-pos-receipt {
              display: block !important;
              position: static !important;
              width: 75mm !important;
              max-width: 75mm !important;
              height: auto !important;
              min-height: 0 !important;
              max-height: fit-content !important;
              padding: 1.5mm 2mm !important;
              margin: 0 auto !important;
              box-sizing: border-box !important;
              color: #000000 !important;
              background: #ffffff !important;
              page-break-after: avoid !important;
              page-break-inside: avoid !important;
              break-after: avoid !important;
              break-inside: avoid !important;
            }
          }
        `}</style>

        {/* Header Branding */}
        <div className="text-center mb-1 flex flex-col items-center justify-center">
          <h1 className="font-black text-sm tracking-wide uppercase mb-1">SABIR PLASTIC STORE</h1>

          {/* Address & Phones Box */}
          <div className="w-full border-2 border-black rounded-sm py-0.5 px-1 mb-1 text-center">
            <p className="text-[9.5px] font-bold text-black leading-tight">Tower Market, Hyderabad</p>
            <div className="text-[8px] font-bold text-black leading-tight tracking-tight mt-0.5 inline-flex items-center justify-center flex-wrap gap-x-1">
              <span>022-2612107</span>
              <span>|</span>
              {['0333-0395916', '0333-0696653'].map((num, idx) => (
                <span key={num} className="inline-flex items-center gap-1">
                  {idx > 0 && <span>|</span>}
                  <span className="inline-flex items-center gap-0.5">
                    <svg viewBox="0 0 24 24" className="w-2.5 h-2.5 shrink-0 text-black" fill="currentColor" aria-label="WhatsApp">
                      <path d="M12.031 2c-5.516 0-9.969 4.453-9.969 9.969 0 1.766.469 3.484 1.344 5l-1.406 5.156 5.281-1.375c1.469.797 3.109 1.219 4.75 1.219 5.516 0 9.969-4.453 9.969-9.969S17.547 2 12.031 2zm5.813 14.125c-.25.703-1.438 1.344-2 1.422-.531.078-1.203.109-1.938-.125-.453-.141-1.031-.328-1.766-.641-3.094-1.344-5.109-4.469-5.266-4.672-.156-.203-1.266-1.688-1.266-3.219s.797-2.281 1.078-2.594c.281-.313.609-.391.813-.391.203 0 .406 0 .594.016.188.016.438-.078.688.516.25.609.859 2.094.938 2.25.078.156.125.344.031.547-.094.203-.156.328-.313.5-.156.172-.328.391-.469.531-.156.156-.328.328-.141.641.188.313.844 1.391 1.813 2.25 1.25 1.109 2.297 1.453 2.609 1.609.313.156.5.125.688-.078.188-.203.797-.922 1.016-1.234.219-.313.422-.266.719-.156.297.109 1.875.891 2.188 1.047.313.156.516.234.594.359.078.125.078.734-.172 1.438z" />
                    </svg>
                    <span>{num}</span>
                  </span>
                </span>
              ))}
            </div>
          </div>

          {/* Sale Bill / Original Bar (SVG ensures 100% solid black background with crisp white text) */}
          <svg width="100%" height="22" viewBox="0 0 200 22" style={{ display: 'block', width: '100%', height: '22px', marginBottom: '4px', overflow: 'hidden' }}>
            <rect x="0.75" y="0.75" width="198.5" height="20.5" fill="#ffffff" stroke="#000000" strokeWidth="1.5" />
            <rect x="0" y="0" width="105" height="22" fill="#000000" />
            <text x="52.5" y="15" fill="#ffffff" fontFamily="Arial, Helvetica, sans-serif" fontWeight="900" fontSize="10.5" textAnchor="middle" letterSpacing="0.5">
              {isRefund ? 'REFUND BILL' : 'SALE BILL'}
            </text>
            <line x1="105" y1="0" x2="105" y2="22" stroke="#000000" strokeWidth="1.5" />
            <text x="152.5" y="15" fill="#000000" fontFamily="Arial, Helvetica, sans-serif" fontWeight="900" fontSize={isDuplicate ? 9 : 9.5} textAnchor="middle">
              {isDuplicate ? 'Duplicate' : 'Original'}
            </text>
          </svg>
        </div>

        {/* Invoice Metadata */}
        <div className="mb-2 border-y border-dashed border-black py-1.5 text-[12px] space-y-0.5 font-sans">
          <div className="flex justify-between">
            <span className="font-semibold">Bill No:</span>
            <span className="font-black text-sm">{billNumber}</span>
          </div>
          <div className="flex justify-between">
            <span>Date:</span>
            <span>{invoiceDate}</span>
          </div>
          <div className="flex justify-between">
            <span>Customer:</span>
            <span className="font-semibold">{customerName || invoice.walk_in_customer_name || invoice.customer_name || 'Walk-in Customer'}</span>
          </div>
          {invoice.transport && String(invoice.transport).trim() !== '' && (
            <div className="flex justify-between">
              <span>Transport:</span>
              <span className="font-semibold">{invoice.transport}</span>
            </div>
          )}
          <div className="flex justify-between">
            <span>Cashier:</span>
            <span>{cashierName}</span>
          </div>
        </div>

        {/* Line Items Table */}
        <table className="w-full mb-2 text-[12px] font-sans">
          <thead>
            <tr className="border-b border-black text-left font-bold">
              <th className="py-1 text-left">Item / نام</th>
              <th className="py-1 text-center">Qty</th>
              <th className="py-1 text-right">Rate</th>
              <th className="py-1 text-right">Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-dotted divide-gray-300">
            {items.map((item, idx) => {
              const isItemReturn = item.isReturn || item.quantity < 0;
              const displayQty = isItemReturn ? -Math.abs(item.quantity) : item.quantity;
              const lineTotal = displayQty * item.unit_price;
              const { baseName, englishName } = formatReceiptItemDisplay(item);

              const urduBase = getUrduProductName(baseName, item.name_urdu || item.product_name_urdu, item.category);

              return (
                <tr key={idx} className="align-top">
                  <td className="py-1.5 pr-1 break-words">
                    <div className="font-extrabold text-[13px] leading-snug">
                      {isItemReturn ? `[REFUND] ${englishName}` : englishName}
                    </div>
                    {urduBase && (
                      <div className="text-[12px] font-bold text-black font-sans leading-tight mt-0.5 text-left" style={{ direction: 'ltr', unicodeBidi: 'isolate' }}>
                        <span dir="rtl">{urduBase}</span>
                      </div>
                    )}
                  </td>
                  <td className="py-1.5 text-center whitespace-nowrap font-bold text-[12px]">
                    {displayQty} {getLineItemUnitLabel(item)}
                  </td>
                  <td className="py-1.5 text-right whitespace-nowrap font-bold text-[12px]">{Number(item.unit_price).toLocaleString()}</td>
                  <td className="py-1.5 text-right font-extrabold whitespace-nowrap text-[12px]">{lineTotal.toLocaleString()}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            {(hasKgItems || !hasPcsItems) && (
              <tr className="border-t border-dashed border-black font-bold text-[11px]">
                <td className="py-1 text-left">Total Weight:</td>
                <td className="py-1 text-center whitespace-nowrap">{formattedTotalWeight} KG</td>
                <td></td>
                <td></td>
              </tr>
            )}
            {hasPcsItems && (
              <tr className={`${hasKgItems ? '' : 'border-t border-dashed border-black '}font-bold text-[11px]`}>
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

        {/* Financial Summary */}
        <div className="pt-1 mb-2 text-[11px] space-y-0.5">
          {isDuplicate ? (
            <>
              {slipCharges > 0 && (
                <div className="flex justify-between text-gray-800">
                  <span>Slip Charges / پرچی چارجز:</span>
                  <span>+ Rs. {slipCharges.toLocaleString()}</span>
                </div>
              )}
              {hasReturns ? (
                <>
                  <div className="flex justify-between font-bold border-t border-dashed border-black pt-1">
                    <span>Gross Total:</span>
                    <span>Rs. {formatReceiptAmount2(returnsSummary.grossTotal)}</span>
                  </div>
                  <div className="flex justify-between font-extrabold">
                    <span>Less: Returned Amount:</span>
                    <span>-Rs. {formatReceiptAmount2(returnsSummary.totalReturnedAmount)}</span>
                  </div>
                  <div className="flex justify-between font-extrabold text-sm border-t border-b border-black py-1 my-1">
                    <span>Net Total:</span>
                    <span>Rs. {formatReceiptAmount2(returnsSummary.netTotalAfterReturn)}</span>
                  </div>
                </>
              ) : (
                <div className="flex justify-between font-extrabold text-sm border-t border-b border-black py-1 my-1">
                  <span>TOTAL / کل رقم:</span>
                  <span>Rs. {Math.abs(totalAmount).toLocaleString()}</span>
                </div>
              )}
            </>
          ) : (
            <>
              <div className="flex justify-between">
                <span>Gross Subtotal / کل رقم:</span>
                <span>Rs. {subtotal.toLocaleString()}</span>
              </div>
              {discount > 0 && (
                <div className="flex justify-between text-gray-800">
                  <span>Discount / رعایت:</span>
                  <span>- Rs. {discount.toLocaleString()}</span>
                </div>
              )}
              {deliveryCharge > 0 && (
                <div className="flex justify-between text-gray-800">
                  <span>Delivery / ڈلیوری:</span>
                  <span>+ Rs. {deliveryCharge.toLocaleString()}</span>
                </div>
              )}
              {slipCharges > 0 && (
                <div className="flex justify-between text-gray-800">
                  <span>Slip Charges / پرچی چارجز:</span>
                  <span>+ Rs. {slipCharges.toLocaleString()}</span>
                </div>
              )}
              {hasReturns ? (
                <>
                  <div className="flex justify-between font-bold border-t border-dashed border-black pt-1">
                    <span>Gross Total:</span>
                    <span>Rs. {formatReceiptAmount2(returnsSummary.grossTotal)}</span>
                  </div>
                  <div className="flex justify-between font-extrabold">
                    <span>Less: Returned Amount:</span>
                    <span>-Rs. {formatReceiptAmount2(returnsSummary.totalReturnedAmount)}</span>
                  </div>
                  <div className="flex justify-between font-extrabold text-sm border-t border-b border-black py-1 my-1">
                    <span>Net Total:</span>
                    <span>Rs. {formatReceiptAmount2(returnsSummary.netTotalAfterReturn)}</span>
                  </div>
                </>
              ) : (
                <div className="flex justify-between font-extrabold text-sm border-t border-b border-black py-1 my-1">
                  <span>{isRefund ? 'REFUND DUE / قابل واپسی:' : 'NET PAYABLE / خالص قابل ادا:'}</span>
                  <span>Rs. {Math.abs(totalAmount).toLocaleString()}</span>
                </div>
              )}
              {!isRefund && (
                <>
                  {isSplit ? (
                    <>
                      <div className="flex justify-between font-semibold text-gray-800">
                        <span>Payment Mode / طریقہ:</span>
                        <span className="font-bold">Split Payment / مشترکہ</span>
                      </div>
                      <div className="flex justify-between font-semibold">
                        <span>Cash Paid / نقد وصول:</span>
                        <span className="font-bold">Rs. {splitCash.toLocaleString()}</span>
                      </div>
                      <div className="flex justify-between font-semibold">
                        <span>Bank Transfer{bankNameStr} / بینک:</span>
                        <span className="font-bold">Rs. {splitBank.toLocaleString()}</span>
                      </div>
                    </>
                  ) : isBank ? (
                    <div className="flex justify-between font-semibold">
                      <span>Bank Transfer{bankNameStr} / بینک ٹرانسفر:</span>
                      <span>Rs. {paidAmount.toLocaleString()}</span>
                    </div>
                  ) : isCheque ? (
                    <div className="flex justify-between font-semibold">
                      <span>Cheque Payment{bankNameStr} / چیک وصول:</span>
                      <span>Rs. {paidAmount.toLocaleString()}</span>
                    </div>
                  ) : isDirectToSupplier ? (
                    <div>
                      <div className="flex justify-between font-semibold">
                        <span>DIRECT TO SUPPLIER / سپلائر ادائیگی:</span>
                        <span>Rs. {paidAmount.toLocaleString()}</span>
                      </div>
                      {supplierCounterpartyLabel && (
                        <div className="text-[11px] font-bold text-black mt-0.5">
                          {supplierCounterpartyLabel}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="flex justify-between font-semibold">
                      <span>Cash Tendered / نقد وصول:</span>
                      <span>Rs. {cashTendered.toLocaleString()}</span>
                    </div>
                  )}
                  {changeReturn > 0 && (
                    <div className="flex justify-between font-extrabold text-[12px] bg-gray-100 px-1 py-0.5 my-0.5 border border-dashed border-black">
                      <span>Change Due / بقایا واپسی:</span>
                      <span>Rs. {changeReturn.toLocaleString()}</span>
                    </div>
                  )}
                  {balanceDue > 0 && (
                    <div className="flex justify-between font-extrabold text-[12px] border-t border-dashed border-black pt-1 mt-0.5">
                      <span>Balance Due / باقی رقم:</span>
                      <span>Rs. {balanceDue.toLocaleString()}</span>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>

        {/* Footer Notes & Urdu Term */}
        <div className="text-center text-[9px] mt-1.5 pt-1.5 border-t border-dashed border-black space-y-0.5">
          <p className="font-bold text-[9px]">Thank You For Your Business!</p>
          <p className="text-[10px] font-bold text-black leading-tight font-sans" dir="rtl">
            نوٹ: مال نہ ملنے کی صورت میں 15 دن میں رابطہ کریں اس کے بعد کمپنی ذمہ دار نہیں ہوگی۔ شکریہ
          </p>
          <p className="text-[8px] text-gray-900">
            * This software is manufactured by PENTACORE SOLUTION *
          </p>
        </div>
      </div>
    );

    return createPortal(receiptContent, document.body);
  }
);

ReceiptPrinter.displayName = 'ReceiptPrinter';

