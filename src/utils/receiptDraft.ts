import type { Receipt, ReceiptCharge } from '../types';
import {
  getItemDiscountEntries,
  getItemDiscountTotal,
  getItemGrossTotal,
  getReceiptEffectiveCharges,
  normalizeReceiptItemDiscounts,
} from '../services/calculationEngine';

const sum = (charges: ReceiptCharge[], match: (c: ReceiptCharge) => boolean) =>
  charges.filter(match).reduce((total, c) => total + (Number(c.amount) || 0), 0);

/** Merapikan pesanan dan biaya, lalu menghitung ulang total struk. Null kalau tidak ada pesanan. */
export function finalizeReceipt(
  receipt: Receipt,
  charges: ReceiptCharge[] = getReceiptEffectiveCharges(receipt)
): Receipt | null {
  const source = receipt.items || [];
  const subtotal = source.reduce((total, item) => total + (Number(item.totalPrice) || 0), 0);
  const added = sum(charges, (c) => !c.isInclusive && c.type === 'charge');
  const discounts = sum(charges, (c) => c.type === 'discount' || c.category === 'discount');
  const memberDiscounts = receipt.memberDiscounts || {};
  const memberDiscountTotal = Object.values(memberDiscounts).reduce<number>((t, v) => t + (Number(v) || 0), 0);

  const items = source
    .filter((i) => i.name.trim() || i.totalPrice > 0 || getItemDiscountTotal(i) > 0)
    .map((i) => {
      const entries = getItemDiscountEntries(i).filter(
        (e) => e.name.trim() || e.amount > 0 || e.ocrStatus !== 'identified'
      );
      const gross = getItemGrossTotal(i);
      return normalizeReceiptItemDiscounts({
        ...i,
        name: i.name.trim() || 'Untitled Item',
        ...(entries.length > 0
          ? { grossTotalPrice: gross, discountEntries: entries }
          : { discountEntries: undefined, grossTotalPrice: undefined, totalPrice: gross }),
      });
    });
  if (items.length === 0) return null;

  const cleanedCharges: ReceiptCharge[] = charges
    .filter((c) => c.name.trim() || c.amount > 0)
    .map((c) => ({
      ...c,
      name: c.name.trim() || 'Biaya Struk',
      amount: Math.abs(Number(c.amount) || 0),
      distributionMethod: c.distributionMethod || 'proportional',
    }));

  return {
    ...receipt,
    items,
    subtotal,
    charges: cleanedCharges,
    tax: sum(cleanedCharges, (c) => c.category === 'tax' && !c.isInclusive),
    serviceCharge: sum(
      cleanedCharges,
      (c) => c.category === 'service_charge' && c.type === 'charge' && !c.isInclusive
    ),
    discount: sum(cleanedCharges, (c) => c.type === 'discount' || c.category === 'discount'),
    memberDiscounts,
    additionalFees: sum(
      cleanedCharges,
      (c) =>
        (c.category === 'additional_fee' || c.category === 'rounding' || c.category === 'other_charge') &&
        c.type === 'charge' &&
        !c.isInclusive
    ),
    grandTotal: Math.max(0, subtotal + added - discounts - memberDiscountTotal),
    feeDistribution: receipt.feeDistribution || 'proportional',
    discountDistribution: receipt.discountDistribution || 'proportional',
  };
}

/**
 * Hasil foto boleh langsung dibagi hanya kalau totalnya sama persis dengan total yang tercetak
 * dan tidak ada bagian yang ditandai meragukan.
 */
export function isScanTrusted(receipt: Receipt): boolean {
  const ai = receipt.aiInterpretations;
  const flagged =
    ai?.requiresUserVerification ||
    ai?.unresolvedAmbiguities?.length ||
    ai?.validationWarnings?.length ||
    ai?.fieldsToVerify?.length;
  if (flagged || !receipt.printedGrandTotal) return false;
  const uncertain = receipt.items.some(
    (item) =>
      !item.name.trim() ||
      !(item.totalPrice > 0) ||
      item.confidence === 'low' ||
      getItemDiscountEntries(item).some((e) => e.ocrStatus && e.ocrStatus !== 'identified')
  );
  if (uncertain || (receipt.charges || []).some((c) => c.confidence === 'low')) return false;
  const final = finalizeReceipt(receipt);
  return final !== null && Math.abs(final.grandTotal - receipt.printedGrandTotal) < 1;
}
