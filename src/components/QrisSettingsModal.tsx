import { playSound, useErrorSound } from '../utils/sound';
import React, { useEffect, useRef, useState } from 'react';
import { Camera, Check, ChevronRight, ImageUp, Loader2, Plus, QrCode, RefreshCw, Trash2 } from 'lucide-react';
import { inspectMerchantQris } from '../services/qrisEngine';
import { decodeQrFromImage } from '../utils/qrDecoder';
import { BankAccount, EWalletAccount, SavedQrisAccount } from '../types';
import { StorageService } from '../services/storage';
import { PaymentHubService } from '../services/paymentHubService';
import { checkAccountNumber, checkQrisPayload, type PaymentCatalog } from '../utils/paymentCatalog';
import { PaymentMethodLogo } from './PaymentMethodLogo';
import { SnapRow } from './SnapRow';
import { Sheet } from './Sheet';

interface QrisSettingsModalProps {
  /** Halaman sendiri dari navigasi bawah, atau lembar kalau dibuka dari dalam tagihan */
  variant: 'page' | 'sheet';
  onCatalogChange: (before: PaymentCatalog, after: PaymentCatalog) => void;
  onClose: () => void;
}

const BANKS = ['BCA', 'Mandiri', 'BRI', 'BNI', 'Bank Jago', 'SeaBank', 'blu (BCA Digital)', 'Bank Permata', 'CIMB Niaga', 'BSI (Bank Syariah Indonesia)'];
const WALLETS = ['GoPay', 'OVO', 'DANA', 'ShopeePay', 'LinkAja', 'AstraPay'];

const inputClass =
  'w-full min-h-12 px-4 bg-surface border border-line rounded-2xl text-base text-ink placeholder:text-muted focus:outline-hidden focus:ring-2 focus:ring-brand focus:border-brand';
const saveClass =
  'w-full min-h-13 px-4 rounded-full bg-brand hover:bg-card text-white text-base font-semibold disabled:opacity-60';
const deleteClass =
  'w-full min-h-12 px-4 rounded-full text-danger hover:bg-danger-soft text-base font-medium flex items-center justify-center gap-2';

const readCatalog = (): PaymentCatalog => ({
  qris: StorageService.getQrisCatalog(),
  banks: StorageService.getBankAccounts(),
  wallets: StorageService.getEWallets(),
});

interface QrisDraft {
  name: string;
  payload: string;
  isDefault: boolean;
  isActive: boolean;
}

interface AccountDraft {
  provider: string;
  number: string;
  holder: string;
}

type Editing =
  | { kind: 'qris'; item: SavedQrisAccount | null }
  | { kind: 'bank'; item: BankAccount | null }
  | { kind: 'wallet'; item: EWalletAccount | null };

type SyncState = 'idle' | 'saving' | 'saved' | 'local' | 'failed';

const ErrorText: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p role="alert" className="shake text-sm text-danger bg-danger-soft rounded-2xl px-4 py-3">
    {children}
  </p>
);

const SwitchRow: React.FC<{
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}> = ({ label, hint, checked, disabled, onChange }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className="w-full min-h-14 px-4 py-2.5 text-left flex items-center justify-between gap-4 cursor-pointer disabled:cursor-default"
  >
    <span className="min-w-0">
      <span className="block text-base text-ink">{label}</span>
      {hint && <span className="block text-sm text-muted">{hint}</span>}
    </span>
    <span className="switch" data-on={checked} data-disabled={disabled || undefined} aria-hidden="true" />
  </button>
);

const QrisForm: React.FC<{
  item: SavedQrisAccount | null;
  initial: QrisDraft;
  others: SavedQrisAccount[];
  onDraft: (draft: QrisDraft) => void;
  onSave: (draft: QrisDraft) => string | null;
  onDelete: () => void;
}> = ({ item, initial, others, onDraft, onSave, onDelete }) => {
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  useErrorSound(error);
  const [isReading, setIsReading] = useState(false);
  const [showPaste, setShowPaste] = useState(false);
  const galleryRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const change = (patch: Partial<QrisDraft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    onDraft(next);
    setError(null);
  };
  const info = draft.payload.trim() ? inspectMerchantQris(draft.payload.trim()) : null;
  const payloadError = info ? checkQrisPayload(draft.payload) : null;

  const setPayload = (payload: string) => {
    const problem = checkQrisPayload(payload);
    const merchant = problem ? '' : inspectMerchantQris(payload.trim()).merchantName;
    change({ payload, name: draft.name.trim() ? draft.name : merchant });
  };
  const readImage = async (file: File | undefined) => {
    if (!file) return;
    setIsReading(true);
    setError(null);
    try {
      const payload = await decodeQrFromImage(file);
      if (!aliveRef.current) return;
      const problem = payload ? checkQrisPayload(payload) : 'QR tidak terbaca. Coba gambar yang lebih jelas.';
      if (problem) setError(problem);
      else setPayload(payload!);
    } catch {
      if (aliveRef.current) setError('Gambar tidak bisa dibuka. Coba gambar lain.');
    } finally {
      if (aliveRef.current) setIsReading(false);
    }
  };
  const save = () => {
    const same = others.find((q) => q.payload === draft.payload.trim());
    const problem = !draft.payload.trim()
      ? 'Masukkan gambar QRIS dulu.'
      : payloadError || (same ? `QRIS ini sudah ada, namanya "${same.name}".` : onSave(draft));
    if (problem) setError(problem);
  };
  const hasValid = Boolean(info && !payloadError);
  const soleActive = !others.some((q) => q.isActive !== false);

  return (
    <>
      <h2 className="text-xl font-semibold text-ink">{item ? 'Atur QRIS' : 'Tambah QRIS'}</h2>
      {[galleryRef, cameraRef].map((ref, i) => (
        <input
          key={i}
          ref={ref}
          type="file"
          accept="image/*"
          capture={i === 1 ? 'environment' : undefined}
          className="hidden"
          aria-label={i === 1 ? 'Foto QRIS' : 'Gambar QRIS'}
          onChange={(e) => {
            void readImage(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      ))}

      {hasValid && (
        <div className="rise-in flex items-center gap-3 bg-brand-soft rounded-2xl p-4">
          <span className="w-10 h-10 rounded-full bg-brand text-white flex items-center justify-center shrink-0">
            <Check className="w-5 h-5" />
          </span>
          <div className="min-w-0">
            <div className="text-base font-semibold text-ink truncate">{info!.merchantName}</div>
            <div className="text-sm text-muted truncate">{info!.merchantCity}</div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          disabled={isReading}
          onClick={() => galleryRef.current?.click()}
          className="min-h-13 px-3 rounded-2xl bg-raised hover:bg-raised-2 text-ink text-base font-medium flex items-center justify-center gap-2"
        >
          {isReading ? <Loader2 className="w-5 h-5 animate-spin" /> : <ImageUp className="w-5 h-5" />}
          <span>{hasValid ? 'Ganti gambar' : 'Pilih gambar'}</span>
        </button>
        <button
          type="button"
          disabled={isReading}
          onClick={() => cameraRef.current?.click()}
          className="min-h-13 px-3 rounded-2xl bg-raised hover:bg-raised-2 text-ink text-base font-medium flex items-center justify-center gap-2"
        >
          <Camera className="w-5 h-5" />
          <span>Foto</span>
        </button>
      </div>

      {showPaste ? (
        <label className="block space-y-1.5">
          <span className="text-sm text-ink-soft">Kode QRIS</span>
          <textarea
            rows={3}
            value={draft.payload}
            onChange={(e) => setPayload(e.target.value)}
            placeholder="00020101..."
            className={`${inputClass} py-3 break-all`}
          />
          {payloadError && <span className="block text-sm text-danger">{payloadError}</span>}
        </label>
      ) : (
        !hasValid && (
          <button type="button" onClick={() => setShowPaste(true)} className="text-sm text-brand-ink font-medium">
            Tempel kodenya saja
          </button>
        )
      )}

      <label className="block space-y-1.5">
        <span className="text-sm text-ink-soft">Nama QRIS</span>
        <input
          type="text"
          value={draft.name}
          maxLength={40}
          onChange={(e) => change({ name: e.target.value })}
          placeholder="Contoh: BCA pribadi"
          className={inputClass}
        />
      </label>

      <div className="rounded-2xl bg-base divide-y divide-line overflow-hidden">
        <SwitchRow
          label="Jadikan utama"
          hint={item?.isDefault ? 'Untuk mengganti, pilih QRIS lain.' : 'Dipakai otomatis di tagihan baru.'}
          checked={draft.isActive && (draft.isDefault || soleActive)}
          disabled={!draft.isActive || soleActive || Boolean(item?.isDefault)}
          onChange={(isDefault) => change({ isDefault })}
        />
        {item && (
          <SwitchRow
            label="Aktif"
            hint="Kalau mati, temanmu tidak melihat QRIS ini."
            checked={draft.isActive}
            onChange={(isActive) => change({ isActive })}
          />
        )}
      </div>

      {error && <ErrorText key={error}>{error}</ErrorText>}
      <div className="space-y-1">
        <button type="button" onClick={save} disabled={isReading} className={saveClass}>
          Simpan
        </button>
        {item && (
          <button type="button" onClick={onDelete} className={deleteClass}>
            <Trash2 className="w-5 h-5" />
            <span>Hapus QRIS</span>
          </button>
        )}
      </div>
    </>
  );
};

const AccountForm: React.FC<{
  kind: 'bank' | 'wallet';
  isNew: boolean;
  initial: AccountDraft;
  onDraft: (draft: AccountDraft) => void;
  onSave: (draft: AccountDraft) => string | null;
  onDelete: () => void;
}> = ({ kind, isNew, initial, onDraft, onSave, onDelete }) => {
  const options = kind === 'bank' ? BANKS : WALLETS;
  const [draft, setDraft] = useState(initial);
  const [custom, setCustom] = useState(Boolean(initial.provider) && !options.includes(initial.provider));
  const [error, setError] = useState<string | null>(null);
  useErrorSound(error);
  const isBank = kind === 'bank';

  const change = (patch: Partial<AccountDraft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    onDraft(next);
    setError(null);
  };
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    const number = checkAccountNumber(draft.number);
    const problem = !draft.provider.trim()
      ? isBank
        ? 'Pilih banknya dulu.'
        : 'Pilih e-wallet dulu.'
      : number.error ||
        (!draft.holder.trim()
          ? 'Isi nama pemiliknya.'
          : onSave({ provider: draft.provider.trim(), number: number.value, holder: draft.holder.trim() }));
    if (problem) setError(problem);
  };
  const chip = (on: boolean) =>
    `min-h-11 px-4 rounded-full text-sm font-medium cursor-pointer ${
      on ? 'bg-ink text-white' : 'bg-raised hover:bg-raised-2 text-ink-soft'
    }`;

  return (
    <form onSubmit={save} noValidate className="space-y-5">
      <h2 className="text-xl font-semibold text-ink">
        {isNew ? 'Tambah' : 'Ubah'} {isBank ? 'rekening bank' : 'e-wallet'}
      </h2>
      <div role="group" aria-label={isBank ? 'Bank' : 'E-wallet'} className="flex flex-wrap gap-2">
        {options.map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={!custom && draft.provider === name}
            onClick={() => {
              setCustom(false);
              change({ provider: name });
            }}
            className={chip(!custom && draft.provider === name)}
          >
            {name.replace(/ \(.*\)/, '')}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={custom}
          onClick={() => {
            if (!custom) change({ provider: '' });
            setCustom(true);
          }}
          className={chip(custom)}
        >
          Lainnya
        </button>
      </div>
      {custom && (
        <label className="block space-y-1.5">
          <span className="text-sm text-ink-soft">{isBank ? 'Nama bank' : 'Nama e-wallet'}</span>
          <input
            type="text"
            autoFocus
            value={draft.provider}
            maxLength={40}
            onChange={(e) => change({ provider: e.target.value })}
            className={inputClass}
          />
        </label>
      )}
      <label className="block space-y-1.5">
        <span className="text-sm text-ink-soft">{isBank ? 'Nomor rekening' : 'Nomor HP'}</span>
        <input
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={draft.number}
          maxLength={30}
          onChange={(e) => change({ number: e.target.value })}
          placeholder={isBank ? '1234567890' : '081234567890'}
          className={inputClass}
        />
      </label>
      <label className="block space-y-1.5">
        <span className="text-sm text-ink-soft">Atas nama</span>
        <input
          type="text"
          autoComplete="name"
          value={draft.holder}
          maxLength={60}
          onChange={(e) => change({ holder: e.target.value })}
          className={inputClass}
        />
      </label>
      {error && <ErrorText key={error}>{error}</ErrorText>}
      <div className="space-y-1">
        <button type="submit" className={saveClass}>
          Simpan
        </button>
        {!isNew && (
          <button type="button" onClick={onDelete} className={deleteClass}>
            <Trash2 className="w-5 h-5" />
            <span>Hapus</span>
          </button>
        )}
      </div>
    </form>
  );
};

export const QrisSettingsModal: React.FC<QrisSettingsModalProps> = ({ variant, onCatalogChange, onClose }) => {
  const [catalog, setCatalog] = useState<PaymentCatalog>(readCatalog);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [isLoading, setIsLoading] = useState(() => Boolean(StorageService.getActiveGoogleUid()));
  const [sync, setSync] = useState<SyncState>(() => (StorageService.getActiveGoogleUid() ? 'saved' : 'local'));
  const syncRun = useRef(0);
  // Isian yang belum disimpan tetap ada kalau lembarnya tertutup tidak sengaja
  const draftsRef = useRef<{ qris?: QrisDraft; bank?: AccountDraft; wallet?: AccountDraft }>({});

  useEffect(() => {
    let alive = true;
    const refresh = () => alive && setCatalog(readCatalog());
    window.addEventListener('nansplit:settings-updated', refresh);
    if (StorageService.getActiveGoogleUid()) {
      StorageService.syncSettingsFromCloud()
        .then(refresh)
        .catch(() => {})
        .finally(() => alive && setIsLoading(false));
    }
    return () => {
      alive = false;
      window.removeEventListener('nansplit:settings-updated', refresh);
    };
  }, []);

  const pushToCloud = async () => {
    const run = ++syncRun.current;
    setSync('saving');
    void PaymentHubService.syncOwnerPaymentCatalogToActiveHubs().catch(() => {});
    const result = await StorageService.syncUserSettingsToCloud({ immediate: true }).catch(() => null);
    if (run !== syncRun.current) return;
    setSync(result?.synced ? 'saved' : result?.reason === 'not_logged_in' ? 'local' : 'failed');
  };

  /** Semua perubahan lewat sini: simpan, kabari tagihan yang terbuka, lalu kirim ke akun. */
  const commit = (mutate: () => void) => {
    const before = readCatalog();
    mutate();
    const after = readCatalog();
    setCatalog(after);
    onCatalogChange(before, after);
    void pushToCloud();
  };
  const finish = () => {
    if (editing && !editing.item) delete draftsRef.current[editing.kind];
    setEditing(null);
    setConfirmDelete(false);
  };

  const saveQris = (item: SavedQrisAccount | null, draft: QrisDraft): string | null => {
    const payload = draft.payload.trim();
    const info = inspectMerchantQris(payload);
    const data = {
      name: draft.name.trim() || info.merchantName || 'QRIS',
      payload,
      merchantName: info.merchantName || 'Merchant',
      merchantCity: info.merchantCity,
    };
    if (item && !StorageService.getQrisCatalog().some((q) => q.id === item.id)) {
      return 'QRIS ini sudah dihapus di perangkat lain.';
    }
    commit(() => {
      if (item) {
        StorageService.updateQrisAccount(item.id, {
          ...data,
          isActive: draft.isActive,
          isDefault: draft.isActive && draft.isDefault,
        });
      } else {
        const isFirst = !StorageService.getDefaultQrisAccount();
        StorageService.addQrisAccount({ ...data, isDefault: draft.isDefault || isFirst, isActive: true });
      }
    });
    finish();
    return null;
  };

  const saveAccount = (kind: 'bank' | 'wallet', id: string | null, draft: AccountDraft): string | null => {
    const { banks, wallets } = readCatalog();
    const list = kind === 'bank' ? banks : wallets;
    const nameOf = (x: BankAccount | EWalletAccount) => ('bankName' in x ? x.bankName : x.walletType);
    if (list.some((x) => x.id !== id && x.accountNumber === draft.number && nameOf(x) === draft.provider)) {
      return 'Nomor ini sudah ada di daftar.';
    }
    if (id && !list.some((x) => x.id === id)) return 'Rekening ini sudah dihapus di perangkat lain.';
    const base = { accountNumber: draft.number, accountHolder: draft.holder };
    const newId = `${kind}_${Date.now()}`;
    commit(() => {
      if (kind === 'bank') {
        StorageService.saveBankAccounts(
          id
            ? banks.map((b) => (b.id === id ? { ...b, ...base, bankName: draft.provider } : b))
            : [...banks, { id: newId, ...base, bankName: draft.provider, isDefault: banks.length === 0 }]
        );
      } else {
        StorageService.saveEWallets(
          id
            ? wallets.map((w) => (w.id === id ? { ...w, ...base, walletType: draft.provider } : w))
            : [...wallets, { id: newId, ...base, walletType: draft.provider }]
        );
      }
    });
    finish();
    return null;
  };

  const deleteCurrent = () => {
    const target = editing;
    if (!target?.item) return;
    const { id } = target.item;
    commit(() => {
      if (target.kind === 'qris') StorageService.deleteQrisAccount(id);
      else if (target.kind === 'bank') StorageService.saveBankAccounts(StorageService.getBankAccounts().filter((b) => b.id !== id));
      else StorageService.saveEWallets(StorageService.getEWallets().filter((w) => w.id !== id));
    });
    playSound('delete');
    finish();
  };

  const { qris, banks, wallets } = catalog;
  const isEmpty = qris.length + banks.length + wallets.length === 0;
  const sortedQris = [...qris].sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || Number(b.isActive !== false) - Number(a.isActive !== false));

  const syncText: Record<SyncState, string> = {
    idle: '',
    saving: 'Menyimpan...',
    saved: 'Tersimpan di akun Google',
    local: 'Tersimpan di perangkat ini',
    failed: 'Belum terkirim ke akun Google',
  };

  const sectionHead = (title: string, kind: Editing['kind'], count: number) => (
    <div className="flex items-center justify-between gap-3">
      <h2 className="text-lg font-semibold text-ink">{title}</h2>
      {count > 0 && (
        <button
          type="button"
          onClick={() => setEditing({ kind, item: null })}
          aria-label={`Tambah ${title}`}
          className="min-h-11 px-3 -mr-3 rounded-full text-brand-ink hover:bg-brand-soft text-sm font-semibold flex items-center gap-1"
        >
          <Plus className="w-4 h-4" />
          <span>Tambah</span>
        </button>
      )}
    </div>
  );
  const addRow = (text: string, kind: Editing['kind']) => (
    <button
      type="button"
      onClick={() => setEditing({ kind, item: null })}
      className="w-full min-h-16 px-4 rounded-3xl border border-dashed border-brand-line text-brand-ink text-base font-medium flex items-center justify-center gap-2 hover:bg-brand-soft"
    >
      <Plus className="w-5 h-5" />
      <span>{text}</span>
    </button>
  );
  const accountList = (kind: 'bank' | 'wallet', list: (BankAccount | EWalletAccount)[]) => (
    <div className="bg-surface border border-line rounded-3xl divide-y divide-line overflow-hidden">
      {list.map((x) => {
        const provider = 'bankName' in x ? x.bankName : x.walletType;
        return (
          <button
            key={x.id}
            type="button"
            onClick={() => setEditing({ kind, item: x } as Editing)}
            className="w-full min-h-18 px-4 py-3 text-left flex items-center gap-3 cursor-pointer"
          >
            <span className="w-24 shrink-0 flex">
              <PaymentMethodLogo name={provider} category={kind === 'bank' ? 'bank' : 'ewallet'} />
            </span>
            <span className="flex-1 min-w-0">
              <span className="block text-base font-medium text-ink truncate">{x.accountNumber}</span>
              <span className="block text-sm text-muted truncate">{x.accountHolder}</span>
            </span>
            <ChevronRight className="w-5 h-5 text-muted shrink-0" aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );

  const content = (
    <>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Rekening</h1>
        <div className="mt-1 min-h-6 text-sm text-muted flex items-center gap-2" role="status">
          <span>{syncText[sync]}</span>
          {sync === 'failed' && (
            <button
              type="button"
              onClick={() => void pushToCloud()}
              className="min-h-0 text-brand-ink font-semibold inline-flex items-center gap-1"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Coba lagi
            </button>
          )}
        </div>
      </div>

      {isEmpty && isLoading ? (
        <div className="space-y-3" role="status">
          <span className="sr-only">Memuat rekening...</span>
          <div className="skeleton h-40 rounded-3xl" />
          <div className="skeleton h-18 rounded-3xl" />
          <div className="skeleton h-18 rounded-3xl" />
        </div>
      ) : (
        <>
          <section className="space-y-3">
            {sectionHead('QRIS', 'qris', qris.length)}
            {qris.length === 0 ? (
              addRow('Tambah QRIS', 'qris')
            ) : (
              <SnapRow label="Daftar QRIS">
                {sortedQris.map((q) => {
                  const isOff = q.isActive === false;
                  return (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => setEditing({ kind: 'qris', item: q })}
                      className={`w-full h-40 p-5 rounded-3xl flex flex-col items-start justify-between text-left cursor-pointer ${
                        isOff ? 'qris-card bg-raised text-ink-soft' : 'qris-card bg-card text-white'
                      }`}
                    >
                      <span className="w-full flex items-start justify-between gap-3">
                        <QrCode className="w-8 h-8 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                        {(isOff || q.isDefault) && (
                          <span className={`text-sm font-medium ${isOff ? 'text-muted' : 'text-on-card'}`}>
                            {isOff ? 'Mati' : 'Utama'}
                          </span>
                        )}
                      </span>
                      <span className="w-full min-w-0">
                        <span className="block text-lg font-semibold truncate">{q.name}</span>
                        <span className={`block text-sm truncate ${isOff ? 'text-muted' : 'text-on-card'}`}>
                          {q.merchantName}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </SnapRow>
            )}
          </section>
          <section className="space-y-3">
            {sectionHead('Bank', 'bank', banks.length)}
            {banks.length === 0 ? addRow('Tambah rekening bank', 'bank') : accountList('bank', banks)}
          </section>
          <section className="space-y-3">
            {sectionHead('E-wallet', 'wallet', wallets.length)}
            {wallets.length === 0 ? addRow('Tambah e-wallet', 'wallet') : accountList('wallet', wallets)}
          </section>
        </>
      )}
    </>
  );

  const accountDraft = (target: Editing & { kind: 'bank' | 'wallet' }): AccountDraft => {
    const { item } = target;
    if (!item) return draftsRef.current[target.kind] ?? { provider: '', number: '', holder: banks[0]?.accountHolder ?? wallets[0]?.accountHolder ?? '' };
    return { provider: 'bankName' in item ? item.bankName : item.walletType, number: item.accountNumber, holder: item.accountHolder };
  };

  return (
    <>
      {variant === 'page' ? (
        <div className="max-w-xl mx-auto px-4 pt-3 pb-nav space-y-8">{content}</div>
      ) : (
        <Sheet label="Rekening" width="max-w-xl" className="px-4 pb-6 sm:p-6 space-y-7 overflow-y-auto" onClose={onClose}>
          {content}
        </Sheet>
      )}

      {editing && (
        <Sheet
          key={`${editing.kind}-${editing.item?.id ?? 'baru'}`}
          label={editing.kind === 'qris' ? 'QRIS' : editing.kind === 'bank' ? 'Rekening bank' : 'E-wallet'}
          width="max-w-md"
          onClose={() => setEditing(null)}
        >
          {editing.kind === 'qris' ? (
            <QrisForm
              item={editing.item}
              initial={
                editing.item
                  ? {
                      name: editing.item.name,
                      payload: editing.item.payload,
                      isDefault: Boolean(editing.item.isDefault),
                      isActive: editing.item.isActive !== false,
                    }
                  : draftsRef.current.qris ?? { name: '', payload: '', isDefault: false, isActive: true }
              }
              others={qris.filter((q) => q.id !== editing.item?.id)}
              onDraft={(draft) => {
                if (!editing.item) draftsRef.current.qris = draft;
              }}
              onSave={(draft) => saveQris(editing.item, draft)}
              onDelete={() => setConfirmDelete(true)}
            />
          ) : (
            <AccountForm
              kind={editing.kind}
              isNew={!editing.item}
              initial={accountDraft(editing)}
              onDraft={(draft) => {
                if (!editing.item) draftsRef.current[editing.kind] = draft;
              }}
              onSave={(draft) => saveAccount(editing.kind as 'bank' | 'wallet', editing.item?.id ?? null, draft)}
              onDelete={() => setConfirmDelete(true)}
            />
          )}
        </Sheet>
      )}

      {editing?.item && confirmDelete && (
        <Sheet label="Hapus" role="alertdialog" width="max-w-sm" onClose={() => setConfirmDelete(false)}>
          <div className="space-y-2">
            <h2 className="text-xl font-semibold text-ink break-words">
              Hapus{' '}
              {editing.kind === 'qris'
                ? editing.item.name
                : editing.kind === 'bank'
                  ? editing.item.bankName
                  : editing.item.walletType}
              ?
            </h2>
            <p className="text-base text-ink-soft">Temanmu tidak bisa lagi membayar ke sini.</p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setConfirmDelete(false)}
              className="flex-1 min-h-13 px-4 rounded-full bg-raised hover:bg-raised-2 text-ink text-base font-medium"
            >
              Batal
            </button>
            <button
              type="button"
              onClick={deleteCurrent}
              className="flex-1 min-h-13 px-4 rounded-full bg-danger-strong hover:bg-danger text-white text-base font-semibold"
            >
              Hapus
            </button>
          </div>
        </Sheet>
      )}
    </>
  );
};
