import {
  BillSession,
  ItemDiscountEntry,
  ItemDiscountOcrStatus,
  Member,
  MemberConsolidatedBill,
  MemberItemDiscountShare,
  MemberReceiptBreakdown,
  Receipt,
  ReceiptCalculationResult,
  ReceiptCharge,
  ReceiptItem,
  SessionCalculationResult,
} from '../types';
import { generateMemberPaymentQris } from './qrisEngine';

const VALID_ITEM_DISCOUNT_OCR_STATUSES = new Set<ItemDiscountOcrStatus>([
  'identified',
  'needs_verification',
  'unclear',
]);

export function normalizeItemDiscountOcrStatus(raw: unknown): ItemDiscountOcrStatus {
  if (typeof raw === 'string' && VALID_ITEM_DISCOUNT_OCR_STATUSES.has(raw as ItemDiscountOcrStatus)) {
    return raw as ItemDiscountOcrStatus;
  }
  return 'identified';
}

export function getItemDiscountEntries(item: Pick<ReceiptItem, 'discountEntries'>): ItemDiscountEntry[] {
  if (!item || !Array.isArray(item.discountEntries) || item.discountEntries.length === 0) {
    return [];
  }
  return item.discountEntries
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry, idx) => {
      const amount = Math.max(0, Number(entry.amount) || 0);
      const rawPct = entry.percentage;
      const percentage =
        rawPct !== null && rawPct !== undefined && Number.isFinite(Number(rawPct)) && Number(rawPct) >= 0
          ? Number(rawPct)
          : undefined;
      const source =
        typeof entry.source === 'string' && entry.source.trim()
          ? entry.source.trim()
          : undefined;
      return {
        id: typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `disc_${idx + 1}`,
        name: typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : 'Diskon Item',
        amount,
        ...(percentage !== undefined ? { percentage } : {}),
        ...(source ? { source } : {}),
        ocrStatus: normalizeItemDiscountOcrStatus(entry.ocrStatus),
      };
    });
}

export function getItemDiscountTotal(item: Pick<ReceiptItem, 'discountEntries'>): number {
  return getItemDiscountEntries(item).reduce((sum, entry) => sum + entry.amount, 0);
}

export function getItemGrossTotal(
  item: Pick<ReceiptItem, 'quantity' | 'unitPrice' | 'grossTotalPrice' | 'totalPrice' | 'discountEntries'>
): number {
  const entries = getItemDiscountEntries(item);
  if (
    typeof item.grossTotalPrice === 'number' &&
    Number.isFinite(item.grossTotalPrice) &&
    item.grossTotalPrice >= 0
  ) {
    return item.grossTotalPrice;
  }
  const discTotal = entries.reduce((sum, entry) => sum + entry.amount, 0);
  if (discTotal > 0) {
    const qty = Math.max(1, Number(item.quantity) || 1);
    const unit = Math.max(0, Number(item.unitPrice) || 0);
    const fromUnit = Math.round(qty * unit);
    const netPlusDisc = Math.max(0, Number(item.totalPrice) || 0) + discTotal;
    return fromUnit >= netPlusDisc ? fromUnit : netPlusDisc;
  }
  return Math.max(0, Number(item.totalPrice) || 0);
}

export function getItemNetTotal(
  item: Pick<ReceiptItem, 'quantity' | 'unitPrice' | 'grossTotalPrice' | 'totalPrice' | 'discountEntries'>
): number {
  const entries = getItemDiscountEntries(item);
  if (entries.length === 0) {
    return Math.max(0, Number(item.totalPrice) || 0);
  }
  const gross = getItemGrossTotal(item);
  const discTotal = entries.reduce((sum, entry) => sum + entry.amount, 0);
  return Math.max(0, gross - discTotal);
}

export function normalizeReceiptItemDiscounts(item: ReceiptItem): ReceiptItem {
  const entries = getItemDiscountEntries(item);
  if (entries.length === 0) {
    const { discountEntries: _removedEntries, grossTotalPrice: _removedGross, ...rest } = item;
    const qty = Math.max(1, Number(rest.quantity) || 1);
    const total = Math.max(0, Number(rest.totalPrice) || 0);
    const unit = Number.isFinite(Number(rest.unitPrice)) && Number(rest.unitPrice) >= 0
      ? Number(rest.unitPrice)
      : Math.round(total / qty);
    return {
      ...rest,
      quantity: qty,
      unitPrice: unit,
      totalPrice: total,
    };
  }
  const gross = getItemGrossTotal(item);
  const discTotal = entries.reduce((sum, e) => sum + e.amount, 0);
  const net = Math.max(0, gross - discTotal);
  const qty = Math.max(1, Number(item.quantity) || 1);
  const unit =
    Number.isFinite(Number(item.unitPrice)) && Number(item.unitPrice) > 0
      ? Number(item.unitPrice)
      : Math.round(gross / qty);
  return {
    ...item,
    quantity: qty,
    unitPrice: unit,
    grossTotalPrice: gross,
    totalPrice: net,
    discountEntries: entries,
  };
}

export function moveReceiptItemDiscount(
  items: ReceiptItem[],
  sourceItemId: string,
  discountId: string,
  targetItemId: string
): ReceiptItem[] {
  if (!sourceItemId || !targetItemId || sourceItemId === targetItemId) {
    return items;
  }
  const sourceItem = items.find((i) => i.id === sourceItemId);
  const targetExists = items.some((i) => i.id === targetItemId);
  if (!sourceItem || !targetExists) return items;

  const sourceEntries = getItemDiscountEntries(sourceItem);
  const entryToMove = sourceEntries.find((e) => e.id === discountId);
  if (!entryToMove) return items;

  const sourceGross = getItemGrossTotal(sourceItem);

  return items.map((itm) => {
    if (itm.id === sourceItemId) {
      const remaining = getItemDiscountEntries(itm).filter((e) => e.id !== discountId);
      if (remaining.length === 0) {
        return normalizeReceiptItemDiscounts({
          ...itm,
          grossTotalPrice: undefined,
          discountEntries: undefined,
          totalPrice: sourceGross,
        });
      }
      return normalizeReceiptItemDiscounts({
        ...itm,
        grossTotalPrice: sourceGross,
        discountEntries: remaining,
      });
    }
    if (itm.id === targetItemId) {
      const targetGross = getItemGrossTotal(itm);
      const nextEntries = [...getItemDiscountEntries(itm), entryToMove];
      return normalizeReceiptItemDiscounts({
        ...itm,
        grossTotalPrice: targetGross,
        discountEntries: nextEntries,
      });
    }
    return itm;
  });
}

export function getReceiptItemsGrossSubtotal(receipt: Pick<Receipt, 'items'>): number {
  return (receipt.items || []).reduce((sum, item) => sum + getItemGrossTotal(item), 0);
}

export function getReceiptItemsDiscountTotal(receipt: Pick<Receipt, 'items'>): number {
  return (receipt.items || []).reduce((sum, item) => sum + getItemDiscountTotal(item), 0);
}

export interface ReceiptDiscountReconciliation {
  itemsGrossSubtotal: number;
  itemsDiscountTotal: number;
  itemsNetSubtotal: number;
  receiptChargesTotal: number;
  receiptLevelDiscountTotal: number;
  personalDiscountTotal: number;
  totalAllDiscounts: number;
  computedGrandTotal: number;
  printedSubtotal?: number;
  printedGrandTotal?: number;
  subtotalDiff: number | null;
  grandTotalDiff: number | null;
  hasMismatch: boolean;
}

export function reconcileReceiptDiscounts(receipt: Receipt): ReceiptDiscountReconciliation {
  const itemsGrossSubtotal = getReceiptItemsGrossSubtotal(receipt);
  const itemsDiscountTotal = getReceiptItemsDiscountTotal(receipt);
  const itemsNetSubtotal = (receipt.items || []).reduce(
    (sum, item) => sum + getItemNetTotal(item),
    0
  );

  const effectiveCharges = getReceiptEffectiveCharges(receipt);
  const receiptChargesTotal = effectiveCharges
    .filter((c) => !c.isInclusive && c.type === 'charge')
    .reduce((sum, c) => sum + (Number(c.amount) || 0), 0);
  const receiptLevelDiscountTotal = effectiveCharges
    .filter((c) => c.type === 'discount' || c.category === 'discount')
    .reduce((sum, c) => sum + (Number(c.amount) || 0), 0);
  const personalDiscountTotal = Object.values(receipt.memberDiscounts || {}).reduce<number>(
    (sum, v) => sum + Math.max(0, Number(v) || 0),
    0
  );

  const computedGrandTotal = Math.max(
    0,
    itemsNetSubtotal + receiptChargesTotal - receiptLevelDiscountTotal - personalDiscountTotal
  );

  const printedSubtotal =
    typeof receipt.printedSubtotal === 'number' &&
    Number.isFinite(receipt.printedSubtotal) &&
    receipt.printedSubtotal > 0
      ? receipt.printedSubtotal
      : undefined;
  const printedGrandTotal =
    typeof receipt.printedGrandTotal === 'number' &&
    Number.isFinite(receipt.printedGrandTotal) &&
    receipt.printedGrandTotal > 0
      ? receipt.printedGrandTotal
      : undefined;

  let subtotalDiff: number | null = null;
  if (printedSubtotal !== undefined) {
    // Retail receipts (like AEON) may print either pre-discount gross subtotal or post-discount net subtotal
    const diffVsNet = itemsNetSubtotal - printedSubtotal;
    const diffVsGross = itemsGrossSubtotal - printedSubtotal;
    subtotalDiff =
      Math.abs(diffVsNet) <= Math.abs(diffVsGross) ? diffVsNet : diffVsGross;
  }

  const grandTotalDiff =
    printedGrandTotal !== undefined ? computedGrandTotal - printedGrandTotal : null;

  const hasMismatch =
    (subtotalDiff !== null && Math.abs(subtotalDiff) > 5) ||
    (grandTotalDiff !== null && Math.abs(grandTotalDiff) > 5);

  return {
    itemsGrossSubtotal,
    itemsDiscountTotal,
    itemsNetSubtotal,
    receiptChargesTotal,
    receiptLevelDiscountTotal,
    personalDiscountTotal,
    totalAllDiscounts: itemsDiscountTotal + receiptLevelDiscountTotal + personalDiscountTotal,
    computedGrandTotal,
    printedSubtotal,
    printedGrandTotal,
    subtotalDiff,
    grandTotalDiff,
    hasMismatch,
  };
}

/**
 * Deterministically rounds an array of float numbers such that:
 * sum(rounded) === targetTotal
 *
 * Uses the Largest Remainder Method (Hamilton-Hare algorithm).
 */
export function distributeRoundingRemainder(
  rawValues: { id: string; raw: number }[],
  targetTotal: number
): Map<string, number> {
  const result = new Map<string, number>();
  if (rawValues.length === 0) return result;

  // Handle case where targetTotal is 0
  if (Math.round(targetTotal) === 0) {
    for (const item of rawValues) {
      result.set(item.id, 0);
    }
    return result;
  }

  // 1. Integer floor and track remainders
  const flooredItems = rawValues.map((item) => {
    const floorVal = Math.floor(item.raw);
    const remainder = item.raw - floorVal;
    return {
      id: item.id,
      floorVal,
      remainder,
    };
  });

  const currentSum = flooredItems.reduce((acc, curr) => acc + curr.floorVal, 0);
  const diff = Math.round(targetTotal) - currentSum;

  // 2. Sort by descending remainder
  flooredItems.sort((a, b) => b.remainder - a.remainder);

  // 3. Distribute diff units to the top items with highest remainders
  for (let i = 0; i < flooredItems.length; i++) {
    const item = flooredItems[i];
    const addOn = i < diff ? 1 : 0;
    result.set(item.id, item.floorVal + addOn);
  }

  return result;
}

/**
 * Extracts or synthesizes effective charges from a receipt.
 * Ensures 100% backwards compatibility with legacy receipts stored in Firestore.
 */
export function getReceiptEffectiveCharges(receipt: Receipt): ReceiptCharge[] {
  if (receipt.charges && Array.isArray(receipt.charges) && receipt.charges.length > 0) {
    return receipt.charges;
  }

  // Synthesize from legacy fields
  const synthesized: ReceiptCharge[] = [];

  if ((receipt.tax || 0) > 0) {
    synthesized.push({
      id: `legacy_tax_${receipt.id}`,
      name: 'Pajak (PB1 / PPN)',
      category: 'tax',
      type: 'charge',
      amount: receipt.tax || 0,
      distributionMethod: receipt.feeDistribution || 'proportional',
    });
  }

  if ((receipt.serviceCharge || 0) > 0) {
    synthesized.push({
      id: `legacy_sc_${receipt.id}`,
      name: 'Service Charge',
      category: 'service_charge',
      type: 'charge',
      amount: receipt.serviceCharge || 0,
      distributionMethod: receipt.feeDistribution || 'proportional',
    });
  }

  if ((receipt.additionalFees || 0) > 0) {
    synthesized.push({
      id: `legacy_fees_${receipt.id}`,
      name: 'Biaya Tambahan / Packaging',
      category: 'additional_fee',
      type: 'charge',
      amount: receipt.additionalFees || 0,
      distributionMethod: receipt.feeDistribution || 'proportional',
    });
  }

  if ((receipt.discount || 0) > 0) {
    synthesized.push({
      id: `legacy_disc_${receipt.id}`,
      name: 'Diskon Struk',
      category: 'discount',
      type: 'discount',
      amount: receipt.discount || 0,
      distributionMethod: receipt.discountDistribution || 'proportional',
    });
  }

  return synthesized;
}

/**
 * Calculates allocations and fees for a single receipt across session members.
 * Supports dynamic charges, multiple fee categories, and contextual distribution methods.
 */
export function calculateReceiptBill(
  receipt: Receipt,
  members: Member[]
): {
  breakdowns: Map<string, MemberReceiptBreakdown>;
  receiptGrandTotal: number;
  membersAllocatedSum: number;
  unallocatedItemsCount: number;
  unallocatedAmount: number;
} {
  const memberMap = new Map<string, Member>(members.map((m) => [m.id, m]));
  const breakdowns = new Map<string, MemberReceiptBreakdown>();

  for (const member of members) {
    breakdowns.set(member.id, {
      receiptId: receipt.id,
      receiptName: receipt.name || receipt.merchantName || 'Receipt',
      merchantName: receipt.merchantName || 'Merchant',
      items: [],
      itemSubtotal: 0,
      taxShare: 0,
      serviceShare: 0,
      discountShare: 0,
      personalDiscount: 0,
      totalDiscount: 0,
      feeShare: 0,
      chargeShares: [],
      netTotal: 0,
    });
  }

  let unallocatedItemsCount = 0;
  let unallocatedAmount = 0;

  // 1. Process items and portions
  for (const item of receipt.items) {
    const activeAllocations = (item.allocations || []).filter(
      (a) => a.portions > 0 && memberMap.has(a.memberId)
    );

    const totalPortions = activeAllocations.reduce((sum, a) => sum + a.portions, 0);
    const netItemTotal = getItemNetTotal(item);
    const itemEntries = getItemDiscountEntries(item);
    const hasItemDiscounts = itemEntries.length > 0;
    const grossItemTotal = hasItemDiscounts ? getItemGrossTotal(item) : netItemTotal;

    if (totalPortions === 0) {
      unallocatedItemsCount++;
      unallocatedAmount += netItemTotal;
      continue;
    }

    const isShared = activeAllocations.length > 1;

    for (const alloc of activeAllocations) {
      const portionRatio = alloc.portions / totalPortions;
      const memberItemCost = netItemTotal * portionRatio;
      const rawQty = portionRatio * (item.quantity || 1);
      const memberQuantity = Math.round(rawQty * 10000) / 10000;

      let memberDiscountShares: MemberItemDiscountShare[] | undefined;
      let memberItemDiscountSum = 0;
      let memberGrossAmount: number | undefined;

      if (hasItemDiscounts) {
        memberGrossAmount = grossItemTotal * portionRatio;
        memberDiscountShares = itemEntries.map((e) => ({
          id: e.id,
          name: e.name,
          amount: e.amount * portionRatio,
          ...(e.percentage != null ? { percentage: e.percentage } : {}),
          ...(e.source ? { source: e.source } : {}),
          ocrStatus: e.ocrStatus,
        }));
        memberItemDiscountSum = memberDiscountShares.reduce((s, e) => s + e.amount, 0);
      }

      const memberBreakdown = breakdowns.get(alloc.memberId);
      if (memberBreakdown) {
        memberBreakdown.items.push({
          itemId: item.id,
          itemName: item.name,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          ...(hasItemDiscounts
            ? {
                grossAmount: memberGrossAmount,
                itemDiscountTotal: memberItemDiscountSum,
                discountEntries: memberDiscountShares,
              }
            : {}),
          portions: alloc.portions,
          totalPortions,
          amount: memberItemCost,
          isShared,
          memberQuantity,
        });
        memberBreakdown.itemSubtotal += memberItemCost;
        if (hasItemDiscounts && memberItemDiscountSum > 0) {
          memberBreakdown.itemDiscountTotal =
            (memberBreakdown.itemDiscountTotal || 0) + memberItemDiscountSum;
        }
      }
    }
  }

  // 2. Compute total allocated item subtotal across members
  let totalAllocatedSubtotal = 0;
  for (const b of breakdowns.values()) {
    totalAllocatedSubtotal += b.itemSubtotal;
  }

  const participatingMemberIds = Array.from(breakdowns.entries())
    .filter(([_, b]) => b.itemSubtotal > 0)
    .map(([id]) => id);

  const numParticipants = participatingMemberIds.length > 0 ? participatingMemberIds.length : members.length;

  // 3. Process Dynamic Charges
  const effectiveCharges = getReceiptEffectiveCharges(receipt);

  for (const charge of effectiveCharges) {
    const method = charge.distributionMethod || 'proportional';
    const isDiscount = charge.type === 'discount' || charge.category === 'discount';
    const isInclusive = Boolean(charge.isInclusive);

    for (const [memberId, breakdown] of breakdowns.entries()) {
      let ratio = 0;
      if (method === 'equal') {
        if (participatingMemberIds.length > 0) {
          ratio = participatingMemberIds.includes(memberId) ? 1 / numParticipants : 0;
        } else {
          ratio = members.length > 0 ? 1 / members.length : 0;
        }
      } else {
        // Proportional to itemSubtotal
        ratio = totalAllocatedSubtotal > 0 ? breakdown.itemSubtotal / totalAllocatedSubtotal : 0;
      }

      const rawShare = (charge.amount || 0) * ratio;

      if (!breakdown.chargeShares) {
        breakdown.chargeShares = [];
      }

      breakdown.chargeShares.push({
        chargeId: charge.id,
        name: charge.name,
        category: charge.category,
        type: isDiscount ? 'discount' : 'charge',
        amount: rawShare,
        isInclusive,
      });

      // If inclusive, do NOT add to totals to prevent double-counting with item prices
      if (!isInclusive) {
        if (isDiscount) {
          breakdown.discountShare += rawShare;
        } else if (charge.category === 'tax') {
          breakdown.taxShare += rawShare;
        } else if (charge.category === 'service_charge') {
          breakdown.serviceShare += rawShare;
        } else {
          // additional_fee, rounding, other_charge
          breakdown.feeShare += rawShare;
        }
      }
    }
  }

  // 4. Calculate Personal Discounts and Preliminary Net Total
  for (const [memberId, breakdown] of breakdowns.entries()) {
    const personalDiscount = (receipt.memberDiscounts && Number(receipt.memberDiscounts[memberId])) || 0;
    breakdown.personalDiscount = personalDiscount;
    breakdown.totalDiscount = breakdown.discountShare + personalDiscount;

    // Raw float net
    breakdown.netTotal = Math.max(
      0,
      breakdown.itemSubtotal +
        breakdown.taxShare +
        breakdown.serviceShare +
        breakdown.feeShare -
        breakdown.discountShare -
        personalDiscount
    );
  }

  // 5. Deterministic Rounding to guarantee: sum(netTotal) === receiptGrandTotal
  // Note: If some items are unallocated, the allocated target is (receiptGrandTotal - unallocated portion)
  const targetToDistribute = Math.max(0, receipt.grandTotal - unallocatedAmount);

  const rawNetList = Array.from(breakdowns.entries()).map(([id, b]) => ({
    id,
    raw: b.netTotal,
  }));

  const roundedMap = distributeRoundingRemainder(rawNetList, targetToDistribute);

  for (const [id, roundedVal] of roundedMap.entries()) {
    const b = breakdowns.get(id);
    if (b) {
      b.netTotal = roundedVal;
    }
  }

  const membersAllocatedSum = Array.from(breakdowns.values()).reduce((sum, b) => sum + b.netTotal, 0);

  return {
    breakdowns,
    receiptGrandTotal: receipt.grandTotal,
    membersAllocatedSum,
    unallocatedItemsCount,
    unallocatedAmount,
  };
}

/**
 * Authoritative Session Billing Engine:
 * Consolidates ALL receipts in the session for every member.
 * Calculates dynamic QRIS payment payloads if host has configured merchant QRIS.
 */
export function calculateSessionBill(
  session: BillSession,
  options?: { skipQris?: boolean }
): SessionCalculationResult {
  const members = session.members || [];
  const receipts = session.receipts || [];

  const receiptCalculations: ReceiptCalculationResult[] = [];
  const memberConsolidatedMap = new Map<string, MemberConsolidatedBill>();

  for (const member of members) {
    const isPayer = !!session.payerMemberId && session.payerMemberId === member.id;
    // Payer is automatically marked as paid (auto lunas)
    const paymentStatus = isPayer
      ? 'manually_paid'
      : session.paymentStatuses?.[member.id] || 'unpaid';

    memberConsolidatedMap.set(member.id, {
      memberId: member.id,
      memberName: member.name,
      avatar: member.avatar,
      color: member.color,
      isPayer,
      receiptBreakdowns: [],
      totalItemSubtotal: 0,
      totalItemDiscount: 0,
      totalTax: 0,
      totalService: 0,
      totalDiscount: 0,
      receiptDiscountTotal: 0,
      globalDiscountShare: 0,
      preGlobalTotal: 0,
      totalPersonalDiscount: 0,
      totalFees: 0,
      finalTotal: 0,
      paymentStatus,
    });
  }

  let preGlobalGrandTotal = 0;
  let unallocatedItemsTotal = 0;
  let sessionItemDiscountTotal = 0;

  // Process each receipt independently (preserving per-receipt calculations untouched)
  for (const receipt of receipts) {
    preGlobalGrandTotal += receipt.grandTotal || 0;
    sessionItemDiscountTotal += getReceiptItemsDiscountTotal(receipt);

    const receiptResult = calculateReceiptBill(receipt, members);
    unallocatedItemsTotal += receiptResult.unallocatedItemsCount;

    const isReceiptReconciled =
      receiptResult.unallocatedItemsCount === 0 &&
      receiptResult.membersAllocatedSum === receipt.grandTotal;

    receiptCalculations.push({
      receiptId: receipt.id,
      merchantName: receipt.merchantName || 'Receipt',
      receiptGrandTotal: receipt.grandTotal,
      membersAllocatedSum: receiptResult.membersAllocatedSum,
      unallocatedItemsCount: receiptResult.unallocatedItemsCount,
      isReceiptReconciled,
      discrepancy: receipt.grandTotal - receiptResult.membersAllocatedSum,
    });

    // Merge into member's consolidated totals
    for (const [memberId, breakdown] of receiptResult.breakdowns.entries()) {
      const consolidated = memberConsolidatedMap.get(memberId);
      if (consolidated) {
        // Only push breakdown if member actually ordered items or paid fees in this receipt
        if (breakdown.items.length > 0 || breakdown.netTotal > 0) {
          consolidated.receiptBreakdowns.push(breakdown);
        }
        consolidated.totalItemSubtotal += breakdown.itemSubtotal;
        consolidated.totalItemDiscount =
          (consolidated.totalItemDiscount || 0) + (breakdown.itemDiscountTotal || 0);
        consolidated.totalTax += breakdown.taxShare;
        consolidated.totalService += breakdown.serviceShare;
        consolidated.receiptDiscountTotal =
          (consolidated.receiptDiscountTotal || 0) + breakdown.totalDiscount;
        consolidated.totalPersonalDiscount =
          (consolidated.totalPersonalDiscount || 0) + (breakdown.personalDiscount || 0);
        consolidated.totalFees += breakdown.feeShare;
        consolidated.preGlobalTotal = (consolidated.preGlobalTotal || 0) + breakdown.netTotal;
      }
    }
  }

  const consolidatedMembersList = Array.from(memberConsolidatedMap.values());
  const preGlobalAllocatedTotal = consolidatedMembersList.reduce(
    (acc, m) => acc + (m.preGlobalTotal || 0),
    0
  );
  const receiptDiscountTotal = consolidatedMembersList.reduce(
    (acc, m) => acc + (m.receiptDiscountTotal || 0),
    0
  );

  const perMemberGlobalMap = session.memberGlobalDiscounts || {};
  const hasPerMemberGlobalEntries = Object.values(perMemberGlobalMap).some(
    (v) => Number.isFinite(Number(v)) && Number(v) > 0
  );

  const requestedLegacyGlobalDiscount = Math.max(0, Number(session.globalDiscount) || 0);
  const roundedPreGlobalGrandTotal = Math.max(0, Math.round(preGlobalGrandTotal));
  const roundedPreGlobalAllocatedTotal = Math.max(0, Math.round(preGlobalAllocatedTotal));

  let appliedGlobalDiscountSession = 0;

  if (hasPerMemberGlobalEntries) {
    // Primary mode: per-person discount applied to each member's consolidated total across ALL bills
    let sumAppliedMemberDiscounts = 0;
    for (const m of consolidatedMembersList) {
      const preTotal = m.preGlobalTotal || 0;
      const requestedMemberDisc = Math.max(0, Math.round(Number(perMemberGlobalMap[m.memberId]) || 0));
      const clampedShare = Math.min(preTotal, requestedMemberDisc);
      m.globalDiscountShare = clampedShare;
      m.totalDiscount = (m.receiptDiscountTotal || 0) + clampedShare;
      m.finalTotal = Math.max(0, preTotal - clampedShare);
      sumAppliedMemberDiscounts += clampedShare;
    }
    appliedGlobalDiscountSession = Math.min(sumAppliedMemberDiscounts, roundedPreGlobalGrandTotal);
  } else if (requestedLegacyGlobalDiscount > 0) {
    // Legacy scalar fallback: distribute proportionally across members with preGlobalTotal > 0
    appliedGlobalDiscountSession = Math.min(
      Math.round(requestedLegacyGlobalDiscount),
      roundedPreGlobalGrandTotal
    );
    const appliedGlobalDiscountMembers = Math.min(
      Math.round(requestedLegacyGlobalDiscount),
      roundedPreGlobalAllocatedTotal
    );

    if (appliedGlobalDiscountMembers > 0 && roundedPreGlobalAllocatedTotal > 0) {
      const positiveMembers = consolidatedMembersList.filter((m) => (m.preGlobalTotal || 0) > 0);
      const rawGlobalShares = positiveMembers.map((m) => ({
        id: m.memberId,
        raw: ((m.preGlobalTotal || 0) / roundedPreGlobalAllocatedTotal) * appliedGlobalDiscountMembers,
      }));
      const globalShareMap = distributeRoundingRemainder(
        rawGlobalShares,
        appliedGlobalDiscountMembers
      );

      for (const m of consolidatedMembersList) {
        const preTotal = m.preGlobalTotal || 0;
        const rawShare = globalShareMap.get(m.memberId) || 0;
        const clampedShare = Math.min(preTotal, Math.max(0, rawShare));
        m.globalDiscountShare = clampedShare;
        m.totalDiscount = (m.receiptDiscountTotal || 0) + clampedShare;
        m.finalTotal = Math.max(0, preTotal - clampedShare);
      }
    } else {
      for (const m of consolidatedMembersList) {
        const preTotal = m.preGlobalTotal || 0;
        m.globalDiscountShare = 0;
        m.totalDiscount = m.receiptDiscountTotal || 0;
        m.finalTotal = preTotal;
      }
    }
  } else {
    for (const m of consolidatedMembersList) {
      const preTotal = m.preGlobalTotal || 0;
      m.globalDiscountShare = 0;
      m.totalDiscount = m.receiptDiscountTotal || 0;
      m.finalTotal = preTotal;
    }
  }

  const grandTotal = Math.max(0, preGlobalGrandTotal - appliedGlobalDiscountSession);
  const allocatedGrandTotal = consolidatedMembersList.reduce((acc, m) => acc + m.finalTotal, 0);

  // Generate dynamic QRIS for each member using finalTotal AFTER global discount
  if (!options?.skipQris && session.merchantQrisPayload && session.includeQris !== false) {
    for (const m of consolidatedMembersList) {
      if (m.finalTotal > 0) {
        const qrisResult = generateMemberPaymentQris(session.merchantQrisPayload, m.finalTotal);
        if (qrisResult.success && qrisResult.payload) {
          m.qrisPayload = qrisResult.payload;
        } else {
          m.qrisError = qrisResult.error;
        }
      }
    }
  }

  const discrepancy = grandTotal - allocatedGrandTotal;
  const isReconciled = unallocatedItemsTotal === 0 && discrepancy === 0;
  const totalDiscount = receiptDiscountTotal + appliedGlobalDiscountSession;

  return {
    totalReceipts: receipts.length,
    preGlobalGrandTotal,
    itemDiscountTotal: sessionItemDiscountTotal,
    receiptDiscountTotal,
    globalDiscount: appliedGlobalDiscountSession,
    totalDiscount,
    grandTotal,
    allocatedGrandTotal,
    isReconciled,
    discrepancy,
    members: consolidatedMembersList,
    receiptCalculations,
    unallocatedItemsTotal,
  };
}

export const PORTION_EPSILON = 0.001;

export function roundPortionValue(val: number, decimals = 6): number {
  if (!Number.isFinite(val)) return 0;
  const factor = Math.pow(10, decimals);
  const rounded = Math.round((val + Number.EPSILON) * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function formatPortionValue(val: number): string {
  if (!Number.isFinite(val)) return '0';
  const rounded = roundPortionValue(val, 4);
  if (Number.isInteger(rounded)) return String(rounded);
  return rounded.toFixed(4).replace(/\.?0+$/, '');
}

export function parsePortionInput(raw: string): number | null {
  const cleaned = String(raw ?? '').trim().replace(',', '.');
  if (!cleaned) return null;
  if (!/^-?\d*(\.\d+)?$/.test(cleaned) || cleaned === '-' || cleaned === '.') return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num)) return null;
  return num;
}

export function isItemFractionalAllocation(item: { allocations?: Array<{ portions: number }> }): boolean {
  return (item.allocations || []).some(
    (a) => typeof a.portions === 'number' && Number.isFinite(a.portions) && a.portions > 0 && !Number.isInteger(a.portions)
  );
}

export function getAllocationPortionTotal(allocations: Array<{ portions: number }>): number {
  let sum = 0;
  for (const a of allocations || []) {
    if (typeof a.portions === 'number' && Number.isFinite(a.portions) && a.portions > 0) {
      sum += a.portions;
    }
  }
  return roundPortionValue(sum, 6);
}

export function validateItemFractionalAllocation(
  quantity: number,
  allocations: Array<{ memberId: string; portions: number }>
): {
  valid: boolean;
  total: number;
  expected: number;
  remaining: number;
  error?: string;
} {
  const expected = Number.isFinite(quantity) && quantity > 0 ? roundPortionValue(quantity, 6) : 1;
  if (!Array.isArray(allocations) || allocations.length === 0) {
    return { valid: false, total: 0, expected, remaining: expected, error: 'Pilih minimal 1 peserta.' };
  }
  let sum = 0;
  for (const a of allocations) {
    if (typeof a.portions !== 'number' || !Number.isFinite(a.portions)) {
      return { valid: false, total: roundPortionValue(sum, 6), expected, remaining: roundPortionValue(expected - sum, 6), error: 'Ada nilai porsi yang tidak valid.' };
    }
    if (a.portions < 0) {
      return { valid: false, total: roundPortionValue(sum, 6), expected, remaining: roundPortionValue(expected - sum, 6), error: 'Nilai porsi tidak boleh negatif.' };
    }
    sum += a.portions;
  }
  const total = roundPortionValue(sum, 6);
  const remaining = roundPortionValue(expected - total, 6);
  if (total <= 0) {
    return { valid: false, total: 0, expected, remaining: expected, error: 'Total porsi harus lebih dari 0.' };
  }
  if (Math.abs(total - expected) > PORTION_EPSILON) {
    if (total < expected) {
      return {
        valid: false,
        total,
        expected,
        remaining,
        error: `Sisa ${formatPortionValue(remaining)} porsi belum dibagi (total ${formatPortionValue(total)} / ${formatPortionValue(expected)}).`,
      };
    }
    return {
      valid: false,
      total,
      expected,
      remaining,
      error: `Total porsi melebihi qty dibeli (+${formatPortionValue(total - expected)} dari ${formatPortionValue(expected)}).`,
    };
  }
  return { valid: true, total, expected, remaining: 0 };
}

export function splitRemainingPortionEvenly(
  quantity: number,
  currentAllocations: Array<{ memberId: string; portions: number }>,
  lockedMemberIds: string[],
  targetMemberIds: string[]
): Array<{ memberId: string; portions: number }> {
  const expected = Number.isFinite(quantity) && quantity > 0 ? roundPortionValue(quantity, 6) : 1;
  const lockedSet = new Set(lockedMemberIds);
  const targetList = Array.from(new Set(targetMemberIds.filter((id) => !lockedSet.has(id))));

  const lockedAllocs = currentAllocations
    .filter((a) => lockedSet.has(a.memberId) && Number.isFinite(a.portions) && a.portions > 0)
    .map((a) => ({ memberId: a.memberId, portions: roundPortionValue(a.portions, 4) }));

  const lockedSum = lockedAllocs.reduce((sum, a) => sum + a.portions, 0);
  const remaining = roundPortionValue(Math.max(0, expected - lockedSum), 6);

  if (targetList.length === 0) {
    return lockedAllocs;
  }

  const baseShare = Math.floor((remaining / targetList.length) * 10000) / 10000;
  let assignedSoFar = 0;
  const targetAllocs = targetList.map((memberId, idx) => {
    if (idx === targetList.length - 1) {
      const exactLast = roundPortionValue(Math.max(0, remaining - assignedSoFar), 4);
      return { memberId, portions: exactLast };
    }
    assignedSoFar += baseShare;
    return { memberId, portions: roundPortionValue(baseShare, 4) };
  });

  const orderMap = new Map<string, number>();
  currentAllocations.forEach((a, idx) => orderMap.set(a.memberId, idx));
  const combined = [...lockedAllocs, ...targetAllocs];
  combined.sort((a, b) => (orderMap.get(a.memberId) ?? 999) - (orderMap.get(b.memberId) ?? 999));
  return combined;
}

export function allocateAmountHamiltonHare(
  totalAmount: number,
  entries: Array<{ memberId: string; portions: number }>
): Map<string, number> {
  const result = new Map<string, number>();
  const active = entries.filter((e) => Number.isFinite(e.portions) && e.portions > 0);
  if (active.length === 0) return result;
  const totalPortions = active.reduce((sum, e) => sum + e.portions, 0);
  if (totalPortions <= 0) return result;
  const roundedTotal = Math.round(totalAmount);
  const isNeg = roundedTotal < 0;
  const absTotal = Math.abs(roundedTotal);

  const items = active.map((e, index) => {
    const exact = (absTotal * e.portions) / totalPortions;
    const floored = Math.floor(exact);
    return { memberId: e.memberId, index, share: floored, remainder: exact - floored };
  });
  const remainderToDistribute = absTotal - items.reduce((s, it) => s + it.share, 0);
  items.sort((a, b) => {
    if (Math.abs(b.remainder - a.remainder) > 1e-9) return b.remainder - a.remainder;
    return a.index - b.index;
  });
  for (let i = 0; i < remainderToDistribute && i < items.length; i++) {
    items[i].share += 1;
  }
  for (const it of items) {
    result.set(it.memberId, isNeg ? -it.share : it.share);
  }
  return result;
}

/**
 * Cleanly format the quantity of an item consumed by a specific member (e.g. "1x", "2x", "0.5x", "0.3333x").
 */
export function formatMemberQuantity(qty: number = 1): string {
  if (!qty || !Number.isFinite(qty)) return '1x';
  const clean = roundPortionValue(qty, 4);
  if (Number.isInteger(clean)) {
    return `${clean}x`;
  }
  if (Math.abs(clean - 0.5) < 0.005) return '0.5x';
  if (Math.abs(clean - 0.25) < 0.005) return '0.25x';
  if (Math.abs(clean - 0.75) < 0.005) return '0.75x';
  if (Math.abs(clean - 1 / 3) < 0.005) return '1/3x';
  if (Math.abs(clean - 2 / 3) < 0.005) return '2/3x';
  return `${clean.toFixed(4).replace(/\.?0+$/, '')}x`;
}
