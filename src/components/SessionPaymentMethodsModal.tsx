import React, { useState, useEffect } from 'react';
import {
  X,
  CreditCard,
  Building,
  Wallet,
  CheckCircle2,
  Circle,
  Plus,
  SlidersHorizontal,
  Check,
  AlertCircle,
  Copy,
  QrCode,
} from 'lucide-react';
import { BankAccount, EWalletAccount, BillSession, SavedQrisAccount } from '../types';
import { StorageService } from '../services/storage';

interface SessionPaymentMethodsModalProps {
  isOpen: boolean;
  session?: Partial<BillSession> | null;
  onClose: () => void;
  onSave: (
    selectedBankAccountIds: string[],
    selectedEWalletIds: string[],
    includeQris?: boolean,
    selectedQrisId?: string,
    selectedQrisIds?: string[]
  ) => void;
  onOpenPaymentSettings?: () => void;
}

export const SessionPaymentMethodsModal: React.FC<SessionPaymentMethodsModalProps> = ({
  isOpen,
  session,
  onClose,
  onSave,
  onOpenPaymentSettings,
}) => {
  const [allBanks, setAllBanks] = useState<BankAccount[]>([]);
  const [allWallets, setAllWallets] = useState<EWalletAccount[]>([]);
  const [allQrisAccounts, setAllQrisAccounts] = useState<SavedQrisAccount[]>([]);
  const [selectedBankIds, setSelectedBankIds] = useState<Set<string>>(new Set());
  const [selectedWalletIds, setSelectedWalletIds] = useState<Set<string>>(new Set());
  const [selectedQrisId, setSelectedQrisId] = useState<string>('');
  const [selectedQrisIds, setSelectedQrisIds] = useState<Set<string>>(new Set());
  const [includeQris, setIncludeQris] = useState<boolean>(true);
  const [copiedText, setCopiedText] = useState(false);

  const hasQris = allQrisAccounts.length > 0 || Boolean(session?.merchantQrisPayload) || Boolean(StorageService.getDefaultQris());

  // Load all available saved payment methods whenever modal opens and stay synced with live cloud updates
  useEffect(() => {
    if (!isOpen) return;

    const loadCatalogState = (preserveSelection: boolean) => {
      const banks = StorageService.getBankAccounts();
      const wallets = StorageService.getEWallets();
      const activeQrisList = StorageService.getQrisAccounts();
      const fullCatalog = StorageService.getQrisCatalog();

      const explicitSessionIds = new Set<string>([
        ...(Array.isArray(session?.selectedQrisIds) ? session.selectedQrisIds : []),
        ...(session?.selectedQrisId ? [session.selectedQrisId] : []),
      ]);
      const qrisList = [
        ...activeQrisList,
        ...fullCatalog.filter(
          (q) => q.isActive === false && explicitSessionIds.has(q.id)
        ),
      ];

      setAllBanks(banks);
      setAllWallets(wallets);
      setAllQrisAccounts(qrisList);

      if (preserveSelection) {
        return;
      }

      const hasAvailableQris =
        qrisList.length > 0 ||
        Boolean(session?.merchantQrisPayload) ||
        Boolean(StorageService.getDefaultQris());

      const defaultAcc = StorageService.getDefaultQrisAccount();
      const initialQrisId = session?.selectedQrisId || defaultAcc?.id || qrisList[0]?.id || '';
      setSelectedQrisId(initialQrisId);

      if (Array.isArray(session?.selectedQrisIds)) {
        setSelectedQrisIds(new Set(session.selectedQrisIds));
      } else if (session?.selectedQrisId) {
        setSelectedQrisIds(new Set([session.selectedQrisId]));
      } else if (initialQrisId) {
        setSelectedQrisIds(new Set([initialQrisId]));
      } else {
        setSelectedQrisIds(new Set());
      }

      // If session already has a custom selection
      if (session?.selectedBankAccountIds !== undefined) {
        setSelectedBankIds(new Set(session.selectedBankAccountIds));
      } else if (session?.bankAccounts && session.bankAccounts.length > 0) {
        setSelectedBankIds(new Set(session.bankAccounts.map((b) => b.id)));
      } else {
        // Default: all saved banks
        setSelectedBankIds(new Set(banks.map((b) => b.id)));
      }

      if (session?.selectedEWalletIds !== undefined) {
        setSelectedWalletIds(new Set(session.selectedEWalletIds));
      } else if (session?.eWallets && session.eWallets.length > 0) {
        setSelectedWalletIds(new Set(session.eWallets.map((w) => w.id)));
      } else {
        // Default: all saved e-wallets
        setSelectedWalletIds(new Set(wallets.map((w) => w.id)));
      }

      if (session?.includeQris !== undefined) {
        setIncludeQris(session.includeQris);
      } else {
        setIncludeQris(hasAvailableQris);
      }
    };

    loadCatalogState(false);

    const handleSettingsUpdated = () => loadCatalogState(true);
    window.addEventListener('nansplit:settings-updated', handleSettingsUpdated);
    return () => {
      window.removeEventListener('nansplit:settings-updated', handleSettingsUpdated);
    };
  }, [isOpen, session]);

  if (!isOpen) return null;

  const toggleBank = (id: string) => {
    const next = new Set(selectedBankIds);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    setSelectedBankIds(next);
  };

  const toggleWallet = (id: string) => {
    const next = new Set(selectedWalletIds);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    setSelectedWalletIds(next);
  };

  const toggleQris = (id: string) => {
    const next = new Set(selectedQrisIds);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    setSelectedQrisIds(next);
    if (next.has(id) && !selectedQrisId) {
      setSelectedQrisId(id);
    } else if (!next.has(selectedQrisId)) {
      const firstRemaining = Array.from(next)[0] || '';
      setSelectedQrisId(firstRemaining);
    }
  };

  const handleSelectAll = () => {
    setSelectedBankIds(new Set(allBanks.map((b) => b.id)));
    setSelectedWalletIds(new Set(allWallets.map((w) => w.id)));
    if (allQrisAccounts.length > 0) {
      setIncludeQris(true);
      const allIds = new Set(allQrisAccounts.map((q) => q.id));
      setSelectedQrisIds(allIds);
      if (!selectedQrisId) {
        setSelectedQrisId(allQrisAccounts[0].id);
      }
    }
  };

  const handleSelectOnlyDefault = () => {
    const defaultBanks = allBanks.filter((b) => b.isDefault).map((b) => b.id);
    const defaultWallets = allWallets.filter((w) => w.isDefault).map((w) => w.id);
    setSelectedBankIds(new Set(defaultBanks.length > 0 ? defaultBanks : allBanks.slice(0, 1).map((b) => b.id)));
    setSelectedWalletIds(new Set(defaultWallets.length > 0 ? defaultWallets : allWallets.slice(0, 1).map((w) => w.id)));
    const defaultQ = allQrisAccounts.find((q) => q.isDefault) || allQrisAccounts[0];
    if (defaultQ) {
      setIncludeQris(true);
      setSelectedQrisId(defaultQ.id);
      setSelectedQrisIds(new Set([defaultQ.id]));
    }
  };

  const handleClearAll = () => {
    setSelectedBankIds(new Set());
    setSelectedWalletIds(new Set());
    setSelectedQrisIds(new Set());
    setIncludeQris(false);
  };

  // Preview the active selected methods
  const activeBanks = allBanks.filter((b) => selectedBankIds.has(b.id));
  const activeWallets = allWallets.filter((w) => selectedWalletIds.has(w.id));
  const activeQrisCount = includeQris
    ? allQrisAccounts.length > 0
      ? allQrisAccounts.filter((q) => selectedQrisIds.has(q.id)).length
      : hasQris
        ? 1
        : 0
    : 0;
  const totalActive = activeQrisCount + activeBanks.length + activeWallets.length;
  const totalAvailable = (allQrisAccounts.length > 0 ? allQrisAccounts.length : hasQris ? 1 : 0) + allBanks.length + allWallets.length;

  const previewFormattedText = StorageService.formatPaymentSummary(activeBanks, activeWallets);

  const handleCopyPreview = () => {
    if (!previewFormattedText) return;
    navigator.clipboard.writeText(previewFormattedText);
    setCopiedText(true);
    setTimeout(() => setCopiedText(false), 2000);
  };

  const handleSave = () => {
    const nextQrisIds = Array.from(selectedQrisIds);
    const primaryId =
      (selectedQrisId && nextQrisIds.includes(selectedQrisId) ? selectedQrisId : nextQrisIds[0]) ||
      selectedQrisId ||
      '';
    const effectiveIncludeQris = includeQris && (allQrisAccounts.length === 0 || nextQrisIds.length > 0);
    onSave(
      Array.from(selectedBankIds),
      Array.from(selectedWalletIds),
      effectiveIncludeQris,
      primaryId,
      nextQrisIds
    );
    onClose();
  };

  return (
    <div className="dialog-scrim fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div className="bg-surface rounded-2xl w-full max-w-lg shadow-xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Modal Header */}
        <div className="px-5 py-4 border-b flex items-center justify-between bg-raised shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-brand-soft border border-brand-line flex items-center justify-center text-brand-ink shrink-0">
              <SlidersHorizontal className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-extrabold text-ink text-base leading-tight truncate">
                Atur Metode Pembayaran Sesi Ini
              </h3>
              <p className="text-xs text-muted truncate">
                Tentukan QRIS, rekening bank & e-wallet untuk tagihan sesi ini
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-muted hover:text-ink-soft rounded-lg hover:bg-raised-2 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="p-4 sm:p-5 overflow-y-auto space-y-5 flex-1 text-sm">
          {/* Section: QRIS Payment Toggle & Status */}
          <div className="bg-raised rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 transition-colors ${
                    includeQris && hasQris
                      ? 'bg-brand text-white'
                      : 'bg-raised-2 text-muted'
                  }`}
                >
                  <QrCode className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-extrabold text-ink">
                      Sertakan QRIS
                    </span>
                    {includeQris && hasQris ? (
                      <span className="text-xs font-extrabold text-success bg-success-soft border border-success-line px-2 py-0.5 rounded-md">
                        Aktif
                      </span>
                    ) : (
                      <span className="text-xs font-bold text-muted bg-raised-2 px-2 py-0.5 rounded-md">
                        Tidak Disertakan
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-muted mt-0.5">
                    Opsi menampilkan kode QRIS dinamis di struk & rincian pembayaran
                  </p>
                </div>
              </div>

              {/* Toggle Switch */}
              <button
                type="button"
                onClick={() => setIncludeQris(!includeQris)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-hidden ${
                  includeQris ? 'bg-brand' : 'bg-raised-2'
                }`}
                role="switch"
                aria-checked={includeQris}
                title={includeQris ? 'Nonaktifkan QRIS di sesi ini' : 'Aktifkan QRIS di sesi ini'}
              >
                <span
                  aria-hidden="true"
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-surface ring-0 transition duration-200 ease-in-out ${
                    includeQris ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {/* QRIS Selector & Status */}
            {includeQris && hasQris && (
              <div className="space-y-2 pt-1 border-t border-line">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-muted">
                    Pilih Akun QRIS untuk Sesi Ini (bisa lebih dari satu):
                  </span>
                  {onOpenPaymentSettings && (
                    <button
                      type="button"
                      onClick={onOpenPaymentSettings}
                      className="text-xs font-bold text-brand-ink hover:text-brand-ink"
                    >
                      + Kelola / Tambah QRIS
                    </button>
                  )}
                </div>

                {allQrisAccounts.length > 0 ? (
                  <div className="space-y-1.5">
                    {allQrisAccounts.map((q) => {
                      const isSelected = selectedQrisIds.has(q.id);
                      const isPrimary = selectedQrisId === q.id || (isSelected && !selectedQrisIds.has(selectedQrisId) && Array.from(selectedQrisIds)[0] === q.id);

                      return (
                        <div
                          key={q.id}
                          onClick={() => toggleQris(q.id)}
                          className={`p-2.5 rounded-xl border text-xs cursor-pointer flex items-center justify-between gap-2.5 transition-all select-none ${
                            isSelected
                              ? 'bg-brand-soft border-brand ring-1 ring-brand'
                              : 'bg-surface hover:bg-raised opacity-75 hover:opacity-100'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div
                              className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 transition-colors ${
                                isSelected
                                  ? 'bg-brand text-white'
                                  : ' bg-surface text-transparent'
                              }`}
                            >
                              <Check className="w-3.5 h-3.5 stroke-[3]" />
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="font-bold text-ink truncate">{q.name}</span>
                                {q.isActive === false && (
                                  <span className="text-xs font-extrabold px-1.5 py-0.2 bg-warn-soft text-warn rounded">
                                    Nonaktif Global
                                  </span>
                                )}
                                {q.isDefault && (
                                  <span className="text-xs font-extrabold px-1.5 py-0.2 bg-raised text-ink-soft rounded">
                                    Default
                                  </span>
                                )}
                                {isPrimary && isSelected && (
                                  <span className="text-xs font-extrabold px-1.5 py-0.2 bg-brand-soft text-brand-ink rounded">
                                    Utama Sesi
                                  </span>
                                )}
                              </div>
                              <div className="text-xs text-muted truncate">
                                Merchant: <span className="font-medium text-ink-soft">{q.merchantName}</span>
                                {q.merchantCity ? ` • ${q.merchantCity}` : ''}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {isSelected && !isPrimary && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedQrisId(q.id);
                                }}
                                className="text-xs font-bold text-brand-ink hover:underline px-1.5 py-0.5 rounded bg-surface border border-brand-line"
                              >
                                Jadikan Utama
                              </button>
                            )}
                            <span className={`text-xs font-semibold ${isSelected ? 'text-brand-ink' : 'text-muted'}`}>
                              {isSelected ? 'Dipakai' : 'Lewati'}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="p-3 bg-surface rounded-xl text-xs text-ink-soft">
                    QRIS Host Aktif
                  </div>
                )}
              </div>
            )}

            {!hasQris && (
              <div className="flex items-center justify-between text-xs bg-warn-soft p-3 rounded-xl border border-warn-line gap-2">
                <div className="min-w-0">
                  <span className="text-xs font-bold text-warn block">
                    Belum Ada QRIS Tersimpan
                  </span>
                  <p className="text-xs text-warn mt-0.5">
                    Upload gambar QRIS milikmu agar teman bisa scan langsung
                  </p>
                </div>
                {onOpenPaymentSettings && (
                  <button
                    type="button"
                    onClick={onOpenPaymentSettings}
                    className="text-xs font-bold text-warn bg-warn-soft hover:bg-warn-strong px-3 py-1.5 rounded-lg transition-colors shrink-0 flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Masukkan QRIS</span>
                  </button>
                )}
              </div>
            )}
          </div>
          {/* Status & Quick Action Buttons */}
          <div className="bg-brand-soft border border-brand-line rounded-xl p-3 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-brand-ink">
                {totalActive} dari {totalAvailable} metode aktif
              </span>
              {totalActive === 0 && (
                <span className="text-xs font-semibold text-warn bg-warn-soft px-1.5 py-0.5 rounded">
                  Belum ada yang dipilih
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={handleSelectAll}
                className="text-xs font-bold text-brand-ink hover:bg-brand-soft px-2 py-1 rounded-lg transition-colors"
              >
                Pilih Semua
              </button>
              <span className="text-on-card">•</span>
              <button
                type="button"
                onClick={handleSelectOnlyDefault}
                className="text-xs font-bold text-brand-ink hover:bg-brand-soft px-2 py-1 rounded-lg transition-colors"
              >
                Hanya Default
              </button>
              <span className="text-on-card">•</span>
              <button
                type="button"
                onClick={handleClearAll}
                className="text-xs font-bold text-muted hover:text-danger hover:bg-danger-soft px-2 py-1 rounded-lg transition-colors"
              >
                Kosongkan
              </button>
            </div>
          </div>

          {/* Section: Bank Accounts */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-extrabold text-ink-soft">
                <Building className="w-4 h-4 text-brand-ink" />
                <span>Rekening Bank Tersimpan ({allBanks.length})</span>
              </div>
            </div>

            {allBanks.length === 0 ? (
              <div className="p-3.5 bg-raised border border-dashed border-line rounded-xl text-xs text-muted text-center">
                Belum ada rekening bank yang tersimpan di profil.
              </div>
            ) : (
              <div className="space-y-1.5">
                {allBanks.map((bank) => {
                  const isChecked = selectedBankIds.has(bank.id);
                  return (
                    <div
                      key={bank.id}
                      onClick={() => toggleBank(bank.id)}
                      className={`p-3 rounded-xl border transition-all cursor-pointer flex items-center justify-between gap-3 select-none ${
                        isChecked
                          ? 'border-brand bg-brand-soft ring-1 ring-brand'
                          : ' bg-surface opacity-70 hover:opacity-100'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 transition-colors ${
                            isChecked
                              ? 'bg-brand text-white'
                              : ' bg-surface text-transparent'
                          }`}
                        >
                          <Check className="w-3.5 h-3.5 stroke-[3]" />
                        </div>

                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-black text-brand-ink bg-surface px-2 py-0.5 rounded">
                              {bank.bankName}
                            </span>
                            <span className=" font-bold text-ink text-xs truncate">
                              {bank.accountNumber}
                            </span>
                            {bank.isDefault && (
                              <span className="text-xs font-extrabold bg-warn-soft text-warn px-1.5 py-0.2 rounded">
                                Default
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-muted mt-0.5 truncate">
                            a.n. {bank.accountHolder}
                          </div>
                        </div>
                      </div>

                      <span
                        className={`text-xs font-semibold shrink-0 ${
                          isChecked ? 'text-brand-ink' : 'text-muted'
                        }`}
                      >
                        {isChecked ? 'Dipakai' : 'Lewati'}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Section: E-Wallets */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-extrabold text-ink-soft">
                <Wallet className="w-4 h-4 text-success" />
                <span>E-Wallet Tersimpan ({allWallets.length})</span>
              </div>
            </div>

            {allWallets.length === 0 ? (
              <div className="p-3.5 bg-raised border border-dashed border-line rounded-xl text-xs text-muted text-center">
                Belum ada e-wallet yang tersimpan di profil.
              </div>
            ) : (
              <div className="space-y-1.5">
                {allWallets.map((wallet) => {
                  const isChecked = selectedWalletIds.has(wallet.id);
                  return (
                    <div
                      key={wallet.id}
                      onClick={() => toggleWallet(wallet.id)}
                      className={`p-3 rounded-xl border transition-all cursor-pointer flex items-center justify-between gap-3 select-none ${
                        isChecked
                          ? 'border-success-line bg-success-soft ring-1 ring-success-line'
                          : ' bg-surface opacity-70 hover:opacity-100'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 transition-colors ${
                            isChecked
                              ? 'bg-success-strong text-white'
                              : ' bg-surface text-transparent'
                          }`}
                        >
                          <Check className="w-3.5 h-3.5 stroke-[3]" />
                        </div>

                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-black text-success bg-surface px-2 py-0.5 rounded">
                              {wallet.walletType}
                            </span>
                            <span className=" font-bold text-ink text-xs truncate">
                              {wallet.accountNumber}
                            </span>
                            {wallet.isDefault && (
                              <span className="text-xs font-extrabold bg-warn-soft text-warn px-1.5 py-0.2 rounded">
                                Default
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-muted mt-0.5 truncate">
                            a.n. {wallet.accountHolder}
                          </div>
                        </div>
                      </div>

                      <span
                        className={`text-xs font-semibold shrink-0 ${
                          isChecked ? 'text-success' : 'text-muted'
                        }`}
                      >
                        {isChecked ? 'Dipakai' : 'Lewati'}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Quick link to manage or add new accounts */}
          {onOpenPaymentSettings && (
            <div className="pt-1">
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenPaymentSettings();
                }}
                className="w-full py-2.5 px-3 rounded-xl border border-dashed border-brand-line text-brand-ink bg-brand-soft hover:bg-brand-soft active:bg-brand-soft text-xs font-bold transition-colors flex items-center justify-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Tambah / Kelola Rekening & E-Wallet Baru di Pengaturan</span>
              </button>
            </div>
          )}

          {/* Live Preview Box */}
          <div className="bg-raised-2 text-ink rounded-xl p-3.5 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-extrabold text-muted flex items-center gap-1">
                <CreditCard className="w-3 h-3 text-brand-ink" />
                Preview Teks Rekening di Tagihan Sesi Ini
              </span>
              {previewFormattedText && (
                <button
                  type="button"
                  onClick={handleCopyPreview}
                  className="text-xs text-on-card hover:text-white flex items-center gap-1 transition-colors"
                >
                  {copiedText ? <Check className="w-3 h-3 text-success" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedText ? 'Tersalin' : 'Salin'}</span>
                </button>
              )}
            </div>

            <div className=" text-xs text-ink leading-relaxed break-words bg-black/70 p-2.5 rounded-lg border border-line">
              {previewFormattedText || (
                <span className="text-muted italic font-sans text-xs">
                  (Tidak ada metode transfer bank/ewallet yang dipilih untuk sesi ini)
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Modal Footer */}
        <div className="px-5 py-3.5 border-t bg-raised flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-bold text-ink-soft hover:text-ink hover:bg-raised-2 rounded-xl transition-colors"
          >
            Batal
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="px-5 py-2 bg-brand hover:bg-card active:bg-card text-white text-xs font-bold rounded-full transition-all flex items-center gap-1.5"
          >
            <CheckCircle2 className="w-4 h-4 text-on-card" />
            <span>Terapkan ({totalActive} Metode)</span>
          </button>
        </div>
      </div>
    </div>
  );
};
