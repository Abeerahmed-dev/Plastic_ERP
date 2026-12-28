import React, { useEffect, useRef, useState } from 'react';
import { Eye, FileText, Maximize2, Minimize2, X } from 'lucide-react';
import { A4SalesInvoice } from './A4SalesInvoice';

export interface A4InvoicePreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  invoiceData: any | null;
  copyMode?: 'ORIGINAL' | 'DUPLICATE' | 'BOTH';
}

interface PageMetrics {
  usedPct: number;
  remainingPct: number;
  estimatedPages: number;
  overflowsPageOne: boolean;
}

export const A4InvoicePreviewModal: React.FC<A4InvoicePreviewModalProps> = ({
  isOpen,
  onClose,
  invoiceData,
  copyMode = 'ORIGINAL',
}) => {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const printableAreaRef = useRef<HTMLDivElement | null>(null);
  const invoiceContentRef = useRef<HTMLDivElement | null>(null);

  const [metrics, setMetrics] = useState<PageMetrics | null>(null);
  const [fitToPage, setFitToPage] = useState(true);
  const [scale, setScale] = useState(1);
  const [sheetDims, setSheetDims] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setFitToPage(true);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen || !invoiceData) {
      setMetrics(null);
      setScale(1);
      setSheetDims(null);
      return;
    }

    const measureAndFit = () => {
      const printableEl = printableAreaRef.current;
      const contentEl = invoiceContentRef.current;
      const viewportEl = viewportRef.current;
      const sheetEl = sheetRef.current;

      if (printableEl && contentEl) {
        const printableHeight = printableEl.clientHeight;
        const contentHeight = contentEl.scrollHeight;
        if (printableHeight > 0 && contentHeight > 0) {
          const overflowsPageOne = contentHeight > printableHeight + 2;
          const rawUsedPct = overflowsPageOne
            ? Math.max(101, Math.round((contentHeight / printableHeight) * 100))
            : Math.min(100, Math.round((contentHeight / printableHeight) * 100));
          const estimatedPages = overflowsPageOne
            ? Math.max(2, Math.ceil((contentHeight - 2) / printableHeight))
            : 1;
          setMetrics({
            usedPct: rawUsedPct,
            remainingPct: Math.max(0, 100 - rawUsedPct),
            estimatedPages,
            overflowsPageOne,
          });
        } else {
          setMetrics(null);
        }
      }

      if (viewportEl && sheetEl) {
        const naturalW = sheetEl.offsetWidth;
        const naturalH = sheetEl.offsetHeight;
        const availW = viewportEl.clientWidth - 24;
        const availH = viewportEl.clientHeight - 24;

        if (naturalW > 0 && naturalH > 0) {
          setSheetDims({ width: naturalW, height: naturalH });
          if (fitToPage && availW > 0 && availH > 0) {
            const fitScale = Math.min(1, availW / naturalW, availH / naturalH);
            setScale(Math.max(0.25, Math.round(fitScale * 1000) / 1000));
          } else {
            setScale(1);
          }
        }
      }
    };

    const rafId = requestAnimationFrame(measureAndFit);
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measureAndFit);
      if (invoiceContentRef.current) observer.observe(invoiceContentRef.current);
      if (viewportRef.current) observer.observe(viewportRef.current);
    }
    window.addEventListener('resize', measureAndFit);

    return () => {
      cancelAnimationFrame(rafId);
      observer?.disconnect();
      window.removeEventListener('resize', measureAndFit);
    };
  }, [isOpen, invoiceData, copyMode, fitToPage]);

  if (!isOpen || !invoiceData) return null;

  const isDuplicatePreview = copyMode === 'DUPLICATE';
  const activeScale = fitToPage ? scale : 1;

  return (
    <div
      className="fixed inset-0 z-[70] flex flex-col bg-slate-950/80 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="A4 Invoice Preview"
    >
      {/* Preview Toolbar */}
      <div className="bg-slate-900 text-white px-4 py-2 flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-800 shrink-0">
        <div className="flex items-center gap-2.5">
          <div className="p-1.5 rounded-lg bg-sky-500/20 text-sky-400 border border-sky-500/30">
            <Eye className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-white leading-tight flex items-center gap-2">
              <span>A4 Invoice Live Preview</span>
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300 uppercase">
                {copyMode === 'BOTH' ? 'Original + Duplicate' : isDuplicatePreview ? 'Duplicate' : 'Original'}
              </span>
            </h3>
            <p className="text-[11px] text-slate-400 leading-tight mt-0.5">
              Exact A4 sheet (210mm × 297mm) scaled to fit full page — check remaining space at a glance
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {metrics && (
            <div
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${
                metrics.overflowsPageOne
                  ? 'bg-rose-950/70 text-rose-300 border-rose-700'
                  : 'bg-emerald-950/70 text-emerald-300 border-emerald-700'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              {metrics.overflowsPageOne ? (
                <span>
                  Overflows Page 1 ({metrics.usedPct}% used • ~{metrics.estimatedPages} pages)
                </span>
              ) : (
                <span>
                  Fits on 1 A4 Page • {metrics.remainingPct}% space left ({metrics.usedPct}% used)
                </span>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => setFitToPage((prev) => !prev)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition cursor-pointer"
            title={fitToPage ? 'Switch to 100% actual print size' : 'Fit full A4 page on screen'}
          >
            {fitToPage ? (
              <>
                <Maximize2 className="w-3.5 h-3.5 text-sky-400" />
                <span>100% Size</span>
              </>
            ) : (
              <>
                <Minimize2 className="w-3.5 h-3.5 text-sky-400" />
                <span>Fit Full Page</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
            <span>Close Preview</span>
          </button>
        </div>
      </div>

      {/* Desk Backdrop with Auto-Scaled Full A4 Sheet */}
      <div
        ref={viewportRef}
        className="flex-1 overflow-auto bg-slate-200 dark:bg-slate-950 p-3 flex justify-center items-start"
      >
        <div
          className="flex flex-col gap-6 shrink-0"
          style={
            sheetDims && fitToPage
              ? {
                  width: `${Math.round(sheetDims.width * activeScale)}px`,
                  height: `${Math.round(
                    (copyMode === 'BOTH' ? sheetDims.height * 2 + 24 : sheetDims.height) * activeScale
                  )}px`,
                }
              : undefined
          }
        >
          <div
            className="flex flex-col gap-6 origin-top-left"
            style={
              fitToPage && activeScale !== 1
                ? {
                    transform: `scale(${activeScale})`,
                    transformOrigin: 'top left',
                    width: sheetDims ? `${sheetDims.width}px` : undefined,
                  }
                : undefined
            }
          >
            {/* Primary A4 Page Sheet (210mm x 297mm with 8mm print margins) */}
            <div
              ref={sheetRef}
              className="relative w-[210mm] min-h-[297mm] bg-white text-black shadow-2xl border border-slate-300 box-border p-[8mm]"
              style={{ backgroundColor: '#ffffff', color: '#000000', colorScheme: 'light' }}
            >
              {/* Invisible ruler matching @page A4 297mm minus 16mm vertical margin = 281mm printable height */}
              <div
                ref={printableAreaRef}
                aria-hidden="true"
                className="pointer-events-none absolute top-[8mm] left-[8mm] right-[8mm] h-[281mm]"
              />

              {/* Dashed Page 1 Bottom Boundary Guide */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute left-0 right-0 top-[289mm] border-t-2 border-dashed border-rose-400/75 flex justify-end px-2"
              >
                <span className="-mt-2.5 bg-white px-1.5 text-[10px] font-bold text-rose-600 rounded border border-rose-300">
                  End of Page 1 (A4 Limit)
                </span>
              </div>

              <div ref={invoiceContentRef} className="[&>div]:!p-2 [&>div]:!max-w-none [&>div]:!m-0">
                <A4SalesInvoice
                  data={{
                    ...invoiceData,
                    isDuplicate: isDuplicatePreview,
                    type: invoiceData.type || 'sales',
                  }}
                />
              </div>
            </div>

            {/* When Print Copy Mode is BOTH, also show the Duplicate sheet below */}
            {copyMode === 'BOTH' && (
              <div
                className="relative w-[210mm] min-h-[297mm] bg-white text-black shadow-2xl border border-slate-300 box-border p-[8mm]"
                style={{ backgroundColor: '#ffffff', color: '#000000', colorScheme: 'light' }}
              >
                <div className="[&>div]:!p-2 [&>div]:!max-w-none [&>div]:!m-0">
                  <A4SalesInvoice
                    data={{
                      ...invoiceData,
                      isDuplicate: true,
                      type: invoiceData.type || 'sales',
                    }}
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
