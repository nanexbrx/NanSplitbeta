import React from 'react';
import { CheckCircle2 } from 'lucide-react';
import { formatCurrency } from '../utils/currency';

const MAX_SEGMENTS = 12;

interface BillCardProps {
  title?: string;
  paidCount: number;
  memberCount: number;
  /** Jumlah yang belum dibayar anggota */
  remaining: number;
  total: number;
  currency: string;
  action?: React.ReactNode;
  children?: React.ReactNode;
}

/** Kartu utama: sisa yang belum terkumpul dan siapa saja yang sudah bayar. */
export const BillCard: React.FC<BillCardProps> = ({
  title,
  paidCount,
  memberCount,
  remaining,
  total,
  currency,
  action,
  children,
}) => {
  const allPaid = memberCount > 0 && paidCount >= memberCount;
  const fraction = memberCount > 0 ? paidCount / memberCount : 0;

  return (
    <section className="bg-card text-white rounded-3xl p-6">
      {(title || action) && (
        <div className="mb-5 flex items-center justify-between gap-3">
          <h2 className="text-xl font-semibold min-w-0 line-clamp-2 break-words">{title}</h2>
          {action}
        </div>
      )}
      <div className="flex items-center gap-1.5 text-sm text-on-card">
        {allPaid && <CheckCircle2 className="w-5 h-5 text-white" />}
        <span>{allPaid ? 'Semua sudah lunas' : 'Belum terkumpul'}</span>
      </div>
      <div className="text-[clamp(1.875rem,10.5vw,2.75rem)] leading-[1.2] font-semibold tracking-tight">
        {formatCurrency(allPaid ? total : remaining, currency)}
      </div>

      {memberCount > 0 && (
        <>
          <div className="mt-5 flex gap-1" aria-hidden="true">
            {memberCount <= MAX_SEGMENTS ? (
              Array.from({ length: memberCount }, (_, i) => (
                <span
                  key={i}
                  className={`h-2 flex-1 rounded-full transition-colors duration-300 ${i < paidCount ? 'bg-white' : 'bg-white/30'}`}
                />
              ))
            ) : (
              <span className="h-2 flex-1 rounded-full bg-white/30 overflow-hidden">
                <span
                  className="block h-full w-full rounded-full bg-white origin-left transition-transform duration-300 ease-out"
                  style={{ transform: `scaleX(${fraction})` }}
                />
              </span>
            )}
          </div>
          <div className="mt-2 flex flex-wrap justify-between gap-x-3 text-sm text-on-card">
            <span>
              {paidCount} dari {memberCount} sudah bayar
            </span>
            {!allPaid && <span>Total {formatCurrency(total, currency)}</span>}
          </div>
        </>
      )}
      {children}
    </section>
  );
};
