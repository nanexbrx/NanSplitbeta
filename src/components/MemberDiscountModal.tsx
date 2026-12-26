import React, { useState, useEffect, useMemo } from 'react';
import {
  X,
  Tag,
  Check,
  RotateCcw,
  Receipt as ReceiptIcon,
  Layers,
} from 'lucide-react';
import { BillSession } from '../types';
import { formatCurrency, parseCurrencyInput } from '../utils/currency';
import { calculateReceiptBill, calculateSessionBill } from '../services/calculationEngine';

type DiscountModalScope = 'all_bills' | 'per_receipt';

interface MemberDiscountModalProps {
  isOpen: boolean;
  session: BillSession;
  onClose: () => void;
  onSaveDiscounts: (receiptId: string, updatedDiscounts: Record<string, number>) => void;
  onSaveMemberGlobalDiscounts?: (updatedMemberDiscounts: Record<string, number>) => void;
  onSaveAllDiscounts?: (payload: {
    memberGlobalDiscounts: Record<string, number>;
    receiptMemberDiscounts: Record<string, Record<string, number>>;
  }) => void;
  initialMemberId?: string;
  initialScope?: DiscountModalScope;
}

function cleanDiscountsMap(raw?: Record<string, number>): Record<string, number> {
  const cleaned: Record<string, number> = {};
  if (!raw) return cleaned;
  for (const [mId, val] of Object.entries(raw)) {
    const num = Math.max(0, Number(val) || 0);
    if (num > 0) cleaned[mId] = num;
  }
  return cleaned;
}

function getCurrencyPrefix(currency?: string): string {
  switch (currency) {
    case 'USD':
      return '-$';
    case 'SGD':
      return '-S$';
    case 'MYR':
      return '-RM';
    case 'EUR':
      return '-€';
    case 'IDR':
    default:
      return '-Rp';
  }
}

export const MemberDiscountModal: React.FC<MemberDiscountModalProps> = ({
  isOpen,
  session,
  onClose,
  onSaveDiscounts,
  onSaveMemberGlobalDiscounts,
  onSaveAllDiscounts,
  initialMemberId,
  initialScope,
}) => {
  const receipts = session.receipts || [];
  const members = session.members || [];
  const currencyPrefix = getCurrencyPrefix(session.currency);
  const canEditAllBills = Boolean(onSaveAllDiscounts || onSaveMemberGlobalDiscounts);

  const [scope, setScope] = useState<DiscountModalScope>(() => {
    if (initialScope) return initialScope;
    return canEditAllBills ? 'all_bills' : 'per_receipt';
  });

  // Default to first receipt, or receipt with existing discounts
  const [selectedReceiptId, setSelectedReceiptId] = useState<string>(() => {
    if (receipts.length === 0) return '';
    const withDisc = receipts.find(
      (r) => r.memberDiscounts && Object.values(r.memberDiscounts).some((v) => Number(v) > 0)
    );
    return withDisc ? withDisc.id : receipts[0].id;
  });

  const activeReceipt = receipts.find((r) => r.id === selectedReceiptId) || receipts[0];

  // Local state for per-receipt discounts across all receipts: receiptId -> (memberId -> number)
  const [receiptDiscountsDraft, setReceiptDiscountsDraft] = useState<
    Record<string, Record<string, number>>
  >({});
  // Local state for per-person consolidated all-bills discounts: memberId -> number
  const [memberGlobalDraft, setMemberGlobalDraft] = useState<Record<string, number>>({});

  // Track open transition so background session snapshots never clobber unsaved edits while modal is open
  const wasOpenRef = React.useRef(false);

  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;

    if (initialScope) {
      setScope(initialScope);
    } else if (canEditAllBills) {
      setScope('all_bills');
    } else {
      setScope('per_receipt');
    }

    const withDisc = receipts.find(
      (r) => r.memberDiscounts && Object.values(r.memberDiscounts).some((v) => Number(v) > 0)
    );
    setSelectedReceiptId(withDisc ? withDisc.id : receipts[0]?.id || '');

    const initialReceiptDrafts: Record<string, Record<string, number>> = {};
    for (const r of receipts) {
      initialReceiptDrafts[r.id] = cleanDiscountsMap(r.memberDiscounts);
    }
    setReceiptDiscountsDraft(initialReceiptDrafts);
    setMemberGlobalDraft(cleanDiscountsMap(session.memberGlobalDiscounts));
  }, [isOpen, initialScope, canEditAllBills, receipts, session.memberGlobalDiscounts]);

  const discounts = activeReceipt ? receiptDiscountsDraft[activeReceipt.id] || {} : {};

  const sessionCalc = useMemo(
    () => calculateSessionBill(session, { skipQris: true }),
    [session]
  );

  const receiptCalc = useMemo(
    () => (activeReceipt ? calculateReceiptBill(activeReceipt, members) : null),
    [activeReceipt, members]
  );

  if (!isOpen) return null;

  const receiptTotalGeneralDiscount = activeReceipt
    ? (activeReceipt.charges || [])
        .filter((c) => c.type === 'discount' || c.category === 'discount')
        .reduce((sum, c) => sum + (Number(c.amount) || 0), 0) || (Number(activeReceipt.discount) || 0)
    : 0;

  const handleReceiptDiscountChange = (memberId: string, value: number) => {
    if (!activeReceipt) return;
    const cleanVal = Math.max(0, value);
    setReceiptDiscountsDraft((prev) => {
      const currentReceiptMap = { ...(prev[activeReceipt.id] || {}) };
      if (cleanVal === 0) {
        delete currentReceiptMap[memberId];
      } else {
        currentReceiptMap[memberId] = cleanVal;
      }
      return {
        ...prev,
        [activeReceipt.id]: currentReceiptMap,
      };
    });
  };

  const handleGlobalDiscountChange = (memberId: string, value: number) => {
    const cleanVal = Math.max(0, value);
    setMemberGlobalDraft((prev) => {
      if (cleanVal === 0) {
        const copy = { ...prev };
        delete copy[memberId];
        return copy;
      }
      return { ...prev, [memberId]: cleanVal };
    });
  };

  const handleActiveChange = (memberId: string, value: number) => {
    if (scope === 'all_bills') {
      handleGlobalDiscountChange(memberId, value);
    } else {
      handleReceiptDiscountChange(memberId, value);
    }
  };

  const activeDraftMap = scope === 'all_bills' ? memberGlobalDraft : discounts;

  const handleAddQuickAmount = (memberId: string, addAmount: number) => {
    const current = activeDraftMap[memberId] || 0;
    handleActiveChange(memberId, current + addAmount);
  };

  const handleApplyPercentage = (memberId: string, percent: number, baseSubtotal: number) => {
    if (baseSubtotal > 0) {
      const calcDiscount = Math.round((baseSubtotal * percent) / 100);
      handleActiveChange(memberId, calcDiscount);
    }
  };

  const handleResetMember = (memberId: string) => {
    handleActiveChange(memberId, 0);
  };

  const handleResetAll = () => {
    if (scope === 'all_bills') {
      setMemberGlobalDraft({});
    } else if (activeReceipt) {
      setReceiptDiscountsDraft((prev) => ({
        ...prev,
        [activeReceipt.id]: {},
      }));
    }
  };

  const handleSave = () => {
    const cleanedGlobal = cleanDiscountsMap(memberGlobalDraft);
    const cleanedReceipts: Record<string, Record<string, number>> = {};
    for (const r of receipts) {
      cleanedReceipts[r.id] = cleanDiscountsMap(receiptDiscountsDraft[r.id]);
    }

    if (onSaveAllDiscounts) {
      // Single atomic save avoids stale-session overwrite between global & per-receipt saves
      onSaveAllDiscounts({
        memberGlobalDiscounts: cleanedGlobal,
        receiptMemberDiscounts: cleanedReceipts,
      });
    } else {
      if (onSaveMemberGlobalDiscounts) {
        onSaveMemberGlobalDiscounts(cleanedGlobal);
      }
      if (activeReceipt && (!onSaveMemberGlobalDiscounts || scope === 'per_receipt')) {
        onSaveDiscounts(activeReceipt.id, cleanedReceipts[activeReceipt.id] || {});
      }
    }
    onClose();
  };

  const totalAllBillsDiscounts = Object.values(memberGlobalDraft).reduce<number>(
    (acc, v) => acc + (Number(v) || 0),
    0
  );
  const allBillsMembersCount = Object.values(memberGlobalDraft).filter(
    (v) => (Number(v) || 0) > 0
  ).length;

  const totalReceiptDiscounts = Object.values(discounts).reduce<number>(
    (acc, v) => acc + (Number(v) || 0),
    0
  );
  const receiptMembersCount = Object.values(discounts).filter(
    (v) => (Number(v) || 0) > 0
  ).length;

  const currentTotal = scope === 'all_bills' ? totalAllBillsDiscounts : totalReceiptDiscounts;
  const currentCount = scope === 'all_bills' ? allBillsMembersCount : receiptMembersCount;

  return (
    <div
      id="member-discount-modal-overlay"
      className="dialog-scrim fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/65"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-surface rounded-3xl max-w-lg w-full shadow-2xl flex flex-col max-h-[90vh] overflow-hidden">
        {/* Header */}
        <div className="p-4 sm:p-5 border-b border-line flex items-start justify-between gap-3 bg-gradient-to-b from-brand-soft to-white">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-brand text-white flex items-center justify-center shadow-black/20 shrink-0">
              <Tag className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-bold text-ink">
                Atur Diskon Per Orang
              </h2>
              <p className="text-xs text-muted mt-0.5">
                {scope === 'all_bills'
                  ? 'Diskon pribadi tiap anggota untuk total seluruh bill / struk'
                  : 'Voucher / promo pribadi khusus pada satu struk tertentu'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-2 text-muted hover:text-ink-soft hover:bg-raised-2 rounded-xl transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scope Switcher: Total Semua Bill (Per Orang) vs Per Struk */}
        {canEditAllBills && (
          <div className="px-4 sm:px-5 pt-3 pb-2 bg-raised border-b">
            <div className="grid grid-cols-2 gap-1.5 bg-raised-2 p-1 rounded-xl">
              <button
                id="discount-tab-all-bills"
                type="button"
                onClick={() => setScope('all_bills')}
                className={`py-2 px-2.5 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
                  scope === 'all_bills'
                    ? 'bg-surface text-brand-ink'
                    : 'text-ink-soft hover:text-ink'
                }`}
              >
                <Layers className="w-3.5 h-3.5 shrink-0" />
                <span>Total Semua Bill</span>
                {allBillsMembersCount > 0 && (
                  <span className="text-xs bg-brand-soft text-brand-ink px-1.5 py-0.2 rounded-md font-extrabold">
                    {allBillsMembersCount}
                  </span>
                )}
              </button>

              <button
                id="discount-tab-per-receipt"
                type="button"
                onClick={() => setScope('per_receipt')}
                disabled={!activeReceipt}
                className={`py-2 px-2.5 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 disabled:opacity-40 ${
                  scope === 'per_receipt'
                    ? 'bg-surface text-brand-ink'
                    : 'text-ink-soft hover:text-ink'
                }`}
              >
                <ReceiptIcon className="w-3.5 h-3.5 shrink-0" />
                <span>Per Struk</span>
                {receiptMembersCount > 0 && (
                  <span className="text-xs bg-danger-soft text-danger px-1.5 py-0.2 rounded-md font-extrabold">
                    {receiptMembersCount}
                  </span>
                )}
              </button>
            </div>
          </div>
        )}

        {/* Receipt selector when editing per-receipt */}
        {scope === 'per_receipt' && receipts.length > 1 && activeReceipt && (
          <div className="px-4 sm:px-5 py-2.5 bg-raised border-b flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs text-ink-soft font-semibold shrink-0">
              <ReceiptIcon className="w-3.5 h-3.5 text-brand-ink" />
              <span>Pilih Struk:</span>
            </div>
            <select
              value={selectedReceiptId}
              onChange={(e) => setSelectedReceiptId(e.target.value)}
              className="text-xs font-bold text-ink bg-surface border border-line rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-1 focus:ring-brand max-w-[240px] truncate"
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
        <div className="p-4 sm:p-5 overflow-y-auto space-y-3.5 flex-1 divide-y divide-line">
          {scope === 'all_bills' ? (
            <div className="p-3 bg-brand-soft border border-brand-line rounded-2xl text-xs text-brand-ink leading-snug mb-2">
              <span className="font-bold block text-brand-ink mb-0.5">
                Diskon Total Semua Bill (Per Orang)
              </span>
              Nominal yang diisi langsung mengurangi <strong>total tagihan seluruh struk</strong> milik orang tersebut saja (bukan dibagi rata ke semua anggota).
            </div>
          ) : (
            receiptTotalGeneralDiscount > 0 && (
              <div className="p-3 bg-success-soft border border-success-line rounded-2xl text-xs text-success space-y-1 mb-2">
                <div className="font-bold flex items-center justify-between">
                  <span>Diskon Struk Terdeteksi:</span>
                  <span className="text-success font-extrabold">
                    -{formatCurrency(receiptTotalGeneralDiscount, session.currency)}
                  </span>
                </div>
                <p className="text-xs text-success leading-tight">
                  Diskon struk ini sudah otomatis dipotong secara proporsional dari tagihan tiap orang sesuai nominal pesanan mereka. Kolom di bawah ini untuk voucher pribadi tambahan pada struk ini.
                </p>
              </div>
            )
          )}

          {members.map((member) => {
            const memberDiscount = activeDraftMap[member.id] || 0;
            const sessionMember = sessionCalc.members.find((m) => m.memberId === member.id);
            const memberBreakdown = receiptCalc?.breakdowns.get(member.id);

            const baseAmount =
              scope === 'all_bills'
                ? sessionMember?.preGlobalTotal || 0
                : memberBreakdown
                ? memberBreakdown.itemSubtotal
                : 0;

            const receiptDiscInfo =
              scope === 'all_bills'
                ? sessionMember?.receiptDiscountTotal || 0
                : memberBreakdown
                ? memberBreakdown.discountShare
                : 0;

            const isInitial = member.id === initialMemberId;

            return (
              <div
                key={member.id}
                className={`pt-3.5 first:pt-0 rounded-2xl transition-all ${
                  isInitial ? 'bg-brand-soft p-2.5 -mx-1 border border-brand-line' : ''
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold text-white shrink-0"
                      style={{ backgroundColor: member.color || '#8A5A5E' }}
                    >
                      {member.name.charAt(0).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <div className="font-bold text-ink text-sm truncate flex items-center gap-1.5">
                        <span>{member.name}</span>
                        {isInitial && (
                          <span className="text-xs font-extrabold bg-brand-soft text-brand-ink px-1.5 py-0.2 rounded-md">
                            Dipilih
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 text-xs text-muted flex-wrap">
                        <span>
                          {scope === 'all_bills' ? 'Total Semua Bill: ' : 'Pesanan: '}
                          {formatCurrency(baseAmount, session.currency)}
                        </span>
                        {receiptDiscInfo > 0 && (
                          <span className="font-semibold text-success bg-success-soft px-1.5 py-0.2 rounded border border-success-line">
                            {scope === 'all_bills' ? 'Diskon Struk: ' : 'Porsi Diskon: '}-
                            {formatCurrency(receiptDiscInfo, session.currency)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Discount input */}
                  <div className="flex items-center gap-1 shrink-0">
                    <span className="text-xs font-semibold text-danger">{currencyPrefix}</span>
                    <input
                      id={`member-discount-input-${scope}-${member.id}`}
                      type="text"
                      inputMode={session.currency === 'IDR' ? 'numeric' : 'decimal'}
                      value={
                        memberDiscount
                          ? session.currency === 'IDR'
                            ? memberDiscount.toLocaleString('id-ID')
                            : String(memberDiscount)
                          : ''
                      }
                      onChange={(e) =>
                        handleActiveChange(
                          member.id,
                          parseCurrencyInput(e.target.value, session.currency)
                        )
                      }
                      placeholder="0"
                      className="w-28 px-2.5 py-1.5 bg-danger-soft border border-danger-line rounded-xl text-right text-xs font-bold text-danger focus:outline-none focus:ring-2 focus:ring-danger-line focus:border-danger-line"
                    />
                  </div>
                </div>

                {/* Quick actions chips */}
                <div className="flex items-center gap-1.5 flex-wrap pl-10">
                  <button
                    type="button"
                    onClick={() => handleAddQuickAmount(member.id, 5000)}
                    className="text-xs font-bold px-2 py-0.5 bg-raised hover:bg-raised-2 text-ink-soft rounded-lg transition-colors"
                  >
                    +5rb
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAddQuickAmount(member.id, 10000)}
                    className="text-xs font-bold px-2 py-0.5 bg-raised hover:bg-raised-2 text-ink-soft rounded-lg transition-colors"
                  >
                    +10rb
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAddQuickAmount(member.id, 20000)}
                    className="text-xs font-bold px-2 py-0.5 bg-raised hover:bg-raised-2 text-ink-soft rounded-lg transition-colors"
                  >
                    +20rb
                  </button>
                  {baseAmount > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={() => handleApplyPercentage(member.id, 10, baseAmount)}
                        className="text-xs font-bold px-2 py-0.5 bg-brand-soft hover:bg-brand-soft text-brand-ink rounded-lg transition-colors"
                      >
                        10%
                      </button>
                      <button
                        type="button"
                        onClick={() => handleApplyPercentage(member.id, 20, baseAmount)}
                        className="text-xs font-bold px-2 py-0.5 bg-brand-soft hover:bg-brand-soft text-brand-ink rounded-lg transition-colors"
                      >
                        20%
                      </button>
                    </>
                  )}
                  {memberDiscount > 0 && (
                    <button
                      type="button"
                      onClick={() => handleResetMember(member.id)}
                      className="text-xs font-semibold px-2 py-0.5 text-muted hover:text-danger rounded-lg transition-colors ml-auto"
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
        <div className="p-4 sm:p-5 border-t bg-raised space-y-3">
          {scope === 'all_bills' && totalReceiptDiscounts > 0 && (
            <div className="flex items-center justify-between text-xs">
              <div className="text-ink-soft font-medium">
                Diskon Per Struk ({receiptMembersCount} orang):
              </div>
              <div className="font-bold text-success">
                -{formatCurrency(totalReceiptDiscounts, session.currency)}
              </div>
            </div>
          )}
          {scope === 'per_receipt' && totalAllBillsDiscounts > 0 && (
            <div className="flex items-center justify-between text-xs">
              <div className="text-ink-soft font-medium">
                Diskon Total Semua Bill ({allBillsMembersCount} orang):
              </div>
              <div className="font-bold text-brand-ink">
                -{formatCurrency(totalAllBillsDiscounts, session.currency)}
              </div>
            </div>
          )}
          <div className="flex items-center justify-between text-xs">
            <div className="text-ink-soft">
              {scope === 'all_bills' ? 'Total Diskon Semua Bill: ' : 'Total Diskon Struk Ini: '}
              <span className="font-semibold text-ink">{currentCount} orang</span>
            </div>
            <div className="font-extrabold text-sm text-danger">
              -{formatCurrency(currentTotal, session.currency)}
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 pt-1">
            <button
              type="button"
              onClick={handleResetAll}
              disabled={currentTotal === 0}
              className="px-3 py-2 text-xs font-semibold text-muted hover:text-danger disabled:opacity-40 disabled:hover:text-muted transition-colors flex items-center gap-1"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Tab Ini</span>
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-semibold text-ink-soft hover:bg-raised-2 rounded-xl transition-colors"
              >
                Batal
              </button>

              <button
                id="save-member-discounts-btn"
                type="button"
                onClick={handleSave}
                className="px-5 py-2 bg-brand hover:bg-card active:bg-card text-white text-xs font-bold rounded-full transition-all flex items-center gap-1.5"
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
