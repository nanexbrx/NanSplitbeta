import React, { useState, useRef, useEffect } from 'react';
import {
  X,
  CreditCard,
  Smartphone,
  QrCode,
  Cloud,
  CheckCircle2,
  AlertCircle,
  Plus,
  Trash2,
  Copy,
  Check,
  Upload,
  Camera,
  Landmark,
  Wallet,
  Sparkles,
  ShieldCheck,
  Building,
} from 'lucide-react';
import QRCode from 'qrcode';
import { BankAccount, EWalletAccount, MerchantQrisInfo } from '../types';
import { StorageService } from '../services/storage';
import { FirebaseService } from '../services/firebase';
import { PaymentHubService } from '../services/paymentHubService';
import { inspectMerchantQris } from '../services/qrisEngine';
import { decodeQrFromImage } from '../utils/qrDecoder';

const POPULAR_BANKS = [
  'BCA',
  'Mandiri',
  'BRI',
  'BNI',
  'BSI',
  'CIMB Niaga',
  'Permata',
  'Bank Jago',
  'SeaBank',
  'Jenius (BTPN)',
];

const POPULAR_EWALLETS = [
  'GoPay',
  'OVO',
  'DANA',
  'ShopeePay',
  'LinkAja',
  'AstraPay',
];

interface PaymentSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaved?: (info: {
    bankAccounts: BankAccount[];
    eWallets: EWalletAccount[];
    qrisPayload: string;
    bankPaymentInfo: string;
  }) => void;
}

export const PaymentSettingsModal: React.FC<PaymentSettingsModalProps> = ({
  isOpen,
  onClose,
  onSaved,
}) => {
  const [activeTab, setActiveTab] = useState<'banks' | 'ewallets' | 'qris'>('banks');

  // Existing data loaded from Storage
  const [bankAccounts, setBankAccounts] = useState<BankAccount[]>([]);
  const [eWallets, setEWallets] = useState<EWalletAccount[]>([]);
  const [qrisPayload, setQrisPayload] = useState<string>('');
  const [merchantInfo, setMerchantInfo] = useState<MerchantQrisInfo | null>(null);

  // Form states for adding Bank
  const [bankName, setBankName] = useState<string>('BCA');
  const [bankAccountNumber, setBankAccountNumber] = useState<string>('');
  const [bankAccountHolder, setBankAccountHolder] = useState<string>('');
  const [bankError, setBankError] = useState<string | null>(null);

  // Form states for adding E-Wallet
  const [walletType, setWalletType] = useState<string>('GoPay');
  const [walletNumber, setWalletNumber] = useState<string>('');
  const [walletHolder, setWalletHolder] = useState<string>('');
  const [walletError, setWalletError] = useState<string | null>(null);

  // QRIS states
  const [isDecodingQr, setIsDecodingQr] = useState<boolean>(false);
  const [qrisError, setQrisError] = useState<string | null>(null);
  const qrisCanvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  // Cloud feedback states
  const [isSavingCloud, setIsSavingCloud] = useState<boolean>(false);
  const [cloudFeedback, setCloudFeedback] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Load initial settings and keep synced with live cloud updates while open
  useEffect(() => {
    if (!isOpen) return;

    const loadSettings = () => {
      const banks = StorageService.getBankAccounts();
      const wallets = StorageService.getEWallets();
      const qris = StorageService.getDefaultQris();

      setBankAccounts(banks);
      setEWallets(wallets);
      setQrisPayload(qris);

      if (qris) {
        const inspected = inspectMerchantQris(qris);
        setMerchantInfo(inspected);
      } else {
        setMerchantInfo(null);
      }
    };

    loadSettings();
    setCloudFeedback(null);

    window.addEventListener('nansplit:settings-updated', loadSettings);
    return () => {
      window.removeEventListener('nansplit:settings-updated', loadSettings);
    };
  }, [isOpen]);

  // Render QR Canvas preview when qrisPayload changes
  useEffect(() => {
    if (qrisPayload && qrisCanvasRef.current) {
      try {
        QRCode.toCanvas(qrisCanvasRef.current, qrisPayload, {
          width: 130,
          margin: 1,
          color: {
            dark: '#0f172a',
            light: '#ffffff',
          },
        });
      } catch (err) {
        console.error('Failed to render static QRIS canvas:', err);
      }
    }
  }, [qrisPayload, activeTab]);

  if (!isOpen) return null;

  // Add Bank Account
  const handleAddBank = () => {
    setBankError(null);
    const trimmedNum = bankAccountNumber.trim().replace(/[^0-9]/g, '');
    const trimmedHolder = bankAccountHolder.trim();

    if (!bankName) {
      setBankError('Pilih atau masukkan nama bank.');
      return;
    }
    if (!trimmedNum || trimmedNum.length < 5) {
      setBankError('Nomor rekening minimal 5 digit angka.');
      return;
    }
    if (!trimmedHolder) {
      setBankError('Masukkan nama pemilik rekening (a.n.).');
      return;
    }

    const newAccount: BankAccount = {
      id: `bank_${Date.now()}`,
      bankName: bankName.trim(),
      accountNumber: trimmedNum,
      accountHolder: trimmedHolder,
    };

    const updated = [...bankAccounts, newAccount];
    setBankAccounts(updated);
    setBankAccountNumber('');
    setBankAccountHolder('');
    setCloudFeedback(null);
  };

  const handleDeleteBank = (id: string) => {
    setBankAccounts(bankAccounts.filter((b) => b.id !== id));
    setCloudFeedback(null);
  };

  // Add E-Wallet
  const handleAddWallet = () => {
    setWalletError(null);
    const trimmedNum = walletNumber.trim();
    const trimmedHolder = walletHolder.trim();

    if (!walletType) {
      setWalletError('Pilih jenis e-wallet.');
      return;
    }
    if (!trimmedNum || trimmedNum.length < 8) {
      setWalletError('Nomor HP / Akun e-wallet minimal 8 digit.');
      return;
    }
    if (!trimmedHolder) {
      setWalletError('Masukkan nama pemilik akun (a.n.).');
      return;
    }

    const newWallet: EWalletAccount = {
      id: `ewallet_${Date.now()}`,
      walletType: walletType.trim(),
      accountNumber: trimmedNum,
      accountHolder: trimmedHolder,
    };

    const updated = [...eWallets, newWallet];
    setEWallets(updated);
    setWalletNumber('');
    setWalletHolder('');
    setCloudFeedback(null);
  };

  const handleDeleteWallet = (id: string) => {
    setEWallets(eWallets.filter((w) => w.id !== id));
    setCloudFeedback(null);
  };

  // QRIS Handling
  const handleQrisTextChange = (text: string) => {
    const trimmed = text.trim();
    setQrisPayload(trimmed);
    setQrisError(null);
    setCloudFeedback(null);
    if (trimmed) {
      const inspected = inspectMerchantQris(trimmed);
      setMerchantInfo(inspected);
      if (!inspected.isValid) {
        setQrisError(inspected.validationError || 'Format QRIS tidak valid.');
      }
    } else {
      setMerchantInfo(null);
    }
  };

  const handleImageSelected = async (file: File) => {
    try {
      setIsDecodingQr(true);
      setQrisError(null);
      const decoded = await decodeQrFromImage(file);
      if (!decoded) {
        throw new Error('Tidak dapat menemukan QR Code pada gambar. Pastikan gambar jelas dan terang.');
      }
      handleQrisTextChange(decoded);
    } catch (err: any) {
      setQrisError(err?.message || 'Gagal membaca gambar QR.');
    } finally {
      setIsDecodingQr(false);
    }
  };

  // Copy helper
  const handleCopy = (id: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  // Save everything to Local Storage & Google Cloud Firestore
  const handleSaveToCloud = async () => {
    try {
      setIsSavingCloud(true);
      setCloudFeedback(null);

      // Save locally & queue unified catalog/settings snapshot
      StorageService.saveBankAccounts(bankAccounts);
      StorageService.saveEWallets(eWallets);
      StorageService.saveDefaultQris(
        qrisPayload,
        merchantInfo?.merchantName || undefined
      );

      const formattedInfo = StorageService.updateFormattedPaymentInfo();

      // Explicit immediate Cloud Firestore Sync with complete QRIS catalog + settings
      const syncResult = await StorageService.syncUserSettingsToCloud({ immediate: true });
      if (syncResult.synced) {
        void PaymentHubService.syncOwnerPaymentCatalogToActiveHubs().catch(() => {});
        setCloudFeedback('Data Rekening, E-Wallet & QRIS Statis Berhasil Disimpan ke Google Cloud!');
      } else if (syncResult.reason === 'not_logged_in') {
        setCloudFeedback('Tersimpan di perangkat lokal. Login akun Google untuk sinkronisasi antarperangkat.');
      } else {
        setCloudFeedback('Tersimpan di perangkat lokal. Gagal sinkron ke Cloud, periksa koneksi.');
      }

      if (onSaved) {
        onSaved({
          bankAccounts,
          eWallets,
          qrisPayload,
          bankPaymentInfo: formattedInfo,
        });
      }

      setTimeout(() => {
        setCloudFeedback(null);
      }, 3500);
    } catch (err) {
      console.error('Error saving payment settings to cloud:', err);
      setCloudFeedback('Tersimpan di perangkat lokal. Gagal sinkron ke Cloud, periksa koneksi.');
    } finally {
      setIsSavingCloud(false);
    }
  };

  return (
    <div className="dialog-scrim fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div className="bg-surface rounded-3xl max-w-xl w-full p-5 sm:p-6 shadow-2xl space-y-5 my-8">
        {/* Hidden inputs for QR upload */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) handleImageSelected(f);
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
          }}
        />

        {/* Header */}
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-brand-soft text-brand-ink flex items-center justify-center border border-brand-line">
              <CreditCard className="w-5 h-5 text-brand-ink" />
            </div>
            <div>
              <h2 className="font-extrabold text-ink text-lg sm:text-xl tracking-tight">
                Rekening, E-Wallet & QRIS
              </h2>
              <p className="text-xs text-muted font-medium">
                Tujuan pembayaran host yang tersimpan di Google Cloud
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-muted hover:text-ink-soft hover:bg-raised-2 rounded-xl transition-colors"
            title="Tutup"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="flex p-1 bg-raised rounded-2xl gap-1 text-xs font-bold">
          <button
            type="button"
            onClick={() => setActiveTab('banks')}
            className={`flex-1 py-2 px-3 rounded-xl transition-all flex items-center justify-center gap-1.5 ${
              activeTab === 'banks'
                ? 'bg-surface text-brand-ink'
                : 'text-ink-soft hover:text-ink'
            }`}
          >
            <Landmark className="w-3.5 h-3.5" />
            <span>Rekening Bank</span>
            {bankAccounts.length > 0 && (
              <span className="ml-1 text-xs bg-brand-soft text-brand-ink px-1.5 py-0.2 rounded-full font-extrabold">
                {bankAccounts.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('ewallets')}
            className={`flex-1 py-2 px-3 rounded-xl transition-all flex items-center justify-center gap-1.5 ${
              activeTab === 'ewallets'
                ? 'bg-surface text-brand-ink'
                : 'text-ink-soft hover:text-ink'
            }`}
          >
            <Smartphone className="w-3.5 h-3.5" />
            <span>E-Wallet</span>
            {eWallets.length > 0 && (
              <span className="ml-1 text-xs bg-brand-soft text-brand-ink px-1.5 py-0.2 rounded-full font-extrabold">
                {eWallets.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('qris')}
            className={`flex-1 py-2 px-3 rounded-xl transition-all flex items-center justify-center gap-1.5 ${
              activeTab === 'qris'
                ? 'bg-surface text-brand-ink'
                : 'text-ink-soft hover:text-ink'
            }`}
          >
            <QrCode className="w-3.5 h-3.5" />
            <span>QRIS Statis</span>
            {qrisPayload && (
              <span className="w-2 h-2 rounded-full bg-success-strong" />
            )}
          </button>
        </div>

        {/* Tab 1: Rekening Bank */}
        {activeTab === 'banks' && (
          <div className="space-y-4">
            {/* Input Form Card */}
            <div className="p-4 rounded-2xl bg-raised space-y-3">
              <div className="text-xs font-bold text-ink flex items-center gap-1.5">
                <Plus className="w-4 h-4 text-brand-ink" />
                <span>Tambah Nomor Rekening Bank</span>
              </div>

              {/* Quick Select Buttons */}
              <div className="flex flex-wrap gap-1.5">
                {POPULAR_BANKS.map((b) => (
                  <button
                    key={b}
                    type="button"
                    onClick={() => setBankName(b)}
                    className={`text-xs font-bold py-1 px-2.5 rounded-lg border transition-all ${
                      bankName === b
                        ? 'bg-brand text-white border-brand'
                        : 'bg-surface text-ink-soft'
                    }`}
                  >
                    {b}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                <div>
                  <label className="text-xs font-bold text-muted block mb-1">
                    Nama Bank
                  </label>
                  <input
                    type="text"
                    value={bankName}
                    onChange={(e) => setBankName(e.target.value)}
                    placeholder="Contoh: BCA / Mandiri"
                    className="w-full text-xs font-semibold px-3 py-2 bg-surface rounded-xl border border-line focus:outline-hidden focus:ring-2 focus:ring-brand focus:border-brand"
                  />
                </div>

                <div>
                  <label className="text-xs font-bold text-muted block mb-1">
                    Nomor Rekening
                  </label>
                  <input
                    type="text"
                    value={bankAccountNumber}
                    onChange={(e) => setBankAccountNumber(e.target.value)}
                    placeholder="1234567890"
                    className="w-full text-xs font-semibold px-3 py-2 bg-surface rounded-xl border border-line focus:outline-hidden focus:ring-2 focus:ring-brand focus:border-brand"
                  />
                </div>

                <div>
                  <label className="text-xs font-bold text-muted block mb-1">
                    Atas Nama (a.n.)
                  </label>
                  <input
                    type="text"
                    value={bankAccountHolder}
                    onChange={(e) => setBankAccountHolder(e.target.value)}
                    placeholder="Nama Pemilik"
                    className="w-full text-xs font-semibold px-3 py-2 bg-surface rounded-xl border border-line focus:outline-hidden focus:ring-2 focus:ring-brand focus:border-brand"
                  />
                </div>
              </div>

              {bankError && (
                <div className="text-xs font-semibold text-danger flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{bankError}</span>
                </div>
              )}

              <div className="pt-1 flex justify-end">
                <button
                  type="button"
                  onClick={handleAddBank}
                  className="py-2 px-4 bg-brand hover:bg-card text-white text-xs font-bold rounded-full transition-colors flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Simpan ke Daftar Rekening</span>
                </button>
              </div>
            </div>

            {/* List of Saved Bank Accounts */}
            <div className="space-y-2">
              <div className="text-xs font-bold text-muted">
                Daftar Rekening Bank Tersimpan ({bankAccounts.length})
              </div>

              {bankAccounts.length === 0 ? (
                <div className="p-4 rounded-2xl border border-dashed border-line text-center text-xs text-muted">
                  Belum ada rekening bank. Tambahkan di atas agar teman dapat mentransfer via bank.
                </div>
              ) : (
                bankAccounts.map((account) => (
                  <div
                    key={account.id}
                    className="p-3 rounded-2xl bg-surface flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-2.5">
                      <div className="w-8 h-8 rounded-xl bg-brand-soft text-brand-ink font-extrabold text-xs flex items-center justify-center border border-brand-line shrink-0">
                        {account.bankName.slice(0, 3).toUpperCase()}
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-extrabold text-ink text-xs">{account.bankName}</span>
                          <span className=" text-xs font-bold text-ink-soft bg-raised px-2 py-0.5 rounded-md">
                            {account.accountNumber}
                          </span>
                        </div>
                        <div className="text-xs text-muted">
                          a.n. <span className="font-semibold text-ink-soft">{account.accountHolder}</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleCopy(account.id, `${account.bankName} ${account.accountNumber} a.n. ${account.accountHolder}`)}
                        className="p-1.5 text-muted hover:text-brand-ink hover:bg-brand-soft rounded-lg transition-colors"
                        title="Salin Rekening"
                      >
                        {copiedId === account.id ? <Check className="w-4 h-4 text-success" /> : <Copy className="w-4 h-4" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteBank(account.id)}
                        className="p-1.5 text-muted hover:text-danger hover:bg-danger-soft rounded-lg transition-colors"
                        title="Hapus Rekening"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* Tab 2: E-Wallet */}
        {activeTab === 'ewallets' && (
          <div className="space-y-4">
            {/* Input Form Card */}
            <div className="p-4 rounded-2xl bg-raised space-y-3">
              <div className="text-xs font-bold text-ink flex items-center gap-1.5">
                <Plus className="w-4 h-4 text-brand-ink" />
                <span>Tambah Akun E-Wallet</span>
              </div>

              {/* Quick Select Buttons */}
              <div className="flex flex-wrap gap-1.5">
                {POPULAR_EWALLETS.map((w) => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => setWalletType(w)}
                    className={`text-xs font-bold py-1 px-2.5 rounded-lg border transition-all ${
                      walletType === w
                        ? 'bg-brand text-white border-brand'
                        : 'bg-surface text-ink-soft'
                    }`}
                  >
                    {w}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                <div>
                  <label className="text-xs font-bold text-muted block mb-1">
                    Jenis E-Wallet
                  </label>
                  <input
                    type="text"
                    value={walletType}
                    onChange={(e) => setWalletType(e.target.value)}
                    placeholder="GoPay / DANA / OVO"
                    className="w-full text-xs font-semibold px-3 py-2 bg-surface rounded-xl border border-line focus:outline-hidden focus:ring-2 focus:ring-brand focus:border-brand"
                  />
                </div>

                <div>
                  <label className="text-xs font-bold text-muted block mb-1">
                    Nomor HP / Akun
                  </label>
                  <input
                    type="text"
                    value={walletNumber}
                    onChange={(e) => setWalletNumber(e.target.value)}
                    placeholder="08123456789"
                    className="w-full text-xs font-semibold px-3 py-2 bg-surface rounded-xl border border-line focus:outline-hidden focus:ring-2 focus:ring-brand focus:border-brand"
                  />
                </div>

                <div>
                  <label className="text-xs font-bold text-muted block mb-1">
                    Atas Nama (a.n.)
                  </label>
                  <input
                    type="text"
                    value={walletHolder}
                    onChange={(e) => setWalletHolder(e.target.value)}
                    placeholder="Nama Pemilik"
                    className="w-full text-xs font-semibold px-3 py-2 bg-surface rounded-xl border border-line focus:outline-hidden focus:ring-2 focus:ring-brand focus:border-brand"
                  />
                </div>
              </div>

              {walletError && (
                <div className="text-xs font-semibold text-danger flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{walletError}</span>
                </div>
              )}

              <div className="pt-1 flex justify-end">
                <button
                  type="button"
                  onClick={handleAddWallet}
                  className="py-2 px-4 bg-brand hover:bg-card text-white text-xs font-bold rounded-full transition-colors flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Simpan ke Daftar E-Wallet</span>
                </button>
              </div>
            </div>

            {/* List of Saved E-Wallets */}
            <div className="space-y-2">
              <div className="text-xs font-bold text-muted">
                Daftar E-Wallet Tersimpan ({eWallets.length})
              </div>

              {eWallets.length === 0 ? (
                <div className="p-4 rounded-2xl border border-dashed border-line text-center text-xs text-muted">
                  Belum ada akun e-wallet. Tambahkan di atas agar teman dapat membayar via GoPay, OVO, atau DANA.
                </div>
              ) : (
                eWallets.map((wallet) => (
                  <div
                    key={wallet.id}
                    className="p-3 rounded-2xl bg-surface flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-2.5">
                      <div className="w-8 h-8 rounded-xl bg-success-soft text-success font-extrabold text-xs flex items-center justify-center border border-success-line shrink-0">
                        {wallet.walletType.slice(0, 3).toUpperCase()}
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-extrabold text-ink text-xs">{wallet.walletType}</span>
                          <span className=" text-xs font-bold text-ink-soft bg-raised px-2 py-0.5 rounded-md">
                            {wallet.accountNumber}
                          </span>
                        </div>
                        <div className="text-xs text-muted">
                          a.n. <span className="font-semibold text-ink-soft">{wallet.accountHolder}</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleCopy(wallet.id, `${wallet.walletType} ${wallet.accountNumber} a.n. ${wallet.accountHolder}`)}
                        className="p-1.5 text-muted hover:text-brand-ink hover:bg-brand-soft rounded-lg transition-colors"
                        title="Salin E-Wallet"
                      >
                        {copiedId === wallet.id ? <Check className="w-4 h-4 text-success" /> : <Copy className="w-4 h-4" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteWallet(wallet.id)}
                        className="p-1.5 text-muted hover:text-danger hover:bg-danger-soft rounded-lg transition-colors"
                        title="Hapus E-Wallet"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* Tab 3: QRIS Statis Host */}
        {activeTab === 'qris' && (
          <div className="space-y-4">
            <div className="p-3.5 rounded-2xl bg-brand-soft border border-brand-line text-xs text-ink-soft space-y-1.5">
              <div className="font-bold text-brand-ink flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-brand-ink" />
                <span>QRIS Statis Host & Otomatis Dinamis Per Orang</span>
              </div>
              <p className="text-xs text-ink-soft leading-relaxed">
                Upload atau tempel QRIS statis toko/rekening Anda. NanSplit akan otomatis menghasilkan QRIS dinamis ber-nominal tepat untuk masing-masing teman di tagihan!
              </p>
            </div>

            {/* Upload Buttons & Input */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isDecodingQr}
                className="py-2.5 px-3 bg-surface hover:bg-raised text-ink-soft text-xs font-bold rounded-xl transition-colors flex items-center justify-center gap-1.5"
              >
                <Upload className="w-4 h-4 text-brand-ink" />
                <span>{isDecodingQr ? 'Membaca...' : 'Upload Gambar QRIS'}</span>
              </button>

              <button
                type="button"
                onClick={() => cameraInputRef.current?.click()}
                disabled={isDecodingQr}
                className="py-2.5 px-3 bg-surface hover:bg-raised text-ink-soft text-xs font-bold rounded-xl transition-colors flex items-center justify-center gap-1.5"
              >
                <Camera className="w-4 h-4 text-brand-ink" />
                <span>Foto QRIS (Kamera)</span>
              </button>
            </div>

            {/* Textarea for raw string */}
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-muted block">
                Teks Payload EMVCo QRIS (Opsional Tempel Langsung)
              </label>
              <textarea
                value={qrisPayload}
                onChange={(e) => handleQrisTextChange(e.target.value)}
                placeholder="00020101021126590014ID.LINKAJA.WWW0118936009110022097782..."
                rows={3}
                className="w-full text-xs p-3 bg-raised rounded-xl border border-line focus:outline-hidden focus:ring-2 focus:ring-brand focus:border-brand"
              />
            </div>

            {qrisError && (
              <div className="p-3 rounded-xl bg-danger-soft border border-danger-line text-danger text-xs font-semibold flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-danger shrink-0" />
                <span>{qrisError}</span>
              </div>
            )}

            {/* QR Inspection Card & Preview */}
            {merchantInfo && (
              <div className="p-4 rounded-2xl bg-surface flex items-center gap-4">
                <div className="bg-white p-2 rounded-xl border border-line shrink-0">
                  <canvas ref={qrisCanvasRef} className="w-[100px] h-[100px] block" />
                  <div className="text-xs font-bold text-center text-muted mt-1">
                    Preview Statis
                  </div>
                </div>

                <div className="space-y-1.5 text-xs flex-1 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="font-extrabold text-ink text-sm truncate">
                      {merchantInfo.merchantName}
                    </span>
                    {merchantInfo.crcValid && (
                      <span className="text-xs font-bold text-success bg-success-soft px-2 py-0.5 rounded-full shrink-0">
                        CRC Valid
                      </span>
                    )}
                  </div>

                  <div className="text-xs text-muted">
                    Kota: <span className="font-semibold text-ink-soft">{merchantInfo.merchantCity}</span>
                  </div>

                  <div className="text-xs text-muted">
                    Tipe: <span className="font-semibold text-ink-soft">{merchantInfo.pointOfInitiation === '11' ? 'Statis (Merchant)' : 'Dinamis'}</span>
                  </div>

                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => handleQrisTextChange('')}
                      className="text-xs font-bold text-danger hover:text-danger flex items-center gap-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Hapus QRIS Ini</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Feedback Message */}
        {cloudFeedback && (
          <div className="p-3 rounded-2xl bg-success-soft border border-success-line text-success text-xs font-semibold flex items-center gap-2 fade-in">
            <CheckCircle2 className="w-4 h-4 text-success shrink-0" />
            <span>{cloudFeedback}</span>
          </div>
        )}

        {/* Action Footer: Save to Google Cloud */}
        <div className="pt-2 border-t border-line flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 text-xs text-muted">
            <Cloud className="w-4 h-4 text-brand-ink" />
            <span>Tersinkron ke Google Cloud Firestore</span>
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 sm:flex-initial py-2.5 px-4 bg-raised hover:bg-raised-2 text-ink-soft text-xs font-bold rounded-xl transition-colors"
            >
              Tutup
            </button>

            <button
              type="button"
              id="save-cloud-payment-btn"
              onClick={handleSaveToCloud}
              disabled={isSavingCloud}
              className="flex-1 sm:flex-initial py-2.5 px-5 bg-brand hover:bg-card text-white text-xs font-bold rounded-full transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <Cloud className="w-4 h-4" />
              <span>{isSavingCloud ? 'Menyimpan ke Cloud...' : 'Simpan ke Google Cloud'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
