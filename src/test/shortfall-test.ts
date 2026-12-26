import assert from 'node:assert/strict';
import { getShortfall } from '../utils/outstandingAmount';
import { findTag, generateMemberPaymentQris, parseTLV, SAMPLE_MERCHANT_QRIS } from '../services/qrisEngine';

const proof = (amount: number, extra: any = {}, extracted: any = {}): any => ({
  proofId: `p${Math.random()}`,
  status: 'pending_review',
  verificationReport: { verdict: 'needs_review', extracted: { transactionAmount: amount, ...extracted } },
  ...extra,
});

assert.equal(getShortfall(175750, []), null, 'no proof: full bill');
assert.deepEqual(getShortfall(175750, [proof(125750)]), { paid: 125750, remaining: 50000 });
assert.equal(getShortfall(175750, [proof(175750)]), null, 'exact transfer has no shortfall');
assert.equal(getShortfall(175750, [proof(200000)]), null, 'overpaid has no shortfall');
assert.equal(getShortfall(175750, [proof(125750, { status: 'rejected' })]), null, 'rejected proof does not count');
assert.equal(getShortfall(175750, [proof(125750, {}, { transactionStatus: 'Transaksi Gagal' })]), null);
assert.equal(getShortfall(175750, [{ status: 'pending_review', verificationReport: null } as any]), null, 'unread proof');
assert.deepEqual(getShortfall(175750, [proof(100000), proof(25750)]), { paid: 125750, remaining: 50000 });
assert.deepEqual(
  getShortfall(175750, [proof(50000, {}, { referenceNumber: 'A 1' }), proof(50000, {}, { referenceNumber: 'a1' })]),
  { paid: 50000, remaining: 125750 },
  'same transfer sent twice counts once'
);
assert.deepEqual(
  getShortfall(175750, [proof(50000, {}, { referenceNumber: 'A1' }), proof(50000, {}, { referenceNumber: 'B2' })]),
  { paid: 100000, remaining: 75750 },
  'two transfers of the same size both count'
);

// The QR a friend scans must carry the remaining amount, also when built from the full-amount QR
const full = generateMemberPaymentQris(SAMPLE_MERCHANT_QRIS, 175750);
assert.equal(full.success, true, full.error);
const rest = generateMemberPaymentQris(full.payload!, 50000);
assert.equal(rest.success, true, rest.error);
assert.equal(findTag(parseTLV(rest.payload!), '54')?.value, '50000');
assert.equal(parseTLV(rest.payload!).filter((n) => n.tag === '54').length, 1);
console.log('ALL SHORTFALL TESTS PASSED.');
process.exit(0);
