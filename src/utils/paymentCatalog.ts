import type { BankAccount, BillSession, EWalletAccount, MerchantQrisInfo, SavedQrisAccount } from '../types';
import { inspectMerchantQris } from '../services/qrisEngine';

export interface PaymentCatalog {
  qris: SavedQrisAccount[];
  banks: BankAccount[];
  wallets: EWalletAccount[];
}

const isOn = (q: SavedQrisAccount) => q.isActive !== false && !q.isDeleted;

const defaultOf = (list: SavedQrisAccount[]) =>
  list.filter(isOn).find((q) => q.isDefault) || list.filter(isOn)[0] || null;

function carryOver<T extends { id: string }>(
  current: T[] | undefined,
  selectedIds: string[] | undefined,
  before: T[],
  after: T[],
  addNew: boolean
): { list: T[] | undefined; ids: string[] | undefined } {
  const beforeIds = new Set(before.map((x) => x.id));
  const afterById = new Map(after.map((x) => [x.id, x]));
  const removed = (id: string) => beforeIds.has(id) && !afterById.has(id);
  const added = addNew ? after.filter((x) => !beforeIds.has(x.id)) : [];

  const ids = selectedIds && [...selectedIds.filter((id) => !removed(id)), ...added.map((x) => x.id)];
  // Daftar kosong berarti tagihan ini otomatis memakai semua rekening
  if (!current || current.length === 0) {
    return { list: ids ? after.filter((x) => ids.includes(x.id)) : current, ids };
  }
  const kept = current.filter((x) => !removed(x.id)).map((x) => afterById.get(x.id) || x);
  const has = new Set(kept.map((x) => x.id));
  return { list: [...kept, ...added.filter((x) => !has.has(x.id))], ids };
}

/**
 * Terapkan perubahan rekening atau QRIS ke tagihan yang sedang dibuka.
 * Pilihan di tagihan tetap dihormati. Mengembalikan null kalau tidak ada yang berubah.
 */
export function applyCatalogToSession(
  session: BillSession,
  before: PaymentCatalog,
  after: PaymentCatalog,
  options: { addNew: boolean; inspect: (payload: string) => MerchantQrisInfo }
): BillSession | null {
  const banks = carryOver(session.bankAccounts, session.selectedBankAccountIds, before.banks, after.banks, options.addNew);
  const wallets = carryOver(session.eWallets, session.selectedEWalletIds, before.wallets, after.wallets, options.addNew);
  const next: BillSession = { ...session };
  if (banks.list !== undefined) next.bankAccounts = banks.list;
  if (banks.ids !== undefined) next.selectedBankAccountIds = banks.ids;
  if (wallets.list !== undefined) next.eWallets = wallets.list;
  if (wallets.ids !== undefined) next.selectedEWalletIds = wallets.ids;

  if (Array.isArray(session.selectedQrisIds)) {
    const gone = new Set(before.qris.filter((q) => !after.qris.some((a) => a.id === q.id)).map((q) => q.id));
    next.selectedQrisIds = session.selectedQrisIds.filter((id) => !gone.has(id));
    if (options.addNew) {
      const known = new Set(before.qris.map((q) => q.id));
      after.qris.filter((q) => isOn(q) && !known.has(q.id)).forEach((q) => next.selectedQrisIds!.push(q.id));
    }
  }

  const used =
    before.qris.find((q) => q.id === session.selectedQrisId) ||
    before.qris.find((q) => q.payload === session.merchantQrisPayload);
  let usedNow = used && after.qris.find((q) => q.id === used.id);
  // QRIS utama diganti dari dalam tagihan ini: tagihannya ikut pindah kalau tadi memakai yang utama
  const mainNow = defaultOf(after.qris);
  if (options.addNew && used && mainNow && used.id === defaultOf(before.qris)?.id && mainNow.id !== used.id) {
    usedNow = mainNow;
  }
  // QRIS dipakai lalu dihapus, atau tagihan ini belum punya QRIS: pakai yang utama
  const replacement = used ? usedNow || defaultOf(after.qris) : session.merchantQrisPayload ? undefined : defaultOf(after.qris);
  const changed = used
    ? !usedNow || usedNow.payload !== session.merchantQrisPayload || usedNow.name !== used.name
    : Boolean(replacement);
  if (changed && replacement !== undefined) {
    next.merchantQrisPayload = replacement?.payload || '';
    next.merchantQrisName = replacement?.name || '';
    next.selectedQrisId = replacement?.id;
    next.merchantQrisInfo = replacement ? options.inspect(replacement.payload) : undefined;
    if (!used && replacement && !defaultOf(before.qris)) next.includeQris = true;
  }

  return JSON.stringify(next) === JSON.stringify(session) ? null : { ...next, updatedAt: Date.now() };
}

/** Nomor rekening hanya angka. Spasi dan strip dibuang supaya bisa langsung disalin. */
export function checkAccountNumber(raw: string): { value: string; error: string | null } {
  const value = raw.replace(/[\s.-]/g, '');
  if (!value) return { value, error: 'Isi nomornya dulu.' };
  if (!/^\+?\d+$/.test(value)) return { value, error: 'Nomornya hanya boleh angka.' };
  if (value.replace('+', '').length < 6) return { value, error: 'Nomornya kurang panjang.' };
  return { value, error: null };
}

/** Pesan kalau kodenya bukan QRIS yang bisa dibayar, atau null kalau aman. */
export function checkQrisPayload(raw: string): string | null {
  const payload = raw.trim();
  if (!payload) return 'Masukkan gambar QRIS dulu.';
  if (!payload.includes('000201')) return 'Ini bukan kode QRIS.';
  const info = inspectMerchantQris(payload);
  if (!info.isValid || !info.crcValid) return 'Kode QRIS ini tidak lengkap atau rusak.';
  if (info.pointOfInitiation === '12') return 'Ini QRIS sekali pakai. Pakai QRIS yang tetap dari tokomu atau aplikasimu.';
  return null;
}
