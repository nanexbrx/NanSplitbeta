import {
  BillSession,
  Member,
  MemberConsolidatedBill,
  MemberReceiptBreakdown,
  Receipt,
  ReceiptCalculationResult,
  ReceiptCharge,
  SessionCalculationResult,
} from '../types';
import { generateMemberPaymentQris } from './qrisEngine';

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

    if (totalPortions === 0) {
      unallocatedItemsCount++;
      unallocatedAmount += item.totalPrice;
      continue;
    }

    const isShared = activeAllocations.length > 1;

    for (const alloc of activeAllocations) {
      const portionRatio = alloc.portions / totalPortions;
      const memberItemCost = item.totalPrice * portionRatio;
      const rawQty = portionRatio * (item.quantity || 1);
      const memberQuantity = Math.round(rawQty * 100) / 100;

      const memberBreakdown = breakdowns.get(alloc.memberId);
      if (memberBreakdown) {
        memberBreakdown.items.push({
          itemId: item.id,
          itemName: item.name,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          portions: alloc.portions,
          totalPortions,
          amount: memberItemCost,
          isShared,
          memberQuantity,
        });
        memberBreakdown.itemSubtotal += memberItemCost;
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

  // Process each receipt independently (preserving per-receipt calculations untouched)
  for (const receipt of receipts) {
    preGlobalGrandTotal += receipt.grandTotal || 0;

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

/**
 * Cleanly format the quantity of an item consumed by a specific member (e.g. "1x", "2x", "0.5x").
 */
export function formatMemberQuantity(qty: number = 1): string {
  if (!qty || isNaN(qty)) return '1x';
  if (Number.isInteger(qty)) {
    return `${qty}x`;
  }
  const rounded = Math.round(qty * 100) / 100;
  if (Math.abs(rounded - 0.5) < 0.01) return '0.5x';
  if (Math.abs(rounded - 0.25) < 0.01) return '0.25x';
  if (Math.abs(rounded - 0.75) < 0.01) return '0.75x';
  if (Math.abs(rounded - 0.33) < 0.02) return '1/3x';
  if (Math.abs(rounded - 0.67) < 0.02) return '2/3x';
  return `${rounded}x`;
}
