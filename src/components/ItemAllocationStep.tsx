import React, { useState, Suspense, lazy, useRef } from 'react';
import {
  Check,
  AlertTriangle,
  ArrowRight,
  ArrowLeft,
  Plus,
  Sliders,
  FileText,
  Lock,
  Unlock,
  RotateCcw,
  Divide,
} from 'lucide-react';
import { BillSession, Receipt, ReceiptItem, ItemAllocation } from '../types';
import {
  getItemDiscountEntries,
  getItemGrossTotal,
  isItemFractionalAllocation,
  getAllocationPortionTotal,
  validateItemFractionalAllocation,
  splitRemainingPortionEvenly,
  allocateAmountHamiltonHare,
  formatPortionValue,
  parsePortionInput,
  roundPortionValue,
  PORTION_EPSILON,
} from '../services/calculationEngine';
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
  // Raw text drafts for decimal inputs keyed by `${itemId}:${memberId}` so users can type "0." or "0,3333" smoothly
  const [portionDrafts, setPortionDrafts] = useState<Record<string, string>>({});
  // Track which members have been locked (pinned full/manual portions) per item for "Bagi Sisa Rata"
  const [lockedMembersByItem, setLockedMembersByItem] = useState<Record<string, string[]>>({});
  const [validationAlert, setValidationAlert] = useState<string | null>(null);
  const [showReceiptPhotoModal, setShowReceiptPhotoModal] = useState(false);
  const itemRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const draftKey = (itemId: string, memberId: string) => `${itemId}:${memberId}`;

  const getItemQuantity = (item: ReceiptItem): number => {
    return typeof item.quantity === 'number' && Number.isFinite(item.quantity) && item.quantity > 0
      ? item.quantity
      : 1;
  };

  const getItemTotalPortions = (item: ReceiptItem): number => {
    return getAllocationPortionTotal(item.allocations || []);
  };

  // Resolve effective allocations for validation & live preview (including any in-progress raw drafts)
  const getEffectiveAllocations = (
    item: ReceiptItem
  ): { allocs: ItemAllocation[]; hasBadText: boolean; badMemberName?: string } => {
    const base = item.allocations || [];
    let hasBadText = false;
    let badMemberName: string | undefined;

    const allocs = base.map((a) => {
      const k = draftKey(item.id, a.memberId);
      if (!(k in portionDrafts)) return a;
      const raw = portionDrafts[k];
      if (!raw.trim()) {
        return { ...a, portions: 0 };
      }
      const parsed = parsePortionInput(raw);
      if (parsed === null) {
        hasBadText = true;
        badMemberName = members.find((m) => m.id === a.memberId)?.name || 'Peserta';
        return a;
      }
      return { ...a, portions: parsed };
    });

    return { allocs, hasBadText, badMemberName };
  };

  const isItemInCustomMode = (item: ReceiptItem): boolean => {
    return Boolean(
      customModeItems[item.id] ||
        isItemFractionalAllocation(item) ||
        (item.allocations || []).some((a) => a.portions > 1)
    );
  };

  const isItemStrictFractional = (item: ReceiptItem): boolean => {
    return Boolean(customModeItems[item.id] || isItemFractionalAllocation(item));
  };

  const getItemValidationError = (item: ReceiptItem): string | null => {
    const { allocs, hasBadText, badMemberName } = getEffectiveAllocations(item);
    if (hasBadText) {
      return `Format angka porsi tidak valid untuk ${badMemberName}.`;
    }
    if (!isItemStrictFractional(item)) {
      return null;
    }
    const val = validateItemFractionalAllocation(getItemQuantity(item), allocs);
    return val.valid ? null : val.error || 'Total porsi harus sama dengan qty dibeli.';
  };

  const invalidCustomItems = items
    .map((item) => ({ item, error: getItemValidationError(item) }))
    .filter((x): x is { item: ReceiptItem; error: string } => Boolean(x.error));

  const assignedCount = items.filter((item) => getItemTotalPortions(item) > 0).length;
  const totalCount = items.length;
  const isFullyAssigned = totalCount > 0 && assignedCount === totalCount;
  const progressPercent = totalCount > 0 ? Math.round((assignedCount / totalCount) * 100) : 0;

  const clearDraftsForItem = (itemId: string) => {
    setPortionDrafts((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const k of Object.keys(next)) {
        if (k.startsWith(`${itemId}:`)) {
          delete next[k];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  };

  const setDraftValue = (itemId: string, memberId: string, raw: string) => {
    setPortionDrafts((prev) => ({
      ...prev,
      [draftKey(itemId, memberId)]: raw,
    }));
  };

  const clearDraftValue = (itemId: string, memberId: string) => {
    const k = draftKey(itemId, memberId);
    setPortionDrafts((prev) => {
      if (!(k in prev)) return prev;
      const next = { ...prev };
      delete next[k];
      return next;
    });
  };

  // Toggle member participation in item
  const handleToggleMember = (itemId: string, memberId: string) => {
    setValidationAlert(null);
    const updated = items.map((item) => {
      if (item.id !== itemId) return item;

      const currentAllocs = item.allocations || [];
      const existing = currentAllocs.find((a) => a.memberId === memberId);

      let newAllocs: ItemAllocation[];
      if (existing) {
        newAllocs = currentAllocs.filter((a) => a.memberId !== memberId);
        clearDraftValue(itemId, memberId);
        setLockedMembersByItem((prev) => ({
          ...prev,
          [itemId]: (prev[itemId] || []).filter((id) => id !== memberId),
        }));
      } else {
        const defaultPortion = isItemStrictFractional(item) ? 0 : 1;
        newAllocs = [...currentAllocs, { memberId, portions: defaultPortion }];
      }

      return { ...item, allocations: newAllocs };
    });

    onUpdateReceipt({ ...receipt, items: updated });
  };

  // Toggle lock status on a member's portion (used by "Bagi Sisa Rata")
  const handleToggleLock = (itemId: string, memberId: string) => {
    setLockedMembersByItem((prev) => {
      const current = new Set(prev[itemId] || []);
      if (current.has(memberId)) {
        current.delete(memberId);
      } else {
        current.add(memberId);
      }
      return { ...prev, [itemId]: Array.from(current) };
    });
  };

  // Set exact portion for a member (commits valid non-negative numbers to receipt; keeps drafts local)
  const handleSetPortion = (
    itemId: string,
    memberId: string,
    value: number,
    options?: { lock?: boolean }
  ) => {
    setValidationAlert(null);
    const safeVal = roundPortionValue(Math.max(0, value), 4);
    clearDraftValue(itemId, memberId);

    const updated = items.map((item) => {
      if (item.id !== itemId) return item;
      const currentAllocs = item.allocations || [];
      const existing = currentAllocs.find((a) => a.memberId === memberId);
      if (!existing) return item;
      return {
        ...item,
        allocations: currentAllocs.map((a) =>
          a.memberId === memberId ? { ...a, portions: safeVal } : a
        ),
      };
    });

    if (options?.lock) {
      setLockedMembersByItem((prev) => {
        const nextSet = new Set(prev[itemId] || []);
        nextSet.add(memberId);
        return { ...prev, [itemId]: Array.from(nextSet) };
      });
    }

    onUpdateReceipt({ ...receipt, items: updated });
  };

  // Adjust custom portion count (+ or - delta, supports fractional deltas like ±0.5)
  const handleAdjustPortion = (itemId: string, memberId: string, delta: number) => {
    const item = items.find((it) => it.id === itemId);
    if (!item) return;
    const { allocs } = getEffectiveAllocations(item);
    const existing = allocs.find((a) => a.memberId === memberId);
    if (!existing) return;

    const currentVal = Number.isFinite(existing.portions) ? existing.portions : 0;
    const nextVal = roundPortionValue(Math.max(0, currentVal + delta), 4);
    handleSetPortion(itemId, memberId, nextVal);
  };

  // Handle manual decimal input typing (supports "." and ",")
  const handleManualPortionChange = (itemId: string, memberId: string, raw: string) => {
    setValidationAlert(null);
    setDraftValue(itemId, memberId, raw);

    const trimmed = raw.trim();
    if (!trimmed) {
      return;
    }
    const parsed = parsePortionInput(trimmed);
    if (parsed !== null && parsed >= 0) {
      const updated = items.map((item) => {
        if (item.id !== itemId) return item;
        return {
          ...item,
          allocations: (item.allocations || []).map((a) =>
            a.memberId === memberId ? { ...a, portions: roundPortionValue(parsed, 4) } : a
          ),
        };
      });
      onUpdateReceipt({ ...receipt, items: updated });
    }
  };

  const handleManualPortionBlur = (itemId: string, memberId: string) => {
    const k = draftKey(itemId, memberId);
    const raw = portionDrafts[k];
    if (raw === undefined) return;
    const parsed = parsePortionInput(raw);
    if (parsed !== null && parsed >= 0) {
      clearDraftValue(itemId, memberId);
    }
  };

  // Split total item quantity evenly across currently selected participants
  const handleSplitSelectedEqually = (itemId: string) => {
    setValidationAlert(null);
    clearDraftsForItem(itemId);
    const updated = items.map((item) => {
      if (item.id !== itemId) return item;
      const allocs = item.allocations || [];
      const targetIds = allocs.length > 0 ? allocs.map((a) => a.memberId) : members.map((m) => m.id);
      const splitAllocs = splitRemainingPortionEvenly(getItemQuantity(item), allocs, [], targetIds);
      return { ...item, allocations: splitAllocs };
    });
    setLockedMembersByItem((prev) => ({ ...prev, [itemId]: [] }));
    onUpdateReceipt({ ...receipt, items: updated });
  };

  // Split remaining quantity evenly among unlocked participants (keeps locked/full members fixed)
  const handleSplitRemainingEvenly = (itemId: string) => {
    setValidationAlert(null);
    clearDraftsForItem(itemId);
    const updated = items.map((item) => {
      if (item.id !== itemId) return item;
      const { allocs } = getEffectiveAllocations(item);
      const locked = (lockedMembersByItem[itemId] || []).filter((id) =>
        allocs.some((a) => a.memberId === id && a.portions > 0)
      );
      const targetIds = allocs.map((a) => a.memberId).filter((id) => !locked.includes(id));
      if (targetIds.length === 0) return item;
      const nextAllocs = splitRemainingPortionEvenly(getItemQuantity(item), allocs, locked, targetIds);
      return { ...item, allocations: nextAllocs };
    });
    onUpdateReceipt({ ...receipt, items: updated });
  };

  // Quick 1-tap: split item with all members
  const handleSplitWithAll = (itemId: string) => {
    setValidationAlert(null);
    clearDraftsForItem(itemId);
    const updated = items.map((item) => {
      if (item.id !== itemId) return item;
      if (isItemStrictFractional(item)) {
        const nextAllocs = splitRemainingPortionEvenly(
          getItemQuantity(item),
          item.allocations || [],
          [],
          members.map((m) => m.id)
        );
        return { ...item, allocations: nextAllocs };
      }
      return {
        ...item,
        allocations: members.map((m) => ({ memberId: m.id, portions: 1 })),
      };
    });
    setLockedMembersByItem((prev) => ({ ...prev, [itemId]: [] }));
    onUpdateReceipt({ ...receipt, items: updated });
  };

  // Quick: clear item allocation
  const handleClearItem = (itemId: string) => {
    setValidationAlert(null);
    clearDraftsForItem(itemId);
    setLockedMembersByItem((prev) => ({ ...prev, [itemId]: [] }));
    const updated = items.map((item) => (item.id === itemId ? { ...item, allocations: [] } : item));
    onUpdateReceipt({ ...receipt, items: updated });
  };

  // Reset all portions inside custom mode to 0 (keeping selected members)
  const handleResetCustomPortions = (itemId: string) => {
    setValidationAlert(null);
    clearDraftsForItem(itemId);
    setLockedMembersByItem((prev) => ({ ...prev, [itemId]: [] }));
    const updated = items.map((item) => {
      if (item.id !== itemId) return item;
      return {
        ...item,
        allocations: (item.allocations || []).map((a) => ({ ...a, portions: 0 })),
      };
    });
    onUpdateReceipt({ ...receipt, items: updated });
  };

  // Bulk action: Split all unassigned items equally among everyone
  const handleSplitAllUnassignedEqually = () => {
    setValidationAlert(null);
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
    setValidationAlert(null);
    const item = items.find((it) => it.id === itemId);
    const nextEnabled = !(item ? isItemInCustomMode(item) : false);
    if (!nextEnabled) {
      clearDraftsForItem(itemId);
    }
    setCustomModeItems((prev) => ({
      ...prev,
      [itemId]: nextEnabled,
    }));
  };

  const guardBeforeNavigate = (proceed: () => void) => {
    if (invalidCustomItems.length > 0) {
      const first = invalidCustomItems[0];
      setValidationAlert(
        `Perbaiki alokasi Custom Portion pada "${first.item.name}": ${first.error}`
      );
      const el = itemRefs.current[first.item.id];
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      return;
    }
    setValidationAlert(null);
    proceed();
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
                isFullyAssigned && invalidCustomItems.length === 0
                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                  : 'bg-amber-50 text-amber-700 border border-amber-200'
              }`}
            >
              {isFullyAssigned && invalidCustomItems.length === 0 ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  <span>All Assigned</span>
                </>
              ) : invalidCustomItems.length > 0 ? (
                <span>{invalidCustomItems.length} porsi perlu diperbaiki</span>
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
              invalidCustomItems.length > 0
                ? 'bg-rose-500'
                : isFullyAssigned
                  ? 'bg-emerald-500'
                  : 'bg-indigo-600'
            }`}
            style={{ width: `${progressPercent}%` }}
          />
        </div>

        {validationAlert && (
          <div
            role="alert"
            className="bg-rose-50 border border-rose-300 rounded-xl p-3 flex items-start gap-2 text-xs text-rose-800 font-semibold"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600 mt-0.5" />
            <span>{validationAlert}</span>
          </div>
        )}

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
          const itemQty = getItemQuantity(item);
          const { allocs: effectiveAllocs, hasBadText, badMemberName } = getEffectiveAllocations(item);
          const rawAllocs = item.allocations || [];
          const totalPortions = getAllocationPortionTotal(effectiveAllocs);
          const isAssigned = totalPortions > 0;
          const isShared = rawAllocs.length > 1;
          const isCustom = isItemInCustomMode(item);
          const isStrictFractional = isItemStrictFractional(item);
          const itemValidation = validateItemFractionalAllocation(itemQty, effectiveAllocs);
          const itemError = hasBadText
            ? `Format angka tidak valid untuk ${badMemberName}.`
            : isStrictFractional && !itemValidation.valid
              ? itemValidation.error || 'Total porsi tidak sesuai qty.'
              : null;

          const lockedIds = lockedMembersByItem[item.id] || [];
          const lockedSum = roundPortionValue(
            effectiveAllocs
              .filter((a) => lockedIds.includes(a.memberId) && a.portions > 0)
              .reduce((s, a) => s + a.portions, 0),
            4
          );
          const unlockedCount = effectiveAllocs.filter((a) => !lockedIds.includes(a.memberId)).length;
          const canSplitRemaining = unlockedCount > 0 && itemQty > lockedSum - PORTION_EPSILON;

          const previewShares = allocateAmountHamiltonHare(
            item.totalPrice,
            effectiveAllocs.map((a) => ({ memberId: a.memberId, portions: a.portions > 0 ? a.portions : 0 }))
          );

          const itemDiscounts = getItemDiscountEntries(item);
          const hasItemDiscounts = itemDiscounts.length > 0;
          const itemGross = hasItemDiscounts ? getItemGrossTotal(item) : item.totalPrice;

          return (
            <div
              key={item.id}
              ref={(el) => {
                itemRefs.current[item.id] = el;
              }}
              data-item-id={item.id}
              className={`bg-white rounded-xl border transition-all p-4 space-y-3 shadow-xs ${
                itemError
                  ? 'border-rose-300 ring-1 ring-rose-200 bg-rose-50/15'
                  : isAssigned
                    ? 'border-slate-200'
                    : 'border-amber-200 bg-amber-50/10'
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
                    {itemQty > 1 ? `${formatPortionValue(itemQty)} × ` : ''}
                    {formatCurrency(item.unitPrice, receipt.currency)}
                  </div>
                </div>

                <div className="text-right shrink-0">
                  <div
                    className={`font-extrabold text-slate-900 ${
                      hasItemDiscounts ? 'text-sm text-slate-500 line-through' : 'text-base'
                    }`}
                  >
                    {formatCurrency(itemGross, receipt.currency)}
                  </div>
                  {itemError ? (
                    <span className="text-[11px] font-bold text-rose-600">
                      Perlu koreksi
                    </span>
                  ) : isAssigned ? (
                    <span className="text-[11px] font-semibold text-emerald-600">
                      {isShared
                        ? isCustom
                          ? `Custom (${formatPortionValue(totalPortions)} / ${formatPortionValue(itemQty)})`
                          : `Split equally (${rawAllocs.length})`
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
                          <span className="text-[10px] text-emerald-700 font-semibold">
                            ({de.percentage}%)
                          </span>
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
                    <span className="text-indigo-700">
                      {formatCurrency(item.totalPrice, receipt.currency)}
                    </span>
                  </div>
                </div>
              )}

              {/* Members Selection Bar - FAST 1-TAP */}
              <div className="pt-1">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1.5 flex items-center justify-between gap-2 flex-wrap">
                  <span>Assign participants:</span>
                  <div className="flex items-center gap-2">
                    {rawAllocs.length > 0 && (
                      <button
                        type="button"
                        onClick={() => toggleCustomMode(item.id)}
                        className={`text-[11px] font-bold flex items-center gap-1 px-2 py-0.5 rounded-md transition-colors border ${
                          isCustom
                            ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                            : 'text-slate-600 border-slate-200 hover:text-slate-900 hover:bg-slate-50'
                        }`}
                      >
                        <Sliders className="w-3 h-3" />
                        <span>{isCustom ? 'Custom Portion' : 'Custom'}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => handleSplitWithAll(item.id)}
                      className="text-[11px] font-semibold text-indigo-600 hover:underline"
                    >
                      All
                    </button>

                    {rawAllocs.length > 0 && (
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
                    const alloc = rawAllocs.find((a) => a.memberId === member.id);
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

              {/* Advanced Custom Portion (Fractional) Editor */}
              {isCustom && rawAllocs.length > 0 && (
                <div className="pt-2.5 border-t border-slate-100 space-y-2.5 bg-slate-50 p-3 rounded-xl">
                  {/* Top Bar: Total & Quick Actions */}
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                      Custom Portion • Qty {formatPortionValue(itemQty)}
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        onClick={() => handleSplitSelectedEqually(item.id)}
                        className="px-2 py-1 text-[11px] font-bold bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 rounded-md transition-colors flex items-center gap-1"
                        title="Bagi total qty rata ke semua peserta terpilih"
                      >
                        <Divide className="w-3 h-3" />
                        <span>Semua Rata</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSplitRemainingEvenly(item.id)}
                        disabled={!canSplitRemaining}
                        className="px-2 py-1 text-[11px] font-bold bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white rounded-md transition-colors"
                        title="Kunci porsi penuh lalu bagi sisa qty rata ke peserta lain"
                      >
                        Bagi Sisa Rata
                      </button>
                      <button
                        type="button"
                        onClick={() => handleResetCustomPortions(item.id)}
                        className="px-2 py-1 text-[11px] font-semibold bg-white hover:bg-slate-100 text-slate-600 border border-slate-200 rounded-md transition-colors flex items-center gap-1"
                        title="Reset porsi menjadi 0"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Reset</span>
                      </button>
                    </div>
                  </div>

                  {/* Per-member portion rows */}
                  <div className="space-y-1.5">
                    {rawAllocs.map((a) => {
                      const m = members.find((mem) => mem.id === a.memberId);
                      if (!m) return null;
                      const k = draftKey(item.id, a.memberId);
                      const isLocked = lockedIds.includes(a.memberId);
                      const inputVal = k in portionDrafts ? portionDrafts[k] : formatPortionValue(a.portions);
                      const parsedDraft = k in portionDrafts ? parsePortionInput(portionDrafts[k]) : a.portions;
                      const isRowBad = k in portionDrafts && (parsedDraft === null || parsedDraft < 0);
                      const shareAmount = previewShares.get(a.memberId) ?? 0;

                      return (
                        <div
                          key={a.memberId}
                          className={`flex items-center justify-between gap-2 text-xs font-semibold text-slate-700 bg-white border rounded-lg px-2.5 py-2 ${
                            isRowBad ? 'border-rose-300' : 'border-slate-200/80'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0 flex-1">
                            <button
                              type="button"
                              onClick={() => handleToggleLock(item.id, a.memberId)}
                              aria-label={isLocked ? `Buka kunci porsi ${m.name}` : `Kunci porsi ${m.name}`}
                              title={isLocked ? 'Terkunci saat Bagi Sisa Rata' : 'Klik untuk mengunci porsi'}
                              className={`p-1 rounded-md border transition-colors shrink-0 ${
                                isLocked
                                  ? 'bg-amber-50 text-amber-700 border-amber-300'
                                  : 'bg-slate-50 text-slate-400 border-slate-200 hover:text-slate-700'
                              }`}
                            >
                              {isLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                            </button>
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: m.color || '#4F46E5' }}
                            />
                            <div className="min-w-0">
                              <div className="truncate text-slate-900 font-bold">{m.name}</div>
                              <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                                {formatCurrency(shareAmount, receipt.currency)}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleSetPortion(item.id, a.memberId, 1, { lock: true })}
                              className="px-1.5 h-7 rounded-md bg-slate-100 hover:bg-indigo-100 text-slate-700 hover:text-indigo-700 text-[10px] font-bold transition-colors"
                              title="Set 1 porsi penuh dan kunci"
                            >
                              Full 1
                            </button>
                            <button
                              type="button"
                              onClick={() => handleAdjustPortion(item.id, a.memberId, -0.5)}
                              disabled={a.portions <= 0 && !(k in portionDrafts)}
                              aria-label={`Kurangi 0.5 porsi ${m.name}`}
                              className="w-7 h-7 rounded-md bg-white border border-slate-200 text-slate-700 flex items-center justify-center font-bold disabled:opacity-30 hover:bg-slate-100"
                            >
                              −
                            </button>
                            <input
                              type="text"
                              inputMode="decimal"
                              aria-label={`Porsi ${m.name} untuk ${item.name}`}
                              value={inputVal}
                              onChange={(e) =>
                                handleManualPortionChange(item.id, a.memberId, e.target.value)
                              }
                              onBlur={() => handleManualPortionBlur(item.id, a.memberId)}
                              placeholder="0"
                              className={`w-16 h-7 text-center font-mono font-bold text-xs rounded-md border bg-white focus:outline-none focus:ring-2 ${
                                isRowBad
                                  ? 'border-rose-400 text-rose-700 focus:ring-rose-200'
                                  : 'border-slate-300 text-slate-900 focus:border-indigo-500 focus:ring-indigo-100'
                              }`}
                            />
                            <button
                              type="button"
                              onClick={() => handleAdjustPortion(item.id, a.memberId, 0.5)}
                              aria-label={`Tambah 0.5 porsi ${m.name}`}
                              className="w-7 h-7 rounded-md bg-white border border-slate-200 text-slate-700 flex items-center justify-center font-bold hover:bg-slate-100"
                            >
                              +
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Real-time Allocation Validation Summary */}
                  <div
                    className={`rounded-lg px-3 py-2 text-xs flex items-center justify-between gap-2 flex-wrap border ${
                      itemError
                        ? 'bg-rose-50 border-rose-200 text-rose-800'
                        : itemValidation.valid
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                          : 'bg-white border-slate-200 text-slate-700'
                    }`}
                  >
                    <span className="font-bold">
                      Total Porsi: {formatPortionValue(totalPortions)} / {formatPortionValue(itemQty)}
                    </span>
                    <span className="text-[11px] font-semibold">
                      {itemError
                        ? itemError
                        : itemValidation.valid
                          ? `Pas • Total ${formatCurrency(
                              Array.from(previewShares.values()).reduce((s, v) => s + v, 0),
                              receipt.currency
                            )}`
                          : `Sisa ${formatPortionValue(itemValidation.remaining)} porsi`}
                    </span>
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
              onClick={() => guardBeforeNavigate(onAddAnotherReceipt)}
              disabled={invalidCustomItems.length > 0}
              className="px-3.5 py-2 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed text-slate-800 font-medium text-xs sm:text-sm rounded-lg shadow-xs transition-colors flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4 text-indigo-600" />
              <span>Add Another Receipt</span>
            </button>

            <button
              id="alloc-finish-btn"
              type="button"
              onClick={() => guardBeforeNavigate(onFinishAndReviewBills)}
              disabled={invalidCustomItems.length > 0}
              className="px-4 sm:px-5 py-2 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 disabled:bg-slate-300 disabled:cursor-not-allowed text-white font-medium text-xs sm:text-sm rounded-lg shadow-sm transition-colors flex items-center gap-1.5"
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
