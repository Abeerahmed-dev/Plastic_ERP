import React, { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Trash2, X, Loader2 } from 'lucide-react';
import { purchasesService } from '../../services/purchases.service';
import { supplierPaymentsService } from '../../services/supplier-payments.service';
import { paymentsService } from '../../services/payments.service';
import { isContraPaymentMethod, resolveContraCounterparty } from '../../utils/contraFormatters';
import {
  invalidateCustomerPaymentQueries,
  invalidatePurchaseQueries,
  invalidateSupplierPaymentQueries,
} from '../../utils/querySync';
import { erpSyncBus } from '../../utils/erpSyncBus';
import { toast } from '../../utils/toast';

export interface DeleteTransactionConfirmModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
  entityType: 'customer' | 'supplier';
  entityId: string;
  entityName?: string;
  entry: {
    id: string;
    source_id?: string;
    type: string;
    reference_no?: string;
    reference: string;
    debit: number;
    credit: number;
    payment_method?: string | null;
    notes?: string | null;
    contra_supplier_id?: string | null;
    contra_customer_id?: string | null;
    counterparty_name?: string | null;
    counterparty_city?: string | null;
    supplier_name?: string | null;
    supplier_city?: string | null;
    customer_name?: string | null;
    customer_city?: string | null;
  } | null;
}

export const DeleteTransactionConfirmModal: React.FC<DeleteTransactionConfirmModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  entityType,
  entityId,
  entityName,
  entry,
}) => {
  const qc = useQueryClient();
  const [isDeleting, setIsDeleting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!isOpen || !entry) return null;

  const isPurchaseBill = entityType === 'supplier' && entry.type === 'INVOICE';
  const targetId = entry.source_id || entry.id;
  const refNo = entry.reference_no || entry.reference;
  const amount = isPurchaseBill
    ? Number(entry.credit || 0)
    : Number(entityType === 'supplier' ? entry.debit || entry.credit || 0 : entry.credit || entry.debit || 0);
  const isContra = isContraPaymentMethod(entry.payment_method);
  const { label: contraLabel } = resolveContraCounterparty(entry, entityType);

  const handleConfirmDelete = async () => {
    if (isDeleting) return;
    setErrorMsg(null);
    setIsDeleting(true);

    try {
      let offlineQueued = false;

      if (isPurchaseBill) {
        const res = await purchasesService.deleteInvoice(targetId, {
          supplier_id: entityId,
          reference_no: refNo,
          voidReason: `Deleted ${refNo} from Party Ledger`,
        });
        offlineQueued = Boolean(res?._offline_queued);
        await invalidatePurchaseQueries(qc);
        await qc.invalidateQueries({ queryKey: ['suppliers', entityId, 'statement'] });
        erpSyncBus.emit('purchase');
      } else if (entityType === 'supplier') {
        const res = await supplierPaymentsService.deletePayment(targetId, {
          supplier_id: entityId,
          reference_no: refNo,
          old_amount: amount,
          old_method: entry.payment_method,
          contra_customer_id: entry.contra_customer_id || null,
        });
        offlineQueued = Boolean(res?._offline_queued);
        await invalidateSupplierPaymentQueries(qc);
        await qc.invalidateQueries({ queryKey: ['suppliers', entityId, 'statement'] });
        const cpId = res?.contra_customer_id || entry.contra_customer_id;
        if (cpId) {
          await qc.invalidateQueries({ queryKey: ['customers', cpId, 'statement'] });
          await invalidateCustomerPaymentQueries(qc);
        }
        erpSyncBus.emit('payment');
      } else {
        const res = await paymentsService.deletePayment(targetId, {
          customer_id: entityId,
          reference_no: refNo,
          old_amount: amount,
          old_method: entry.payment_method,
          contra_supplier_id: entry.contra_supplier_id || null,
        });
        offlineQueued = Boolean(res?._offline_queued);
        await invalidateCustomerPaymentQueries(qc);
        await qc.invalidateQueries({ queryKey: ['customers', entityId, 'statement'] });
        const cpId = res?.contra_supplier_id || entry.contra_supplier_id;
        if (cpId) {
          await qc.invalidateQueries({ queryKey: ['suppliers', cpId, 'statement'] });
          await invalidateSupplierPaymentQueries(qc);
        }
        erpSyncBus.emit('payment');
      }

      if (offlineQueued) {
        toast.warning('Offline mode: Delete queued for sync and ledger recalculated.');
      } else {
        toast.success(
          isPurchaseBill
            ? `${refNo} deleted, stock reversed, and ledger recalculated.`
            : `${refNo} deleted and balances reconciled.`
        );
      }

      onSuccess?.();
      onClose();
    } catch (err: any) {
      const msg =
        err?.response?.data?.message ||
        err?.response?.data?.error ||
        err?.message ||
        'Failed to delete transaction';
      setErrorMsg(msg);
      toast.error(msg);
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/65 backdrop-blur-xs p-4">
      <div
        className="w-full max-w-md rounded-2xl bg-white dark:bg-[#161925] shadow-2xl border border-red-200 dark:border-rose-900/60 overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-tx-title"
      >
        <div className="flex items-center justify-between px-5 py-4 bg-gradient-to-r from-red-600 to-rose-600 text-white">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-5 h-5" />
            <h3 id="delete-tx-title" className="text-base font-bold">
              Delete {isPurchaseBill ? 'Purchase Bill' : 'Payment'} ({refNo})
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isDeleting}
            className="rounded-lg p-1 text-white/80 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-sm text-slate-700 dark:text-slate-300">
          <p>
            Are you sure you want to delete{' '}
            <span className="font-mono font-bold text-slate-900 dark:text-white">{refNo}</span>
            {entityName ? ` for ${entityName}` : ''}?
          </p>

          <div className="rounded-xl bg-slate-50 dark:bg-[#121520] border border-slate-200 dark:border-slate-700 p-3 text-xs space-y-1">
            <div className="flex justify-between">
              <span className="text-slate-500">Amount:</span>
              <span className="font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                Rs. {amount.toLocaleString('en-PK')}
              </span>
            </div>
            {entry.payment_method && (
              <div className="flex justify-between">
                <span className="text-slate-500">Method:</span>
                <span className="font-mono font-semibold">
                  {entry.payment_method.replace(/_/g, ' ')}
                  {contraLabel ? ` — ${contraLabel}` : ''}
                </span>
              </div>
            )}
          </div>

          <ul className="text-xs text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/50 rounded-xl p-3 space-y-1 list-disc list-inside">
            {isPurchaseBill ? (
              <>
                <li>Product stock &amp; weighted average cost from this bill will be reversed.</li>
                <li>Any payments linked to this bill will be unlinked cleanly.</li>
              </>
            ) : (
              <>
                <li>Cash/Bank balance &amp; invoice allocations will be reversed.</li>
                {isContra && (
                  <li>
                    The mirrored counterparty entry ({contraLabel || 'Contra party'}) will also be deleted.
                  </li>
                )}
              </>
            )}
            <li>Running balance &amp; ledger summary cards will be recalculated.</li>
          </ul>

          {errorMsg && (
            <div className="rounded-lg bg-red-50 border border-red-300 p-2.5 text-xs font-medium text-red-700">
              {errorMsg}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isDeleting}
              className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121520] text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirmDelete}
              disabled={isDeleting}
              data-testid="confirm-delete-transaction"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-sm font-bold text-white shadow-sm disabled:opacity-50 cursor-pointer"
            >
              {isDeleting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Deleting...
                </>
              ) : (
                <>
                  <Trash2 className="w-4 h-4" />
                  Delete Permanently
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
