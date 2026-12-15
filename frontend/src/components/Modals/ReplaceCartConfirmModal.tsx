import React, { useEffect } from 'react';
import { AlertTriangle, X } from 'lucide-react';

interface ReplaceCartConfirmModalProps {
  isOpen: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  heldBillLabel?: string;
}

export const ReplaceCartConfirmModal: React.FC<ReplaceCartConfirmModalProps> = ({
  isOpen,
  onCancel,
  onConfirm,
  heldBillLabel,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, onCancel]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/70 backdrop-blur-xs p-4 animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      aria-labelledby="replace-cart-dialog-title"
    >
      <div className="w-full max-w-md rounded-2xl bg-white shadow-2xl overflow-hidden border border-slate-200 dark:bg-[#121520] dark:border-[#23283B]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-amber-200/70 bg-amber-50/80 px-5 py-3.5 dark:bg-[#1e1509] dark:border-amber-500/30">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-amber-500 text-white shadow-xs dark:bg-amber-950/70 dark:border dark:border-amber-500/50">
              <AlertTriangle className="w-5 h-5 dark:text-amber-400" />
            </div>
            <h3
              id="replace-cart-dialog-title"
              className="text-base font-bold text-slate-900 dark:text-white"
            >
              Replace Current Cart?
            </h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-full p-1 text-slate-400 hover:bg-white hover:text-slate-700 transition dark:hover:bg-slate-800 dark:hover:text-white cursor-pointer"
            aria-label="Cancel"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-3">
          <p className="text-sm text-slate-700 leading-relaxed dark:text-slate-200">
            Your current bill has unsaved items. Opening this held invoice will clear the current cart and load the selected held bill.
          </p>
          {heldBillLabel && (
            <div className="px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 dark:bg-[#161925] dark:border-[#23283B] dark:text-slate-300">
              <span className="font-semibold text-slate-500 dark:text-slate-400">Selected Held Bill: </span>
              <span className="font-bold text-slate-900 dark:text-white">{heldBillLabel}</span>
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="border-t border-slate-100 bg-slate-50 px-5 py-3.5 flex items-center justify-end gap-2.5 dark:bg-[#0c101c] dark:border-[#23283B]">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 rounded-xl text-xs font-bold text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 transition cursor-pointer dark:bg-[#161925] dark:border-[#2D3349] dark:text-slate-200 dark:hover:bg-[#1e2337]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="px-4 py-2 rounded-xl text-xs font-bold text-slate-950 bg-gradient-to-r from-amber-400 via-amber-500 to-amber-600 hover:from-amber-500 hover:to-amber-700 shadow-md shadow-amber-500/20 active:scale-95 transition cursor-pointer"
          >
            Yes, Replace Cart
          </button>
        </div>
      </div>
    </div>
  );
};
