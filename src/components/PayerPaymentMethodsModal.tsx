import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  QrCode,
  Building,
  Wallet,
  Plus,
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

export const PayerPaymentMethodsModal: React.FC<PayerPaymentMethodsModalProps> = ({
  isOpen,
  hub,
  methodsConfig,
  onClose,
  onSaved,
}) => {
  const [includeQris, setIncludeQris] = useState<boolean>(Boolean(hub.hasQris));
  const [staticQrisPayload, setStaticQrisPayload] = useState<string>('');
  const [qrisMerchantName, setQrisMerchantName] = useState<string>('');
  const [qrisInfo, setQrisInfo] = useState<MerchantQrisInfo | null>(null);
  const [decodingQr, setDecodingQr] = useState<boolean>(false);
  const [qrisMessage, setQrisMessage] = useState<{ tone: 'info' | 'error'; text: string } | null>(
    null
  );

  const [bankAccounts, setBankAccounts] = useState<BankAccount[]>([]);
  const [eWallets, setEWallets] = useState<EWalletAccount[]>([]);

  // New bank form
  const [bankName, setBankName] = useState<string>('BCA');
  const [bankNumber, setBankNumber] = useState<string>('');
  const [bankHolder, setBankHolder] = useState<string>(hub.payerName || '');

  // New e-wallet form
  const [walletType, setWalletType] = useState<string>('GoPay');
  const [walletNumber, setWalletNumber] = useState<string>('');
  const [walletHolder, setWalletHolder] = useState<string>(hub.payerName || '');

  const [saving, setSaving] = useState<boolean>(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const qrFileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const initialIncludeQris =
      methodsConfig !== null ? Boolean(methodsConfig.includeQris) : Boolean(hub.hasQris);
    const initialPayload = methodsConfig?.staticQrisPayload || '';
    const initialMerchant = methodsConfig?.qrisMerchantName ?? hub.qrisMerchantName ?? '';
    const initialBanks =
      methodsConfig?.bankAccounts && methodsConfig.bankAccounts.length > 0
        ? methodsConfig.bankAccounts
        : hub.bankAccounts || [];
    const initialWallets =
      methodsConfig?.eWallets && methodsConfig.eWallets.length > 0
        ? methodsConfig.eWallets
        : hub.eWallets || [];

    setIncludeQris(initialIncludeQris);
    setStaticQrisPayload(initialPayload);
    setQrisMerchantName(initialMerchant || '');
    setQrisInfo(initialPayload ? inspectMerchantQris(initialPayload) : null);
    setBankAccounts(initialBanks.map((b) => ({ ...b })));
    setEWallets(initialWallets.map((w) => ({ ...w })));
    setBankHolder((prev) => prev || hub.payerName || '');
    setWalletHolder((prev) => prev || hub.payerName || '');
    setSaveError(null);
    setQrisMessage(null);
  }, [isOpen, hub, methodsConfig]);

  if (!isOpen) return null;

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
        text: `QRIS berhasil dibaca (${inspected.merchantName}). Klik Simpan untuk memperbarui QRIS anggota.`,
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

  const handleAddBank = () => {
    const cleanBank = bankName.trim();
    const cleanNum = bankNumber.trim();
    const cleanHolder = bankHolder.trim();
    if (!cleanBank || !cleanNum || !cleanHolder) {
      setSaveError('Lengkapi nama bank, nomor rekening, dan atas nama sebelum menambahkan.');
      return;
    }
    setSaveError(null);
    const newId = `bank_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    setBankAccounts((prev) => [
      ...prev.slice(0, 9),
      {
        id: newId,
        bankName: cleanBank,
        accountNumber: cleanNum,
        accountHolder: cleanHolder,
        isDefault: prev.length === 0,
      },
    ]);
    setBankNumber('');
  };

  const handleRemoveBank = (id: string) => {
    setBankAccounts((prev) => prev.filter((b) => b.id !== id));
  };

  const handleSetDefaultBank = (id: string) => {
    setBankAccounts((prev) => prev.map((b) => ({ ...b, isDefault: b.id === id })));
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
    const newId = `ewallet_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    setEWallets((prev) => [
      ...prev.slice(0, 9),
      {
        id: newId,
        walletType: cleanType,
        accountNumber: cleanNum,
        accountHolder: cleanHolder,
        isDefault: prev.length === 0,
      },
    ]);
    setWalletNumber('');
  };

  const handleRemoveWallet = (id: string) => {
    setEWallets((prev) => prev.filter((w) => w.id !== id));
  };

  const handleSetDefaultWallet = (id: string) => {
    setEWallets((prev) => prev.map((w) => ({ ...w, isDefault: w.id === id })));
  };

  const handleSaveAll = async () => {
    setSaveError(null);
    const trimmedPayload = staticQrisPayload.trim();
    if (includeQris && !trimmedPayload) {
      setSaveError(
        'Aktifkan QRIS membutuhkan payload QRIS (unggah foto QRIS atau tempel string payload). Jika tidak menggunakan QRIS, matikan switch Sertakan QRIS.'
      );
      return;
    }

    if (includeQris && qrisInfo && !qrisInfo.isValid) {
      setSaveError(qrisInfo.validationError || 'Payload QRIS belum valid.');
      return;
    }

    setSaving(true);
    try {
      const result = await PaymentHubService.updateHubPaymentMethodsAsPayer({
        hub,
        staticQrisPayload: trimmedPayload || null,
        qrisMerchantName: qrisMerchantName.trim() || qrisInfo?.merchantName || null,
        includeQris,
        bankAccounts,
        eWallets,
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
    <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div className="bg-white rounded-3xl w-full max-w-xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/70 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-amber-100 border border-amber-200 flex items-center justify-center text-amber-800 shrink-0">
              <SlidersHorizontal className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="font-extrabold text-slate-900 text-sm sm:text-base truncate">
                Kelola QRIS, Rekening &amp; E-Wallet (Payer)
              </h3>
              <p className="text-[11px] text-slate-500 truncate">
                Perubahan langsung memperbarui tujuan transfer &amp; QRIS dinamis seluruh anggota.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-xl hover:bg-slate-100 shrink-0 cursor-pointer"
            aria-label="Tutup modal metode pembayaran"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 overflow-y-auto space-y-5 flex-1 text-xs">
          {saveError && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 font-medium flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{saveError}</span>
            </div>
          )}

          {/* QRIS Settings */}
          <section className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                    includeQris ? 'bg-indigo-600 text-white' : 'bg-slate-200 text-slate-500'
                  }`}
                >
                  <QrCode className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="font-extrabold text-slate-900 text-xs uppercase tracking-wider">
                    Sertakan QRIS Dinamis
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Otomatis membuat QRIS personal sesuai nominal tiap anggota.
                  </p>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={includeQris}
                onClick={() => setIncludeQris((v) => !v)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                  includeQris ? 'bg-indigo-600' : 'bg-slate-300'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition ${
                    includeQris ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {includeQris && (
              <div className="space-y-2.5 pt-2 border-t border-slate-200/80">
                {hub.hasQris && !staticQrisPayload && (
                  <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-[11px] leading-relaxed">
                    QRIS sebelumnya dibuat dari perangkat pemilik. Unggah gambar QRIS atau tempel kode payload QRIS jika ingin mengubah / memperbarui QRIS merchant di sini.
                  </div>
                )}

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
                    className="px-3 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-bold rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {decodingQr ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Upload className="w-3.5 h-3.5" />
                    )}
                    <span>{decodingQr ? 'Membaca QRIS...' : 'Unggah Gambar QRIS'}</span>
                  </button>
                  {qrisInfo?.isValid && (
                    <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-100 text-emerald-800 font-bold text-[11px]">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>QRIS Valid • {qrisInfo.merchantName}</span>
                    </span>
                  )}
                </div>

                {qrisMessage && (
                  <div
                    className={`p-2 rounded-xl text-[11px] border ${
                      qrisMessage.tone === 'error'
                        ? 'bg-rose-50 border-rose-200 text-rose-800'
                        : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    }`}
                  >
                    {qrisMessage.text}
                  </div>
                )}

                <div className="space-y-1">
                  <label className="font-bold text-slate-700 block">
                    Payload QRIS Statis (EMVCo String)
                  </label>
                  <textarea
                    rows={2}
                    value={staticQrisPayload}
                    onChange={(e) => handlePayloadChange(e.target.value)}
                    placeholder="000201010211..."
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-[11px] text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-slate-700 block">
                    Nama Merchant / Label QRIS
                  </label>
                  <input
                    type="text"
                    maxLength={120}
                    value={qrisMerchantName}
                    onChange={(e) => setQrisMerchantName(e.target.value)}
                    placeholder="Contoh: Warung Kopi / Nama Penerima"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>
            )}
          </section>

          {/* Bank Accounts Section */}
          <section className="space-y-3">
            <div className="flex items-center gap-2">
              <Building className="w-4 h-4 text-indigo-600" />
              <h4 className="font-extrabold text-slate-900 text-xs uppercase tracking-wider">
                Rekening Bank ({bankAccounts.length})
              </h4>
            </div>

            {bankAccounts.length > 0 && (
              <div className="space-y-2">
                {bankAccounts.map((b) => (
                  <div
                    key={b.id}
                    className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <PaymentMethodLogo name={b.bankName} category="bank" size="sm" />
                      <div className="min-w-0">
                        <div className="font-extrabold text-slate-900 flex items-center gap-1.5 flex-wrap">
                          <span>{b.bankName}</span>
                          {b.isDefault && (
                            <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700">
                              Utama
                            </span>
                          )}
                        </div>
                        <div className="font-mono font-bold text-indigo-700">{b.accountNumber}</div>
                        <div className="text-[11px] text-slate-500 truncate">a.n. {b.accountHolder}</div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {!b.isDefault && (
                        <button
                          type="button"
                          onClick={() => handleSetDefaultBank(b.id)}
                          title="Jadikan rekening utama"
                          className="p-1.5 rounded-lg text-slate-400 hover:text-amber-600 hover:bg-amber-50 cursor-pointer"
                        >
                          <Star className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleRemoveBank(b.id)}
                        title="Hapus rekening"
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="bg-white border border-slate-200 rounded-2xl p-3 space-y-2.5">
              <div className="font-bold text-slate-700">Tambah Rekening Bank</div>
              <div className="flex flex-wrap gap-1">
                {QUICK_BANKS.map((bank) => (
                  <button
                    key={bank}
                    type="button"
                    onClick={() => setBankName(bank)}
                    className={`px-2 py-1 rounded-lg text-[10px] font-bold border transition-colors cursor-pointer ${
                      bankName === bank
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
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
                  className="rounded-xl border border-slate-200 px-3 py-2 text-xs"
                />
                <input
                  type="text"
                  value={bankNumber}
                  onChange={(e) => setBankNumber(e.target.value)}
                  placeholder="Nomor Rekening"
                  className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-mono"
                />
                <input
                  type="text"
                  value={bankHolder}
                  onChange={(e) => setBankHolder(e.target.value)}
                  placeholder="Atas Nama"
                  className="rounded-xl border border-slate-200 px-3 py-2 text-xs"
                />
              </div>
              <button
                type="button"
                onClick={handleAddBank}
                className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white font-bold rounded-xl inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Tambah Rekening</span>
              </button>
            </div>
          </section>

          {/* E-Wallets Section */}
          <section className="space-y-3">
            <div className="flex items-center gap-2">
              <Wallet className="w-4 h-4 text-emerald-600" />
              <h4 className="font-extrabold text-slate-900 text-xs uppercase tracking-wider">
                E-Wallet ({eWallets.length})
              </h4>
            </div>

            {eWallets.length > 0 && (
              <div className="space-y-2">
                {eWallets.map((w) => (
                  <div
                    key={w.id}
                    className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <PaymentMethodLogo name={w.walletType} category="ewallet" size="sm" />
                      <div className="min-w-0">
                        <div className="font-extrabold text-slate-900 flex items-center gap-1.5 flex-wrap">
                          <span>{w.walletType}</span>
                          {w.isDefault && (
                            <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700">
                              Utama
                            </span>
                          )}
                        </div>
                        <div className="font-mono font-bold text-emerald-700">{w.accountNumber}</div>
                        <div className="text-[11px] text-slate-500 truncate">a.n. {w.accountHolder}</div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {!w.isDefault && (
                        <button
                          type="button"
                          onClick={() => handleSetDefaultWallet(w.id)}
                          title="Jadikan e-wallet utama"
                          className="p-1.5 rounded-lg text-slate-400 hover:text-amber-600 hover:bg-amber-50 cursor-pointer"
                        >
                          <Star className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleRemoveWallet(w.id)}
                        title="Hapus e-wallet"
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="bg-white border border-slate-200 rounded-2xl p-3 space-y-2.5">
              <div className="font-bold text-slate-700">Tambah E-Wallet</div>
              <div className="flex flex-wrap gap-1">
                {QUICK_EWALLETS.map((ew) => (
                  <button
                    key={ew}
                    type="button"
                    onClick={() => setWalletType(ew)}
                    className={`px-2 py-1 rounded-lg text-[10px] font-bold border transition-colors cursor-pointer ${
                      walletType === ew
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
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
                  className="rounded-xl border border-slate-200 px-3 py-2 text-xs"
                />
                <input
                  type="text"
                  value={walletNumber}
                  onChange={(e) => setWalletNumber(e.target.value)}
                  placeholder="Nomor HP / ID"
                  className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-mono"
                />
                <input
                  type="text"
                  value={walletHolder}
                  onChange={(e) => setWalletHolder(e.target.value)}
                  placeholder="Atas Nama"
                  className="rounded-xl border border-slate-200 px-3 py-2 text-xs"
                />
              </div>
              <button
                type="button"
                onClick={handleAddWallet}
                className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white font-bold rounded-xl inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Tambah E-Wallet</span>
              </button>
            </div>
          </section>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50/70 flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer"
          >
            Batal
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={handleSaveAll}
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-extrabold inline-flex items-center gap-1.5 shadow-xs cursor-pointer"
          >
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>{saving ? 'Menyimpan...' : 'Simpan Metode Pembayaran'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
