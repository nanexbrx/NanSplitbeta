import React, { useState, useMemo, Suspense, lazy } from 'react';
import { Plus, Receipt as ReceiptIcon, Edit3, Trash2, CheckCircle2, AlertCircle, ArrowRight, ArrowLeft, FileText } from 'lucide-react';
import { BillSession, Receipt } from '../types';
import { formatCurrency } from '../utils/currency';
import { calculateReceiptBill } from '../services/calculationEngine';
import { MAX_RECEIPTS_PER_SESSION } from '../utils/billLimits';

const ReceiptPhotoModal = lazy(() =>
  import('./ReceiptPhotoModal').then((m) => ({ default: m.ReceiptPhotoModal }))
);

interface MultiReceiptOverviewProps {
  session: BillSession;
  onAddReceipt: () => void;
  onEditReceipt: (receiptId: string) => void;
  onAllocateReceipt: (receiptId: string) => void;
  onDeleteReceipt: (receiptId: string) => void;
  onUpdateReceipt?: (updatedReceipt: Receipt) => void;
  onContinueToBilling: () => void;
  onBack: () => void;
}

export const MultiReceiptOverview: React.FC<MultiReceiptOverviewProps> = ({
  session,
  onAddReceipt,
  onEditReceipt,
  onAllocateReceipt,
  onDeleteReceipt,
  onUpdateReceipt,
  onContinueToBilling,
  onBack,
}) => {
  const [receiptPendingDelete, setReceiptPendingDelete] = useState<string | null>(null);
  const [viewingReceiptForPhoto, setViewingReceiptForPhoto] = useState<Receipt | null>(null);
  const receipts = session.receipts || [];
  const members = session.members || [];
  const isFull = receipts.length >= MAX_RECEIPTS_PER_SESSION;

  const { grandTotal, unassignedByReceipt } = useMemo(() => {
    let total = 0;
    const unassigned = new Map<string, number>();
    for (const r of receipts) {
      total += r.grandTotal || 0;
      unassigned.set(r.id, calculateReceiptBill(r, members).unallocatedItemsCount);
    }
    return { grandTotal: total, unassignedByReceipt: unassigned };
  }, [receipts, members]);

  const sessionTotalBillDiscount = useMemo(() => {
    const perMemberSum = Object.values<number>(session.memberGlobalDiscounts || {}).reduce<number>(
      (sum, v) => sum + Math.max(0, Number(v) || 0),
      0
    );
    return perMemberSum > 0 ? perMemberSum : Math.max(0, Number(session.globalDiscount) || 0);
  }, [session.memberGlobalDiscounts, session.globalDiscount]);

  return (
    <div className="max-w-2xl mx-auto px-4 py-6 sm:py-8 space-y-6 pb-28">
      {/* Header */}
      <div>
        <div className="text-[10px] uppercase font-bold tracking-wider text-indigo-600 mb-1">
          Session Receipts
        </div>
        <div className="flex items-center justify-between">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
            Receipts in this Session
          </h1>
          <button
            id="multi-add-receipt-top-btn"
            type="button"
            onClick={onAddReceipt}
            disabled={isFull}
            className="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-medium text-xs rounded-lg shadow-xs transition-colors flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            <span>Add Receipt</span>
          </button>
        </div>
        <p className="text-sm text-slate-500 mt-1">
          {session.name} • {receipts.length} receipt{receipts.length !== 1 ? 's' : ''} • Total Struk:{' '}
          <strong className="text-slate-900 font-semibold">{formatCurrency(grandTotal, session.currency)}</strong>
          {sessionTotalBillDiscount > 0 && (
            <>
              {' '}• Diskon Total Semua Bill:{' '}
              <strong className="text-rose-600 font-semibold">
                -{formatCurrency(sessionTotalBillDiscount, session.currency)}
              </strong>
            </>
          )}
        </p>
      </div>

      {sessionTotalBillDiscount > 0 && (
        <div className="p-3 bg-indigo-50/70 border border-indigo-200 rounded-xl text-xs text-indigo-950 flex items-center justify-between gap-2">
          <span>
            Diskon Total Semua Bill (Per Orang) sebesar{' '}
            <strong>-{formatCurrency(sessionTotalBillDiscount, session.currency)}</strong>{' '}
            diterapkan ke masing-masing anggota di tahap Consolidated Billing (tidak mengubah struk individual).
          </span>
          <strong className="text-indigo-700 shrink-0">
            {formatCurrency(Math.max(0, grandTotal - sessionTotalBillDiscount), session.currency)}
          </strong>
        </div>
      )}

      {isFull && (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
          Maksimal {MAX_RECEIPTS_PER_SESSION} struk per tagihan. Buat tagihan baru untuk struk berikutnya.
          {receipts.length > MAX_RECEIPTS_PER_SESSION &&
            ` Struk ke-${MAX_RECEIPTS_PER_SESSION + 1} dan seterusnya hanya tersimpan di perangkat ini.`}
        </p>
      )}

      {/* Receipts list */}
      <div className="space-y-3">
        {receipts.map((receipt, index) => {
          const unassignedCount = unassignedByReceipt.get(receipt.id) ?? 0;
          const isReconciled = unassignedCount === 0;

          return (
            <div
              key={receipt.id}
              className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs space-y-3 hover:border-slate-300 transition-colors"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center font-bold text-sm shrink-0">
                    #{index + 1}
                  </div>
                  <div className="min-w-0">
                    <h3 className="font-bold text-slate-900 text-base truncate">
                      {receipt.merchantName || receipt.name}
                    </h3>
                    <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5">
                      <span>{receipt.items?.length || 0} items</span>
                      <span>•</span>
                      <span>{receipt.date}</span>
                    </div>
                  </div>
                </div>

                <div className="text-right shrink-0">
                  <div className="text-base font-extrabold text-slate-900">
                    {formatCurrency(receipt.grandTotal, receipt.currency)}
                  </div>
                  <div className="flex items-center justify-end gap-1 mt-1">
                    {isReconciled ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-emerald-700 bg-emerald-50 border border-emerald-100 px-2 py-0.5 rounded-md">
                        <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                        <span>Allocated</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-amber-700 bg-amber-50 border border-amber-100 px-2 py-0.5 rounded-md">
                        <AlertCircle className="w-3 h-3 text-amber-600" />
                        <span>{unassignedCount} unassigned</span>
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Actions row */}
              <div className="pt-2.5 border-t border-slate-100 flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap">
                  {(receipt.hasReceiptImage || receipt.imageUrl) && (
                    <button
                      type="button"
                      onClick={() => setViewingReceiptForPhoto(receipt)}
                      className="px-3.5 py-2 min-h-[38px] bg-sky-50 hover:bg-sky-100 active:bg-sky-200 text-sky-900 border-2 border-sky-300 text-xs font-bold rounded-xl shadow-2xs transition-colors flex items-center gap-1.5"
                    >
                      <FileText className="w-4 h-4 text-sky-700 shrink-0" />
                      <span>Lihat Struk</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => onAllocateReceipt(receipt.id)}
                    className="px-3 py-2 min-h-[38px] bg-slate-100 hover:bg-indigo-50 hover:text-indigo-700 text-slate-700 text-xs font-semibold rounded-xl transition-colors flex items-center gap-1"
                  >
                    <span>Allocate Items</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onEditReceipt(receipt.id)}
                    className="px-2.5 py-2 min-h-[38px] text-slate-500 hover:text-slate-800 text-xs font-medium rounded-xl hover:bg-slate-100 transition-colors flex items-center gap-1"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>Edit Values</span>
                  </button>
                </div>

                {receiptPendingDelete === receipt.id ? (
                  <div className="flex items-center gap-1.5 bg-rose-50 border border-rose-200 px-2 py-1 rounded-lg">
                    <span className="text-[11px] text-rose-700 font-bold">Hapus struk?</span>
                    <button
                      type="button"
                      onClick={() => {
                        onDeleteReceipt(receipt.id);
                        setReceiptPendingDelete(null);
                      }}
                      className="px-2 py-0.5 bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold rounded shadow-xs transition-colors"
                    >
                      Hapus
                    </button>
                    <button
                      type="button"
                      onClick={() => setReceiptPendingDelete(null)}
                      className="px-2 py-0.5 bg-white hover:bg-slate-100 text-slate-700 text-[11px] font-semibold rounded border border-slate-200 transition-colors"
                    >
                      Batal
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setReceiptPendingDelete(receipt.id)}
                    className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors"
                    title="Hapus struk"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          );
        })}

        {/* Add Another Receipt Card */}
        <button
          type="button"
          onClick={onAddReceipt}
          disabled={isFull}
          className="w-full py-4 disabled:opacity-50 disabled:cursor-not-allowed border border-dashed border-slate-300 hover:border-indigo-500 hover:bg-indigo-50/30 rounded-xl text-slate-600 hover:text-indigo-700 text-sm font-semibold transition-all flex items-center justify-center gap-2 bg-white shadow-xs"
        >
          <Plus className="w-4 h-4 text-indigo-600" />
          <span>Add Another Receipt to this Session</span>
        </button>
      </div>

      {/* Fixed bottom action */}
      <div className="fixed bottom-0 inset-x-0 bg-white border-t border-slate-200 py-3 px-4 z-20 shadow-lg">
        <div className="max-w-2xl mx-auto flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBack}
            className="px-4 py-2 text-sm font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors flex items-center gap-1.5"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back</span>
          </button>

          <button
            id="multi-continue-to-billing"
            type="button"
            onClick={onContinueToBilling}
            className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white font-medium text-sm rounded-lg shadow-sm transition-colors flex items-center gap-2"
          >
            <span>Proceed to Consolidated Billing</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {viewingReceiptForPhoto && (
        <Suspense fallback={null}>
          <ReceiptPhotoModal
            receipt={viewingReceiptForPhoto}
            isOpen={Boolean(viewingReceiptForPhoto)}
            sessionId={session.id}
            ownerUid={session.userId}
            shareToken={session.paymentHub?.shareToken}
            receiptIndex={Math.max(
              0,
              receipts.findIndex((r) => r.id === viewingReceiptForPhoto.id)
            )}
            onClose={() => setViewingReceiptForPhoto(null)}
            onUpdateReceipt={(updated) => {
              setViewingReceiptForPhoto(updated);
              onUpdateReceipt?.(updated);
            }}
          />
        </Suspense>
      )}
    </div>
  );
};
