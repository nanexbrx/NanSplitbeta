import React from 'react';
import { ArrowRight, CheckCircle2 } from 'lucide-react';
import type { Member } from '../types';
import { avatarColor } from '../utils/avatarColor';
import { formatCurrency } from '../utils/currency';
import { Odometer } from './MotionKit';

const MAX_SEGMENTS = 12;

interface BillCardProps {
  title?: string;
  paidCount: number;
  memberCount: number;
  /** Jumlah yang belum dibayar anggota */
  remaining: number;
  total: number;
  currency: string;
  /** Ditampilkan sebagai deretan inisial */
  members?: Member[];
  /** Seluruh kartu jadi tombol */
  onOpen?: () => void;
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
  members,
  onOpen,
  children,
}) => {
  const allPaid = memberCount > 0 && paidCount >= memberCount;
  /** Struk sudah masuk, tapi belum ada orangnya */
  const waitingForPeople = memberCount === 0 && total > 0;
  const fraction = memberCount > 0 ? paidCount / memberCount : 0;

  const Root = onOpen ? 'button' : 'section';

  return (
    <Root
      {...(onOpen ? { type: 'button' as const, onClick: onOpen } : {})}
      className={`bill-card block w-full h-full text-left bg-card text-white rounded-3xl p-6 ${onOpen ? 'cursor-pointer' : ''}`}
    >
      {title && (
        <span className="mb-6 flex items-center justify-between gap-3">
          <span className="text-lg font-semibold min-w-0 truncate">{title}</span>
          {onOpen && (
            <span className="w-9 h-9 shrink-0 rounded-full bg-white text-card-ink flex items-center justify-center" aria-hidden="true">
              <ArrowRight className="w-5 h-5" />
            </span>
          )}
        </span>
      )}
      <span className="flex items-center gap-1.5 text-sm text-on-card">
        {allPaid && <CheckCircle2 className="w-5 h-5 text-white" />}
        <span>{allPaid ? 'Semua sudah lunas' : waitingForPeople ? 'Belum pilih orang' : 'Belum terkumpul'}</span>
      </span>
      <span className="block text-[clamp(1.75rem,9vw,2.5rem)] leading-[1.2] font-semibold tracking-tight">
        <Odometer text={formatCurrency(allPaid || waitingForPeople ? total : remaining, currency)} />
      </span>

      {memberCount > 0 && (
        <>
          <span className="mt-5 flex gap-1" aria-hidden="true">
            {memberCount <= MAX_SEGMENTS ? (
              Array.from({ length: memberCount }, (_, i) => (
                <span
                  key={i}
                  className={`h-1.5 flex-1 rounded-full transition-colors duration-300 ${i < paidCount ? 'bg-white' : 'bg-white/25'}`}
                />
              ))
            ) : (
              <span className="h-1.5 flex-1 rounded-full bg-white/25 overflow-hidden">
                <span
                  className="block h-full w-full rounded-full bg-white origin-left transition-transform duration-300 ease-out"
                  style={{ transform: `scaleX(${fraction})` }}
                />
              </span>
            )}
          </span>
          <span className="mt-3 min-h-8 flex flex-wrap items-center justify-between gap-x-3 text-sm text-on-card">
            <span>
              {paidCount} dari {memberCount} sudah bayar
            </span>
            {members ? (
              <span className="flex -space-x-2" aria-hidden="true">
                {members.slice(0, 4).map((m) => (
                  <span
                    key={m.id}
                    className="w-8 h-8 rounded-full ring-2 ring-card text-white text-xs font-semibold flex items-center justify-center"
                    style={{ backgroundColor: avatarColor(m.color) }}
                  >
                    {m.name.charAt(0).toUpperCase()}
                  </span>
                ))}
                {members.length > 4 && (
                  <span className="w-8 h-8 rounded-full ring-2 ring-card bg-white text-card-ink text-xs font-semibold flex items-center justify-center">
                    +{members.length - 4}
                  </span>
                )}
              </span>
            ) : (
              !allPaid && <span>Total {formatCurrency(total, currency)}</span>
            )}
          </span>
        </>
      )}
      {children}
    </Root>
  );
};
