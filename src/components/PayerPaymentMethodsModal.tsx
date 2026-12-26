import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  QrCode,
  Building,
  Wallet,
  Plus,
  Pencil,
  Trash2,
  Upload,
  CheckCircle2,
  AlertCircle,
  Loader2,
  SlidersHorizontal,
  Star,
} from 'lucide-react';
import {
  BankAccount,
  EWalletAccount,
  MerchantQrisInfo,
  PayerHubMethodsConfig,
  PayerQrisCatalogEntry,
  PublicPaymentHubSummary,
} from '../types';
import { PaymentHubService } from '../services/paymentHubService';
import { inspectMerchantQris } from '../services/qrisEngine';
import { decodeQrFromImage } from '../utils/qrDecoder';
import { PaymentMethodLogo } from './PaymentMethodLogo';

const QUICK_BANKS = [
  'BCA',
  'Mandiri',
  'BRI',
  'BNI',
  'BSI',
  'CIMB Niaga',
  'Permata',
  'Bank Jago',
  'SeaBank',
];

const QUICK_EWALLETS = ['GoPay', 'OVO', 'DANA', 'ShopeePay', 'LinkAja', 'AstraPay'];

interface PayerPaymentMethodsModalProps {
  isOpen: boolean;
  hub: PublicPaymentHubSummary;
  methodsConfig: PayerHubMethodsConfig | null;
  onClose: () => void;
  onSaved: (result: { hub: PublicPaymentHubSummary; config: PayerHubMethodsConfig }) => void;
}

function mergeById<T extends { id: string }>(...lists: Array<T[] | undefined | null>): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || !item.id || seen.has(item.id)) continue;
      seen.add(item.id);
      out.push({ ...item });
    }
  }
  return out;
}

function deriveMethodsSnapshot(
  hub: PublicPaymentHubSummary,
  methodsConfig: PayerHubMethodsConfig | null
) {
  const incomingQrisCatalog: PayerQrisCatalogEntry[] = (() => {
    const fromAvailable = Array.isArray(methodsConfig?.availableQrisAccounts)
      ? methodsConfig!.availableQrisAccounts!
      : [];
    if (fromAvailable.length > 0) {
      return fromAvailable.map((q) => ({ ...q }));
    }
    if (methodsConfig?.staticQrisPayload) {
      return [
        {
          id: methodsConfig.qrisOptions?.[0]?.id || 'qris_default',
          name: methodsConfig.qrisMerchantName || 'QRIS Utama',
          merchantName: methodsConfig.qrisMerchantName || 'QRIS',
          payload: methodsConfig.staticQrisPayload,
          isDefault: true,
        },
      ];
    }
    return [];
  })();

  const incomingBankCatalog = mergeById<BankAccount>(
    methodsConfig?.availableBankAccounts,
    methodsConfig?.bankAccounts,
    hub.bankAccounts
  );
  const incomingWalletCatalog = mergeById<EWalletAccount>(
    methodsConfig?.availableEWallets,
    methodsConfig?.eWallets,
    hub.eWallets
  );

  const initialIncludeQris =
    methodsConfig !== null ? Boolean(methodsConfig.includeQris) : Boolean(hub.hasQris);

  const initialEnabledQris = Array.isArray(methodsConfig?.enabledQrisIds)
    ? methodsConfig!.enabledQrisIds!
    : Array.isArray(methodsConfig?.qrisOptions)
      ? methodsConfig!.qrisOptions!.map((q) => q.id)
      : Array.isArray(hub.qrisOptions)
        ? hub.qrisOptions.map((q) => q.id)
        : initialIncludeQris && incomingQrisCatalog[0]
          ? [incomingQrisCatalog[0].id]
          : [];

  const initialEnabledBanks = Array.isArray(methodsConfig?.enabledBankIds)
    ? methodsConfig!.enabledBankIds!
    : (methodsConfig?.bankAccounts || hub.bankAccounts || []).map((b) => b.id);

  const initialEnabledWallets = Array.isArray(methodsConfig?.enabledWalletIds)
    ? methodsConfig!.enabledWalletIds!
    : (methodsConfig?.eWallets || hub.eWallets || []).map((w) => w.id);

  return {
    incomingQrisCatalog,
    incomingBankCatalog,
    incomingWalletCatalog,
    initialIncludeQris,
    initialEnabledQris,
    initialEnabledBanks,
    initialEnabledWallets,
  };
}

export const PayerPaymentMethodsModal: React.FC<PayerPaymentMethodsModalProps> = ({
  isOpen,
  hub,
  methodsConfig,
  onClose,
  onSaved,
}) => {
  const [initialSnapshot] = useState(() => deriveMethodsSnapshot(hub, methodsConfig));

  const [includeQris, setIncludeQris] = useState<boolean>(initialSnapshot.initialIncludeQris);
  const [qrisCatalog, setQrisCatalog] = useState<PayerQrisCatalogEntry[]>(
    initialSnapshot.incomingQrisCatalog
  );
  const [enabledQrisIds, setEnabledQrisIds] = useState<Set<string>>(
    () => new Set(initialSnapshot.initialEnabledQris)
  );

  // Add new custom Payer QRIS form
  const [showAddQrisForm, setShowAddQrisForm] = useState<boolean>(
    initialSnapshot.incomingQrisCatalog.length === 0 && !hub.hasQris
  );
  const [staticQrisPayload, setStaticQrisPayload] = useState<string>('');
  const [qrisMerchantName, setQrisMerchantName] = useState<string>('');
  const [qrisInfo, setQrisInfo] = useState<MerchantQrisInfo | null>(null);
  const [decodingQr, setDecodingQr] = useState<boolean>(false);
  const [qrisMessage, setQrisMessage] = useState<{ tone: 'info' | 'error'; text: string } | null>(
    null
  );

  // Full Bank & E-Wallet catalogs + per-Bill enabled IDs
  const [bankCatalog, setBankCatalog] = useState<BankAccount[]>(
    initialSnapshot.incomingBankCatalog
  );
  const [enabledBankIds, setEnabledBankIds] = useState<Set<string>>(
    () => new Set(initialSnapshot.initialEnabledBanks)
  );
  const [walletCatalog, setWalletCatalog] = useState<EWalletAccount[]>(
    initialSnapshot.incomingWalletCatalog
  );
  const [enabledWalletIds, setEnabledWalletIds] = useState<Set<string>>(
    () => new Set(initialSnapshot.initialEnabledWallets)
  );

  // New bank form
  const [bankName, setBankName] = useState<string>('BCA');
  const [bankNumber, setBankNumber] = useState<string>('');
  const [bankHolder, setBankHolder] = useState<string>(hub.payerName || '');

  // Inline edit state for Payer-added bank accounts (payer_*)
  const [editingBankId, setEditingBankId] = useState<string | null>(null);
  const [editBankName, setEditBankName] = useState<string>('');
  const [editBankNumber, setEditBankNumber] = useState<string>('');
  const [editBankHolder, setEditBankHolder] = useState<string>('');

  // New e-wallet form
  const [walletType, setWalletType] = useState<string>('GoPay');
  const [walletNumber, setWalletNumber] = useState<string>('');
  const [walletHolder, setWalletHolder] = useState<string>(hub.payerName || '');

  // Inline edit state for Payer-added e-wallets (payer_*)
  const [editingWalletId, setEditingWalletId] = useState<string | null>(null);
  const [editWalletType, setEditWalletType] = useState<string>('');
  const [editWalletNumber, setEditWalletNumber] = useState<string>('');
  const [editWalletHolder, setEditWalletHolder] = useState<string>('');

  const [saving, setSaving] = useState<boolean>(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const qrFileRef = useRef<HTMLInputElement>(null);
  const initializedForOpenRef = useRef<boolean>(Boolean(isOpen));

  useEffect(() => {
    if (!isOpen) {
      initializedForOpenRef.current = false;
      return;
    }

    const snapshot = deriveMethodsSnapshot(hub, methodsConfig);

    if (!initializedForOpenRef.current) {
      initializedForOpenRef.current = true;
      setIncludeQris(snapshot.initialIncludeQris);
      setQrisCatalog(snapshot.incomingQrisCatalog);
      setEnabledQrisIds(new Set(snapshot.initialEnabledQris));
      setShowAddQrisForm(snapshot.incomingQrisCatalog.length === 0 && !hub.hasQris);
      setStaticQrisPayload('');
      setQrisMerchantName('');
      setQrisInfo(null);

      setBankCatalog(snapshot.incomingBankCatalog);
      setEnabledBankIds(new Set(snapshot.initialEnabledBanks));
      setWalletCatalog(snapshot.incomingWalletCatalog);
      setEnabledWalletIds(new Set(snapshot.initialEnabledWallets));
      setBankHolder((prev) => prev || hub.payerName || '');
      setWalletHolder((prev) => prev || hub.payerName || '');
      setEditingBankId(null);
      setEditingWalletId(null);
      setSaveError(null);
      setQrisMessage(null);
    } else {
      // Live update while modal is open: merge newly synced NanSplit catalog entries without resetting Payer's unsaved toggles
      setQrisCatalog((prev) => mergeById(prev, snapshot.incomingQrisCatalog));
      setBankCatalog((prev) => mergeById(prev, snapshot.incomingBankCatalog));
      setWalletCatalog((prev) => mergeById(prev, snapshot.incomingWalletCatalog));
    }
  }, [isOpen, hub, methodsConfig]);

  if (!isOpen) return null;

  const toggleQrisEnabled = (id: string) => {
    setEnabledQrisIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      if (next.size > 0 && !includeQris) {
        setIncludeQris(true);
      }
      return next;
    });
  };

  const toggleBankEnabled = (id: string) => {
    setEnabledBankIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const toggleWalletEnabled = (id: string) => {
    setEnabledWalletIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handlePayloadChange = (raw: string) => {
    setStaticQrisPayload(raw);
    setQrisMessage(null);
    const trimmed = raw.trim();
    if (!trimmed) {
      setQrisInfo(null);
      return;
    }
    const inspected = inspectMerchantQris(trimmed);
    setQrisInfo(inspected);
    if (inspected.rawPayload !== trimmed) {
      setStaticQrisPayload(inspected.rawPayload);
    }
    if (!qrisMerchantName.trim() && inspected.merchantName && inspected.merchantName !== 'QRIS') {
      setQrisMerchantName(inspected.merchantName);
    }
  };

  const handleUploadQrImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setDecodingQr(true);
    setQrisMessage(null);
    try {
      const decoded = await decodeQrFromImage(file);
      if (!decoded) {
        setQrisMessage({
          tone: 'error',
          text: 'QRIS tidak terbaca dari gambar. Pastikan gambar jelas atau tempel teks payload QRIS langsung.',
        });
        return;
      }
      const inspected = inspectMerchantQris(decoded);
      setStaticQrisPayload(inspected.rawPayload);
      setQrisInfo(inspected);
      setIncludeQris(true);
      if (inspected.merchantName && inspected.merchantName !== 'QRIS') {
        setQrisMerchantName(inspected.merchantName);
      }
      setQrisMessage({
        tone: 'info',
        text: `QRIS berhasil dibaca (${inspected.merchantName}). Klik Tambahkan QRIS untuk memasukkannya ke daftar sesi.`,
      });
    } catch {
      setQrisMessage({
        tone: 'error',
        text: 'Gagal membaca gambar QRIS. Silakan coba gambar lain atau tempel string payload.',
      });
    } finally {
      setDecodingQr(false);
    }
  };

  const handleAddPayerQrisToCatalog = (): PayerQrisCatalogEntry | null => {
    const trimmed = staticQrisPayload.trim();
    if (!trimmed) {
      setQrisMessage({
        tone: 'error',
        text: 'Unggah gambar QRIS atau tempel string payload EMVCo terlebih dahulu.',
      });
      return null;
    }
    const inspected = qrisInfo || inspectMerchantQris(trimmed);
    if (!inspected.isValid) {
      setQrisMessage({
        tone: 'error',
        text: inspected.validationError || 'Payload QRIS belum valid.',
      });
      return null;
    }
    const cleanMerchant =
      qrisMerchantName.trim() || inspected.merchantName || `QRIS Sesi ${qrisCatalog.length + 1}`;
    const newEntry: PayerQrisCatalogEntry = {
      id: `payer_qris_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      name: cleanMerchant,
      merchantName: inspected.merchantName || cleanMerchant,
      payload: inspected.rawPayload,
      isDefault: qrisCatalog.length === 0,
    };

    setQrisCatalog((prev) => [...prev.slice(0, 14), newEntry]);
    setEnabledQrisIds((prev) => {
      const next = new Set(prev);
      next.add(newEntry.id);
      return next;
    });
    setIncludeQris(true);
    setStaticQrisPayload('');
    setQrisMerchantName('');
    setQrisInfo(null);
    setShowAddQrisForm(false);
    setQrisMessage(null);
    return newEntry;
  };

  const handleRemoveCustomPayerQris = (id: string) => {
    if (!id.startsWith('payer_')) return;
    setQrisCatalog((prev) => prev.filter((q) => q.id !== id));
    setEnabledQrisIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  const handleAddBank = () => {
    const cleanBank = bankName.trim();
    const cleanNum = bankNumber.trim();
    const cleanHolder = bankHolder.trim();
    if (!cleanBank || !cleanNum || !cleanHolder) {
      setSaveError('Lengkapi nama bank, nomor rekening, dan atas nama sebelum menambahkan.');
      return;
    }
    setSaveError(null);
    const newId = `payer_bank_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    setBankCatalog((prev) => [
      ...prev.slice(0, 9),
      {
        id: newId,
        bankName: cleanBank,
        accountNumber: cleanNum,
        accountHolder: cleanHolder,
        isDefault: prev.length === 0,
      },
    ]);
    setEnabledBankIds((prev) => {
      const next = new Set(prev);
      next.add(newId);
      return next;
    });
    setBankNumber('');
  };

  const handleStartEditBank = (bank: BankAccount) => {
    if (!bank.id.startsWith('payer_')) return;
    setSaveError(null);
    setEditingBankId(bank.id);
    setEditBankName(bank.bankName);
    setEditBankNumber(bank.accountNumber);
    setEditBankHolder(bank.accountHolder);
  };

  const handleSaveEditBank = () => {
    if (!editingBankId) return;
    const cleanBank = editBankName.trim();
    const cleanNum = editBankNumber.trim();
    const cleanHolder = editBankHolder.trim();
    if (!cleanBank || !cleanNum || !cleanHolder) {
      setSaveError('Lengkapi nama bank, nomor rekening, dan atas nama saat mengedit rekening.');
      return;
    }
    setSaveError(null);
    setBankCatalog((prev) =>
      prev.map((b) =>
        b.id === editingBankId
          ? { ...b, bankName: cleanBank, accountNumber: cleanNum, accountHolder: cleanHolder }
          : b
      )
    );
    setEditingBankId(null);
  };

  const handleRemoveCustomBank = (id: string) => {
    if (!id.startsWith('payer_')) return;
    if (editingBankId === id) setEditingBankId(null);
    setBankCatalog((prev) => prev.filter((b) => b.id !== id));
    setEnabledBankIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  const handleAddWallet = () => {
    const cleanType = walletType.trim();
    const cleanNum = walletNumber.trim();
    const cleanHolder = walletHolder.trim();
    if (!cleanType || !cleanNum || !cleanHolder) {
      setSaveError('Lengkapi jenis e-wallet, nomor HP/akun, dan atas nama sebelum menambahkan.');
      return;
    }
    setSaveError(null);
    const newId = `payer_wallet_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    setWalletCatalog((prev) => [
      ...prev.slice(0, 9),
      {
        id: newId,
        walletType: cleanType,
        accountNumber: cleanNum,
        accountHolder: cleanHolder,
        isDefault: prev.length === 0,
      },
    ]);
    setEnabledWalletIds((prev) => {
      const next = new Set(prev);
      next.add(newId);
      return next;
    });
    setWalletNumber('');
  };

  const handleStartEditWallet = (wallet: EWalletAccount) => {
    if (!wallet.id.startsWith('payer_')) return;
    setSaveError(null);
    setEditingWalletId(wallet.id);
    setEditWalletType(wallet.walletType);
    setEditWalletNumber(wallet.accountNumber);
    setEditWalletHolder(wallet.accountHolder);
  };

  const handleSaveEditWallet = () => {
    if (!editingWalletId) return;
    const cleanType = editWalletType.trim();
    const cleanNum = editWalletNumber.trim();
    const cleanHolder = editWalletHolder.trim();
    if (!cleanType || !cleanNum || !cleanHolder) {
      setSaveError('Lengkapi jenis e-wallet, nomor HP/akun, dan atas nama saat mengedit e-wallet.');
      return;
    }
    setSaveError(null);
    setWalletCatalog((prev) =>
      prev.map((w) =>
        w.id === editingWalletId
          ? { ...w, walletType: cleanType, accountNumber: cleanNum, accountHolder: cleanHolder }
          : w
      )
    );
    setEditingWalletId(null);
  };

  const handleRemoveCustomWallet = (id: string) => {
    if (!id.startsWith('payer_')) return;
    if (editingWalletId === id) setEditingWalletId(null);
    setWalletCatalog((prev) => prev.filter((w) => w.id !== id));
    setEnabledWalletIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  const activeQrisList = includeQris ? qrisCatalog.filter((q) => enabledQrisIds.has(q.id)) : [];
  const activeBankList = bankCatalog.filter((b) => enabledBankIds.has(b.id));
  const activeWalletList = walletCatalog.filter((w) => enabledWalletIds.has(w.id));

  const handleSaveAll = async () => {
    setSaveError(null);

    let nextBankCatalog = bankCatalog;
    if (editingBankId) {
      const cleanBank = editBankName.trim();
      const cleanNum = editBankNumber.trim();
      const cleanHolder = editBankHolder.trim();
      if (!cleanBank || !cleanNum || !cleanHolder) {
        setSaveError('Lengkapi form edit rekening bank atau batalkan edit sebelum menyimpan.');
        return;
      }
      nextBankCatalog = nextBankCatalog.map((b) =>
        b.id === editingBankId
          ? { ...b, bankName: cleanBank, accountNumber: cleanNum, accountHolder: cleanHolder }
          : b
      );
      setBankCatalog(nextBankCatalog);
      setEditingBankId(null);
    }

    let nextWalletCatalog = walletCatalog;
    if (editingWalletId) {
      const cleanType = editWalletType.trim();
      const cleanNum = editWalletNumber.trim();
      const cleanHolder = editWalletHolder.trim();
      if (!cleanType || !cleanNum || !cleanHolder) {
        setSaveError('Lengkapi form edit e-wallet atau batalkan edit sebelum menyimpan.');
        return;
      }
      nextWalletCatalog = nextWalletCatalog.map((w) =>
        w.id === editingWalletId
          ? { ...w, walletType: cleanType, accountNumber: cleanNum, accountHolder: cleanHolder }
          : w
      );
      setWalletCatalog(nextWalletCatalog);
      setEditingWalletId(null);
    }

    const finalActiveBanks = nextBankCatalog.filter((b) => enabledBankIds.has(b.id));
    const finalActiveWallets = nextWalletCatalog.filter((w) => enabledWalletIds.has(w.id));

    let nextQrisCatalog = qrisCatalog;
    let nextEnabledQrisIds = new Set(enabledQrisIds);

    // Commit pending QRIS typed/uploaded in the inline add form if present
    if (staticQrisPayload.trim()) {
      const trimmed = staticQrisPayload.trim();
      const inspected = qrisInfo || inspectMerchantQris(trimmed);
      if (!inspected.isValid) {
        setSaveError(inspected.validationError || 'Payload QRIS belum valid.');
        return;
      }
      const cleanMerchant =
        qrisMerchantName.trim() || inspected.merchantName || `QRIS Sesi ${qrisCatalog.length + 1}`;
      const newEntry: PayerQrisCatalogEntry = {
        id: `payer_qris_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        name: cleanMerchant,
        merchantName: inspected.merchantName || cleanMerchant,
        payload: inspected.rawPayload,
        isDefault: qrisCatalog.length === 0,
      };
      nextQrisCatalog = [...qrisCatalog.slice(0, 14), newEntry];
      nextEnabledQrisIds.add(newEntry.id);
    }

    const finalActiveQris = includeQris
      ? nextQrisCatalog.filter((q) => nextEnabledQrisIds.has(q.id))
      : [];

    if (includeQris && nextQrisCatalog.length === 0 && !hub.hasQris) {
      setSaveError(
        'Aktifkan QRIS membutuhkan minimal 1 QRIS (unggah foto QRIS atau tempel string payload). Jika tidak memakai QRIS, matikan switch Sertakan QRIS.'
      );
      return;
    }

    if (includeQris && nextQrisCatalog.length > 0 && finalActiveQris.length === 0) {
      setSaveError(
        'Aktifkan minimal satu QRIS pada daftar di atas atau matikan switch Sertakan QRIS.'
      );
      return;
    }

    const primaryQris = finalActiveQris[0] || nextQrisCatalog[0] || null;

    setSaving(true);
    try {
      const result = await PaymentHubService.updateHubPaymentMethodsAsPayer({
        hub,
        staticQrisPayload: primaryQris?.payload || null,
        qrisMerchantName: primaryQris?.merchantName || primaryQris?.name || null,
        includeQris: includeQris && finalActiveQris.length > 0,
        bankAccounts: finalActiveBanks,
        eWallets: finalActiveWallets,
        availableQrisAccounts: nextQrisCatalog,
        enabledQrisIds: includeQris ? finalActiveQris.map((q) => q.id) : [],
        availableBankAccounts: nextBankCatalog,
        enabledBankIds: finalActiveBanks.map((b) => b.id),
        availableEWallets: nextWalletCatalog,
        enabledWalletIds: finalActiveWallets.map((w) => w.id),
      });
      onSaved(result);
      onClose();
    } catch (err: any) {
      setSaveError(err?.message || 'Gagal menyimpan perubahan metode pembayaran.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="dialog-scrim fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div className="bg-surface rounded-3xl w-full max-w-xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-5 py-4 border-b flex items-center justify-between bg-raised shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-warn-soft border border-warn-line flex items-center justify-center text-warn shrink-0">
              <SlidersHorizontal className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="font-extrabold text-ink text-sm sm:text-base truncate">
                Kelola QRIS, Rekening &amp; E-Wallet (Payer)
              </h3>
              <p className="text-xs text-muted truncate">
                Aktifkan atau nonaktifkan metode untuk tagihan ini tanpa menghapus metode tersimpan di NanSplit.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-muted hover:text-ink-soft rounded-xl hover:bg-raised-2 shrink-0 cursor-pointer"
            aria-label="Tutup modal metode pembayaran"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 overflow-y-auto space-y-5 flex-1 text-xs">
          {saveError && (
            <div className="p-3 rounded-xl bg-danger-soft border border-danger-line text-danger font-medium flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{saveError}</span>
            </div>
          )}

          {/* Active summary strip */}
          <div className="p-3 rounded-2xl bg-brand-soft border border-brand-line flex items-center justify-between gap-2 flex-wrap">
            <span className="font-bold text-brand-ink">
              Aktif untuk Member Link: {activeQrisList.length} QRIS · {activeBankList.length} Rekening Bank ·{' '}
              {activeWalletList.length} E-Wallet
            </span>
            <span className="text-xs font-semibold text-brand-ink">
              Tidak memengaruhi nominal pembagian Bill
            </span>
          </div>

          {/* QRIS Settings */}
          <section className="bg-raised rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                    includeQris ? 'bg-brand text-white' : 'bg-raised-2 text-muted'
                  }`}
                >
                  <QrCode className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="font-extrabold text-ink text-xs">
                    QRIS Dinamis ({activeQrisList.length}/{qrisCatalog.length} Aktif)
                  </div>
                  <p className="text-xs text-muted">
                    Pilih satu atau beberapa QRIS tersimpan agar anggota dapat memindai sesuai nominalnya.
                  </p>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={includeQris}
                onClick={() => {
                  const nextVal = !includeQris;
                  setIncludeQris(nextVal);
                  if (nextVal && enabledQrisIds.size === 0 && qrisCatalog[0]) {
                    setEnabledQrisIds(new Set([qrisCatalog[0].id]));
                  }
                }}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                  includeQris ? 'bg-brand' : 'bg-raised-2'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-surface transition ${
                    includeQris ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {qrisCatalog.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-line">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-ink-soft">
                    Daftar QRIS Tersedia ({qrisCatalog.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowAddQrisForm((v) => !v)}
                    className="text-xs font-bold text-brand-ink hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{showAddQrisForm ? 'Tutup Form Tambah QRIS' : 'Tambah QRIS Baru'}</span>
                  </button>
                </div>

                <div className="space-y-2">
                  {qrisCatalog.map((q) => {
                    const isActive = includeQris && enabledQrisIds.has(q.id);
                    const isCustomPayer = q.id.startsWith('payer_');
                    return (
                      <div
                        key={q.id}
                        className={`p-3 rounded-xl border flex items-center justify-between gap-2.5 transition-colors ${
                          isActive
                            ? 'bg-surface border-brand-line'
                            : 'bg-raised opacity-75'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div
                            className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                              isActive ? 'bg-brand-soft text-brand-ink' : 'bg-raised-2 text-muted'
                            }`}
                          >
                            <QrCode className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="font-extrabold text-ink flex items-center gap-1.5 flex-wrap">
                              <span className="truncate">{q.name}</span>
                              {q.isDefault && (
                                <span className="inline-flex items-center gap-0.5 text-xs font-bold px-1.5 py-0.5 rounded bg-warn-soft text-warn">
                                  <Star className="w-2.5 h-2.5 fill-warn text-warn" />
                                  Utama
                                </span>
                              )}
                              <span className="text-xs font-bold px-1.5 py-0.5 rounded bg-raised text-ink-soft">
                                {isCustomPayer ? 'Tambahan Payer' : 'Dari NanSplit'}
                              </span>
                            </div>
                            <div className="text-xs text-muted truncate">
                              Merchant: {q.merchantName || q.name}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => toggleQrisEnabled(q.id)}
                            className={`min-h-11 px-2.5 py-1 rounded-lg text-xs font-extrabold border cursor-pointer transition-colors ${
                              isActive
                                ? 'bg-success-strong hover:bg-success-strong text-white border-success-line'
                                : 'bg-surface hover:bg-raised text-ink-soft'
                            }`}
                          >
                            {isActive ? 'Aktif' : 'Nonaktif'}
                          </button>
                          {isCustomPayer && (
                            <button
                              type="button"
                              onClick={() => handleRemoveCustomPayerQris(q.id)}
                              title="Hapus QRIS tambahan Payer"
                              className="p-1.5 rounded-lg text-muted hover:text-danger hover:bg-danger-soft cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {(showAddQrisForm || qrisCatalog.length === 0) && (
              <div className="space-y-2.5 pt-2 border-t border-line">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="font-bold text-ink">Tambah QRIS untuk Tagihan Ini</span>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <input
                    ref={qrFileRef}
                    type="file"
                    accept="image/*"
                    onChange={handleUploadQrImage}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={decodingQr}
                    onClick={() => qrFileRef.current?.click()}
                    className="px-3 py-2 bg-brand hover:bg-card disabled:opacity-50 text-white font-bold rounded-full inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {decodingQr ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Upload className="w-3.5 h-3.5" />
                    )}
                    <span>{decodingQr ? 'Membaca QRIS...' : 'Unggah Gambar QRIS'}</span>
                  </button>
                  {qrisInfo?.isValid && (
                    <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-success-soft text-success font-bold text-xs">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>QRIS Valid • {qrisInfo.merchantName}</span>
                    </span>
                  )}
                </div>

                {qrisMessage && (
                  <div
                    className={`p-2 rounded-xl text-xs border ${
                      qrisMessage.tone === 'error'
                        ? 'bg-danger-soft border-danger-line text-danger'
                        : 'bg-success-soft border-success-line text-success'
                    }`}
                  >
                    {qrisMessage.text}
                  </div>
                )}

                <div className="space-y-1">
                  <label className="font-bold text-ink-soft block">
                    Payload QRIS Statis (EMVCo String)
                  </label>
                  <textarea
                    rows={2}
                    value={staticQrisPayload}
                    onChange={(e) => handlePayloadChange(e.target.value)}
                    placeholder="000201010211..."
                    className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-xs text-ink focus:outline-none focus:ring-2 focus:ring-brand"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-ink-soft block">
                    Nama Merchant / Label QRIS
                  </label>
                  <input
                    type="text"
                    maxLength={120}
                    value={qrisMerchantName}
                    onChange={(e) => setQrisMerchantName(e.target.value)}
                    placeholder="Contoh: Warung Kopi / QRIS BCA"
                    className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-xs text-ink focus:outline-none focus:ring-2 focus:ring-brand"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => void handleAddPayerQrisToCatalog()}
                  className="px-3 py-1.5 bg-raised-2 hover:bg-raised-2 text-white font-bold rounded-xl inline-flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Tambahkan QRIS ke Daftar</span>
                </button>
              </div>
            )}
          </section>

          {/* Bank Accounts Section */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Building className="w-4 h-4 text-brand-ink" />
                <h4 className="font-extrabold text-ink text-xs">
                  Rekening Bank ({activeBankList.length}/{bankCatalog.length} Aktif)
                </h4>
              </div>
            </div>

            {bankCatalog.length > 0 ? (
              <div className="space-y-2">
                {bankCatalog.map((b) => {
                  const isActive = enabledBankIds.has(b.id);
                  const isCustomPayer = b.id.startsWith('payer_');
                  const isEditingThis = editingBankId === b.id;
                  return (
                    <div
                      key={b.id}
                      className={`p-3 rounded-xl border space-y-2.5 transition-colors ${
                        isActive
                          ? 'bg-surface border-brand-line'
                          : 'bg-raised opacity-75'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <PaymentMethodLogo name={b.bankName} category="bank" size="sm" />
                          <div className="min-w-0">
                            <div className="font-extrabold text-ink flex items-center gap-1.5 flex-wrap">
                              <span>{b.bankName}</span>
                              {b.isDefault && (
                                <span className="text-xs font-bold px-1.5 py-0.5 rounded bg-brand-soft text-brand-ink">
                                  Utama
                                </span>
                              )}
                              <span className="text-xs font-bold px-1.5 py-0.5 rounded bg-raised text-ink-soft">
                                {isCustomPayer ? 'Tambahan Payer' : 'Dari NanSplit'}
                              </span>
                            </div>
                            <div className=" font-bold text-brand-ink">{b.accountNumber}</div>
                            <div className="text-xs text-muted truncate">a.n. {b.accountHolder}</div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => toggleBankEnabled(b.id)}
                            className={`min-h-11 px-2.5 py-1 rounded-lg text-xs font-extrabold border cursor-pointer transition-colors ${
                              isActive
                                ? 'bg-success-strong hover:bg-success-strong text-white border-success-line'
                                : 'bg-surface hover:bg-raised text-ink-soft'
                            }`}
                          >
                            {isActive ? 'Aktif' : 'Nonaktif'}
                          </button>
                          {isCustomPayer && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleStartEditBank(b)}
                                title="Edit rekening tambahan Payer"
                                aria-label="Edit rekening tambahan Payer"
                                className="p-1.5 rounded-lg text-muted hover:text-brand-ink hover:bg-brand-soft cursor-pointer"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRemoveCustomBank(b.id)}
                                title="Hapus rekening tambahan Payer"
                                aria-label="Hapus rekening tambahan Payer"
                                className="p-1.5 rounded-lg text-muted hover:text-danger hover:bg-danger-soft cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {isCustomPayer && isEditingThis && (
                        <div className="pt-2 border-t border-line space-y-2">
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                            <input
                              type="text"
                              value={editBankName}
                              onChange={(e) => setEditBankName(e.target.value)}
                              placeholder="Nama Bank"
                              className="rounded-xl px-3 py-1.5 text-xs bg-surface"
                            />
                            <input
                              type="text"
                              value={editBankNumber}
                              onChange={(e) => setEditBankNumber(e.target.value)}
                              placeholder="Nomor Rekening"
                              className="rounded-xl px-3 py-1.5 text-xs bg-surface"
                            />
                            <input
                              type="text"
                              value={editBankHolder}
                              onChange={(e) => setEditBankHolder(e.target.value)}
                              placeholder="Atas Nama"
                              className="rounded-xl px-3 py-1.5 text-xs bg-surface"
                            />
                          </div>
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setEditingBankId(null)}
                              className="px-2.5 py-1 rounded-lg bg-surface hover:bg-raised text-ink-soft text-xs font-bold cursor-pointer"
                            >
                              Batal Edit
                            </button>
                            <button
                              type="button"
                              onClick={handleSaveEditBank}
                              className="px-2.5 py-1 rounded-lg bg-brand hover:bg-card text-white text-xs font-bold cursor-pointer"
                            >
                              Simpan Edit
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="p-3 rounded-xl bg-raised border border-dashed border-line text-xs text-muted text-center">
                Belum ada rekening bank aktif dari tagihan ini. Tambahkan di bawah jika perlu.
              </div>
            )}

            <div className="bg-surface rounded-2xl p-3 space-y-2.5">
              <div className="font-bold text-ink-soft">Tambah Rekening Bank Baru (Khusus Sesi Ini)</div>
              <div className="flex flex-wrap gap-1">
                {QUICK_BANKS.map((bank) => (
                  <button
                    key={bank}
                    type="button"
                    onClick={() => setBankName(bank)}
                    className={`px-2 py-1 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                      bankName === bank
                        ? 'bg-brand text-white border-brand'
                        : 'bg-raised text-ink-soft hover:bg-raised-2'
                    }`}
                  >
                    {bank}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="text"
                  value={bankName}
                  onChange={(e) => setBankName(e.target.value)}
                  placeholder="Nama Bank (mis. BCA)"
                  className="rounded-xl border border-line px-3 py-2 text-xs"
                />
                <input
                  type="text"
                  value={bankNumber}
                  onChange={(e) => setBankNumber(e.target.value)}
                  placeholder="Nomor Rekening"
                  className="rounded-xl border border-line px-3 py-2 text-xs"
                />
                <input
                  type="text"
                  value={bankHolder}
                  onChange={(e) => setBankHolder(e.target.value)}
                  placeholder="Atas Nama"
                  className="rounded-xl border border-line px-3 py-2 text-xs"
                />
              </div>
              <button
                type="button"
                onClick={handleAddBank}
                className="px-3 py-1.5 bg-raised-2 hover:bg-raised-2 text-white font-bold rounded-xl inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Tambah Rekening</span>
              </button>
            </div>
          </section>

          {/* E-Wallets Section */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Wallet className="w-4 h-4 text-success" />
                <h4 className="font-extrabold text-ink text-xs">
                  E-Wallet ({activeWalletList.length}/{walletCatalog.length} Aktif)
                </h4>
              </div>
            </div>

            {walletCatalog.length > 0 ? (
              <div className="space-y-2">
                {walletCatalog.map((w) => {
                  const isActive = enabledWalletIds.has(w.id);
                  const isCustomPayer = w.id.startsWith('payer_');
                  const isEditingThis = editingWalletId === w.id;
                  return (
                    <div
                      key={w.id}
                      className={`p-3 rounded-xl border space-y-2.5 transition-colors ${
                        isActive
                          ? 'bg-surface border-success-line'
                          : 'bg-raised opacity-75'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <PaymentMethodLogo name={w.walletType} category="ewallet" size="sm" />
                          <div className="min-w-0">
                            <div className="font-extrabold text-ink flex items-center gap-1.5 flex-wrap">
                              <span>{w.walletType}</span>
                              {w.isDefault && (
                                <span className="text-xs font-bold px-1.5 py-0.5 rounded bg-success-soft text-success">
                                  Utama
                                </span>
                              )}
                              <span className="text-xs font-bold px-1.5 py-0.5 rounded bg-raised text-ink-soft">
                                {isCustomPayer ? 'Tambahan Payer' : 'Dari NanSplit'}
                              </span>
                            </div>
                            <div className=" font-bold text-success">{w.accountNumber}</div>
                            <div className="text-xs text-muted truncate">a.n. {w.accountHolder}</div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => toggleWalletEnabled(w.id)}
                            className={`min-h-11 px-2.5 py-1 rounded-lg text-xs font-extrabold border cursor-pointer transition-colors ${
                              isActive
                                ? 'bg-success-strong hover:bg-success-strong text-white border-success-line'
                                : 'bg-surface hover:bg-raised text-ink-soft'
                            }`}
                          >
                            {isActive ? 'Aktif' : 'Nonaktif'}
                          </button>
                          {isCustomPayer && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleStartEditWallet(w)}
                                title="Edit e-wallet tambahan Payer"
                                aria-label="Edit e-wallet tambahan Payer"
                                className="p-1.5 rounded-lg text-muted hover:text-success hover:bg-success-soft cursor-pointer"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRemoveCustomWallet(w.id)}
                                title="Hapus e-wallet tambahan Payer"
                                aria-label="Hapus e-wallet tambahan Payer"
                                className="p-1.5 rounded-lg text-muted hover:text-danger hover:bg-danger-soft cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {isCustomPayer && isEditingThis && (
                        <div className="pt-2 border-t border-line space-y-2">
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                            <input
                              type="text"
                              value={editWalletType}
                              onChange={(e) => setEditWalletType(e.target.value)}
                              placeholder="Jenis E-Wallet"
                              className="rounded-xl px-3 py-1.5 text-xs bg-surface"
                            />
                            <input
                              type="text"
                              value={editWalletNumber}
                              onChange={(e) => setEditWalletNumber(e.target.value)}
                              placeholder="Nomor HP / ID"
                              className="rounded-xl px-3 py-1.5 text-xs bg-surface"
                            />
                            <input
                              type="text"
                              value={editWalletHolder}
                              onChange={(e) => setEditWalletHolder(e.target.value)}
                              placeholder="Atas Nama"
                              className="rounded-xl px-3 py-1.5 text-xs bg-surface"
                            />
                          </div>
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setEditingWalletId(null)}
                              className="px-2.5 py-1 rounded-lg bg-surface hover:bg-raised text-ink-soft text-xs font-bold cursor-pointer"
                            >
                              Batal Edit
                            </button>
                            <button
                              type="button"
                              onClick={handleSaveEditWallet}
                              className="px-2.5 py-1 rounded-lg bg-success-strong hover:bg-success-strong text-white text-xs font-bold cursor-pointer"
                            >
                              Simpan Edit
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="p-3 rounded-xl bg-raised border border-dashed border-line text-xs text-muted text-center">
                Belum ada e-wallet aktif dari tagihan ini. Tambahkan di bawah jika perlu.
              </div>
            )}

            <div className="bg-surface rounded-2xl p-3 space-y-2.5">
              <div className="font-bold text-ink-soft">Tambah E-Wallet Baru (Khusus Sesi Ini)</div>
              <div className="flex flex-wrap gap-1">
                {QUICK_EWALLETS.map((ew) => (
                  <button
                    key={ew}
                    type="button"
                    onClick={() => setWalletType(ew)}
                    className={`px-2 py-1 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                      walletType === ew
                        ? 'bg-success-strong text-white border-success-line'
                        : 'bg-raised text-ink-soft hover:bg-raised-2'
                    }`}
                  >
                    {ew}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="text"
                  value={walletType}
                  onChange={(e) => setWalletType(e.target.value)}
                  placeholder="E-Wallet (mis. GoPay)"
                  className="rounded-xl border border-line px-3 py-2 text-xs"
                />
                <input
                  type="text"
                  value={walletNumber}
                  onChange={(e) => setWalletNumber(e.target.value)}
                  placeholder="Nomor HP / ID"
                  className="rounded-xl border border-line px-3 py-2 text-xs"
                />
                <input
                  type="text"
                  value={walletHolder}
                  onChange={(e) => setWalletHolder(e.target.value)}
                  placeholder="Atas Nama"
                  className="rounded-xl border border-line px-3 py-2 text-xs"
                />
              </div>
              <button
                type="button"
                onClick={handleAddWallet}
                className="px-3 py-1.5 bg-raised-2 hover:bg-raised-2 text-white font-bold rounded-xl inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Tambah E-Wallet</span>
              </button>
            </div>
          </section>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t bg-raised flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-surface hover:bg-raised-2 text-ink-soft text-xs font-bold cursor-pointer"
          >
            Batal
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={handleSaveAll}
            className="px-4 py-2 rounded-full bg-brand hover:bg-card disabled:opacity-50 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
          >
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>{saving ? 'Menyimpan...' : 'Simpan Metode Aktif'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
