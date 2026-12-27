import type { BillSession } from '../types';
import { calculateSessionBill } from '../services/calculationEngine';

export interface BillSummary {
  grandTotal: number;
  /** Jumlah tagihan anggota yang belum lunas */
  remaining: number;
  paidCount: number;
  memberCount: number;
}

const cache = new WeakMap<BillSession, { sig: string; summary: BillSummary }>();

/** Semua orang sudah lunas */
export const isBillSettled = (s: BillSession): boolean => {
  const { paidCount, memberCount } = getBillSummary(s);
  return memberCount > 1 && paidCount === memberCount;
};

export function getBillSummary(s: BillSession): BillSummary {
  const sig = `${s.updatedAt || 0}:${s.receipts?.length || 0}:${s.members?.length || 0}`;
  const cached = cache.get(s);
  if (cached && cached.sig === sig) return cached.summary;
  const calc = calculateSessionBill(s, { skipQris: true });
  const unpaid = calc.members.filter((m) => m.paymentStatus !== 'manually_paid');
  const summary = {
    grandTotal: calc.grandTotal,
    remaining: unpaid.reduce((sum, m) => sum + m.finalTotal, 0),
    paidCount: calc.members.length - unpaid.length,
    memberCount: calc.members.length,
  };
  cache.set(s, { sig, summary });
  return summary;
}
