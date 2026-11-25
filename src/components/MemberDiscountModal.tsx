import React, { useState, useEffect } from 'react';
import {
  X,
  Tag,
  Percent,
  Check,
  RotateCcw,
  Sparkles,
  Users,
  Receipt as ReceiptIcon,
  ChevronDown,
} from 'lucide-react';
import { BillSession, Member, Receipt } from '../types';
import { formatCurrency, parseCurrencyInput } from '../utils/currency';
import { calculateReceiptBill } from '../services/calculationEngine';

interface MemberDiscountModalProps {
  isOpen: boolean;
  session: BillSession;
  onClose: () => void;
  onSaveDiscounts: (receiptId: string, updatedDiscounts: Record<string, number>) => void;
  initialMemberId?: string;
}

export const MemberDiscountModal: React.FC<MemberDiscountModalProps> = ({
  isOpen,
  session,
  onClose,
  onSaveDiscounts,
  initialMemberId,
}) => {
  const receipts = session.receipts || [];
  const members = session.members || [];

  // Default to first receipt, or receipt with existing discounts
  const [selectedReceiptId, setSelectedReceiptId] = useState<string>(() => {
    if (receipts.length === 0) return '';
    const withDisc = receipts.find((r) => r.memberDiscounts && Object.values(r.memberDiscounts).some((v) => Number(v) > 0));
    return withDisc ? withDisc.id : receipts[0].id;
  });

  const activeReceipt = receipts.find((r) => r.id === selectedReceiptId) || receipts[0];

  // Local state for discounts on active receipt: memberId -> number
  const [discounts, setDiscounts] = useState<Record<string, number>>({});

  // Sync discounts whenever active receipt changes or modal opens
  useEffect(() => {
    if (activeReceipt) {
      setDiscounts(activeReceipt.memberDiscounts || {});
    }
  }, [activeReceipt, isOpen]);

  if (!isOpen || !activeReceipt) return null;

  // Calculate current receipt allocations to show member item subtotals
  const receiptCalc = calculateReceiptBill(activeReceipt, members);

  const receiptTotalGeneralDiscount =
    (activeReceipt.charges || [])
      .filter((c) => c.type === 'discount' || c.category === 'discount')
      .reduce((sum, c) => sum + (Number(c.amount) || 0), 0) || (Number(activeReceipt.discount) || 0);

  const handleDiscountChange = (memberId: string, value: number) => {
    const cleanVal = Math.max(0, value);
    setDiscounts((prev) => {
      if (cleanVal === 0) {
        const copy = { ...prev };
        delete copy[memberId];
        return copy;
      }
      return { ...prev, [memberId]: cleanVal };
    });
  };

  const handleAddQuickAmount = (memberId: string, addAmount: number) => {
    const current = discounts[memberId] || 0;
    handleDiscountChange(memberId, current + addAmount);
  };

  const handleApplyPercentage = (memberId: string, percent: number) => {
    const memberBreakdown = receiptCalc.breakdowns.get(memberId);
    const baseSubtotal = memberBreakdown ? memberBreakdown.itemSubtotal : 0;
    if (baseSubtotal > 0) {
      const calcDiscount = Math.round((baseSubtotal * percent) / 100);
      handleDiscountChange(memberId, calcDiscount);
    }
  };

  const handleResetMember = (memberId: string) => {
    handleDiscountChange(memberId, 0);
  };

  const handleResetAll = () => {
    setDiscounts({});
  };

  const handleSave = () => {
    onSaveDiscounts(activeReceipt.id, discounts);
    onClose();
  };

  const totalPersonalDiscounts = Object.values(discounts).reduce<number>(
    (acc, v) => acc + (Number(v) || 0),
    0
  );
  const discountedMembersCount = Object.values(discounts).filter(
    (v) => (Number(v) || 0) > 0
  ).length;

  return (
    <div
      id="member-discount-modal-overlay"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white rounded-3xl max-w-lg w-full shadow-2xl border border-slate-100 flex flex-col max-h-[90vh] overflow-hidden animate-in zoom-in-95 duration-200">
        {/* Header */}
        <div className="p-4 sm:p-5 border-b border-slate-100 flex items-start justify-between gap-3 bg-gradient-to-b from-indigo-50/50 to-white">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-indigo-600 text-white flex items-center justify-center shadow-md shadow-indigo-600/20 shrink-0">
              <Tag className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-bold text-slate-900">
                Atur Diskon Per Orang
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Voucher / promo pribadi yang dinikmati khusus oleh anggota tertentu
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-xl transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Receipt selector if multi-receipt */}
        {receipts.length > 1 && (
          <div className="px-4 sm:px-5 py-2.5 bg-slate-50 border-b border-slate-200/80 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs text-slate-600 font-semibold shrink-0">
              <ReceiptIcon className="w-3.5 h-3.5 text-indigo-600" />
              <span>Pilih Struk:</span>
            </div>
            <select
              value={selectedReceiptId}
              onChange={(e) => setSelectedReceiptId(e.target.value)}
              className="text-xs font-bold text-slate-800 bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-1 focus:ring-indigo-500 max-w-[240px] truncate"
            >
              {receipts.map((r, idx) => (
                <option key={r.id} value={r.id}>
                  #{idx + 1} {r.name || r.merchantName || 'Struk'} ({formatCurrency(r.grandTotal, session.currency)})
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Members List */}
        <div className="p-4 sm:p-5 overflow-y-auto space-y-3.5 flex-1 divide-y divide-slate-100">
          {receiptTotalGeneralDiscount > 0 && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-2xl text-xs text-emerald-900 space-y-1 mb-2">
              <div className="font-bold flex items-center justify-between">
                <span>Diskon Struk Terdeteksi:</span>
                <span className="text-emerald-700 font-extrabold">
                  -{formatCurrency(receiptTotalGeneralDiscount, session.currency)}
                </span>
              </div>
              <p className="text-[11px] text-emerald-800 leading-tight">
                💡 Diskon struk ini sudah otomatis dipotong secara adil/proporsional dari tagihan tiap orang sesuai nominal pesanan mereka. Kolom di bawah ini untuk voucher pribadi tambahan.
              </p>
            </div>
          )}

          {members.map((member) => {
            const memberDiscount = discounts[member.id] || 0;
            const memberBreakdown = receiptCalc.breakdowns.get(member.id);
            const itemSubtotal = memberBreakdown ? memberBreakdown.itemSubtotal : 0;
            const discountShare = memberBreakdown ? memberBreakdown.discountShare : 0;
            const isInitial = member.id === initialMemberId;

            return (
              <div
                key={member.id}
                className={`pt-3.5 first:pt-0 rounded-2xl transition-all ${
                  isInitial ? 'bg-indigo-50/40 p-2.5 -mx-1 border border-indigo-100' : ''
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold text-white shrink-0 shadow-2xs"
                      style={{ backgroundColor: member.color || '#4F46E5' }}
                    >
                      {member.name.charAt(0).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 text-sm truncate flex items-center gap-1.5">
                        <span>{member.name}</span>
                        {isInitial && (
                          <span className="text-[9px] font-extrabold bg-indigo-100 text-indigo-700 px-1.5 py-0.2 rounded-md">
                            Dipilih
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 text-[11px] text-slate-500 flex-wrap">
                        <span>Pesanan: {formatCurrency(itemSubtotal, session.currency)}</span>
                        {discountShare > 0 && (
                          <span className="font-semibold text-emerald-700 bg-emerald-50 px-1.5 py-0.2 rounded border border-emerald-100">
                            Porsi Diskon: -{formatCurrency(discountShare, session.currency)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Discount input */}
                  <div className="flex items-center gap-1 shrink-0">
                    <span className="text-xs font-semibold text-rose-600">-Rp</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={memberDiscount ? memberDiscount.toLocaleString('id-ID') : ''}
                      onChange={(e) =>
                        handleDiscountChange(
                          member.id,
                          parseCurrencyInput(e.target.value, session.currency)
                        )
                      }
                      placeholder="0"
                      className="w-28 px-2.5 py-1.5 bg-rose-50/40 border border-rose-200/90 rounded-xl text-right text-xs font-bold text-rose-700 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500"
                    />
                  </div>
                </div>

                {/* Quick actions chips */}
                <div className="flex items-center gap-1.5 flex-wrap pl-10">
                  <button
                    type="button"
                    onClick={() => handleAddQuickAmount(member.id, 5000)}
                    className="text-[10px] font-bold px-2 py-0.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg transition-colors"
                  >
                    +5rb
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAddQuickAmount(member.id, 10000)}
                    className="text-[10px] font-bold px-2 py-0.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg transition-colors"
                  >
                    +10rb
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAddQuickAmount(member.id, 20000)}
                    className="text-[10px] font-bold px-2 py-0.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg transition-colors"
                  >
                    +20rb
                  </button>
                  {itemSubtotal > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={() => handleApplyPercentage(member.id, 10)}
                        className="text-[10px] font-bold px-2 py-0.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-lg transition-colors"
                      >
                        10%
                      </button>
                      <button
                        type="button"
                        onClick={() => handleApplyPercentage(member.id, 20)}
                        className="text-[10px] font-bold px-2 py-0.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-lg transition-colors"
                      >
                        20%
                      </button>
                    </>
                  )}
                  {memberDiscount > 0 && (
                    <button
                      type="button"
                      onClick={() => handleResetMember(member.id)}
                      className="text-[10px] font-semibold px-2 py-0.5 text-slate-400 hover:text-rose-600 rounded-lg transition-colors ml-auto"
                    >
                      Hapus
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Footer with Summary and Actions */}
        <div className="p-4 sm:p-5 border-t border-slate-100 bg-slate-50 space-y-3">
          <div className="flex items-center justify-between text-xs">
            <div className="text-slate-600">
              Total Diskon Per Orang:{' '}
              <span className="font-semibold text-slate-900">
                {discountedMembersCount} orang
              </span>
            </div>
            <div className="font-extrabold text-sm text-rose-600">
              -{formatCurrency(totalPersonalDiscounts, session.currency)}
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 pt-1">
            <button
              type="button"
              onClick={handleResetAll}
              disabled={totalPersonalDiscounts === 0}
              className="px-3 py-2 text-xs font-semibold text-slate-500 hover:text-rose-600 disabled:opacity-40 disabled:hover:text-slate-500 transition-colors flex items-center gap-1"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Semua</span>
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200/60 rounded-xl transition-colors"
              >
                Batal
              </button>

              <button
                type="button"
                onClick={handleSave}
                className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white text-xs font-bold rounded-xl shadow-xs transition-all flex items-center gap-1.5"
              >
                <Check className="w-4 h-4" />
                <span>Simpan Diskon</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
