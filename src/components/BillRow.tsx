import React from 'react';
import { Trash2 } from 'lucide-react';
import type { BillSession } from '../types';
import { formatCurrency } from '../utils/currency';
import { formatDateId } from '../utils/date';
import type { BillSummary } from '../utils/billSummary';

/** Baris tagihan. Geser ke kiri untuk menghapus. */
export const BillRow: React.FC<{
  session: BillSession;
  summary: BillSummary;
  onOpen: () => void;
  onDelete: () => void;
  /** Orang atau menu yang cocok dengan pencarian */
  hint?: string;
}> = ({ session, summary, onOpen, onDelete, hint }) => {
  const name = session.name || 'Tanpa nama';
  const paid = summary.memberCount > 0 && summary.paidCount >= summary.memberCount;
  const progress = summary.memberCount > 0 ? summary.paidCount / summary.memberCount : 0;

  return (
    <div className="swipe-row">
      <div className="flex items-center bg-surface">
        <button type="button" onClick={onOpen} className="flex-1 min-w-0 min-h-18 px-4 py-3 text-left flex items-center gap-3 cursor-pointer">
          <svg viewBox="0 0 36 36" className="w-10 h-10 shrink-0 -rotate-90" aria-hidden="true">
            <circle cx="18" cy="18" r="15.5" fill="none" strokeWidth="3.5" className="stroke-raised-2" />
            {progress > 0 && (
              <circle
                cx="18"
                cy="18"
                r="15.5"
                fill="none"
                strokeWidth="3.5"
                strokeLinecap="round"
                pathLength={100}
                strokeDasharray={`${progress * 100} 100`}
                className={paid ? 'stroke-success-strong' : 'stroke-brand'}
              />
            )}
          </svg>
          <span className="flex-1 min-w-0">
            <span className="block text-base font-medium text-ink truncate">{name}</span>
            <span className="block text-sm text-muted truncate">
              {hint ? (
                <span className="text-brand-ink">{hint}</span>
              ) : session.paymentHub?.isClosed ? (
                'Ditutup'
              ) : paid ? (
                <span className="text-success">Lunas</span>
              ) : (
                `${summary.paidCount}/${summary.memberCount} bayar`
              )}
              {' · '}
              {formatDateId(session.date) || new Date(session.createdAt).toLocaleDateString('id-ID')}
            </span>
          </span>
          <span className="text-base text-ink whitespace-nowrap">{formatCurrency(summary.grandTotal, session.currency)}</span>
        </button>
        <button
          type="button"
          onClick={onDelete}
          className="swipe-row-inline w-11 h-11 mr-1 shrink-0 rounded-full text-muted hover:text-danger items-center justify-center"
          aria-label={`Hapus ${name}`}
        >
          <Trash2 className="w-5 h-5" />
        </button>
      </div>
      <button type="button" onClick={onDelete} className="swipe-row-action" aria-label={`Hapus ${name}`}>
        <Trash2 className="w-5 h-5" aria-hidden="true" />
        <span>Hapus</span>
      </button>
    </div>
  );
};
