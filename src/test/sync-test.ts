import assert from 'node:assert/strict';
import {
  guardSessionAntiRegression,
  mergeCloudAndLocalSessions,
} from '../services/storage';
import { sanitizeSessionForFirestore } from '../services/firebase';
import { BillSession } from '../types';

console.log('--- NanSplit Cross-Device Sync & Sanitization Test Suite ---');

const baseCloud: BillSession = {
  id: 'sess_ios_1',
  name: 'AEON BSD iOS',
  location: 'BSD City',
  date: '2026-12-18',
  currency: 'IDR',
  userId: 'uid_owner_abc',
  members: [
    { id: 'm1', name: 'Adnan', color: '#4F46E5' },
    { id: 'm2', name: 'Budi', color: '#10B981' },
  ],
  receipts: [
    {
      id: 'rec_1',
      name: 'Struk AEON',
      merchantName: 'AEON',
      date: '2026-12-18',
      currency: 'IDR',
      subtotal: 100000,
      tax: 0,
      serviceCharge: 0,
      discount: 0,
      additionalFees: 0,
      grandTotal: 100000,
      feeDistribution: 'proportional',
      discountDistribution: 'proportional',
      items: [
        {
          id: 'i1',
          name: 'Kopi',
          quantity: 2,
          unitPrice: 50000,
          totalPrice: 100000,
          allocations: [
            { memberId: 'm1', portions: 1 },
            { memberId: 'm2', portions: 0.5 },
            { memberId: 'm3', portions: 0.5 },
          ],
        },
      ],
    },
  ],
  paymentStatuses: { m1: 'manually_paid' },
  createdAt: 1795000500000,
  updatedAt: 1795001000000,
  syncState: 'synced',
};

// Test 1: Local pending edit with older createdAt must preserve canonical cloud createdAt
const localOlderCreated: BillSession = {
  ...baseCloud,
  name: 'AEON BSD Windows Edit',
  createdAt: 1795000100000, // older than cloud!
  updatedAt: 1795002000000, // newer edit!
  syncState: 'pending_sync',
};
const merged1 = mergeCloudAndLocalSessions([localOlderCreated], [baseCloud]);
assert.equal(merged1.length, 1);
assert.equal(merged1[0].name, 'AEON BSD Windows Edit');
assert.equal(merged1[0].createdAt, 1795000500000, 'Must preserve canonical cloud createdAt for immutable Firestore rule');
assert.equal(merged1[0].updatedAt, 1795002000000);
console.log('✓ PASS: mergeCloudAndLocalSessions preserves canonical cloud createdAt on local pending edits');

// Test 2: Empty local list on fresh Windows login receives all cloud sessions intact
const merged2 = mergeCloudAndLocalSessions([], [baseCloud]);
assert.equal(merged2.length, 1);
assert.equal(merged2[0].id, 'sess_ios_1');
assert.equal(merged2[0].syncState, 'synced');
assert.equal(merged2[0].receipts[0].items[0].totalPrice, 100000);
console.log('✓ PASS: Fresh device login hydrates all cloud sessions without empty Untitled fallback');

// Test 3: Anti-regression prevents wiping receipts when an empty candidate arrives
const wipedCandidate: BillSession = {
  ...baseCloud,
  receipts: [],
  members: [],
  updatedAt: 1795003000000,
};
const guarded = guardSessionAntiRegression(wipedCandidate, baseCloud);
assert.equal(guarded.receipts.length, 1);
assert.equal(guarded.members.length, 2);
console.log('✓ PASS: guardSessionAntiRegression prevents accidental wipe of receipts/members');

// Test 4: sanitizeSessionForFirestore bounds strings, array caps, bank/wallet keys, and strips base64 data URIs
const dirtySession: any = {
  ...baseCloud,
  name: 'A'.repeat(250),
  location: 'L'.repeat(250),
  bankPaymentInfo: 'B'.repeat(1200),
  merchantQrisPayload: 'Q'.repeat(1200),
  members: Array.from({ length: 25 }, (_, i) => ({ id: `m_${i}`, name: `M ${i}`, color: '#000' })),
  receipts: Array.from({ length: 18 }, (_, i) => ({
    ...baseCloud.receipts[0],
    id: `r_${i}`,
    imageUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
  })),
  bankAccounts: [
    { id: 'b1', bankName: 'BCA', accountNumber: '123', accountHolder: 'Adnan', isDefault: true, rogueField: 'strip-me' },
  ],
  eWallets: [
    { id: 'w1', walletType: 'GoPay', accountNumber: '0811', accountHolder: 'Adnan', extraClientKey: 42 },
  ],
  selectedQrisIds: Array.from({ length: 20 }, (_, i) => `q_${i}`),
  selectedBankAccountIds: Array.from({ length: 15 }, (_, i) => `b_${i}`),
  selectedEWalletIds: Array.from({ length: 15 }, (_, i) => `w_${i}`),
  globalDiscount: -500,
};
const sanitized = sanitizeSessionForFirestore(dirtySession, 'uid_owner_abc');
assert.equal(sanitized.name.length, 200);
assert.equal(sanitized.location.length, 200);
assert.equal(sanitized.bankPaymentInfo.length, 1000);
assert.equal(sanitized.merchantQrisPayload.length, 1024);
assert.equal(sanitized.members.length, 20);
assert.equal(sanitized.receipts.length, 15);
assert.equal(sanitized.receipts[0].imageUrl, undefined);
assert.equal(sanitized.receipts[0].hasReceiptImage, true);
assert.deepEqual(Object.keys(sanitized.bankAccounts[0]).sort(), ['accountHolder', 'accountNumber', 'bankName', 'id', 'isDefault']);
assert.deepEqual(Object.keys(sanitized.eWallets[0]).sort(), ['accountHolder', 'accountNumber', 'id', 'walletType']);
assert.equal(sanitized.selectedQrisIds.length, 15);
assert.equal(sanitized.selectedBankAccountIds.length, 10);
assert.equal(sanitized.selectedEWalletIds.length, 10);
assert.equal(sanitized.globalDiscount, 0);
console.log('✓ PASS: sanitizeSessionForFirestore satisfies all isValidSession bounds and strips rogue keys/base64');

console.log('✅ ALL CROSS-DEVICE SYNC & SANITIZATION TESTS PASSED!');
