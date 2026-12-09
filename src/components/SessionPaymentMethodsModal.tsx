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
    <div className="fixed inset-0 z-50 bg-slate-950/65 flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl w-full max-w-lg shadow-xl border border-slate-200 overflow-hidden flex flex-col max-h-[90vh]">
        {/* Modal Header */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/50 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600 shrink-0">
              <SlidersHorizontal className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-extrabold text-slate-900 text-base leading-tight truncate">
                Atur Metode Pembayaran Sesi Ini
              </h3>
              <p className="text-xs text-slate-500 truncate">
                Tentukan QRIS, rekening bank & e-wallet untuk tagihan sesi ini
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="p-4 sm:p-5 overflow-y-auto space-y-5 flex-1 text-sm">
          {/* Section: QRIS Payment Toggle & Status */}
          <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 transition-colors ${
                    includeQris && hasQris
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : 'bg-slate-200 text-slate-500'
                  }`}
                >
                  <QrCode className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-extrabold uppercase tracking-wider text-slate-900">
                      Sertakan QRIS
                    </span>
                    {includeQris && hasQris ? (
                      <span className="text-[10px] font-extrabold text-emerald-700 bg-emerald-100 border border-emerald-200 px-2 py-0.5 rounded-md">
                        Aktif
                      </span>
                    ) : (
                      <span className="text-[10px] font-bold text-slate-500 bg-slate-200/80 px-2 py-0.5 rounded-md">
                        Tidak Disertakan
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Opsi menampilkan kode QRIS dinamis di struk & rincian pembayaran
                  </p>
                </div>
              </div>

              {/* Toggle Switch */}
              <button
                type="button"
                onClick={() => setIncludeQris(!includeQris)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-hidden ${
                  includeQris ? 'bg-indigo-600' : 'bg-slate-300'
                }`}
                role="switch"
                aria-checked={includeQris}
                title={includeQris ? 'Nonaktifkan QRIS di sesi ini' : 'Aktifkan QRIS di sesi ini'}
              >
                <span
                  aria-hidden="true"
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm ring-0 transition duration-200 ease-in-out ${
                    includeQris ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {/* QRIS Selector & Status */}
            {includeQris && hasQris && (
              <div className="space-y-2 pt-1 border-t border-slate-200/60">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] uppercase font-bold text-slate-500 tracking-wider">
                    Pilih Akun QRIS untuk Sesi Ini (bisa lebih dari satu):
                  </span>
                  {onOpenPaymentSettings && (
                    <button
                      type="button"
                      onClick={onOpenPaymentSettings}
                      className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800"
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
                              ? 'bg-indigo-50/80 border-indigo-400 ring-1 ring-indigo-500/20'
                              : 'bg-white border-slate-200 hover:bg-slate-50 opacity-75 hover:opacity-100'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div
                              className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 transition-colors ${
                                isSelected
                                  ? 'bg-indigo-600 text-white'
                                  : 'border border-slate-300 bg-white text-transparent'
                              }`}
                            >
                              <Check className="w-3.5 h-3.5 stroke-[3]" />
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="font-bold text-slate-900 truncate">{q.name}</span>
                                {q.isActive === false && (
                                  <span className="text-[9px] font-extrabold uppercase px-1.5 py-0.2 bg-amber-100 text-amber-800 rounded">
                                    Nonaktif Global
                                  </span>
                                )}
                                {q.isDefault && (
                                  <span className="text-[9px] font-extrabold uppercase px-1.5 py-0.2 bg-slate-100 text-slate-600 rounded">
                                    Default
                                  </span>
                                )}
                                {isPrimary && isSelected && (
                                  <span className="text-[9px] font-extrabold uppercase px-1.5 py-0.2 bg-indigo-100 text-indigo-700 rounded">
                                    Utama Sesi
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-500 truncate">
                                Merchant: <span className="font-medium text-slate-700">{q.merchantName}</span>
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
                                className="text-[10px] font-bold text-indigo-600 hover:underline px-1.5 py-0.5 rounded bg-white border border-indigo-200"
                              >
                                Jadikan Utama
                              </button>
                            )}
                            <span className={`text-xs font-semibold ${isSelected ? 'text-indigo-600' : 'text-slate-400'}`}>
                              {isSelected ? 'Dipakai' : 'Lewati'}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="p-3 bg-white rounded-xl border border-slate-200 text-xs text-slate-600">
                    QRIS Host Aktif
                  </div>
                )}
              </div>
            )}

            {!hasQris && (
              <div className="flex items-center justify-between text-xs bg-amber-50 p-3 rounded-xl border border-amber-200 gap-2">
                <div className="min-w-0">
                  <span className="text-[10px] font-bold uppercase text-amber-800 tracking-wide block">
                    Belum Ada QRIS Tersimpan
                  </span>
                  <p className="text-[11px] text-amber-700 mt-0.5">
                    Upload gambar QRIS milikmu agar teman bisa scan langsung
                  </p>
                </div>
                {onOpenPaymentSettings && (
                  <button
                    type="button"
                    onClick={onOpenPaymentSettings}
                    className="text-xs font-bold text-amber-900 bg-amber-200/90 hover:bg-amber-300 px-3 py-1.5 rounded-lg transition-colors shrink-0 flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Masukkan QRIS</span>
                  </button>
                )}
              </div>
            )}
          </div>
          {/* Status & Quick Action Buttons */}
          <div className="bg-indigo-50/70 border border-indigo-100 rounded-xl p-3 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-indigo-900">
                {totalActive} dari {totalAvailable} metode aktif
              </span>
              {totalActive === 0 && (
                <span className="text-[10px] font-semibold text-amber-700 bg-amber-100/90 px-1.5 py-0.5 rounded">
                  Belum ada yang dipilih
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={handleSelectAll}
                className="text-[11px] font-bold text-indigo-700 hover:bg-indigo-100/70 px-2 py-1 rounded-lg transition-colors"
              >
                Pilih Semua
              </button>
              <span className="text-indigo-200">•</span>
              <button
                type="button"
                onClick={handleSelectOnlyDefault}
                className="text-[11px] font-bold text-indigo-700 hover:bg-indigo-100/70 px-2 py-1 rounded-lg transition-colors"
              >
                Hanya Default
              </button>
              <span className="text-indigo-200">•</span>
              <button
                type="button"
                onClick={handleClearAll}
                className="text-[11px] font-bold text-slate-500 hover:text-rose-600 hover:bg-rose-50 px-2 py-1 rounded-lg transition-colors"
              >
                Kosongkan
              </button>
            </div>
          </div>

          {/* Section: Bank Accounts */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-slate-700">
                <Building className="w-4 h-4 text-indigo-600" />
                <span>Rekening Bank Tersimpan ({allBanks.length})</span>
              </div>
            </div>

            {allBanks.length === 0 ? (
              <div className="p-3.5 bg-slate-50 border border-dashed border-slate-200 rounded-xl text-xs text-slate-500 text-center">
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
                          ? 'border-indigo-500 bg-indigo-50/40 ring-1 ring-indigo-500/20 shadow-2xs'
                          : 'border-slate-200 bg-white hover:border-slate-300 opacity-70 hover:opacity-100'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 transition-colors ${
                            isChecked
                              ? 'bg-indigo-600 text-white'
                              : 'border border-slate-300 bg-white text-transparent'
                          }`}
                        >
                          <Check className="w-3.5 h-3.5 stroke-[3]" />
                        </div>

                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-black text-indigo-950 bg-white px-2 py-0.5 rounded border border-slate-200">
                              {bank.bankName}
                            </span>
                            <span className="font-mono font-bold text-slate-900 text-xs truncate">
                              {bank.accountNumber}
                            </span>
                            {bank.isDefault && (
                              <span className="text-[9px] font-extrabold uppercase bg-amber-100 text-amber-800 px-1.5 py-0.2 rounded">
                                Default
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                            a.n. {bank.accountHolder}
                          </div>
                        </div>
                      </div>

                      <span
                        className={`text-xs font-semibold shrink-0 ${
                          isChecked ? 'text-indigo-600' : 'text-slate-400'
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
              <div className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-slate-700">
                <Wallet className="w-4 h-4 text-emerald-600" />
                <span>E-Wallet Tersimpan ({allWallets.length})</span>
              </div>
            </div>

            {allWallets.length === 0 ? (
              <div className="p-3.5 bg-slate-50 border border-dashed border-slate-200 rounded-xl text-xs text-slate-500 text-center">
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
                          ? 'border-emerald-500 bg-emerald-50/40 ring-1 ring-emerald-500/20 shadow-2xs'
                          : 'border-slate-200 bg-white hover:border-slate-300 opacity-70 hover:opacity-100'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 transition-colors ${
                            isChecked
                              ? 'bg-emerald-600 text-white'
                              : 'border border-slate-300 bg-white text-transparent'
                          }`}
                        >
                          <Check className="w-3.5 h-3.5 stroke-[3]" />
                        </div>

                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-black text-emerald-950 bg-white px-2 py-0.5 rounded border border-slate-200">
                              {wallet.walletType}
                            </span>
                            <span className="font-mono font-bold text-slate-900 text-xs truncate">
                              {wallet.accountNumber}
                            </span>
                            {wallet.isDefault && (
                              <span className="text-[9px] font-extrabold uppercase bg-amber-100 text-amber-800 px-1.5 py-0.2 rounded">
                                Default
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                            a.n. {wallet.accountHolder}
                          </div>
                        </div>
                      </div>

                      <span
                        className={`text-xs font-semibold shrink-0 ${
                          isChecked ? 'text-emerald-600' : 'text-slate-400'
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
                className="w-full py-2.5 px-3 rounded-xl border border-dashed border-indigo-200 text-indigo-700 bg-indigo-50/40 hover:bg-indigo-50 active:bg-indigo-100 text-xs font-bold transition-colors flex items-center justify-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Tambah / Kelola Rekening & E-Wallet Baru di Pengaturan</span>
              </button>
            </div>
          )}

          {/* Live Preview Box */}
          <div className="bg-slate-900 text-slate-200 rounded-xl p-3.5 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                <CreditCard className="w-3 h-3 text-indigo-400" />
                Preview Teks Rekening di Tagihan Sesi Ini
              </span>
              {previewFormattedText && (
                <button
                  type="button"
                  onClick={handleCopyPreview}
                  className="text-[10px] text-indigo-300 hover:text-white flex items-center gap-1 transition-colors"
                >
                  {copiedText ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedText ? 'Tersalin' : 'Salin'}</span>
                </button>
              )}
            </div>

            <div className="font-mono text-xs text-slate-100 leading-relaxed break-words bg-slate-950/60 p-2.5 rounded-lg border border-slate-800">
              {previewFormattedText || (
                <span className="text-slate-500 italic font-sans text-xs">
                  (Tidak ada metode transfer bank/ewallet yang dipilih untuk sesi ini)
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Modal Footer */}
        <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50 flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-bold text-slate-600 hover:text-slate-800 hover:bg-slate-200/60 rounded-xl transition-colors"
          >
            Batal
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white text-xs font-bold rounded-xl shadow-xs transition-all flex items-center gap-1.5"
          >
            <CheckCircle2 className="w-4 h-4 text-indigo-200" />
            <span>Terapkan ({totalActive} Metode)</span>
          </button>
        </div>
      </div>
    </div>
  );
};
