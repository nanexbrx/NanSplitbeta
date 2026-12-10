import React, { useState, Suspense, lazy } from 'react';
import { Check, Users, UserCheck, AlertTriangle, ArrowRight, ArrowLeft, Plus, Sparkles, Sliders, FileText } from 'lucide-react';
import { BillSession, Member, Receipt, ReceiptItem, ItemAllocation } from '../types';
import { getItemDiscountEntries, getItemGrossTotal } from '../services/calculationEngine';
import { formatCurrency } from '../utils/currency';

const ReceiptPhotoModal = lazy(() =>
  import('./ReceiptPhotoModal').then((m) => ({ default: m.ReceiptPhotoModal }))
);

interface ItemAllocationStepProps {
  session: BillSession;
  receipt: Receipt;
  onUpdateReceipt: (updatedReceipt: Receipt) => void;
  onAddAnotherReceipt: () => void;
  onFinishAndReviewBills: () => void;
  onBackToReview: () => void;
}

export const ItemAllocationStep: React.FC<ItemAllocationStepProps> = ({
  session,
  receipt,
  onUpdateReceipt,
  onAddAnotherReceipt,
  onFinishAndReviewBills,
  onBackToReview,
}) => {
  const members = session.members;
  const items = receipt.items || [];
  const [customModeItems, setCustomModeItems] = useState<Record<string, boolean>>({});
  const [showReceiptPhotoModal, setShowReceiptPhotoModal] = useState(false);

  // Helper to check if an item is assigned
  const getItemTotalPortions = (item: ReceiptItem): number => {
    return (item.allocations || []).reduce((acc, a) => acc + (a.portions || 0), 0);
  };

  const assignedCount = items.filter((item) => getItemTotalPortions(item) > 0).length;
  const totalCount = items.length;
  const isFullyAssigned = totalCount > 0 && assignedCount === totalCount;
  const progressPercent = totalCount > 0 ? Math.round((assignedCount / totalCount) * 100) : 0;

  // Toggle member participation in item
  const handleToggleMember = (itemId: string, memberId: string) => {
    const updated = items.map((item) => {
      if (item.id !== itemId) return item;

      const currentAllocs = item.allocations || [];
      const existing = currentAllocs.find((a) => a.memberId === memberId);

      let newAllocs: ItemAllocation[];
      if (existing) {
        // If already allocated, remove them
        newAllocs = currentAllocs.filter((a) => a.memberId !== memberId);
      } else {
        // Add them with 1 portion
        newAllocs = [...currentAllocs, { memberId, portions: 1 }];
      }

      return { ...item, allocations: newAllocs };
    });

    onUpdateReceipt({ ...receipt, items: updated });
  };

  // Adjust custom portion count (+ or -)
  const handleAdjustPortion = (itemId: string, memberId: string, delta: number) => {
    const updated = items.map((item) => {
      if (item.id !== itemId) return item;

      const currentAllocs = item.allocations || [];
      const existing = currentAllocs.find((a) => a.memberId === memberId);
      if (!existing) return item;

      const newPortions = Math.max(1, existing.portions + delta);
      const newAllocs = currentAllocs.map((a) =>
        a.memberId === memberId ? { ...a, portions: newPortions } : a
      );

      return { ...item, allocations: newAllocs };
    });

    onUpdateReceipt({ ...receipt, items: updated });
  };

  // Quick 1-tap: split item with all members
  const handleSplitWithAll = (itemId: string) => {
    const updated = items.map((item) => {
      if (item.id !== itemId) return item;
      const allAllocs: ItemAllocation[] = members.map((m) => ({
        memberId: m.id,
        portions: 1,
      }));
      return { ...item, allocations: allAllocs };
    });
    onUpdateReceipt({ ...receipt, items: updated });
  };

  // Quick: clear item allocation
  const handleClearItem = (itemId: string) => {
    const updated = items.map((item) => (item.id === itemId ? { ...item, allocations: [] } : item));
    onUpdateReceipt({ ...receipt, items: updated });
  };

  // Bulk action: Split all unassigned items equally among everyone
  const handleSplitAllUnassignedEqually = () => {
    const updated = items.map((item) => {
      if (getItemTotalPortions(item) > 0) return item;
      return {
        ...item,
        allocations: members.map((m) => ({ memberId: m.id, portions: 1 })),
      };
    });
    onUpdateReceipt({ ...receipt, items: updated });
  };

  const toggleCustomMode = (itemId: string) => {
    setCustomModeItems((prev) => ({
      ...prev,
      [itemId]: !prev[itemId],
    }));
  };

  return (
    <div className="max-w-2xl mx-auto px-4 py-6 sm:py-8 space-y-6 pb-32">
      {/* Header with Progress Bar */}
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="min-w-0">
            <div className="text-[10px] uppercase font-bold tracking-wider text-indigo-600 mb-0.5">
              Allocation • {receipt.merchantName || receipt.name}
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
              Who had what?
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            {(receipt.hasReceiptImage || receipt.imageUrl) && (
              <button
                type="button"
                onClick={() => setShowReceiptPhotoModal(true)}
                className="px-3.5 py-2 min-h-[38px] bg-sky-50 hover:bg-sky-100 active:bg-sky-200 text-sky-900 border-2 border-sky-300 text-xs font-bold rounded-xl shadow-xs transition-colors flex items-center gap-1.5"
              >
                <FileText className="w-4 h-4 text-sky-700 shrink-0" />
                <span>Lihat Struk</span>
              </button>
            )}
            <span
              className={`inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1.5 rounded-lg ${
                isFullyAssigned
                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                  : 'bg-amber-50 text-amber-700 border border-amber-200'
              }`}
            >
              {isFullyAssigned ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  <span>All Assigned</span>
                </>
              ) : (
                <span>
                  {assignedCount} of {totalCount} assigned
                </span>
              )}
            </span>
          </div>
        </div>

        {/* Progress meter */}
        <div className="w-full bg-slate-200 h-1.5 rounded-full overflow-hidden">
          <div
            className={`h-full transition-all duration-300 ${
              isFullyAssigned ? 'bg-emerald-500' : 'bg-indigo-600'
            }`}
            style={{ width: `${progressPercent}%` }}
          />
        </div>

        {!isFullyAssigned && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-amber-800 font-medium">
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
              <span>{totalCount - assignedCount} item(s) still need allocation.</span>
            </div>
            <button
              type="button"
              onClick={handleSplitAllUnassignedEqually}
              className="px-2.5 py-1 bg-amber-600 hover:bg-amber-700 active:bg-amber-800 text-white font-medium rounded-lg shrink-0 transition-colors"
            >
              Split Remaining Equally
            </button>
          </div>
        )}
      </div>

      {/* ITEMS LIST */}
      <div className="space-y-3">
        {items.map((item, index) => {
          const allocs = item.allocations || [];
          const totalPortions = getItemTotalPortions(item);
          const isAssigned = totalPortions > 0;
          const isShared = allocs.length > 1;
          const isCustom = customModeItems[item.id] || allocs.some((a) => a.portions > 1);
          const itemDiscounts = getItemDiscountEntries(item);
          const hasItemDiscounts = itemDiscounts.length > 0;
          const itemGross = hasItemDiscounts ? getItemGrossTotal(item) : item.totalPrice;

          return (
            <div
              key={item.id}
              className={`bg-white rounded-xl border transition-all p-4 space-y-3 shadow-xs ${
                isAssigned ? 'border-slate-200' : 'border-amber-200 bg-amber-50/10'
              }`}
            >
              {/* Item Header */}
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-400">#{index + 1}</span>
                    <h3 className="font-bold text-slate-900 text-base leading-snug truncate">
                      {item.name}
                    </h3>
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    {item.quantity > 1 ? `${item.quantity} × ` : ''}
                    {formatCurrency(item.unitPrice, receipt.currency)}
                  </div>
                </div>

                <div className="text-right shrink-0">
                  <div className={`font-extrabold text-slate-900 ${hasItemDiscounts ? 'text-sm text-slate-500 line-through' : 'text-base'}`}>
                    {formatCurrency(itemGross, receipt.currency)}
                  </div>
                  {isAssigned ? (
                    <span className="text-[11px] font-semibold text-emerald-600">
                      {isShared
                        ? isCustom
                          ? `Custom split (${totalPortions} portions)`
                          : `Split equally (${allocs.length})`
                        : 'Single person'}
                    </span>
                  ) : (
                    <span className="text-[11px] font-bold text-amber-600 uppercase">
                      Unassigned
                    </span>
                  )}
                </div>
              </div>

              {hasItemDiscounts && (
                <div className="bg-emerald-50/60 border border-emerald-200/70 rounded-lg px-3 py-2 space-y-1 text-xs">
                  {itemDiscounts.map((de) => (
                    <div key={de.id} className="flex items-center justify-between gap-2 text-emerald-800">
                      <span className="truncate flex items-center gap-1.5">
                        <span>{de.name}</span>
                        {de.percentage !== undefined && de.percentage !== null && (
                          <span className="text-[10px] text-emerald-700 font-semibold">({de.percentage}%)</span>
                        )}
                        {de.ocrStatus !== 'identified' && (
                          <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-100 text-amber-800 font-bold">
                            {de.ocrStatus === 'unclear' ? 'Belum Jelas' : 'Verifikasi'}
                          </span>
                        )}
                      </span>
                      <span className="font-semibold text-rose-700 shrink-0">
                        −{formatCurrency(de.amount, receipt.currency)}
                      </span>
                    </div>
                  ))}
                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-emerald-200/70 font-bold text-slate-900">
                    <span>Harga setelah diskon</span>
                    <span className="text-indigo-700">{formatCurrency(item.totalPrice, receipt.currency)}</span>
                  </div>
                </div>
              )}

              {/* Members Selection Bar - FAST 1-TAP */}
              <div className="pt-1">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1.5 flex items-center justify-between">
                  <span>Assign participants:</span>
                  <div className="flex items-center gap-2">
                    {allocs.length > 1 && (
                      <button
                        type="button"
                        onClick={() => toggleCustomMode(item.id)}
                        className={`text-[11px] font-bold flex items-center gap-1 px-1.5 py-0.5 rounded transition-colors ${
                          isCustom
                            ? 'bg-indigo-50 text-indigo-700'
                            : 'text-slate-500 hover:text-slate-800'
                        }`}
                      >
                        <Sliders className="w-3 h-3" />
                        <span>{isCustom ? 'Custom Portions' : 'Custom'}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => handleSplitWithAll(item.id)}
                      className="text-[11px] font-semibold text-indigo-600 hover:underline"
                    >
                      All
                    </button>

                    {allocs.length > 0 && (
                      <button
                        type="button"
                        onClick={() => handleClearItem(item.id)}
                        className="text-[11px] font-semibold text-slate-400 hover:text-rose-600"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>

                {/* Member pills grid */}
                <div className="flex flex-wrap gap-1.5">
                  {members.map((member) => {
                    const alloc = allocs.find((a) => a.memberId === member.id);
                    const isSelected = !!alloc;

                    return (
                      <button
                        type="button"
                        key={member.id}
                        onClick={() => handleToggleMember(item.id, member.id)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-1.5 ${
                          isSelected
                            ? 'bg-slate-900 text-white shadow-xs'
                            : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                        }`}
                      >
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: member.color || '#4F46E5' }}
                        />
                        <span>{member.name}</span>
                        {isSelected && <Check className="w-3 h-3 text-emerald-400 ml-0.5" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Custom Portions Steppers (shown when in custom mode or multiple portions) */}
              {isCustom && allocs.length > 0 && (
                <div className="pt-2 border-t border-slate-100 space-y-1.5 bg-slate-50 p-2.5 rounded-lg">
                  <div className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                    Portion Weights (Total: {totalPortions})
                  </div>
                  <div className="space-y-1">
                    {allocs.map((a) => {
                      const m = members.find((mem) => mem.id === a.memberId);
                      if (!m) return null;
                      const portionValue = Math.round(
                        (item.totalPrice * a.portions) / totalPortions
                      );

                      return (
                        <div
                          key={a.memberId}
                          className="flex items-center justify-between text-xs font-semibold text-slate-700 py-1 border-b border-slate-200/60 last:border-none"
                        >
                          <div className="flex items-center gap-1.5">
                            <span
                              className="w-2 h-2 rounded-full"
                              style={{ backgroundColor: m.color }}
                            />
                            <span>{m.name}</span>
                            <span className="text-[11px] text-slate-400 font-normal">
                              ({formatCurrency(portionValue, receipt.currency)})
                            </span>
                          </div>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleAdjustPortion(item.id, a.memberId, -1)}
                              disabled={a.portions <= 1}
                              className="w-6 h-6 rounded bg-white border border-slate-200 text-slate-700 flex items-center justify-center font-bold disabled:opacity-30 hover:bg-slate-100"
                            >
                              -
                            </button>
                            <span className="w-4 text-center font-bold text-sm">
                              {a.portions}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleAdjustPortion(item.id, a.memberId, 1)}
                              className="w-6 h-6 rounded bg-white border border-slate-200 text-slate-700 flex items-center justify-center font-bold hover:bg-slate-100"
                            >
                              +
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Bottom Sticky Actions */}
      <div className="fixed bottom-0 inset-x-0 bg-white border-t border-slate-200 py-3 px-4 z-20 shadow-lg">
        <div className="max-w-2xl mx-auto flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBackToReview}
            className="px-3.5 py-2 text-xs sm:text-sm font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors flex items-center gap-1"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Edit Receipt</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              id="alloc-add-receipt-btn"
              type="button"
              onClick={onAddAnotherReceipt}
              className="px-3.5 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 font-medium text-xs sm:text-sm rounded-lg shadow-xs transition-colors flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4 text-indigo-600" />
              <span>Add Another Receipt</span>
            </button>

            <button
              id="alloc-finish-btn"
              type="button"
              onClick={onFinishAndReviewBills}
              className="px-4 sm:px-5 py-2 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white font-medium text-xs sm:text-sm rounded-lg shadow-sm transition-colors flex items-center gap-1.5"
            >
              <span>View Consolidated Bills</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {showReceiptPhotoModal && (
        <Suspense fallback={null}>
          <ReceiptPhotoModal
            receipt={receipt}
            isOpen={showReceiptPhotoModal}
            sessionId={session.id}
            ownerUid={session.userId}
            shareToken={session.paymentHub?.shareToken}
            receiptIndex={Math.max(
              0,
              (session.receipts || []).findIndex((r) => r.id === receipt.id)
            )}
            onClose={() => setShowReceiptPhotoModal(false)}
            onUpdateReceipt={onUpdateReceipt}
          />
        </Suspense>
      )}
    </div>
  );
};
