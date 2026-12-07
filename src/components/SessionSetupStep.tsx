import React, { useState, useMemo, useRef, useEffect, Suspense, lazy } from 'react';
import { Sparkles, MapPin, Calendar, DollarSign, ArrowRight, CreditCard, Building, Wallet, SlidersHorizontal, QrCode, ChevronDown } from 'lucide-react';
import { BillSession, CurrencyCode } from '../types';
import { StorageService } from '../services/storage';
import { formatCurrency, parseCurrencyInput } from '../utils/currency';
import { PerfProfiler } from '../utils/perfInstrumentation';
import { useSafeAutoFocus } from '../utils/safeAutoFocus';

const SessionPaymentMethodsModal = lazy(() =>
  import('./SessionPaymentMethodsModal').then((m) => ({ default: m.SessionPaymentMethodsModal }))
);

interface SessionSetupStepProps {
  initialSession: Partial<BillSession>;
  onSave: (data: {
    name: string;
    location?: string;
    date: string;
    currency: CurrencyCode;
    memberGlobalDiscounts?: Record<string, number>;
    selectedBankAccountIds?: string[];
    selectedEWalletIds?: string[];
    includeQris?: boolean;
  }) => void;
  onCancel: () => void;
  onOpenPaymentSettings?: () => void;
}

const POPULAR_EMOJIS = ['🍜', '🍕', '☕', '🍔', '🍣', '🥩', '🍻', '🍰', '🎉'];

const CURRENCIES: { code: CurrencyCode; label: string; symbol: string }[] = [
  { code: 'IDR', label: 'IDR (Indonesian Rupiah)', symbol: 'Rp' },
  { code: 'USD', label: 'USD (US Dollar)', symbol: '$' },
  { code: 'SGD', label: 'SGD (Singapore Dollar)', symbol: 'S$' },
  { code: 'MYR', label: 'MYR (Malaysian Ringgit)', symbol: 'RM' },
  { code: 'EUR', label: 'EUR (Euro)', symbol: '€' },
];

export const SessionSetupStep: React.FC<SessionSetupStepProps> = ({
  initialSession,
  onSave,
  onCancel,
  onOpenPaymentSettings,
}) => {
  PerfProfiler.recordRender('SessionSetupStep');
  const nameInputRef = useRef<HTMLInputElement>(null);
  useSafeAutoFocus(nameInputRef, true);

  useEffect(() => {
    PerfProfiler.markSetupMounted();
    // Preload MembersStep chunk gently during idle so Step 1 -> Step 2 is instant
    const timer = setTimeout(() => {
      import('./MembersStep').catch(() => {});
    }, 350);
    return () => clearTimeout(timer);
  }, []);
  const [name, setName] = useState(initialSession.name || '');
  const [location, setLocation] = useState(initialSession.location || '');
  const [date, setDate] = useState(
    initialSession.date || new Date().toISOString().split('T')[0]
  );
  const [currency, setCurrency] = useState<CurrencyCode>(
    (initialSession.currency as CurrencyCode) || 'IDR'
  );
  const sessionMembers = initialSession.members || [];
  const [memberGlobalDiscounts, setMemberGlobalDiscounts] = useState<Record<string, number>>(() => {
    const cleaned: Record<string, number> = {};
    if (initialSession.memberGlobalDiscounts) {
      for (const [mId, val] of Object.entries(initialSession.memberGlobalDiscounts)) {
        const num = Math.max(0, Number(val) || 0);
        if (num > 0) cleaned[mId] = num;
      }
    }
    return cleaned;
  });

  const [selectedBankIds, setSelectedBankIds] = useState<string[] | undefined>(
    initialSession.selectedBankAccountIds
  );
  const [selectedWalletIds, setSelectedWalletIds] = useState<string[] | undefined>(
    initialSession.selectedEWalletIds
  );
  const [includeQris, setIncludeQris] = useState<boolean>(() =>
    initialSession.includeQris !== undefined
      ? initialSession.includeQris
      : Boolean(initialSession.merchantQrisPayload || StorageService.getDefaultQris())
  );
  const [showPaymentModal, setShowPaymentModal] = useState(false);

  // Compute active methods preview only when payment selection props change (not on name/location typing)
  const previewSession: Partial<BillSession> = useMemo(
    () => ({
      ...initialSession,
      selectedBankAccountIds: selectedBankIds,
      selectedEWalletIds: selectedWalletIds,
      includeQris,
    }),
    [initialSession, selectedBankIds, selectedWalletIds, includeQris]
  );
  const resolvedPayments = useMemo(
    () => StorageService.resolveSessionPaymentMethods(previewSession),
    [previewSession]
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSave({
      name: name.trim(),
      location: location.trim() || undefined,
      date,
      currency,
      ...(sessionMembers.length > 0 ? { memberGlobalDiscounts } : {}),
      selectedBankAccountIds: selectedBankIds,
      selectedEWalletIds: selectedWalletIds,
      includeQris,
    });
  };

  const handleSaveMethods = (bankIds: string[], walletIds: string[], incQris?: boolean) => {
    setSelectedBankIds(bankIds);
    setSelectedWalletIds(walletIds);
    if (incQris !== undefined) {
      setIncludeQris(incQris);
    }
  };

  const handleAppendEmoji = (emoji: string) => {
    if (!name.includes(emoji)) {
      setName((prev) => (prev ? `${prev} ${emoji}` : emoji));
    }
  };

  return (
    <div className="max-w-xl mx-auto px-4 py-6 sm:py-8 space-y-6">
      {/* Header */}
      <div>
        <div className="text-[10px] uppercase font-bold tracking-wider text-indigo-600 mb-1">
          Step 1 of 4 • Session Details
        </div>
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
          Create Split Bill
        </h1>
        <p className="text-sm text-slate-500 mt-1">
          Name your session. Multiple receipts and participants will be linked to this split.
        </p>
      </div>

      <form onSubmit={handleSubmit} className="bg-white p-6 rounded-xl border border-slate-200 shadow-xs space-y-5">
        {/* Session Name */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label htmlFor="session-name-input" className="block text-xs font-bold uppercase tracking-wider text-slate-600">
              Session Name
            </label>
            <span className="text-[11px] font-semibold text-indigo-600 flex items-center gap-1">
              <Sparkles className="w-3 h-3" />
              Otomatis terisi dari foto struk
            </span>
          </div>
          <div className="relative">
            <input
              ref={nameInputRef}
              id="session-name-input"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Kosongkan untuk otomatis dari nama resto di struk, atau ketik nama sesi..."
              className="w-full px-4 py-2.5 bg-white border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-all text-sm sm:text-base font-medium"
            />
          </div>
          <p className="text-[11px] text-slate-500 leading-relaxed">
            Jika dikosongkan, nama sesi otomatis diisi nama restoran / merchant saat foto struk diambil.
          </p>

          {/* Emoji Quick Picker */}
          <div className="flex items-center gap-1.5 flex-wrap pt-1">
            <span className="text-xs text-slate-400 font-medium mr-1">Quick icon:</span>
            {POPULAR_EMOJIS.map((emoji) => (
              <button
                type="button"
                key={emoji}
                onClick={() => handleAppendEmoji(emoji)}
                className="w-7 h-7 rounded-md bg-slate-100 hover:bg-slate-200 active:scale-95 text-sm flex items-center justify-center transition-all"
              >
                {emoji}
              </button>
            ))}
          </div>
        </div>

        {/* Location (Optional) */}
        <div className="space-y-1.5">
          <label htmlFor="session-location-input" className="block text-xs font-bold uppercase tracking-wider text-slate-600">
            Location / Restaurant <span className="text-slate-400 font-normal lowercase">(optional)</span>
          </label>
          <div className="relative">
            <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
              <MapPin className="w-4 h-4" />
            </div>
            <input
              id="session-location-input"
              type="text"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder="e.g. Ippudo Senayan City"
              className="w-full pl-9 pr-4 py-2 bg-white border border-slate-200 rounded-lg text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-all"
            />
          </div>
        </div>

        {/* Date & Currency Row */}
        <div className="date-currency-row">
          <div>
            <label
              htmlFor="session-date-input"
              className="block text-xs font-bold uppercase tracking-wider text-slate-600 leading-4 mb-2"
            >
              Date
            </label>
            <div className="date-currency-field-wrap">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                <Calendar className="w-4 h-4 shrink-0" />
              </div>
              <input
                id="session-date-input"
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="date-currency-control h-11 pl-9 pr-3 py-0 bg-white border border-slate-200 rounded-lg text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-all"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="session-currency-select"
              className="block text-xs font-bold uppercase tracking-wider text-slate-600 leading-4 mb-2"
            >
              Currency
            </label>
            <div className="date-currency-field-wrap">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                <DollarSign className="w-4 h-4 shrink-0" />
              </div>
              <select
                id="session-currency-select"
                value={currency}
                onChange={(e) => setCurrency(e.target.value as CurrencyCode)}
                className="date-currency-control h-11 pl-9 pr-9 py-0 bg-white border border-slate-200 rounded-lg text-sm text-slate-900 font-medium truncate focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-all"
              >
                {CURRENCIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label}
                  </option>
                ))}
              </select>
              <div className="absolute inset-y-0 right-0 pr-3 flex items-center pointer-events-none text-slate-400">
                <ChevronDown className="w-4 h-4 shrink-0" />
              </div>
            </div>
          </div>
        </div>

        {/* Per-Member Total-Bill Discount (when editing an existing session with members) */}
        {sessionMembers.length > 0 && (
          <div className="p-4 bg-rose-50/40 border border-rose-200/80 rounded-xl space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-700">
                Diskon Total Semua Bill (Per Orang){' '}
                <span className="text-slate-400 font-normal lowercase">(opsional)</span>
              </span>
              {Object.values<number>(memberGlobalDiscounts).some((v) => Number(v) > 0) && (
                <span className="text-[11px] font-bold text-rose-600">
                  -{formatCurrency(
                    Object.values<number>(memberGlobalDiscounts).reduce<number>((s, v) => s + (Number(v) || 0), 0),
                    currency
                  )}
                </span>
              )}
            </div>
            <div className="space-y-2">
              {sessionMembers.map((m) => {
                const val = memberGlobalDiscounts[m.id] || 0;
                return (
                  <div key={m.id} className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-800 truncate">{m.name}</span>
                    <div className="relative flex items-center shrink-0">
                      <span className="absolute left-2.5 text-[11px] font-bold text-rose-600 pointer-events-none">
                        -{CURRENCIES.find((c) => c.code === currency)?.symbol || currency}
                      </span>
                      <input
                        type="text"
                        inputMode={currency === 'IDR' ? 'numeric' : 'decimal'}
                        value={
                          val > 0
                            ? currency === 'IDR'
                              ? val.toLocaleString('id-ID')
                              : String(val)
                            : ''
                        }
                        onChange={(e) => {
                          const next = Math.max(0, parseCurrencyInput(e.target.value, currency));
                          setMemberGlobalDiscounts((prev) => {
                            if (next === 0) {
                              const copy = { ...prev };
                              delete copy[m.id];
                              return copy;
                            }
                            return { ...prev, [m.id]: next };
                          });
                        }}
                        placeholder="0"
                        className="w-32 pl-9 pr-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-bold text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 text-right"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
            <p className="text-[11px] text-slate-500 leading-relaxed">
              Mengurangi total akhir masing-masing orang di semua struk (di luar diskon per struk).
            </p>
          </div>
        )}

        {/* Payment Methods Selection for this Session */}
        <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <CreditCard className="w-4 h-4 text-indigo-600" />
              <span className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                Rekening / E-Wallet Sesi Ini
              </span>
              {resolvedPayments.isCustomSelection ? (
                <span className="text-[10px] font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded-md">
                  Kustom ({resolvedPayments.bankAccounts.length + resolvedPayments.eWallets.length} Dipilih)
                </span>
              ) : (
                <span className="text-[10px] font-semibold text-slate-500 bg-white border border-slate-200 px-2 py-0.5 rounded-md">
                  Semua ({resolvedPayments.bankAccounts.length + resolvedPayments.eWallets.length} Akun)
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowPaymentModal(true)}
              className="px-2.5 py-1 text-xs font-bold text-indigo-600 hover:text-indigo-700 bg-white border border-slate-200 hover:border-indigo-300 rounded-lg transition-colors flex items-center gap-1"
            >
              <SlidersHorizontal className="w-3 h-3" />
              <span>Pilih Metode</span>
            </button>
          </div>

          <p className="text-[11px] text-slate-500">
            Tentukan rekening dan e-wallet mana saja yang akan dicantumkan pada tagihan sesi ini.
          </p>

          <div className="flex items-center gap-1.5 flex-wrap pt-1">
            {resolvedPayments.hasQris ? (
              <button
                type="button"
                onClick={() => setIncludeQris(!includeQris)}
                className={`inline-flex items-center gap-1 border rounded-md px-2 py-0.5 text-xs font-semibold transition-colors ${
                  includeQris
                    ? 'bg-indigo-50 border-indigo-200 text-indigo-700 hover:bg-indigo-100'
                    : 'bg-slate-100 border-slate-200 text-slate-400 line-through'
                }`}
                title={includeQris ? 'Klik untuk nonaktifkan QRIS di sesi ini' : 'Klik untuk aktifkan QRIS di sesi ini'}
              >
                <QrCode className="w-3 h-3 text-indigo-600" />
                <span>QRIS: {includeQris ? 'Aktif' : 'Off'}</span>
              </button>
            ) : (
              onOpenPaymentSettings && (
                <button
                  type="button"
                  onClick={onOpenPaymentSettings}
                  className="inline-flex items-center gap-1 bg-amber-50 border border-amber-200 hover:bg-amber-100 text-amber-800 rounded-md px-2 py-0.5 text-xs font-semibold transition-colors"
                  title="Upload QRIS"
                >
                  <QrCode className="w-3 h-3 text-amber-600" />
                  <span>+ Masukkan QRIS</span>
                </button>
              )
            )}

            {resolvedPayments.bankAccounts.map((b) => (
              <span
                key={b.id}
                className="inline-flex items-center gap-1 bg-white border border-slate-200 rounded-md px-2 py-0.5 text-xs text-slate-800"
              >
                <Building className="w-3 h-3 text-indigo-600" />
                <span className="font-semibold text-slate-900">{b.bankName}</span>
                <span className="text-slate-500 text-[10px]">({b.accountNumber})</span>
              </span>
            ))}
            {resolvedPayments.eWallets.map((w) => (
              <span
                key={w.id}
                className="inline-flex items-center gap-1 bg-white border border-slate-200 rounded-md px-2 py-0.5 text-xs text-slate-800"
              >
                <Wallet className="w-3 h-3 text-emerald-600" />
                <span className="font-semibold text-slate-900">{w.walletType}</span>
                <span className="text-slate-500 text-[10px]">({w.accountNumber})</span>
              </span>
            ))}
            {resolvedPayments.bankAccounts.length === 0 && resolvedPayments.eWallets.length === 0 && (
              <span className="text-xs text-amber-600 italic">
                Belum ada rekening/e-wallet dipilih (atau belum tersimpan)
              </span>
            )}
          </div>
        </div>

        {/* Buttons */}
        <div className="pt-4 flex items-center justify-between gap-3 border-t border-slate-100">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 text-sm font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors"
          >
            Cancel
          </button>

          <button
            id="session-setup-continue-btn"
            type="submit"
            className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white font-medium text-sm rounded-lg shadow-sm transition-all flex items-center gap-2"
          >
            <span>Continue to Members</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </form>

      {/* Modal for choosing payment methods for this session */}
      {showPaymentModal && (
        <Suspense fallback={null}>
          <SessionPaymentMethodsModal
            isOpen={showPaymentModal}
            session={previewSession}
            onClose={() => setShowPaymentModal(false)}
            onSave={handleSaveMethods}
            onOpenPaymentSettings={onOpenPaymentSettings}
          />
        </Suspense>
      )}
    </div>
  );
};
