import assert from 'node:assert/strict';
import type { BillSession, SavedQrisAccount } from '../types';

const store = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
};

const { applyCatalogToSession, checkAccountNumber } = await import('../utils/paymentCatalog');
const { StorageService } = await import('../services/storage');

const q = (id: string, extra: Partial<SavedQrisAccount> = {}): SavedQrisAccount => ({
  id, name: id, payload: `P-${id}`, merchantName: id, isDefault: false, isActive: true, createdAt: 1, updatedAt: 1, ...extra,
});
const bank = (id: string, no = '123456') => ({ id, bankName: 'BCA', accountNumber: no, accountHolder: 'Dina' });
const bill = (extra: Partial<BillSession>): BillSession =>
  ({ id: 's', name: 'x', date: '2026-12-27', currency: 'IDR', members: [], receipts: [], createdAt: 1, updatedAt: 1, ...extra }) as BillSession;
const inspect = () => ({}) as any;
const cat = (qris: SavedQrisAccount[], banks = [bank('b1')]) => ({ qris, banks, wallets: [] });

// Tidak ada perubahan: tagihan tidak disentuh
const a = q('a', { isDefault: true });
const s = bill({ merchantQrisPayload: 'P-a', selectedQrisId: 'a', includeQris: false, bankAccounts: [bank('b1')] });
assert.equal(applyCatalogToSession(s, cat([a]), cat([a]), { addNew: true, inspect }), null);

// QRIS baru yang bukan utama tidak mengganti QRIS tagihan, dan QRIS yang dimatikan tetap mati
assert.equal(applyCatalogToSession(s, cat([a]), cat([a, q('b')]), { addNew: true, inspect }), null);

// QRIS utama diganti dari dalam tagihan: ikut pindah. Dari luar tagihan: tetap
const swapped = cat([q('a'), q('b', { isDefault: true })]);
assert.equal(applyCatalogToSession(s, cat([a]), swapped, { addNew: true, inspect })!.merchantQrisPayload, 'P-b');
assert.equal(applyCatalogToSession(s, cat([a]), swapped, { addNew: false, inspect }), null);

// QRIS yang dipakai dihapus: pindah ke yang utama, atau kosong
let r = applyCatalogToSession(s, cat([a, q('b')]), cat([q('b', { isDefault: true })]), { addNew: true, inspect })!;
assert.equal(r.merchantQrisPayload, 'P-b');
assert.equal(r.includeQris, false);
r = applyCatalogToSession(s, cat([a]), cat([]), { addNew: true, inspect })!;
assert.equal(r.merchantQrisPayload, '');

// QRIS pertama langsung dipakai tagihan yang belum punya
r = applyCatalogToSession(bill({ includeQris: false }), cat([]), cat([a]), { addNew: true, inspect })!;
assert.equal(r.merchantQrisPayload, 'P-a');
assert.equal(r.includeQris, true);

// Rekening: ubah ikut, hapus hilang, baru masuk hanya dari dalam tagihan
const custom = bill({ selectedBankAccountIds: ['b1', 'b2'], bankAccounts: [bank('b1'), bank('b2')], merchantQrisPayload: 'P-a', selectedQrisId: 'a' });
const before = cat([a], [bank('b1'), bank('b2')]);
const after = cat([a], [bank('b1', '999999'), bank('b3')]);
r = applyCatalogToSession(custom, before, after, { addNew: true, inspect })!;
assert.deepEqual(r.selectedBankAccountIds, ['b1', 'b3']);
assert.deepEqual(r.bankAccounts!.map((x) => `${x.id}:${x.accountNumber}`), ['b1:999999', 'b3:123456']);
r = applyCatalogToSession(custom, before, after, { addNew: false, inspect })!;
assert.deepEqual(r.selectedBankAccountIds, ['b1']);

// Nomor rekening
assert.deepEqual(checkAccountNumber('827-192 8310'), { value: '8271928310', error: null });
assert.ok(checkAccountNumber('abc123456').error);
assert.ok(checkAccountNumber('123').error);

// Data cloud lama tidak menghidupkan rekening terhapus dan tidak membuang yang baru
StorageService.saveUserProfile({ uid: 'u1', email: 'a@b.c', displayName: 'A' } as any);
assert.equal(StorageService.getActiveGoogleUid(), 'u1');
StorageService.saveBankAccounts([bank('lama')]);
StorageService.saveBankAccounts([bank('baru')]);
StorageService.applyCloudSettingsSnapshot({ updatedAt: Date.now() + 1000, bankAccounts: [bank('lama')] });
assert.deepEqual(StorageService.getBankAccounts().map((x) => x.id), ['baru']);

// QRIS yang ditambah tanpa "utama" tidak merebut posisi utama
StorageService.addQrisAccount({ name: 'Satu', payload: 'S1', isDefault: true });
StorageService.addQrisAccount({ name: 'Dua', payload: 'S2', isDefault: false });
assert.equal(StorageService.getDefaultQrisAccount()?.name, 'Satu');

console.log('payment catalog: semua lolos');
process.exit(0);
