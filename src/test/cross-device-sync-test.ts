import assert from 'node:assert/strict';
import type { BillSession } from '../types';

console.log('--- NanSplit Cross-Device Sync Test Suite ---');

// Two browsers: each has its own localStorage and its own clock. They only meet through `cloud`.
interface Device {
  store: Map<string, string>;
  clockOffset: number;
}
let current: Device = { store: new Map(), clockOffset: 0 };
(globalThis as any).localStorage = {
  getItem: (k: string) => current.store.get(k) ?? null,
  removeItem: (k: string) => void current.store.delete(k),
  setItem: (k: string, v: string) => void current.store.set(k, v),
};
const realNow = Date.now;
let fakeTime = 1795000000000;
Date.now = () => fakeTime + current.clockOffset;

const { StorageService } = await import('../services/storage');
const firebaseModule = await import('../services/firebase');
const { FirebaseService, db, sanitizeSessionForFirestore } = firebaseModule;
const { disableNetwork, onSnapshot, doc, setDoc } = await import('firebase/firestore');
await disableNetwork(db); // Never talk to the real project from a test

const failures: string[] = [];
async function check(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`✓ PASS: ${name}`);
  } catch (err: any) {
    failures.push(name);
    console.log(`✗ FAIL: ${name}\n    ${String(err?.message).split('\n').slice(0, 6).join('\n    ')}`);
  }
}

const cloud = new Map<string, BillSession>();
const newDevice = (clockOffset = 0): Device => ({ store: new Map(), clockOffset });
function on<T>(device: Device, fn: () => T): T {
  current = device;
  fakeTime += 1000;
  StorageService.saveUserProfile({ uid: 'U' });
  return fn();
}
const bill = (id: string) => StorageService.getSessions().find((s) => s.id === id)!;
// What a finished upload leaves on the server, and what the device records afterwards
function upload(id: string) {
  const local = bill(id);
  const sent = JSON.parse(JSON.stringify(sanitizeSessionForFirestore(local, 'U')));
  cloud.set(id, sent);
  StorageService.markSessionSyncedLocally(id, sent.updatedAt);
}
const receive = () =>
  StorageService.mergeCloudSnapshot(
    [...cloud.values()].map((s) => ({ ...JSON.parse(JSON.stringify(s)), syncState: 'synced' }))
  );
const edit = (id: string, change: Partial<BillSession>) =>
  StorageService.saveSession({ ...bill(id), ...change, updatedAt: Date.now() });

function makeBill(id: string): BillSession {
  return {
    id,
    name: 'Makan malam',
    date: '2026-12-27',
    currency: 'IDR',
    userId: 'U',
    members: [
      { id: 'a', name: 'Dina', color: '#000' },
      { id: 'b', name: 'Raka', color: '#111' },
    ],
    receipts: [
      {
        id: 'r1',
        name: 'Struk',
        grandTotal: 1000,
        items: [{ id: 'i', name: 'Nasi', quantity: 1, unitPrice: 1000, totalPrice: 1000, allocations: [] }],
      },
    ],
    memberGlobalDiscounts: { a: 100, b: 200 },
    paymentStatuses: {},
    createdAt: 1795000000000,
    updatedAt: 1795000000000,
  } as unknown as BillSession;
}
function twoDevicesWithBill(id: string, clockA = 0, clockB = 0) {
  cloud.clear();
  const a = newDevice(clockA);
  const b = newDevice(clockB);
  on(a, () => {
    StorageService.saveSession(makeBill(id));
    upload(id);
  });
  on(b, receive);
  return { a, b };
}
const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));

await check('An edit on one device shows up on the other', () => {
  const { a, b } = twoDevicesWithBill('plain');
  on(a, () => (edit('plain', { name: 'Makan siang' }), upload('plain')));
  on(b, receive);
  on(b, () => assert.equal(bill('plain').name, 'Makan siang'));
});

await check('Opening a second device never uploads its old copy over a newer edit', async () => {
  const { a, b } = twoDevicesWithBill('stale');
  // B has already received one update, as any device in normal use has
  on(a, () => (edit('stale', { name: 'Versi lama' }), upload('stale')));
  on(b, receive);
  on(a, () => (edit('stale', { name: 'Terbaru dari A' }), upload('stale')));
  on(b, () => assert.equal(bill('stale').syncState, 'synced', 'B changed nothing, so nothing may be queued'));

  const realBatch = FirebaseService.saveSessionsBatch;
  const pushed: string[] = [];
  FirebaseService.saveSessionsBatch = async (list) => {
    list.forEach((s) => (pushed.push(s.id), cloud.set(s.id, s)));
    return { succeededIds: list.map((s) => s.id), failedIds: [], errors: {} };
  };
  await on(b, () => StorageService.pushPendingSessionsToCloud());
  FirebaseService.saveSessionsBatch = realBatch;
  assert.deepEqual(pushed, []);
  assert.equal(cloud.get('stale')!.name, 'Terbaru dari A');
});

await check('An edit from a device whose clock runs behind still arrives', () => {
  const { a, b } = twoDevicesWithBill('skew', 5 * 60_000, 0);
  on(b, () => (edit('skew', { name: 'Dari B' }), upload('skew')));
  on(a, receive);
  on(a, () => assert.equal(bill('skew').name, 'Dari B'));
});

await check('Content that changed under the same timestamp is stored', () => {
  const { b } = twoDevicesWithBill('same');
  cloud.set('same', { ...cloud.get('same')!, name: 'Nama baru' });
  on(b, receive);
  on(b, () => assert.equal(bill('same').name, 'Nama baru'));
});

await check('Clearing the discounts reaches the other device', () => {
  const { a, b } = twoDevicesWithBill('disc');
  on(a, () => {
    edit('disc', { memberGlobalDiscounts: {} });
    assert.deepEqual(bill('disc').memberGlobalDiscounts, {}, 'must be cleared on the editing device');
    upload('disc');
  });
  on(b, receive);
  on(b, () => assert.deepEqual(bill('disc').memberGlobalDiscounts, {}));
});

await check('A bill marked synced that the cloud never received is queued again', () => {
  const { a } = twoDevicesWithBill('stuck');
  on(a, () => {
    edit('stuck', { name: 'Belum terkirim' });
    StorageService.markSessionSyncedLocally('stuck');
    receive();
    assert.equal(bill('stuck').name, 'Belum terkirim');
    assert.equal(bill('stuck').syncState, 'pending_sync');
  });
});

await check('A payment status is not reported as synced before it is uploaded', () => {
  const { a } = twoDevicesWithBill('paid');
  on(a, () => {
    StorageService.updateSessionPaymentStatusesLocally('paid', 'b', 'manually_paid');
    assert.equal(bill('paid').syncState, 'pending_sync');
  });
});

await check('The listener does not report an unsent edit as cloud data', async () => {
  const seen: BillSession[][] = [];
  const stop = FirebaseService.subscribeSessions((list) => seen.push(list), 'U_echo');
  void setDoc(doc(db, 'sessions', 'echo'), { ...makeBill('echo'), userId: 'U_echo' }).catch(() => {});
  await tick();
  stop();
  assert.equal(seen.flat().length, 0, 'the write has not reached the server');
});

await check('Removing one discount also removes it from the stored document', async () => {
  const { writeSessionDoc } = firebaseModule as any;
  assert.equal(typeof writeSessionDoc, 'function', 'writeSessionDoc is missing');
  let stored: any;
  const stop = onSnapshot(doc(db, 'sessions', 'fields'), (s) => (stored = s.data()));
  const hub = { shareToken: 'T', payerKey: 'K', isActive: true };
  void writeSessionDoc({ ...makeBill('fields'), paymentHub: hub }, 'U').catch(() => {});
  await tick();
  void writeSessionDoc(
    { ...makeBill('fields'), memberGlobalDiscounts: { a: 100 }, paymentHub: { shareToken: 'T', isActive: true } },
    'U'
  ).catch(() => {});
  await tick();
  stop();
  assert.deepEqual(stored.memberGlobalDiscounts, { a: 100 });
  assert.equal(stored.paymentHub.payerKey, 'K', 'hub fields this device does not know are kept');
});

// --- Listener lifetime ---
const sync: any = await import('../services/sessionSync' as string).catch(() => ({}));

function harness() {
  const handlers = new Map<string, () => void>();
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  const h = {
    attached: 0,
    live: 0,
    hidden: false,
    time: 0,
    alive: () => {},
    dead: () => {},
    fire: (name: string) => handlers.get(name)?.(),
    timers,
    runTimers: () => {
      const due = [...timers.values()];
      timers.clear();
      due.forEach((f) => f());
    },
    stop: () => {},
  };
  assert.equal(typeof sync.keepSubscribed, 'function', 'keepSubscribed is missing');
  h.stop = sync.keepSubscribed(
    (onAlive: () => void, onDead: () => void) => {
      h.attached++;
      h.live++;
      h.alive = onAlive;
      h.dead = onDead;
      return () => void h.live--;
    },
    {
      now: () => h.time,
      isHidden: () => h.hidden,
      setTimeoutFn: (fn: () => void) => (timers.set(nextTimer, fn), nextTimer++),
      clearTimeoutFn: (id: number) => void timers.delete(id),
      addEventListenerFn: (_t: string, name: string, fn: () => void) => {
        handlers.set(name, fn);
        return () => void handlers.delete(name);
      },
    }
  );
  return { h, handlers };
}

await check('The listener comes back after an error', () => {
  const { h } = harness();
  h.dead();
  assert.equal(h.live, 0);
  h.runTimers();
  assert.equal(h.attached, 2);
  assert.equal(h.live, 1, 'exactly one listener is open');
  h.stop();
});

await check('Returning to the tab refreshes a listener that slept, not a fresh one', () => {
  const { h } = harness();
  h.hidden = true;
  h.fire('visibilitychange');
  h.time += 5_000;
  h.hidden = false;
  h.fire('visibilitychange');
  assert.equal(h.attached, 1, 'a short tab switch costs nothing');
  h.hidden = true;
  h.fire('visibilitychange');
  h.time += 60_000;
  h.hidden = false;
  h.fire('visibilitychange');
  assert.equal(h.attached, 2);
  h.fire('online');
  assert.equal(h.attached, 3);
  assert.equal(h.live, 1);
  h.stop();
});

await check('Stopping closes everything', () => {
  const { h, handlers } = harness();
  h.dead();
  h.stop();
  assert.equal(h.live, 0);
  assert.equal(h.timers.size, 0);
  assert.equal(handlers.size, 0);
  h.dead();
  assert.equal(h.timers.size, 0, 'a late error must not restart it');
});

await check('An edit made right after a hub sync is still uploaded', () => {
  assert.equal(typeof sync.isHubSyncResult, 'function', 'isHubSyncResult is missing');
  const t = 1795000000000;
  const synced: any = {
    ...makeBill('hub'),
    updatedAt: t,
    syncState: 'synced',
    paymentHub: { shareToken: 'T', isActive: true, lastSyncedAt: t, updatedAt: t },
  };
  assert.equal(sync.isHubSyncResult(synced, t + 10), true);
  assert.equal(sync.isHubSyncResult({ ...synced, name: 'Diubah', updatedAt: t + 500 }, t + 500), false);
});

const receiveAll = () => {
  const gone: string[] = [];
  StorageService.mergeCloudSnapshot(
    [...cloud.values()].map((s) => ({ ...JSON.parse(JSON.stringify(s)), syncState: 'synced' })),
    { allCloudIds: [...cloud.keys()], onDeletedElsewhere: (ids) => gone.push(...ids) }
  );
  return gone;
};
const has = (id: string) => StorageService.getSessions().some((s) => s.id === id);

await check('A bill deleted on one device disappears from the other', () => {
  cloud.clear();
  const laptop = newDevice();
  const phone = newDevice();
  on(laptop, () => {
    for (const id of ['d1', 'd2']) {
      StorageService.saveSession(makeBill(id));
      upload(id);
    }
    receiveAll();
  });
  on(phone, receiveAll);
  on(phone, () => assert.equal(has('d1') && has('d2'), true));
  cloud.delete('d1');
  on(phone, () => assert.deepEqual(receiveAll(), ['d1']));
  on(phone, () => assert.equal(has('d1'), false));
  on(phone, () => assert.equal(has('d2'), true));
  on(phone, () => assert.deepEqual(receiveAll(), [], 'it must not come back or be reported twice'));
});

await check('A missing bill is kept when it was never on the server or has unsent edits', () => {
  cloud.clear();
  const phone = newDevice();
  on(phone, () => {
    for (const id of ['k1', 'k2']) {
      StorageService.saveSession(makeBill(id));
      upload(id);
    }
    receiveAll();
    StorageService.saveSession(makeBill('neverSent'));
  });
  on(phone, () => edit('k1', { name: 'Diubah offline' }));
  cloud.delete('k1');
  on(phone, () => assert.deepEqual(receiveAll(), []));
  on(phone, () => assert.equal(has('k1') && has('k2') && has('neverSent'), true));
});

await check('An empty or cut-off server list never wipes the bills on a device', () => {
  cloud.clear();
  const phone = newDevice();
  on(phone, () => {
    for (const id of ['w1', 'w2']) {
      StorageService.saveSession(makeBill(id));
      upload(id);
    }
    receiveAll();
  });
  cloud.delete('w1');
  on(phone, receive); // no full list given
  on(phone, () => assert.equal(has('w1'), true));
  cloud.clear();
  on(phone, () => assert.deepEqual(receiveAll(), []));
  on(phone, () => assert.equal(has('w1') && has('w2'), true));
});

await check('Payment accounts typed as a guest go to the first login only, never to the next one', async () => {
  const original = { ...FirebaseService };
  Object.assign(FirebaseService, {
    getSessionsWithResult: async () => ({ sessions: [] }),
    saveSessionsBatch: async (list: BillSession[]) => ({ succeededIds: list.map((s) => s.id), failedIds: [], errors: {} }),
    getUserSettings: async () => null,
  });
  try {
    current = newDevice();
    const bank = (id: string) => ({ id, bankName: 'BCA', accountNumber: id, accountHolder: 'X' }) as any;
    const ids = () => StorageService.getBankAccounts().map((b) => b.id);
    StorageService.saveUserProfile(null);
    StorageService.saveBankAccounts([bank('guest')]);
    StorageService.addQrisAccount({ name: 'Q', payload: 'PAYLOAD-GUEST' });
    StorageService.saveSession({ ...makeBill('guestBill'), userId: undefined });

    await StorageService.migrateGuestDataToGoogleUser({ uid: 'A' });
    assert.deepEqual(ids(), ['guest']);
    assert.equal(StorageService.getQrisAccounts().length, 1);
    assert.equal(has('guestBill'), true);

    StorageService.onUserLogout();
    assert.deepEqual(ids(), []);
    assert.equal(StorageService.getQrisAccounts().length, 0);

    await StorageService.migrateGuestDataToGoogleUser({ uid: 'B' });
    assert.deepEqual(ids(), [], 'the second account must not see the first one\'s bank account');
    assert.equal(StorageService.getQrisAccounts().length, 0);
    assert.equal(has('guestBill'), false);

    // An account that already has its own keeps both
    StorageService.onUserLogout();
    StorageService.saveBankAccounts([bank('guest2')]);
    await StorageService.migrateGuestDataToGoogleUser({ uid: 'A' });
    assert.deepEqual(ids(), ['guest', 'guest2']);
  } finally {
    Object.assign(FirebaseService, original);
  }
});

await check('A bill owned by another Google account never shows in mine', () => {
  current = newDevice();
  StorageService.saveUserProfile({ uid: 'U' });
  StorageService.saveSession({ ...makeBill('mine'), userId: 'U' });
  StorageService.saveSession({ ...makeBill('theirs'), userId: 'OTHER' });
  const ids = () => StorageService.getSessions().map((s) => s.id);
  assert.equal(ids().includes('mine'), true);
  assert.equal(ids().includes('theirs'), false);
  // Tagihan mode tamu (tanpa pemilik atau diawali user_) tetap tampil
  StorageService.saveSession({ ...makeBill('guest'), userId: undefined });
  StorageService.saveSession({ ...makeBill('legacy'), userId: 'user_device_abc' });
  assert.equal(ids().includes('guest') && ids().includes('legacy'), true);
});

Date.now = realNow;
if (failures.length) {
  console.error(`${failures.length} check(s) failed`);
  process.exit(1);
}
console.log('ALL CROSS-DEVICE SYNC TESTS PASSED.');
process.exit(0);
