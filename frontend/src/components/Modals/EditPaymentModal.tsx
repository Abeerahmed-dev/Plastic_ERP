import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { X, Loader2, AlertCircle, Save } from 'lucide-react';
import { bankAccountsService } from '../../services/bank-accounts.service';
import { getCustomers } from '../../services/customers.service';
import { getSuppliers } from '../../services/suppliers.service';
import { paymentsService } from '../../services/payments.service';
import { supplierPaymentsService } from '../../services/supplier-payments.service';
import { formatContraNotes, formatCounterpartyLabel } from '../../utils/contraFormatters';
import { invalidateCustomerPaymentQueries, invalidateSupplierPaymentQueries } from '../../utils/querySync';
import { erpSyncBus } from '../../utils/erpSyncBus';
import { toast } from '../../utils/toast';

export interface EditPaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
  entityType: 'customer' | 'supplier';
  entityId: string;
  entityName?: string;
  payment: {
    id: string;
    source_id?: string;
    reference_no?: string;
    reference?: string;
    date: string;
    type: string;
    debit?: number;
    credit?: number;
    amount?: number;
    payment_method?: string | null;
    notes?: string | null;
    bank_account_id?: string | null;
    contra_supplier_id?: string | null;
    contra_customer_id?: string | null;
    counterparty_name?: string | null;
    counterparty_city?: string | null;
    supplier_name?: string | null;
    supplier_city?: string | null;
    customer_name?: string | null;
    customer_city?: string | null;
    cheque_number?: string | null;
    cheque_bank_name?: string | null;
    cheque_due_date?: string | null;
    cheque_status?: string | null;
    purchase_invoice_id?: string | null;
    invoice_id?: string | null;
  } | null;
}

function toDateInputValue(val?: string | Date | null): string {
  if (!val) return new Date().toISOString().split('T')[0];
  const d = new Date(val);
  if (isNaN(d.getTime())) return String(val).slice(0, 10);
  return d.toISOString().split('T')[0];
}

export const EditPaymentModal: React.FC<EditPaymentModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  entityType,
  entityId,
  entityName,
  payment,
}) => {
  const qc = useQueryClient();
  const isSupplier = entityType === 'supplier';
  const targetId = payment?.source_id || payment?.id || '';

  const [paymentDate, setPaymentDate] = useState<string>('');
  const [amount, setAmount] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<string>('CASH');
  const [bankAccountId, setBankAccountId] = useState<string>('');
  const [counterpartyId, setCounterpartyId] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [chequeNumber, setChequeNumber] = useState<string>('');
  const [chequeBankName, setChequeBankName] = useState<string>('');
  const [chequeDueDate, setChequeDueDate] = useState<string>('');
  const [chequeStatus, setChequeStatus] = useState<string>('PENDING');
  const [serverError, setServerError] = useState<string | null>(null);

  const { data: fullPayment, isLoading: isLoadingDetail } = useQuery({
    queryKey: ['payment-edit-detail', entityType, targetId],
    queryFn: async () => {
      try {
        return isSupplier
          ? await supplierPaymentsService.getPayment(targetId)
          : await paymentsService.getPayment(targetId);
      } catch {
        return null;
      }
    },
    enabled: isOpen && Boolean(targetId),
  });

  const { data: bankAccounts = [] } = useQuery({
    queryKey: ['bank-accounts'],
    queryFn: bankAccountsService.getBankAccounts,
    enabled: isOpen,
  });

  const { data: customersRes } = useQuery({
    queryKey: ['customers', 'all-for-payment'],
    queryFn: () => getCustomers({ page: 1, limit: 5000 }),
    enabled: isOpen && isSupplier,
  });

  const { data: suppliersRes } = useQuery({
    queryKey: ['suppliers', 'all-for-payment'],
    queryFn: () => getSuppliers({ limit: 5000 }),
    enabled: isOpen && !isSupplier,
  });

  const customers = customersRes?.data || [];
  const suppliers = suppliersRes?.data || [];

  useEffect(() => {
    if (!isOpen || !payment) return;
    const src = fullPayment || payment;
    const rawAmt = src.amount ?? (isSupplier ? payment.debit : payment.credit) ?? 0;
    const rawMethod = String(src.payment_method || payment.payment_method || 'CASH').toUpperCase();
    const normalizedMethod =
      rawMethod === 'BANK' && isSupplier ? 'BANK_TRANSFER' : rawMethod;

    const cpId = isSupplier
      ? (src.contra_customer_id || payment.contra_customer_id || '')
      : (src.contra_supplier_id || payment.contra_supplier_id || '');
    const cpName = isSupplier
      ? (src.counterparty_name || src.customer_name || payment.counterparty_name || payment.customer_name)
      : (src.counterparty_name || src.supplier_name || payment.counterparty_name || payment.supplier_name);
    const cpCity = isSupplier
      ? (src.counterparty_city ?? src.customer_city ?? payment.counterparty_city ?? payment.customer_city)
      : (src.counterparty_city ?? src.supplier_city ?? payment.counterparty_city ?? payment.supplier_city);

    const cleanedNote =
      formatContraNotes(src.notes ?? payment.notes, normalizedMethod, cpName, cpCity) || '';

    setPaymentDate(toDateInputValue(src.payment_date || src.date || payment.date));
    setAmount(String(Number(rawAmt) || 0));
    setPaymentMethod(normalizedMethod);
    setBankAccountId(src.bank_account_id || '');
    setCounterpartyId(cpId || '');
    setNotes(cleanedNote);
    setChequeNumber(src.cheque_number || '');
    setChequeBankName(src.cheque_bank_name || '');
    setChequeDueDate(toDateInputValue(src.cheque_due_date || src.payment_date || payment.date));
    setChequeStatus(src.cheque_status || 'CLEARED');
    setServerError(null);
  }, [isOpen, payment, fullPayment, isSupplier]);

  const mutation = useMutation({
    mutationFn: async () => {
      const numericAmount = Math.round(Number(amount || 0) * 100) / 100;
      if (!numericAmount || numericAmount <= 0) {
        throw new Error('Amount must be greater than 0.');
      }

      const methodUpper = paymentMethod.toUpperCase();
      const isCheque = methodUpper === 'CHEQUE' || methodUpper === 'PDC';
      const isContra = methodUpper === 'DIRECT_TO_SUPPLIER' || methodUpper === 'CONTRA_CUSTOMER';
      const isCash = methodUpper === 'CASH';

      if (!isCash && !isContra && !isCheque && !bankAccountId) {
        throw new Error('Please select a Bank Account.');
      }
      if (isContra && !counterpartyId) {
        throw new Error(
          isSupplier ? 'Please select the counterparty Customer.' : 'Please select the target Supplier.'
        );
      }

      const oldAmt = Number(
        (fullPayment?.amount ?? payment?.amount ?? (isSupplier ? payment?.debit : payment?.credit)) || 0
      );
      const oldMethod = String(fullPayment?.payment_method || payment?.payment_method || '').toUpperCase();

      if (isSupplier) {
        const chosenCust = customers.find((c: any) => c.id === counterpartyId);
        const res = await supplierPaymentsService.updatePayment(
          targetId,
          {
            payment_date: paymentDate,
            amount: numericAmount,
            payment_method: methodUpper,
            bank_account_id: isCash || isContra ? null : (bankAccountId || null),
            contra_customer_id: isContra ? (counterpartyId || null) : null,
            notes: notes.trim() || null,
            cheque_number: isCheque ? chequeNumber || null : null,
            cheque_bank_name: isCheque ? chequeBankName || null : null,
            cheque_due_date: isCheque ? chequeDueDate || null : null,
            cheque_status: isCheque ? chequeStatus : 'CLEARED',
          },
          {
            supplier_id: entityId,
            reference_no: payment?.reference_no || payment?.reference || null,
            old_amount: oldAmt,
            old_method: oldMethod,
            old_contra_customer_id:
              fullPayment?.contra_customer_id || payment?.contra_customer_id || null,
            counterparty_name: chosenCust?.name || payment?.counterparty_name || null,
            counterparty_city: chosenCust?.city || payment?.counterparty_city || null,
          }
        );
        return { res, counterpartyIdToInvalidate: counterpartyId || payment?.contra_customer_id || null };
      } else {
        const chosenSupp = suppliers.find((s: any) => s.id === counterpartyId);
        const res = await paymentsService.updatePayment(
          targetId,
          {
            payment_date: paymentDate,
            amount: numericAmount,
            payment_method: methodUpper,
            bank_account_id: isCash || isContra ? null : (bankAccountId || null),
            supplier_id: isContra ? (counterpartyId || null) : null,
            notes: notes.trim() || null,
            cheque_number: isCheque ? chequeNumber || null : null,
            cheque_bank_name: isCheque ? chequeBankName || null : null,
            cheque_due_date: isCheque ? chequeDueDate || null : null,
            cheque_status: isCheque ? chequeStatus : 'CLEARED',
          },
          {
            customer_id: entityId,
            reference_no: payment?.reference_no || payment?.reference || null,
            old_amount: oldAmt,
            old_method: oldMethod,
            old_contra_supplier_id:
              fullPayment?.contra_supplier_id || payment?.contra_supplier_id || null,
            counterparty_name: chosenSupp?.name || payment?.counterparty_name || null,
            counterparty_city: chosenSupp?.city || payment?.counterparty_city || null,
          }
        );
        return { res, counterpartyIdToInvalidate: counterpartyId || payment?.contra_supplier_id || null };
      }
    },
    onSuccess: async (data) => {
      if (isSupplier) {
        await invalidateSupplierPaymentQueries(qc);
        await qc.invalidateQueries({ queryKey: ['suppliers', entityId, 'statement'] });
        if (data?.counterpartyIdToInvalidate) {
          await qc.invalidateQueries({ queryKey: ['customers', data.counterpartyIdToInvalidate, 'statement'] });
          await invalidateCustomerPaymentQueries(qc);
        }
      } else {
        await invalidateCustomerPaymentQueries(qc);
        await qc.invalidateQueries({ queryKey: ['customers', entityId, 'statement'] });
        if (data?.counterpartyIdToInvalidate) {
          await qc.invalidateQueries({ queryKey: ['suppliers', data.counterpartyIdToInvalidate, 'statement'] });
          await invalidateSupplierPaymentQueries(qc);
        }
      }
      erpSyncBus.emit('payment');
      if (data?.res?._offline_queued) {
        toast.warning('Offline mode: Payment edit queued for sync and ledger recalculated.');
      } else {
        toast.success('Payment updated and balances reconciled.');
      }
      onSuccess?.();
      onClose();
    },
    onError: (err: any) => {
      setServerError(err?.response?.data?.error || err?.message || 'Failed to update payment');
    },
  });

  if (!isOpen || !payment) return null;

  const isContra = paymentMethod === 'CONTRA_CUSTOMER' || paymentMethod === 'DIRECT_TO_SUPPLIER';
  const isCheque = paymentMethod === 'CHEQUE' || paymentMethod === 'PDC';
  const showBankSelector = !isContra && paymentMethod !== 'CASH';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4">
      <div
        className="w-full max-w-lg rounded-2xl bg-white dark:bg-[#161925] shadow-2xl border border-slate-200 dark:border-[#23283B] overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-payment-modal-title"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 dark:border-[#23283B]">
          <div>
            <h2 id="edit-payment-modal-title" className="text-lg font-bold text-slate-900 dark:text-white">
              Edit Payment ({payment.reference_no || payment.reference})
            </h2>
            {entityName && (
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {isSupplier ? 'Party' : 'Customer'}: {entityName}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            setServerError(null);
            mutation.mutate();
          }}
          className="p-6 space-y-4 max-h-[80vh] overflow-y-auto"
        >
          {isLoadingDetail && (
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              Loading full payment details...
            </div>
          )}

          {serverError && (
            <div className="rounded-lg bg-red-50 border border-red-200 p-3 text-xs font-medium text-red-700 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{serverError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Payment Date
              </label>
              <input
                type="date"
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121520] px-3 py-2 text-sm text-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Amount (Rs.)
              </label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121520] px-3 py-2 text-sm font-mono font-bold text-slate-900 dark:text-white"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Payment Method
            </label>
            <select
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121520] px-3 py-2 text-sm text-slate-900 dark:text-white"
            >
              <option value="CASH">Cash in Drawer</option>
              <option value={isSupplier ? 'BANK_TRANSFER' : 'BANK'}>Bank Transfer</option>
              <option value="CHEQUE">Cheque / PDC</option>
              {isSupplier && <option value="CONTRA_CUSTOMER">Contra Customer (Tripartite)</option>}
              {!isSupplier && <option value="DIRECT_TO_SUPPLIER">Direct to Supplier (Tripartite)</option>}
            </select>
          </div>

          {isContra && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isSupplier ? 'Counterparty Customer' : 'Target Supplier'}
              </label>
              <select
                value={counterpartyId}
                onChange={(e) => setCounterpartyId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121520] px-3 py-2 text-sm text-slate-900 dark:text-white"
              >
                <option value="">Select {isSupplier ? 'Customer' : 'Supplier'}...</option>
                {(isSupplier ? customers : suppliers).map((p: any) => (
                  <option key={p.id} value={p.id}>
                    {formatCounterpartyLabel(p.name, p.city) || p.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {showBankSelector && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isSupplier ? 'Source Bank Account' : 'Destination Bank Account'}
              </label>
              <select
                value={bankAccountId}
                onChange={(e) => setBankAccountId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121520] px-3 py-2 text-sm text-slate-900 dark:text-white"
              >
                <option value="">Select Bank Account...</option>
                {bankAccounts.map((acc: any) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.bank_name} — {acc.account_title} (Rs. {Number(acc.current_balance || 0).toLocaleString()})
                  </option>
                ))}
              </select>
            </div>
          )}

          {isCheque && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-xl bg-slate-50 dark:bg-[#121520] border border-slate-200 dark:border-slate-700">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Cheque Number
                </label>
                <input
                  type="text"
                  value={chequeNumber}
                  onChange={(e) => setChequeNumber(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#161925] px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Due Date
                </label>
                <input
                  type="date"
                  value={chequeDueDate}
                  onChange={(e) => setChequeDueDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#161925] px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Bank Name
                </label>
                <input
                  type="text"
                  value={chequeBankName}
                  onChange={(e) => setChequeBankName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#161925] px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Cheque Status
                </label>
                <select
                  value={chequeStatus}
                  onChange={(e) => setChequeStatus(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#161925] px-2.5 py-1.5 text-xs"
                >
                  <option value="PENDING">PENDING</option>
                  <option value="CLEARED">CLEARED</option>
                  <option value="BOUNCED">BOUNCED</option>
                </select>
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Remarks / Notes
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional memo or reference..."
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121520] px-3 py-2 text-sm text-slate-900 dark:text-white"
            />
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100 dark:border-[#23283B]">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121520] text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={mutation.isPending}
              className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-sm font-bold text-slate-950 shadow-sm disabled:opacity-50 cursor-pointer"
            >
              {mutation.isPending ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Saving...
                </>
              ) : (
                <>
                  <Save className="w-4 h-4" />
                  Save Changes
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
