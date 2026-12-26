import React, { useState, useRef, useEffect } from 'react';
import {
  X,
  QrCode,
  Upload,
  Camera,
  CheckCircle2,
  AlertCircle,
  Trash2,
  RefreshCw,
  Building,
  Wallet,
  Plus,
  Cloud,
  Loader2,
  Copy,
  Check,
  CreditCard,
  Sparkles,
  Tag,
  Star,
  Pencil,
  Edit2,
  Power,
} from 'lucide-react';
import { inspectMerchantQris } from '../services/qrisEngine';
import { decodeQrFromImage } from '../utils/qrDecoder';
import { MerchantQrisInfo, BankAccount, EWalletAccount, SavedQrisAccount } from '../types';
import { StorageService } from '../services/storage';
import { FirebaseService } from '../services/firebase';
import { PaymentHubService } from '../services/paymentHubService';

interface QrisSettingsModalProps {
  currentPayload: string;
  onSavePayload: (payload: string, info: MerchantQrisInfo, account?: SavedQrisAccount) => void;
  onClose: () => void;
}

const COMMON_BANKS = [
  'BCA',
  'Mandiri',
  'BRI',
  'BNI',
  'Bank Jago',
  'SeaBank',
  'blu (BCA Digital)',
  'Bank Permata',
  'CIMB Niaga',
  'BSI (Bank Syariah Indonesia)',
  'Lainnya',
];

const COMMON_EWALLETS = [
  'GoPay',
  'OVO',
  'DANA',
  'ShopeePay',
  'LinkAja',
  'AstraPay',
  'Lainnya',
];

export const QrisSettingsModal: React.FC<QrisSettingsModalProps> = ({
  currentPayload,
  onSavePayload,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<'bank_wallet' | 'qris'>('qris');

  // Bank & E-Wallet state
  const [bankAccounts, setBankAccounts] = useState<BankAccount[]>([]);
  const [eWallets, setEWallets] = useState<EWalletAccount[]>([]);

  // New Bank form inputs
  const [newBankName, setNewBankName] = useState('BCA');
  const [customBankName, setCustomBankName] = useState('');
  const [newBankNumber, setNewBankNumber] = useState('');
  const [newBankHolder, setNewBankHolder] = useState('');

  // New E-Wallet form inputs
  const [newWalletType, setNewWalletType] = useState('GoPay');
  const [customWalletType, setCustomWalletType] = useState('');
  const [newWalletNumber, setNewWalletNumber] = useState('');
  const [newWalletHolder, setNewWalletHolder] = useState('');
  const [bankError, setBankError] = useState<string | null>(null);
  const [walletError, setWalletError] = useState<string | null>(null);

  // Multi-QRIS state
  const [qrisAccounts, setQrisAccounts] = useState<SavedQrisAccount[]>([]);
  const [isAddingQris, setIsAddingQris] = useState(false);
  const [newQrisName, setNewQrisName] = useState('');
  const [newQrisPayload, setNewQrisPayload] = useState('');
  const [newQrisInspection, setNewQrisInspection] = useState<MerchantQrisInfo | null>(null);
  const [newQrisIsDefault, setNewQrisIsDefault] = useState(false);
  const [newQrisError, setNewQrisError] = useState<string | null>(null);

  // Inline edit state (supports editing name, QRIS image, and EMVCo payload/details)
  const [editingQrisId, setEditingQrisId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [editingPayload, setEditingPayload] = useState('');
  const [editingInspection, setEditingInspection] = useState<MerchantQrisInfo | null>(null);
  const [editingError, setEditingError] = useState<string | null>(null);
  const [isDecodingEdit, setIsDecodingEdit] = useState(false);

  const [isDecoding, setIsDecoding] = useState(false);
  const [decodeError, setDecodeError] = useState<string | null>(null);

  // Cloud Save state
  const [isSavingCloud, setIsSavingCloud] = useState(false);
  const [isRefreshingCloud, setIsRefreshingCloud] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);
  const [saveFeedbackIsWarning, setSaveFeedbackIsWarning] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const editFileInputRef = useRef<HTMLInputElement>(null);
  const editCameraInputRef = useRef<HTMLInputElement>(null);

  const showTimedFeedback = (msg: string, isWarning = false, durationMs = 3200) => {
    setSaveFeedback(msg);
    setSaveFeedbackIsWarning(isWarning);
    setTimeout(() => {
      setSaveFeedback((prev) => (prev === msg ? null : prev));
    }, durationMs);
  };

  const refreshLocalCatalogState = () => {
    setBankAccounts(StorageService.getBankAccounts());
    setEWallets(StorageService.getEWallets());
    const catalog = StorageService.getQrisCatalog();
    setQrisAccounts(catalog);
    if (catalog.length === 0) {
      setIsAddingQris(true);
    }
  };

  // Load accounts on mount, sync latest from cloud, and listen to real-time updates across devices
  useEffect(() => {
    refreshLocalCatalogState();

    const handleSettingsUpdate = () => {
      refreshLocalCatalogState();
    };
    window.addEventListener('nansplit:settings-updated', handleSettingsUpdate);

    if (StorageService.getActiveGoogleUid()) {
      setIsRefreshingCloud(true);
      StorageService.syncSettingsFromCloud()
        .then(() => {
          refreshLocalCatalogState();
        })
        .catch(() => {})
        .finally(() => setIsRefreshingCloud(false));
    }

    return () => {
      window.removeEventListener('nansplit:settings-updated', handleSettingsUpdate);
    };
  }, []);

  const syncAfterMutation = async (successMessage: string) => {
    const syncRes = await StorageService.syncUserSettingsToCloud({ immediate: true });
    void PaymentHubService.syncOwnerPaymentCatalogToActiveHubs().catch(() => {});
    if (syncRes.synced) {
      const user = FirebaseService.getCurrentUser();
      const emailSuffix = user?.email ? ` • tersinkron ke ${user.email}` : ' • tersinkron ke Google Cloud';
      showTimedFeedback(`${successMessage}${emailSuffix}`, false);
    } else if (syncRes.reason === 'not_logged_in') {
      showTimedFeedback(
        `${successMessage} (Tersimpan lokal; masuk akun Google agar tersinkron lintas perangkat).`,
        true,
        4500
      );
    } else {
      showTimedFeedback(
        `${successMessage} (Gagal kirim ke cloud: ${syncRes.error || 'periksa koneksi'}).`,
        true,
        4500
      );
    }
  };

  const handlePayloadInput = (text: string) => {
    setNewQrisPayload(text);
    setDecodeError(null);
    setNewQrisError(null);
    if (text.trim()) {
      const info = inspectMerchantQris(text.trim());
      setNewQrisInspection(info);
      if (!newQrisName.trim() && info.merchantName) {
        setNewQrisName(`QRIS ${info.merchantName}`);
      }
    } else {
      setNewQrisInspection(null);
    }
  };

  const handleImageSelected = async (file: File) => {
    try {
      setIsDecoding(true);
      setDecodeError(null);
      setNewQrisError(null);
      const decodedString = await decodeQrFromImage(file);

      if (!decodedString) {
        throw new Error('Tidak ada kode QR yang terdeteksi di gambar ini. Pastikan gambar QRIS jelas dan terang.');
      }

      handlePayloadInput(decodedString);
    } catch (err: any) {
      setDecodeError(err?.message || 'Gagal memindai gambar QRIS.');
    } finally {
      setIsDecoding(false);
    }
  };

  const handleEditPayloadInput = (text: string) => {
    setEditingPayload(text);
    setEditingError(null);
    if (text.trim()) {
      setEditingInspection(inspectMerchantQris(text.trim()));
    } else {
      setEditingInspection(null);
    }
  };

  const handleEditImageSelected = async (file: File) => {
    try {
      setIsDecodingEdit(true);
      setEditingError(null);
      const decodedString = await decodeQrFromImage(file);
      if (!decodedString) {
        throw new Error('Tidak ada kode QR terdeteksi di gambar baru.');
      }
      handleEditPayloadInput(decodedString);
    } catch (err: any) {
      setEditingError(err?.message || 'Gagal memindai gambar QRIS baru.');
    } finally {
      setIsDecodingEdit(false);
    }
  };

  // Add QRIS Account
  const handleSaveNewQris = async (andClose: boolean = false) => {
    const trimmedPayload = newQrisPayload.trim();
    const trimmedName = newQrisName.trim();

    if (!trimmedPayload) {
      setNewQrisError('Harap upload gambar QRIS atau masukkan teks payload QRIS.');
      return;
    }

    const info = inspectMerchantQris(trimmedPayload);
    const finalName = trimmedName || info.merchantName || `QRIS #${qrisAccounts.length + 1}`;

    const newAcc = StorageService.addQrisAccount({
      name: finalName,
      payload: trimmedPayload,
      merchantName: info.merchantName || 'Merchant',
      merchantCity: info.merchantCity,
      isDefault: newQrisIsDefault || qrisAccounts.filter((q) => q.isActive !== false).length === 0,
      isActive: true,
    });

    const updated = StorageService.getQrisCatalog();
    setQrisAccounts(updated);

    // Always update parent with the newly saved QRIS
    onSavePayload(newAcc.payload, info, newAcc);

    // Reset form
    setNewQrisPayload('');
    setNewQrisName('');
    setNewQrisInspection(null);
    setNewQrisIsDefault(false);
    setIsAddingQris(false);
    setNewQrisError(null);

    if (andClose) {
      void syncAfterMutation(`✓ QRIS "${finalName}" disimpan`);
      onClose();
      return;
    }

    await syncAfterMutation(`✓ QRIS "${finalName}" berhasil disimpan`);
  };

  // Set Default QRIS
  const handleSetDefault = async (id: string) => {
    StorageService.setDefaultQrisAccount(id);
    const updated = StorageService.getQrisCatalog();
    setQrisAccounts(updated);
    const def = updated.find((a) => a.id === id);
    if (def) {
      onSavePayload(def.payload, inspectMerchantQris(def.payload), def);
      await syncAfterMutation(`✓ "${def.name}" dijadikan QRIS Utama`);
    }
  };

  // Activate / Deactivate QRIS
  const handleToggleActive = async (account: SavedQrisAccount) => {
    const currentlyActive = account.isActive !== false;
    const nextActive = !currentlyActive;
    StorageService.toggleQrisAccountActive(account.id, nextActive);
    const updated = StorageService.getQrisCatalog();
    setQrisAccounts(updated);
    const def = StorageService.getDefaultQrisAccount();
    if (def) {
      onSavePayload(def.payload, inspectMerchantQris(def.payload), def);
    }
    await syncAfterMutation(
      nextActive ? `✓ QRIS "${account.name}" diaktifkan` : `QRIS "${account.name}" dinonaktifkan`
    );
  };

  // Delete QRIS (tombstoned so deletions propagate across devices)
  const handleDeleteQris = async (id: string) => {
    const target = qrisAccounts.find((a) => a.id === id);
    StorageService.deleteQrisAccount(id);
    const updated = StorageService.getQrisCatalog();
    setQrisAccounts(updated);
    if (updated.length === 0) {
      setIsAddingQris(true);
    }
    const def = StorageService.getDefaultQrisAccount();
    if (def) {
      onSavePayload(def.payload, inspectMerchantQris(def.payload), def);
    }
    if (target) {
      await syncAfterMutation(`QRIS "${target.name}" telah dihapus`);
    }
  };

  // Start editing QRIS (name + image/payload)
  const handleStartEditName = (account: SavedQrisAccount) => {
    setEditingQrisId(account.id);
    setEditingName(account.name);
    setEditingPayload(account.payload);
    setEditingInspection(inspectMerchantQris(account.payload));
    setEditingError(null);
  };

  // Save edited QRIS (name, image/payload, merchant details)
  const handleSaveEditName = async (id: string) => {
    const nextName = editingName.trim();
    const nextPayload = editingPayload.trim();
    if (!nextName) {
      setEditingError('Nama QRIS tidak boleh kosong.');
      return;
    }
    if (!nextPayload) {
      setEditingError('Payload QRIS tidak boleh kosong.');
      return;
    }
    const info = inspectMerchantQris(nextPayload);
    const updatedAcc = StorageService.updateQrisAccount(id, {
      name: nextName,
      payload: nextPayload,
      merchantName: info.merchantName || 'Merchant',
      merchantCity: info.merchantCity,
    });
    const updatedList = StorageService.getQrisCatalog();
    setQrisAccounts(updatedList);
    setEditingQrisId(null);
    setEditingError(null);
    if (updatedAcc && (updatedAcc.isDefault || updatedAcc.isActive !== false)) {
      const def = StorageService.getDefaultQrisAccount();
      if (def) {
        onSavePayload(def.payload, inspectMerchantQris(def.payload), def);
      }
    }
    await syncAfterMutation(`✓ Perubahan QRIS "${nextName}" disimpan`);
  };

  // Add Bank Account
  const handleAddBank = () => {
    const finalBankName = newBankName === 'Lainnya' ? customBankName.trim() : newBankName;
    if (!finalBankName || !newBankNumber.trim() || !newBankHolder.trim()) {
      setBankError('Lengkapi nama bank, nomor rekening, dan nama pemilik rekening.');
      return;
    }
    setBankError(null);

    const newAcc: BankAccount = {
      id: `bank_${Date.now()}`,
      bankName: finalBankName,
      accountNumber: newBankNumber.trim(),
      accountHolder: newBankHolder.trim(),
      isDefault: bankAccounts.length === 0,
    };

    const updated = [...bankAccounts, newAcc];
    setBankAccounts(updated);
    StorageService.saveBankAccounts(updated);
    void PaymentHubService.syncOwnerPaymentCatalogToActiveHubs().catch(() => {});
    setNewBankNumber('');
    setNewBankHolder('');
    setCustomBankName('');
  };

  const handleDeleteBank = (id: string) => {
    const updated = bankAccounts.filter((b) => b.id !== id);
    setBankAccounts(updated);
    StorageService.saveBankAccounts(updated);
    void PaymentHubService.syncOwnerPaymentCatalogToActiveHubs().catch(() => {});
  };

  // Add E-Wallet
  const handleAddEWallet = () => {
    const finalWalletName = newWalletType === 'Lainnya' ? customWalletType.trim() : newWalletType;
    if (!finalWalletName || !newWalletNumber.trim() || !newWalletHolder.trim()) {
      setWalletError('Lengkapi jenis e-wallet, nomor akun/HP, dan nama pemilik akun.');
      return;
    }
    setWalletError(null);

    const newWallet: EWalletAccount = {
      id: `wallet_${Date.now()}`,
      walletType: finalWalletName,
      accountNumber: newWalletNumber.trim(),
      accountHolder: newWalletHolder.trim(),
    };

    const updated = [...eWallets, newWallet];
    setEWallets(updated);
    StorageService.saveEWallets(updated);
    void PaymentHubService.syncOwnerPaymentCatalogToActiveHubs().catch(() => {});
    setNewWalletNumber('');
    setNewWalletHolder('');
    setCustomWalletType('');
  };

  const handleDeleteEWallet = (id: string) => {
    const updated = eWallets.filter((w) => w.id !== id);
    setEWallets(updated);
    StorageService.saveEWallets(updated);
    void PaymentHubService.syncOwnerPaymentCatalogToActiveHubs().catch(() => {});
  };

  // Save everything to local & Cloud
  const handleSaveToCloud = async () => {
    setIsSavingCloud(true);
    setSaveFeedback(null);
    try {
      // Auto-commit pending QRIS from form if user pasted or uploaded without clicking add first
      if (newQrisPayload.trim()) {
        const trimmedPayload = newQrisPayload.trim();
        const info = inspectMerchantQris(trimmedPayload);
        const finalName = newQrisName.trim() || info.merchantName || `QRIS #${qrisAccounts.length + 1}`;
        const newAcc = StorageService.addQrisAccount({
          name: finalName,
          payload: trimmedPayload,
          merchantName: info.merchantName || 'Merchant',
          merchantCity: info.merchantCity,
          isDefault: newQrisIsDefault || qrisAccounts.filter((q) => q.isActive !== false).length === 0,
          isActive: true,
        });
        setQrisAccounts(StorageService.getQrisCatalog());
        onSavePayload(newAcc.payload, info, newAcc);
        setNewQrisPayload('');
        setNewQrisName('');
        setNewQrisInspection(null);
        setIsAddingQris(false);
      }

      StorageService.saveBankAccounts(bankAccounts);
      StorageService.saveEWallets(eWallets);

      const syncRes = await StorageService.syncUserSettingsToCloud({ immediate: true });
      void PaymentHubService.syncOwnerPaymentCatalogToActiveHubs().catch(() => {});

      if (syncRes.synced) {
        const user = FirebaseService.getCurrentUser();
        const accountNote = user?.email ? ` (${user.email})` : '';
        showTimedFeedback(`✓ Tersimpan di Google Cloud${accountNote}!`, false);
      } else if (syncRes.reason === 'not_logged_in') {
        showTimedFeedback(
          'Tersimpan lokal di perangkat ini. Masuk akun Google agar sinkron ke perangkat lain.',
          true,
          4500
        );
      } else {
        showTimedFeedback(
          syncRes.error || 'Gagal menyimpan ke Google Cloud. Periksa koneksi internet.',
          true,
          4500
        );
      }
    } catch (e) {
      console.error('Save to cloud error:', e);
      showTimedFeedback('Gagal menyimpan ke cloud', true);
    } finally {
      setIsSavingCloud(false);
    }
  };

  const handleManualPullFromCloud = async () => {
    if (!StorageService.getActiveGoogleUid() || isRefreshingCloud) return;
    setIsRefreshingCloud(true);
    try {
      await StorageService.syncSettingsFromCloud();
      refreshLocalCatalogState();
      showTimedFeedback('✓ Katalog QRIS disinkronkan dari Google Cloud!', false);
    } catch {
      showTimedFeedback('Gagal mengambil pembaruan QRIS dari Google Cloud.', true);
    } finally {
      setIsRefreshingCloud(false);
    }
  };

  return (
    <div className="dialog-scrim fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div className="bg-surface rounded-3xl max-w-xl w-full p-5 sm:p-6 shadow-2xl space-y-5 my-auto">
        {/* Hidden inputs for QR scanning */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) handleImageSelected(f);
            e.target.value = '';
          }}
        />
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) handleImageSelected(f);
            e.target.value = '';
          }}
        />
        <input
          ref={editFileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) handleEditImageSelected(f);
            e.target.value = '';
          }}
        />
        <input
          ref={editCameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) handleEditImageSelected(f);
            e.target.value = '';
          }}
        />

        {/* Header */}
        <div className="flex items-start justify-between border-b border-line pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-2xl bg-brand-soft border border-brand-line text-brand-ink flex items-center justify-center shrink-0">
              <CreditCard className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-extrabold text-ink text-lg leading-tight">
                Pengaturan Pembayaran & QRIS
              </h2>
              <p className="text-xs text-muted">
                Kelola QRIS (bisa lebih dari satu & dinamai), Rekening Bank, dan E-Wallet
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-muted hover:text-ink-soft rounded-xl hover:bg-raised-2 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex rounded-xl bg-raised p-1 gap-1">
          <button
            type="button"
            onClick={() => setActiveTab('qris')}
            className={`flex-1 py-2 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-2 ${
              activeTab === 'qris'
                ? 'bg-surface text-brand-ink'
                : 'text-ink-soft hover:text-ink'
            }`}
          >
            <QrCode className="w-3.5 h-3.5" />
            <span>Kelola QRIS Host</span>
            <span className="text-xs px-1.5 py-0.2 rounded-full bg-brand-soft text-brand-ink font-extrabold">
              {qrisAccounts.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('bank_wallet')}
            className={`flex-1 py-2 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-2 ${
              activeTab === 'bank_wallet'
                ? 'bg-surface text-brand-ink'
                : 'text-ink-soft hover:text-ink'
            }`}
          >
            <Building className="w-3.5 h-3.5" />
            <span>Rekening Bank & E-Wallet</span>
            <span className="text-xs px-1.5 py-0.2 rounded-full bg-brand-soft text-brand-ink font-extrabold">
              {bankAccounts.length + eWallets.length}
            </span>
          </button>
        </div>

        {/* Feedback Alert */}
        {saveFeedback && (
          <div
            className={`p-3 rounded-2xl border text-xs font-semibold flex items-center gap-2 ${
              saveFeedbackIsWarning
                ? 'bg-warn-soft border-warn-line text-warn'
                : 'bg-success-soft border-success-line text-success'
            }`}
          >
            {saveFeedbackIsWarning ? (
              <AlertCircle className="w-4 h-4 text-warn shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-success shrink-0" />
            )}
            <span>{saveFeedback}</span>
          </div>
        )}

        {/* TAB 1: QRIS HOST (Multi-QRIS dengan Penamaan) */}
        {activeTab === 'qris' && (
          <div className="space-y-4 max-h-[480px] overflow-y-auto pr-1">
            {/* Header section with Refresh & Add Button */}
            <div className="flex items-center justify-between gap-2">
              <div>
                <span className="text-xs font-extrabold text-ink block">
                  Daftar QRIS Anda ({qrisAccounts.length})
                </span>
                <span className="text-xs text-muted">
                  Simpan beberapa QRIS (toko, pribadi, e-wallet), atur aktif/nonaktif, & sinkronkan antarperangkat.
                </span>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {StorageService.getActiveGoogleUid() && (
                  <button
                    type="button"
                    onClick={handleManualPullFromCloud}
                    disabled={isRefreshingCloud}
                    className="p-1.5 rounded-xl bg-surface hover:bg-raised text-ink-soft hover:text-brand-ink transition-colors"
                    title="Segarkan dari Google Cloud"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingCloud ? 'animate-spin text-brand-ink' : ''}`} />
                  </button>
                )}
                {!isAddingQris && (
                  <button
                    type="button"
                    onClick={() => {
                      setIsAddingQris(true);
                      setNewQrisName('');
                      setNewQrisPayload('');
                      setNewQrisInspection(null);
                      setNewQrisError(null);
                    }}
                    className="px-3 py-1.5 bg-brand hover:bg-card active:bg-card text-white font-bold text-xs rounded-full flex items-center gap-1.5 transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Tambah QRIS</span>
                  </button>
                )}
              </div>
            </div>

            {/* FORM: Tambah QRIS Baru */}
            {isAddingQris && (
              <div className="p-4 rounded-2xl bg-brand-soft border border-brand-line space-y-3.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-xs font-extrabold text-brand-ink">
                    <Plus className="w-4 h-4 text-brand-ink" />
                    <span>Tambah Akun QRIS Baru</span>
                  </div>
                  {qrisAccounts.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setIsAddingQris(false)}
                      className="text-xs font-semibold text-muted hover:text-ink"
                    >
                      Batal
                    </button>
                  )}
                </div>

                {/* Input 1: Nama QRIS (User-defined Name) */}
                <div className="space-y-1">
                  <label className="text-xs font-bold text-ink-soft block">
                    Nama / Label QRIS <span className="text-danger">*</span>
                  </label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-brand-ink">
                      <Tag className="w-3.5 h-3.5" />
                    </div>
                    <input
                      type="text"
                      value={newQrisName}
                      onChange={(e) => setNewQrisName(e.target.value)}
                      placeholder="e.g. QRIS BCA Toko, QRIS GoPay Warung, QRIS Pribadi"
                      className="w-full pl-9 pr-3 py-2 bg-surface rounded-xl border border-line text-xs font-semibold text-ink placeholder:text-muted focus:outline-hidden focus:ring-2 focus:ring-brand focus:border-brand"
                    />
                  </div>
                  <p className="text-xs text-muted">
                    Beri nama pengenal agar mudah dipilih saat membuat sesi split bill.
                  </p>
                </div>

                {/* Input 2: Action Bar Upload / Scan */}
                <div className="space-y-1">
                  <label className="text-xs font-bold text-ink-soft block">
                    Pindai atau Unggah Gambar QRIS
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={isDecoding}
                      className="py-2 px-3 rounded-xl bg-surface hover:bg-raised active:bg-raised-2 text-brand-ink text-xs font-bold flex items-center justify-center gap-2 transition-colors"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>{isDecoding ? 'Membaca...' : 'Upload Foto QRIS'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => cameraInputRef.current?.click()}
                      disabled={isDecoding}
                      className="py-2 px-3 rounded-xl bg-surface hover:bg-raised active:bg-raised-2 text-ink-soft text-xs font-bold flex items-center justify-center gap-2 transition-colors"
                    >
                      <Camera className="w-3.5 h-3.5" />
                      <span>Pindai Kamera</span>
                    </button>
                  </div>
                </div>

                {decodeError && (
                  <div className="p-2.5 rounded-xl bg-danger-soft border border-danger-line text-danger text-xs font-medium flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 text-danger shrink-0" />
                    <span>{decodeError}</span>
                  </div>
                )}

                {/* Live Inspection Result */}
                {newQrisInspection && (
                  <div
                    className={`rounded-xl p-3 border text-xs space-y-1.5 ${
                      newQrisInspection.isValid
                        ? 'bg-success-soft border-success-line text-success'
                        : 'bg-danger-soft border-danger-line text-danger'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-xs text-muted">
                        Hasil Pemindaian QRIS
                      </span>
                      {newQrisInspection.isValid ? (
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-success bg-success-soft px-2 py-0.5 rounded-md">
                          <CheckCircle2 className="w-3 h-3 text-success" />
                          EMVCo Valid
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-danger bg-danger-soft px-2 py-0.5 rounded-md">
                          <AlertCircle className="w-3 h-3 text-danger" />
                          Tidak Valid
                        </span>
                      )}
                    </div>
                    {newQrisInspection.isValid ? (
                      <div className="grid grid-cols-2 gap-2 pt-0.5">
                        <div>
                          <span className="text-xs text-muted block">Merchant:</span>
                          <span className="font-bold text-ink">{newQrisInspection.merchantName}</span>
                        </div>
                        <div>
                          <span className="text-xs text-muted block">Kota:</span>
                          <span className="font-semibold text-ink-soft">{newQrisInspection.merchantCity || 'INDONESIA'}</span>
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs text-danger">{newQrisInspection.errorMessage}</p>
                    )}
                  </div>
                )}

                {/* Input 3: Teks Payload */}
                <div className="space-y-1">
                  <label className="text-xs font-bold text-muted block">
                    Atau Tempel Teks Payload EMVCo:
                  </label>
                  <textarea
                    rows={2}
                    value={newQrisPayload}
                    onChange={(e) => handlePayloadInput(e.target.value)}
                    placeholder="00020101021126590014ID.LINKAJA.WWW0118936009110021601614..."
                    className="w-full p-2 rounded-xl bg-surface border border-line text-xs text-ink focus:outline-hidden focus:ring-2 focus:ring-brand focus:border-brand"
                  />
                </div>

                {/* Checkbox: Jadikan Utama */}
                <label className="flex items-center gap-2 cursor-pointer pt-0.5 select-none">
                  <input
                    type="checkbox"
                    checked={newQrisIsDefault || qrisAccounts.length === 0}
                    onChange={(e) => setNewQrisIsDefault(e.target.checked)}
                    className="w-4 h-4 text-brand-ink rounded-md border-line focus:ring-brand"
                  />
                  <span className="text-xs font-semibold text-ink-soft">
                    Jadikan QRIS Utama (Default untuk sesi baru)
                  </span>
                </label>

                {newQrisError && (
                  <div className="p-2.5 rounded-xl bg-danger-soft border border-danger-line text-danger text-xs font-semibold flex items-center gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 text-danger shrink-0" />
                    <span>{newQrisError}</span>
                  </div>
                )}

                {/* Save New QRIS Action Buttons */}
                <div className="flex items-center justify-end gap-2 pt-1">
                  {qrisAccounts.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setIsAddingQris(false)}
                      className="px-3 py-2 text-xs font-semibold text-ink-soft hover:text-ink rounded-xl"
                    >
                      Batal
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleSaveNewQris(false)}
                    className="px-3.5 py-2 bg-raised hover:bg-raised-2 active:bg-raised-2 text-ink-soft text-xs font-bold rounded-xl transition-colors flex items-center gap-1.5"
                  >
                    <span>Simpan Saja</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSaveNewQris(true)}
                    className="px-4 py-2 bg-brand hover:bg-card active:bg-card text-white text-xs font-bold rounded-full transition-colors flex items-center gap-1.5"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Simpan & Terapkan</span>
                  </button>
                </div>
              </div>
            )}

            {/* LIST OF SAVED QRIS ACCOUNTS */}
            {qrisAccounts.length > 0 ? (
              <div className="space-y-2.5">
                {qrisAccounts.map((account) => {
                  const isEditing = editingQrisId === account.id;
                  const isActive = account.isActive !== false;

                  return (
                    <div
                      key={account.id}
                      className={`p-3.5 rounded-2xl border transition-all ${
                        !isActive
                          ? 'bg-raised opacity-80'
                          : account.isDefault
                            ? 'bg-brand-soft border-brand-line'
                            : 'bg-surface'
                      } space-y-2`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2.5 min-w-0 flex-1">
                          <div
                            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                              !isActive
                                ? 'bg-raised-2 text-muted'
                                : account.isDefault
                                  ? 'bg-brand text-white'
                                  : 'bg-raised text-ink-soft'
                            }`}
                          >
                            <QrCode className="w-5 h-5" />
                          </div>

                          <div className="min-w-0 flex-1">
                            {/* QRIS Edit Form (Name + Image/Payload + Details) */}
                            {isEditing ? (
                              <div className="space-y-2 pb-1">
                                <input
                                  type="text"
                                  value={editingName}
                                  onChange={(e) => setEditingName(e.target.value)}
                                  placeholder="Nama / Label QRIS"
                                  className="w-full text-xs font-bold px-2.5 py-1.5 rounded-lg border border-brand-line focus:outline-hidden focus:ring-1 focus:ring-brand bg-surface"
                                />
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <button
                                    type="button"
                                    disabled={isDecodingEdit}
                                    onClick={() => editFileInputRef.current?.click()}
                                    className="px-2.5 py-1 rounded-lg bg-surface hover:bg-raised text-xs font-bold text-brand-ink inline-flex items-center gap-1"
                                  >
                                    <Upload className="w-3 h-3" />
                                    <span>{isDecodingEdit ? 'Membaca...' : 'Ganti Foto QRIS'}</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isDecodingEdit}
                                    onClick={() => editCameraInputRef.current?.click()}
                                    className="px-2.5 py-1 rounded-lg bg-surface hover:bg-raised text-xs font-bold text-ink-soft inline-flex items-center gap-1"
                                  >
                                    <Camera className="w-3 h-3" />
                                    <span>Pindai Ulang</span>
                                  </button>
                                </div>
                                <textarea
                                  rows={2}
                                  value={editingPayload}
                                  onChange={(e) => handleEditPayloadInput(e.target.value)}
                                  placeholder="Payload EMVCo QRIS"
                                  className="w-full p-2 rounded-lg border border-line text-xs text-ink-soft bg-surface focus:outline-hidden focus:ring-1 focus:ring-brand"
                                />
                                {editingInspection && (
                                  <div className="text-xs text-ink-soft">
                                    Merchant terdeteksi:{' '}
                                    <strong className={editingInspection.isValid ? 'text-success' : 'text-danger'}>
                                      {editingInspection.merchantName || 'Tidak terbaca'}
                                    </strong>
                                    {editingInspection.merchantCity ? ` • ${editingInspection.merchantCity}` : ''}
                                  </div>
                                )}
                                {editingError && (
                                  <div className="text-xs font-semibold text-danger">{editingError}</div>
                                )}
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => handleSaveEditName(account.id)}
                                    className="px-2.5 py-1 text-xs font-bold bg-success-strong hover:bg-success-strong text-white rounded-lg inline-flex items-center gap-1"
                                  >
                                    <Check className="w-3 h-3" />
                                    <span>Simpan Perubahan</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingQrisId(null);
                                      setEditingError(null);
                                    }}
                                    className="px-2.5 py-1 text-xs font-semibold text-muted hover:bg-raised-2 rounded-lg"
                                  >
                                    Batal
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <>
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-extrabold text-ink text-sm">
                                    {account.name}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => handleStartEditName(account)}
                                    className="text-muted hover:text-brand-ink p-0.5 rounded transition-colors"
                                    title="Edit Nama, Gambar, & Detail QRIS"
                                  >
                                    <Pencil className="w-3 h-3" />
                                  </button>
                                  {account.isDefault && isActive && (
                                    <span className="inline-flex items-center gap-1 text-xs font-extrabold text-brand-ink bg-brand-soft px-2 py-0.5 rounded-md border border-brand-line">
                                      <Star className="w-3 h-3 fill-brand-ink text-brand-ink" />
                                      Utama
                                    </span>
                                  )}
                                  {!isActive && (
                                    <span className="inline-flex items-center text-xs font-bold text-ink-soft bg-raised-2 px-2 py-0.5 rounded-md">
                                      Nonaktif
                                    </span>
                                  )}
                                </div>

                                {/* Merchant Metadata */}
                                <div className="text-xs text-ink-soft pt-0.5 flex items-center gap-2 flex-wrap">
                                  <span>
                                    Merchant: <strong className="text-ink">{account.merchantName}</strong>
                                  </span>
                                  {account.merchantCity && (
                                    <span className="text-muted">• {account.merchantCity}</span>
                                  )}
                                </div>
                              </>
                            )}
                          </div>
                        </div>

                        {/* Actions: Aktif/Nonaktif, Jadikan Utama & Hapus */}
                        {!isEditing && (
                          <div className="flex items-center gap-1 shrink-0 flex-wrap justify-end">
                            <button
                              type="button"
                              onClick={() => handleToggleActive(account)}
                              className={`px-2 py-1 text-xs font-bold rounded-lg transition-colors border inline-flex items-center gap-1 ${
                                isActive
                                  ? 'text-success bg-success-soft border-success-line hover:bg-success-soft'
                                  : 'text-ink-soft bg-surface hover:bg-raised-2'
                              }`}
                              title={isActive ? 'Nonaktifkan QRIS ini' : 'Aktifkan QRIS ini'}
                            >
                              <Power className="w-3 h-3" />
                              <span>{isActive ? 'Aktif' : 'Nonaktif'}</span>
                            </button>
                            {isActive && !account.isDefault && (
                              <button
                                type="button"
                                onClick={() => handleSetDefault(account.id)}
                                className="px-2 py-1 text-xs font-bold text-brand-ink hover:text-brand-ink hover:bg-brand-soft rounded-lg transition-colors border border-brand-line"
                              >
                                Jadikan Utama
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleDeleteQris(account.id)}
                              className="p-1.5 text-muted hover:text-danger hover:bg-danger-soft rounded-lg transition-colors"
                              title="Hapus QRIS"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : !isAddingQris ? (
              <div className="p-6 rounded-2xl bg-raised border border-dashed border-line text-center space-y-2">
                <QrCode className="w-8 h-8 text-muted mx-auto" />
                <p className="text-xs text-muted">Belum ada QRIS yang ditambahkan.</p>
                <button
                  type="button"
                  onClick={() => setIsAddingQris(true)}
                  className="px-3.5 py-1.5 bg-brand hover:bg-card text-white font-bold text-xs rounded-full"
                >
                  + Tambah QRIS Sekarang
                </button>
              </div>
            ) : null}
          </div>
        )}

        {/* TAB 2: BANK & E-WALLET */}
        {activeTab === 'bank_wallet' && (
          <div className="space-y-5 max-h-[480px] overflow-y-auto pr-1">
            {/* Section: Rekening Bank */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-extrabold text-ink flex items-center gap-1.5">
                  <Building className="w-4 h-4 text-brand-ink" />
                  <span>Rekening Bank Host</span>
                </span>
                <span className="text-xs text-muted font-medium">
                  {bankAccounts.length} Rekening
                </span>
              </div>

              {/* Bank Accounts List */}
              {bankAccounts.length > 0 ? (
                <div className="space-y-2">
                  {bankAccounts.map((b) => (
                    <div
                      key={b.id}
                      className="p-3 rounded-2xl bg-raised flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-xl bg-brand-soft text-brand-ink flex items-center justify-center shrink-0 font-black text-xs">
                          {b.bankName.slice(0, 3).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <div className="font-extrabold text-ink text-sm">
                            {b.bankName} • <span className="">{b.accountNumber}</span>
                          </div>
                          <div className="text-xs text-muted">
                            a.n. <span className="font-semibold text-ink-soft">{b.accountHolder}</span>
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleDeleteBank(b.id)}
                        className="p-1.5 text-muted hover:text-danger rounded-lg hover:bg-danger-soft transition-colors"
                        title="Hapus Rekening"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="p-3 rounded-2xl bg-raised border border-dashed border-line text-center text-xs text-muted">
                  Belum ada rekening bank yang ditambahkan.
                </div>
              )}

              {/* Add Bank Form */}
              <div className="p-3.5 rounded-2xl bg-brand-soft border border-brand-line space-y-2.5">
                <span className="text-xs font-bold text-brand-ink block">
                  + Tambah Rekening Bank Baru
                </span>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <select
                    value={newBankName}
                    onChange={(e) => setNewBankName(e.target.value)}
                    className="p-2 rounded-xl bg-surface border border-line text-xs font-semibold text-ink focus:ring-2 focus:ring-brand"
                  >
                    {COMMON_BANKS.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>

                  {newBankName === 'Lainnya' ? (
                    <input
                      type="text"
                      placeholder="Nama Bank (misal: Bank DKI)"
                      value={customBankName}
                      onChange={(e) => setCustomBankName(e.target.value)}
                      className="p-2 rounded-xl bg-surface text-xs text-ink"
                    />
                  ) : null}

                  <input
                    type="text"
                    placeholder="Nomor Rekening"
                    value={newBankNumber}
                    onChange={(e) => setNewBankNumber(e.target.value)}
                    className="p-2 rounded-xl bg-surface border border-line text-xs text-ink focus:ring-2 focus:ring-brand"
                  />

                  <input
                    type="text"
                    placeholder="Atas Nama (a.n.)"
                    value={newBankHolder}
                    onChange={(e) => setNewBankHolder(e.target.value)}
                    className="p-2 rounded-xl bg-surface border border-line text-xs text-ink focus:ring-2 focus:ring-brand"
                  />
                </div>

                {bankError && (
                  <p className="text-xs text-danger font-medium">{bankError}</p>
                )}

                <button
                  type="button"
                  onClick={handleAddBank}
                  className="w-full py-2 rounded-xl bg-brand hover:bg-card active:bg-card text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Simpan Rekening Bank</span>
                </button>
              </div>
            </div>

            {/* Section: E-Wallet */}
            <div className="space-y-3 pt-2 border-t border-line">
              <div className="flex items-center justify-between">
                <span className="text-xs font-extrabold text-ink flex items-center gap-1.5">
                  <Wallet className="w-4 h-4 text-success" />
                  <span>E-Wallet Host</span>
                </span>
                <span className="text-xs text-muted font-medium">
                  {eWallets.length} E-Wallet
                </span>
              </div>

              {/* E-Wallets List */}
              {eWallets.length > 0 ? (
                <div className="space-y-2">
                  {eWallets.map((w) => (
                    <div
                      key={w.id}
                      className="p-3 rounded-2xl bg-raised flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-xl bg-success-soft text-success flex items-center justify-center shrink-0 font-black text-xs">
                          {w.walletType.slice(0, 3).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <div className="font-extrabold text-ink text-sm">
                            {w.walletType} • <span className="">{w.accountNumber}</span>
                          </div>
                          <div className="text-xs text-muted">
                            a.n. <span className="font-semibold text-ink-soft">{w.accountHolder}</span>
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleDeleteEWallet(w.id)}
                        className="p-1.5 text-muted hover:text-danger rounded-lg hover:bg-danger-soft transition-colors"
                        title="Hapus E-Wallet"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="p-3 rounded-2xl bg-raised border border-dashed border-line text-center text-xs text-muted">
                  Belum ada e-wallet yang ditambahkan.
                </div>
              )}

              {/* Add E-Wallet Form */}
              <div className="p-3.5 rounded-2xl bg-success-soft border border-success-line space-y-2.5">
                <span className="text-xs font-bold text-success block">
                  + Tambah E-Wallet Baru
                </span>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <select
                    value={newWalletType}
                    onChange={(e) => setNewWalletType(e.target.value)}
                    className="p-2 rounded-xl bg-surface border border-line text-xs font-semibold text-ink focus:ring-2 focus:ring-success-line"
                  >
                    {COMMON_EWALLETS.map((w) => (
                      <option key={w} value={w}>
                        {w}
                      </option>
                    ))}
                  </select>

                  {newWalletType === 'Lainnya' ? (
                    <input
                      type="text"
                      placeholder="Nama E-Wallet (misal: i.saku)"
                      value={customWalletType}
                      onChange={(e) => setCustomWalletType(e.target.value)}
                      className="p-2 rounded-xl bg-surface text-xs text-ink"
                    />
                  ) : null}

                  <input
                    type="text"
                    placeholder="Nomor Akun / HP (08...)"
                    value={newWalletNumber}
                    onChange={(e) => setNewWalletNumber(e.target.value)}
                    className="p-2 rounded-xl bg-surface border border-line text-xs text-ink focus:ring-2 focus:ring-success-line"
                  />

                  <input
                    type="text"
                    placeholder="Atas Nama (a.n.)"
                    value={newWalletHolder}
                    onChange={(e) => setNewWalletHolder(e.target.value)}
                    className="p-2 rounded-xl bg-surface border border-line text-xs text-ink focus:ring-2 focus:ring-success-line"
                  />
                </div>

                {walletError && (
                  <p className="text-xs text-danger font-medium">{walletError}</p>
                )}

                <button
                  type="button"
                  onClick={handleAddEWallet}
                  className="w-full py-2 rounded-xl bg-success-strong hover:bg-success-strong active:bg-success-strong text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Simpan E-Wallet</span>
                </button>
              </div>
            </div>

            {/* Preview Box */}
            <div className="p-3.5 rounded-2xl bg-raised-2 text-white space-y-1.5">
              <span className="text-xs font-bold text-on-card block">
                Pratinjau Teks Transfer di Ringkasan & WhatsApp:
              </span>
              <p className="text-xs text-ink leading-relaxed">
                {StorageService.formatPaymentSummary(bankAccounts, eWallets) ||
                  '(Belum ada rekening atau e-wallet yang dimasukkan)'}
              </p>
            </div>
          </div>
        )}

        {/* Global Footer: Cloud Save Button */}
        <div className="pt-2 border-t border-line flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onClose}
            className="py-2.5 px-4 rounded-xl text-ink-soft hover:text-ink hover:bg-raised-2 font-bold text-xs transition-colors"
          >
            Tutup
          </button>

          <button
            type="button"
            onClick={handleSaveToCloud}
            disabled={isSavingCloud}
            className="py-2.5 px-5 rounded-full bg-brand hover:bg-card active:bg-card text-white font-bold text-xs flex items-center gap-2 hover:shadow-lg transition-all"
          >
            {isSavingCloud ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Cloud className="w-4 h-4 text-on-card" />
            )}
            <span>Simpan ke Google Cloud</span>
          </button>
        </div>
      </div>
    </div>
  );
};
