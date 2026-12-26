import assert from 'node:assert/strict';
import type { BillSession } from '../types';

console.log('--- NanSplit Data Loss Prevention Test Suite ---');

// In-memory localStorage with a configurable quota (must exist before storage.ts is imported)
let quota = Infinity;
const store = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  removeItem: (k: string) => void store.delete(k),
  setItem: (k: string, v: string) => {
    let total = k.length + v.length;
    for (const [key, val] of store) if (key !== k) total += key.length + val.length;
    if (total > quota) throw new Error('QuotaExceededError');
    store.set(k, v);
  },
};

const { StorageService, mergeCloudAndLocalSessions } = await import('../services/storage');
const { sanitizeSessionForFirestore } = await import('../services/firebase');
const { MAX_RECEIPTS_PER_SESSION, MAX_MEMBERS_PER_SESSION } = await import('../utils/billLimits');

const T0 = 1795000000000;
function makeBill(id: string, receiptCount: number, memberCount: number, pad = 0): BillSession {
  return {
    id,
    name: id,
    date: '2026-12-18',
    currency: 'IDR',
    members: Array.from({ length: memberCount }, (_, i) => ({ id: `m${i}`, name: `M${i}`, color: '#000' })),
    receipts: Array.from({ length: receiptCount }, (_, i) => ({
      id: `r${i}`,
      name: `Struk ${i}`,
      grandTotal: 1000,
      items: [{ id: 'i', name: 'x'.repeat(pad + 1), quantity: 1, unitPrice: 1000, totalPrice: 1000, allocations: [] }],
    })),
    createdAt: T0,
    updatedAt: T0,
  } as unknown as BillSession;
}
function reset(uid: string | null) {
  store.clear();
  quota = Infinity;
  StorageService.saveUserProfile(uid ? { uid } : null);
}
const ids = (list: Array<{ id: string }>) => list.map((x) => x.id);

// 1. The cloud copy is capped; the merge must keep what the cloud never received
{
  const local: BillSession = { ...makeBill('big', 17, 22), syncState: 'synced' };
  const cloud = sanitizeSessionForFirestore(local, 'U') as BillSession;
  assert.equal(cloud.receipts.length, MAX_RECEIPTS_PER_SESSION);
  assert.equal(cloud.members.length, MAX_MEMBERS_PER_SESSION);

  const [same] = mergeCloudAndLocalSessions([local], [cloud]);
  assert.deepEqual(ids(same.receipts), ids(local.receipts), 'All receipts and their order must survive sync');
  assert.deepEqual(ids(same.members), ids(local.members), 'All members and their order must survive sync');

  // A newer edit from another device still wins for the part the cloud does hold
  const edited = {
    ...cloud,
    updatedAt: T0 + 1000,
    receipts: cloud.receipts.map((r) => (r.id === 'r2' ? { ...r, grandTotal: 9999 } : r)),
  };
  const [merged] = mergeCloudAndLocalSessions([local], [edited]);
  assert.equal(merged.receipts.find((r) => r.id === 'r2')!.grandTotal, 9999);
  assert.equal(merged.receipts.length, 17);

  reset('U');
  StorageService.saveSession(local, { skipCloudSync: true, syncState: 'synced' });
  const snap = StorageService.mergeCloudSnapshot([cloud]);
  assert.equal(snap[0].receipts.length, 17);
  assert.equal(StorageService.getSessions()[0].members.length, 22);
  console.log('✓ PASS: Bills over the cloud cap keep every receipt and member after sync');
}

// 2. Deletions made on another device must still apply for bills within the cap
{
  const local: BillSession = { ...makeBill('small', 15, 20), syncState: 'synced' };
  const cloud: BillSession = {
    ...local,
    updatedAt: T0 + 1000,
    receipts: local.receipts.filter((r) => r.id !== 'r14'),
    members: local.members.filter((m) => m.id !== 'm19'),
  };
  const [merged] = mergeCloudAndLocalSessions([local], [cloud]);
  assert.equal(merged.receipts.length, 14, 'Remote receipt deletion must not be undone');
  assert.equal(merged.members.length, 19, 'Remote member deletion must not be undone');
  console.log('✓ PASS: Remote deletions still apply for bills within the cap');
}

// 3. A failed local write must be reported to the caller
{
  reset(null);
  assert.equal(StorageService.saveSession(makeBill('ok', 1, 2)), true);
  quota = 3000;
  const originalError = console.error;
  console.error = () => {};
  const saved = StorageService.saveSession(makeBill('too_big', 1, 2, 20000));
  console.error = originalError;
  assert.equal(saved, false, 'saveSession must return false when the browser storage is full');
  assert.deepEqual(ids(StorageService.getSessions()), ['ok'], 'Existing bills stay intact');
  quota = Infinity;
  assert.equal(StorageService.saveSession(makeBill('too_big', 1, 2, 20000)), true, 'Retry works once space is free');
  console.log('✓ PASS: saveSession reports storage-full failures and can be retried');
}

// 4. Corrupt local data is kept aside and restored from backups before the next write
{
  reset(null);
  StorageService.saveSession(makeBill('lama_1', 2, 2));
  StorageService.saveSession(makeBill('lama_2', 1, 3));
  const key = [...store.keys()].find((k) => k.endsWith('_sessions'))!;
  const corruptRaw = store.get(key)!.slice(0, -5);
  store.set(key, corruptRaw);

  const originalWarn = console.warn;
  console.warn = () => {};
  assert.deepEqual(ids(StorageService.getSessions()).sort(), ['lama_1', 'lama_2']);
  console.warn = originalWarn;
  StorageService.saveSession(makeBill('baru', 1, 1));
  assert.deepEqual(ids(StorageService.getSessions()).sort(), ['baru', 'lama_1', 'lama_2']);
  const kept = [...store.entries()].filter(([k]) => k.includes('_sessions_corrupt_'));
  assert.equal(kept.length, 1);
  assert.equal(kept[0][1], corruptRaw, 'The damaged data is preserved untouched');
  console.log('✓ PASS: Corrupt local bills are preserved and restored from backups');
}

// 5. Same, but with no room left to set the damaged copy aside under its longer key
{
  reset(null);
  StorageService.saveSession(makeBill('lama', 1, 2));
  const key = [...store.keys()].find((k) => k.endsWith('_sessions'))!;
  store.set(key, store.get(key)!.slice(0, -5));
  quota = [...store].reduce((n, [k, v]) => n + k.length + v.length, 0);
  const originalWarn = console.warn;
  console.warn = () => {};
  assert.deepEqual(ids(StorageService.getSessions()), ['lama']);
  console.warn = originalWarn;
  assert.ok(store.has(key), 'The damaged data is not dropped when it cannot be set aside');
  console.log('✓ PASS: Recovery still works when storage is full');
}

console.log('✅ ALL DATA LOSS PREVENTION TESTS PASSED!');
process.exit(0);
