import assert from 'node:assert/strict';
import type { Receipt } from '../types';
import { finalizeReceipt, isScanTrusted } from '../utils/receiptDraft';

const receipt = (patch: Partial<Receipt> = {}): Receipt => ({
  id: 'r',
  name: 'Kopi',
  merchantName: 'Kopi',
  date: '2026-12-29',
  currency: 'IDR',
  items: [
    { id: 'a', name: 'Nasi', quantity: 1, unitPrice: 35000, totalPrice: 35000, allocations: [] },
    { id: 'b', name: 'Teh', quantity: 2, unitPrice: 8000, totalPrice: 16000, allocations: [] },
  ],
  subtotal: 51000,
  tax: 5100,
  serviceCharge: 0,
  discount: 1000,
  additionalFees: 0,
  charges: [
    { id: 't', name: 'PB1', category: 'tax', type: 'charge', amount: 5100, distributionMethod: 'proportional' },
    { id: 'd', name: 'Promo', category: 'discount', type: 'discount', amount: 1000, distributionMethod: 'proportional' },
  ],
  grandTotal: 55100,
  printedGrandTotal: 55100,
  feeDistribution: 'proportional',
  discountDistribution: 'proportional',
  ...patch,
});

const done = finalizeReceipt(receipt())!;
assert.deepEqual([done.subtotal, done.tax, done.discount, done.grandTotal], [51000, 5100, 1000, 55100]);
assert.equal(finalizeReceipt(receipt(), [])!.grandTotal, 51000, 'removing every charge must not bring the old ones back');
assert.equal(finalizeReceipt(receipt({ items: [] })), null);

assert.equal(isScanTrusted(receipt()), true);
assert.equal(isScanTrusted(receipt({ printedGrandTotal: undefined })), false, 'no printed total to compare with');
assert.equal(isScanTrusted(receipt({ printedGrandTotal: 56100 })), false, 'total differs from the paper');
assert.equal(isScanTrusted(receipt({ aiInterpretations: { requiresUserVerification: true } })), false);
assert.equal(isScanTrusted(receipt({ aiInterpretations: { fieldsToVerify: ['Harga teh'] } })), false);
assert.equal(
  isScanTrusted(receipt({ items: receipt().items.map((i) => ({ ...i, confidence: 'low' as const })) })),
  false
);
console.log('ALL RECEIPT DRAFT TESTS PASSED.');
