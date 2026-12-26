import React, { useState, useEffect, Suspense, lazy } from 'react';
import { Plus, Trash2, ArrowRight, ArrowLeft, Percent, Calculator, Store, AlertCircle, Check, Tag, ChevronDown, Users, Sparkles, HelpCircle, Info, ShieldAlert, FileText, Calendar, ArrowRightLeft } from 'lucide-react';
import {
  Receipt,
  ReceiptItem,
  FeeDistributionMethod,
  Member,
  ReceiptCharge,
  ChargeCategory,
  ChargeType,
  ItemDiscountEntry,
  ItemDiscountOcrStatus,
} from '../types';
import {
  getItemDiscountEntries,
  getItemDiscountTotal,
  getItemGrossTotal,
  getReceiptEffectiveCharges,
  moveReceiptItemDiscount,
  normalizeReceiptItemDiscounts,
  reconcileReceiptDiscounts,
} from '../services/calculationEngine';
import { formatCurrency, parseCurrencyInput } from '../utils/currency';

const ReceiptPhotoModal = lazy(() =>
  import('./ReceiptPhotoModal').then((m) => ({ default: m.ReceiptPhotoModal }))
);

const CHARGE_CATEGORY_CONFIG: Record<
  ChargeCategory,
  { label: string; defaultType: ChargeType; badgeBg: string; badgeText: string }
> = {
  tax: {
    label: 'Pajak (PB1 / PPN / Tax)',
    defaultType: 'charge',
    badgeBg: 'bg-warn-soft border-warn-line',
    badgeText: 'text-warn',
  },
  service_charge: {
    label: 'Service Charge (SC / Fee)',
    defaultType: 'charge',
    badgeBg: 'bg-brand-soft border-brand-line',
    badgeText: 'text-brand-ink',
  },
  discount: {
    label: 'Diskon / Voucher / Promo (-)',
    defaultType: 'discount',
    badgeBg: 'bg-danger-soft border-danger-line',
    badgeText: 'text-danger',
  },
  additional_fee: {
    label: 'Biaya Tambahan (Packaging / Ongkir / Admin)',
    defaultType: 'charge',
    badgeBg: 'bg-brand-soft border-brand-line',
    badgeText: 'text-brand-ink',
  },
  rounding: {
    label: 'Pembulatan (Rounding)',
    defaultType: 'charge',
    badgeBg: 'bg-raised',
    badgeText: 'text-ink-soft',
  },
  other_charge: {
    label: 'Biaya Lainnya (Other Charge)',
    defaultType: 'charge',
    badgeBg: 'bg-success-soft border-success-line',
    badgeText: 'text-success',
  },
};

interface ReceiptReviewStepProps {
  initialReceipt: Receipt;
  members?: Member[];
  sessionId?: string;
  ownerUid?: string;
  shareToken?: string;
  receiptIndex?: number;
  onSaveReceipt: (receipt: Receipt) => void;
  onUpdateReceipt?: (receipt: Receipt) => void;
  onBack: () => void;
}

export const ReceiptReviewStep: React.FC<ReceiptReviewStepProps> = ({
  initialReceipt,
  members = [],
  sessionId,
  ownerUid,
  shareToken,
  receiptIndex,
  onSaveReceipt,
  onUpdateReceipt,
  onBack,
}) => {
  const initialMerchant = (initialReceipt.merchantName || '').trim();
  const initialName = (initialReceipt.name || '').trim();

  // Check if current label matches merchant or is a generic default
  const isGenericInitialLabel =
    !initialName ||
    initialName.startsWith('Struk #') ||
    initialName.toLowerCase() === 'receipt' ||
    initialName === initialMerchant;

  const defaultMerchant = initialMerchant || 'Merchant';
  const defaultLabel =
    isGenericInitialLabel && initialMerchant && initialMerchant !== 'Resto / Merchant' && initialMerchant !== 'Merchant'
      ? initialMerchant
      : (initialName || defaultMerchant);

  const [merchantName, setMerchantName] = useState(defaultMerchant);
  const [receiptName, setReceiptName] = useState(defaultLabel);
  const [receiptDate, setReceiptDate] = useState(initialReceipt.date || '');
  const [paymentMethod, setPaymentMethod] = useState(initialReceipt.paymentMethod || '');
  const [isAutoSyncLabel, setIsAutoSyncLabel] = useState(isGenericInitialLabel || initialName === initialMerchant);

  const handleMerchantChange = (val: string) => {
    setMerchantName(val);
    if (isAutoSyncLabel) {
      setReceiptName(val);
    }
  };

  const handleReceiptNameChange = (val: string) => {
    setReceiptName(val);
    if (!val.trim() || val.trim().toLowerCase() === merchantName.trim().toLowerCase()) {
      setIsAutoSyncLabel(true);
    } else {
      setIsAutoSyncLabel(false);
    }
  };

  const [items, setItems] = useState<ReceiptItem[]>(initialReceipt.items || []);
  // Dynamic charges state initialized with effective charges (supporting legacy receipts seamlessly)
  const [charges, setCharges] = useState<ReceiptCharge[]>(() => getReceiptEffectiveCharges(initialReceipt));

  const [memberDiscounts, setMemberDiscounts] = useState<Record<string, number>>(
    initialReceipt.memberDiscounts || {}
  );
  const [showPersonalDiscountSection, setShowPersonalDiscountSection] = useState(
    initialReceipt.memberDiscounts ? Object.values(initialReceipt.memberDiscounts).some((v) => Number(v) > 0) : false
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [showReceiptPhotoModal, setShowReceiptPhotoModal] = useState(false);
  const [receiptMediaState, setReceiptMediaState] = useState<{
    hasReceiptImage?: boolean;
    scanImageStatus?: Receipt['scanImageStatus'];
  }>({
    hasReceiptImage: initialReceipt.hasReceiptImage,
    scanImageStatus: initialReceipt.scanImageStatus,
  });

  useEffect(() => {
    setReceiptMediaState({
      hasReceiptImage: initialReceipt.hasReceiptImage,
      scanImageStatus: initialReceipt.scanImageStatus,
    });
  }, [initialReceipt.id, initialReceipt.hasReceiptImage, initialReceipt.scanImageStatus]);

  const totalMemberDiscounts = Object.values(memberDiscounts).reduce<number>(
    (acc, v) => acc + (Number(v) || 0),
    0
  );

  // Auto calculate subtotal whenever items change (net of item-level discounts)
  const itemsGrossSubtotal = items.reduce((acc, item) => acc + getItemGrossTotal(item), 0);
  const itemsDiscountTotal = items.reduce((acc, item) => acc + getItemDiscountTotal(item), 0);
  const computedSubtotal = items.reduce((acc, item) => acc + (Number(item.totalPrice) || 0), 0);

  // Compute total non-inclusive charges and discounts
  const netAddedCharges = charges
    .filter((c) => !c.isInclusive && c.type === 'charge')
    .reduce((sum, c) => sum + (Number(c.amount) || 0), 0);

  const totalDiscounts = charges
    .filter((c) => c.type === 'discount' || c.category === 'discount')
    .reduce((sum, c) => sum + (Number(c.amount) || 0), 0);

  const totalAllDiscounts = itemsDiscountTotal + totalDiscounts + totalMemberDiscounts;

  const computedGrandTotal = Math.max(
    0,
    computedSubtotal + netAddedCharges - totalDiscounts - totalMemberDiscounts
  );

  const reconciliation = reconcileReceiptDiscounts({
    ...initialReceipt,
    items,
    charges,
    memberDiscounts,
    subtotal: computedSubtotal,
    grandTotal: computedGrandTotal,
  });

  const handleUpdateItem = (id: string, field: keyof ReceiptItem, value: any) => {
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        const entries = getItemDiscountEntries(item);
        const hasItemDiscounts = entries.length > 0;
        const updated: ReceiptItem = { ...item, [field]: value };

        if (field === 'quantity') {
          const q = Math.max(1, Number(value) || 1);
          updated.quantity = q;
          const gross = Math.round(q * (item.unitPrice || 0));
          if (hasItemDiscounts) {
            updated.grossTotalPrice = gross;
            return normalizeReceiptItemDiscounts(updated);
          }
          updated.totalPrice = gross;
        } else if (field === 'unitPrice') {
          const u = Math.max(0, Number(value) || 0);
          updated.unitPrice = u;
          const gross = Math.round((item.quantity || 1) * u);
          if (hasItemDiscounts) {
            updated.grossTotalPrice = gross;
            return normalizeReceiptItemDiscounts(updated);
          }
          updated.totalPrice = gross;
        } else if (field === 'grossTotalPrice') {
          const g = Math.max(0, Number(value) || 0);
          updated.grossTotalPrice = g;
          updated.unitPrice = Math.round(g / Math.max(1, item.quantity || 1));
          if (hasItemDiscounts) {
            return normalizeReceiptItemDiscounts(updated);
          }
          updated.totalPrice = g;
        } else if (field === 'totalPrice') {
          const tot = Math.max(0, Number(value) || 0);
          updated.totalPrice = tot;
          updated.unitPrice = Math.round(tot / Math.max(1, item.quantity || 1));
        }
        return updated;
      })
    );
  };

  const handleAddItemDiscount = (itemId: string) => {
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== itemId) return item;
        const currentGross = getItemGrossTotal(item);
        const existingEntries = getItemDiscountEntries(item);
        const newEntry: ItemDiscountEntry = {
          id: `disc_${Date.now()}_${existingEntries.length + 1}`,
          name: '',
          amount: 0,
          source: 'item_promo',
          ocrStatus: 'identified',
        };
        return normalizeReceiptItemDiscounts({
          ...item,
          grossTotalPrice: currentGross,
          discountEntries: [...existingEntries, newEntry],
        });
      })
    );
  };

  const handleUpdateItemDiscount = (
    itemId: string,
    discountId: string,
    patch: Partial<ItemDiscountEntry>
  ) => {
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== itemId) return item;
        const currentGross = getItemGrossTotal(item);
        const updatedEntries = getItemDiscountEntries(item).map((entry) => {
          if (entry.id !== discountId) return entry;
          const nextEntry: ItemDiscountEntry = { ...entry, ...patch };
          if (
            patch.percentage !== undefined &&
            patch.percentage !== null &&
            patch.amount === undefined &&
            currentGross > 0 &&
            (!entry.amount || entry.amount === 0)
          ) {
            nextEntry.amount = Math.round((currentGross * Number(patch.percentage)) / 100);
          }
          return nextEntry;
        });
        return normalizeReceiptItemDiscounts({
          ...item,
          grossTotalPrice: currentGross,
          discountEntries: updatedEntries,
        });
      })
    );
  };

  const handleDeleteItemDiscount = (itemId: string, discountId: string) => {
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== itemId) return item;
        const currentGross = getItemGrossTotal(item);
        const remaining = getItemDiscountEntries(item).filter((e) => e.id !== discountId);
        if (remaining.length === 0) {
          return normalizeReceiptItemDiscounts({
            ...item,
            grossTotalPrice: undefined,
            discountEntries: undefined,
            totalPrice: currentGross,
          });
        }
        return normalizeReceiptItemDiscounts({
          ...item,
          grossTotalPrice: currentGross,
          discountEntries: remaining,
        });
      })
    );
  };

  const handleMoveItemDiscount = (
    sourceItemId: string,
    discountId: string,
    targetItemId: string
  ) => {
    if (!targetItemId || sourceItemId === targetItemId) return;
    setItems((prev) => moveReceiptItemDiscount(prev, sourceItemId, discountId, targetItemId));
  };

  const handleAddItem = () => {
    const newItem: ReceiptItem = {
      id: `item_${Date.now()}_${items.length + 1}`,
      name: '',
      quantity: 1,
      unitPrice: 0,
      totalPrice: 0,
      allocations: [],
      confidence: 'high',
    };
    setItems((prev) => [...prev, newItem]);
  };

  const handleDeleteItem = (id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  };

  // Dynamic Charge Handlers
  const handleUpdateCharge = (id: string, field: keyof ReceiptCharge, value: any) => {
    setCharges((prev) =>
      prev.map((c) => {
        if (c.id !== id) return c;
        const updated = { ...c, [field]: value };
        // If category changed, align default type
        if (field === 'category') {
          const config = CHARGE_CATEGORY_CONFIG[value as ChargeCategory];
          if (config) {
            updated.type = config.defaultType;
          }
        }
        return updated;
      })
    );
  };

  const handleAddCharge = () => {
    const newCharge: ReceiptCharge = {
      id: `charge_${Date.now()}_${charges.length + 1}`,
      name: '',
      category: 'other_charge',
      type: 'charge',
      amount: 0,
      confidence: 'high',
      distributionMethod: 'proportional',
      isInclusive: false,
    };
    setCharges((prev) => [...prev, newCharge]);
  };

  const handleDeleteCharge = (id: string) => {
    setCharges((prev) => prev.filter((c) => c.id !== id));
  };

  // Quick preset helpers
  const handleQuickAddOrUpdateTax = (pct: number) => {
    const amount = Math.round((computedSubtotal * pct) / 100);
    const existingTaxIndex = charges.findIndex((c) => c.category === 'tax');
    if (existingTaxIndex >= 0) {
      setCharges((prev) =>
        prev.map((c, idx) =>
          idx === existingTaxIndex
            ? { ...c, name: `PB1 / Pajak (${pct}%)`, amount, isInclusive: false }
            : c
        )
      );
    } else {
      setCharges((prev) => [
        ...prev,
        {
          id: `charge_${Date.now()}_tax`,
          name: `PB1 / Pajak (${pct}%)`,
          category: 'tax',
          type: 'charge',
          amount,
          confidence: 'high',
          distributionMethod: 'proportional',
          isInclusive: false,
        },
      ]);
    }
  };

  const handleQuickAddOrUpdateService = (pct: number) => {
    const amount = Math.round((computedSubtotal * pct) / 100);
    const existingScIndex = charges.findIndex((c) => c.category === 'service_charge');
    if (existingScIndex >= 0) {
      setCharges((prev) =>
        prev.map((c, idx) =>
          idx === existingScIndex
            ? { ...c, name: `Service Charge (${pct}%)`, amount }
            : c
        )
      );
    } else {
      setCharges((prev) => [
        ...prev,
        {
          id: `charge_${Date.now()}_sc`,
          name: `Service Charge (${pct}%)`,
          category: 'service_charge',
          type: 'charge',
          amount,
          confidence: 'high',
          distributionMethod: 'proportional',
          isInclusive: false,
        },
      ]);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    const cleanedItems = items
      .filter((i) => i.name.trim() || i.totalPrice > 0 || getItemDiscountTotal(i) > 0)
      .map((i) => {
        const cleanedEntries = getItemDiscountEntries(i).filter(
          (e) => e.name.trim() || e.amount > 0 || e.ocrStatus !== 'identified'
        );
        const baseGross = getItemGrossTotal(i);
        return normalizeReceiptItemDiscounts({
          ...i,
          name: i.name.trim() || 'Untitled Item',
          ...(cleanedEntries.length > 0
            ? { grossTotalPrice: baseGross, discountEntries: cleanedEntries }
            : { discountEntries: undefined, grossTotalPrice: undefined, totalPrice: baseGross }),
        });
      });

    if (cleanedItems.length === 0) {
      setFormError('Mohon tambahkan minimal 1 item belanjaan untuk struk ini.');
      return;
    }
    setFormError(null);

    const finalMerchant = merchantName.trim() || 'Merchant';
    const finalReceiptName = receiptName.trim() || finalMerchant;

    // Filter and clean charges
    const cleanedCharges: ReceiptCharge[] = charges
      .filter((c) => c.name.trim() || c.amount > 0)
      .map((c) => ({
        ...c,
        name: c.name.trim() || 'Biaya Struk',
        amount: Math.abs(Number(c.amount) || 0),
        distributionMethod: c.distributionMethod || 'proportional',
      }));

    // Synchronize legacy fields for full backwards compatibility
    const synchedTax = cleanedCharges
      .filter((c) => c.category === 'tax' && !c.isInclusive)
      .reduce((sum, c) => sum + c.amount, 0);

    const synchedService = cleanedCharges
      .filter((c) => c.category === 'service_charge' && c.type === 'charge' && !c.isInclusive)
      .reduce((sum, c) => sum + c.amount, 0);

    const synchedDiscount = cleanedCharges
      .filter((c) => c.type === 'discount' || c.category === 'discount')
      .reduce((sum, c) => sum + c.amount, 0);

    const synchedAdditional = cleanedCharges
      .filter((c) => (c.category === 'additional_fee' || c.category === 'rounding' || c.category === 'other_charge') && c.type === 'charge' && !c.isInclusive)
      .reduce((sum, c) => sum + c.amount, 0);

    const updatedReceipt: Receipt = {
      ...initialReceipt,
      hasReceiptImage: receiptMediaState.hasReceiptImage ?? initialReceipt.hasReceiptImage,
      scanImageStatus: receiptMediaState.scanImageStatus ?? initialReceipt.scanImageStatus,
      merchantName: finalMerchant,
      name: finalReceiptName,
      date: receiptDate.trim() || initialReceipt.date,
      ...(paymentMethod.trim() ? { paymentMethod: paymentMethod.trim() } : {}),
      items: cleanedItems,
      subtotal: computedSubtotal,
      charges: cleanedCharges,
      tax: synchedTax,
      serviceCharge: synchedService,
      discount: synchedDiscount,
      memberDiscounts,
      additionalFees: synchedAdditional,
      grandTotal: computedGrandTotal,
      feeDistribution: initialReceipt.feeDistribution || 'proportional',
      discountDistribution: initialReceipt.discountDistribution || 'proportional',
      userContext: initialReceipt.userContext,
      aiInterpretations: initialReceipt.aiInterpretations,
    };

    onSaveReceipt(updatedReceipt);
  };

  const mergedVerifyNotes = Array.from(
    new Set([
      ...(initialReceipt.aiInterpretations?.validationWarnings || []),
      ...(initialReceipt.aiInterpretations?.fieldsToVerify || []),
      ...(initialReceipt.aiInterpretations?.unresolvedAmbiguities || []),
    ])
  ).filter(Boolean);

  const hasAiContext =
    initialReceipt.userContext ||
    (initialReceipt.aiInterpretations?.appliedInterpretations && initialReceipt.aiInterpretations.appliedInterpretations.length > 0) ||
    mergedVerifyNotes.length > 0;

  return (
    <div className="max-w-2xl mx-auto px-4 py-6 sm:py-8 space-y-6 pb-28">
      {/* Header */}
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0 flex-1">
          <div className="text-xs font-bold text-brand-ink mb-1">
            Langkah 4 • Review & Sesuaikan Struk
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-ink">
            Review Rincian Struk & Biaya
          </h1>
          <p className="text-sm text-muted mt-1">
            Periksa menu makanan, komponen biaya, pajak, dan diskon hasil deteksi AI. Anda dapat mengubah nominal atau kategori sebelum membagikan tagihan.
          </p>
        </div>

        {(receiptMediaState.hasReceiptImage || initialReceipt.imageUrl) && (
          <button
            type="button"
            onClick={() => setShowReceiptPhotoModal(true)}
            className="px-4 py-2.5 min-h-11 bg-raised hover:bg-raised active:bg-raised text-ink-soft border-2 font-bold text-xs sm:text-sm rounded-xl transition-colors flex items-center gap-2 shrink-0"
          >
            <FileText className="w-4 h-4 text-ink-soft shrink-0" />
            <span>Lihat Struk</span>
          </button>
        )}
      </div>

      {/* AI Contextual Interpretation & Warnings Banner */}
      {hasAiContext && (
        <div className="bg-brand-soft border border-brand-line rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 text-brand-ink font-bold text-sm">
              <Sparkles className="w-4 h-4 text-brand-ink shrink-0" />
              <span>
                Hasil Pemrosesan AI (
                {initialReceipt.aiInterpretations?.providerUsed
                  ? `${initialReceipt.aiInterpretations.providerUsed.toUpperCase()}${
                      initialReceipt.aiInterpretations.modelUsed
                        ? ` • ${initialReceipt.aiInterpretations.modelUsed}`
                        : ''
                    }`
                  : 'AI OCR'}
                )
              </span>
            </div>
            {initialReceipt.aiInterpretations?.requiresUserVerification && (
              <span className="px-2 py-0.5 rounded-md text-xs font-bold bg-warn-soft text-warn border border-warn-line">
                Perlu Konfirmasi Total / Item
              </span>
            )}
          </div>

          {initialReceipt.userContext && (
            <div className="bg-base/90 rounded-xl p-3 border border-brand-line text-xs text-ink-soft">
              <span className="font-bold text-brand-ink">Instruksi Pengguna: </span>
              <span className="italic font-medium">"{initialReceipt.userContext}"</span>
            </div>
          )}

          {initialReceipt.aiInterpretations?.appliedInterpretations &&
            initialReceipt.aiInterpretations.appliedInterpretations.length > 0 && (
              <div className="space-y-1">
                <div className="text-xs font-bold text-brand-ink">
                  Kaidah yang Diterapkan:
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {initialReceipt.aiInterpretations.appliedInterpretations.map((rule, idx) => (
                    <span
                      key={idx}
                      className="inline-flex items-center gap-1 px-2.5 py-1 bg-surface border border-brand-line text-brand-ink rounded-lg text-xs font-medium"
                    >
                      <Check className="w-3 h-3 text-success" />
                      <span>{rule}</span>
                    </span>
                  ))}
                </div>
              </div>
            )}

          {/* Validation Warnings, Uncertain Fields, or Ambiguities */}
          {mergedVerifyNotes.length > 0 && (
            <div className="bg-warn-soft border border-warn-line rounded-xl p-3 space-y-1.5">
              <div className="flex items-center gap-1.5 text-xs font-bold text-warn">
                <AlertCircle className="w-3.5 h-3.5 text-warn shrink-0" />
                <span>Peringatan / Catatan Verifikasi AI:</span>
              </div>
              <ul className="text-xs text-warn space-y-1 list-disc pl-5">
                {mergedVerifyNotes.map((note, idx) => (
                  <li key={`verify_note_${idx}`}>{note}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Merchant & Receipt Title Card */}
        <div className="bg-surface rounded-xl p-5 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-ink-soft mb-1.5">
                Nama Merchant / Resto
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-muted">
                  <Store className="w-4 h-4" />
                </div>
                <input
                  type="text"
                  value={merchantName}
                  onChange={(e) => handleMerchantChange(e.target.value)}
                  placeholder="Contoh: Kopi Kenangan / Resto Padang"
                  className="w-full pl-9 pr-3 py-2 bg-raised border border-line rounded-lg text-sm font-semibold text-ink focus:bg-surface focus:outline-none focus:ring-2 focus:ring-brand focus:border-brand transition-all"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-xs font-bold text-ink-soft">
                  Label Struk di Sesi
                </label>
                {isAutoSyncLabel ? (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-success">
                    <Check className="w-3 h-3" />
                    Otomatis dari merchant
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setIsAutoSyncLabel(true);
                      setReceiptName(merchantName);
                    }}
                    className="text-xs font-semibold text-brand-ink hover:text-brand-ink underline cursor-pointer"
                  >
                    Samakan dengan merchant
                  </button>
                )}
              </div>
              <input
                type="text"
                value={receiptName}
                onChange={(e) => handleReceiptNameChange(e.target.value)}
                placeholder="Contoh: Makanan Utama, Minuman, Snack"
                className="w-full px-3 py-2 bg-raised border border-line rounded-lg text-sm font-semibold text-ink focus:bg-surface focus:outline-none focus:ring-2 focus:ring-brand focus:border-brand transition-all"
              />
              <p className="text-xs text-muted mt-1">
                {isAutoSyncLabel
                  ? 'Nama merchant otomatis dijadikan label struk ini.'
                  : 'Label struk diubah secara kustom.'}
              </p>
            </div>
          </div>

          <div className="pt-2 border-t border-line grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="receipt-review-date-input"
                className="text-xs font-bold text-ink-soft flex items-center gap-1.5 shrink-0"
              >
                <Calendar className="w-3.5 h-3.5 text-muted" />
                <span>Tanggal Struk</span>
              </label>
              <input
                id="receipt-review-date-input"
                type="date"
                value={receiptDate}
                onChange={(e) => setReceiptDate(e.target.value)}
                className="px-3 py-1.5 bg-raised border border-line rounded-lg text-xs font-semibold text-ink focus:bg-surface focus:outline-none focus:ring-2 focus:ring-brand focus:border-brand transition-all"
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="receipt-review-payment-method-input"
                className="text-xs font-bold text-ink-soft shrink-0"
              >
                Metode Bayar
              </label>
              <input
                id="receipt-review-payment-method-input"
                type="text"
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
                placeholder="QRIS / Tunai / Debit"
                className="w-40 sm:w-44 px-3 py-1.5 bg-raised border border-line rounded-lg text-xs font-semibold text-ink focus:bg-surface focus:outline-none focus:ring-2 focus:ring-brand focus:border-brand transition-all"
              />
            </div>
          </div>
        </div>

        {/* ITEMS SECTION */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-muted">
              Daftar Menu & Makanan ({items.length})
            </span>
            <button
              type="button"
              onClick={handleAddItem}
              className="text-xs font-bold text-brand-ink hover:text-brand-ink flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Tambah Item</span>
            </button>
          </div>

          <div className="space-y-2">
            {items.map((item, index) => {
              const itemDiscounts = getItemDiscountEntries(item);
              const hasItemDiscounts = itemDiscounts.length > 0;
              const itemGross = getItemGrossTotal(item);
              const itemDiscTotal = getItemDiscountTotal(item);
              const hasUnverifiedDiscount = itemDiscounts.some((d) => d.ocrStatus !== 'identified' || d.amount <= 0);
              const needsReview =
                item.confidence === 'low' ||
                hasUnverifiedDiscount ||
                (Number(item.totalPrice) <= 0 && itemDiscTotal === 0) ||
                itemDiscTotal > itemGross;
              const otherItems = items.filter((other) => other.id !== item.id);

              return (
                <div
                  key={item.id}
                  className={`bg-surface border rounded-lg p-3 space-y-2 transition-colors ${
                    needsReview
                      ? 'border-warn-line bg-warn-soft hover:border-warn-line'
                      : 'border-line hover:border-line'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-muted">#{index + 1}</span>
                        <input
                          type="text"
                          value={item.name}
                          onChange={(e) => handleUpdateItem(item.id, 'name', e.target.value)}
                          placeholder="Nama Item (contoh: Nasi Goreng Spesial)"
                          className="font-semibold text-ink text-sm w-full bg-transparent border-none focus:outline-none focus:ring-1 focus:ring-brand rounded px-1 py-0.5"
                        />
                        {needsReview && (
                          <span className="shrink-0 text-xs font-bold px-2 py-0.5 rounded bg-warn-soft text-warn border border-warn-line">
                            Perlu Verifikasi
                          </span>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleDeleteItem(item.id)}
                      className="p-1 text-muted hover:text-danger rounded transition-colors cursor-pointer"
                      title="Hapus item"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Quantity, Unit Price, and Line Total (or Gross when item discounts exist) */}
                  <div className="grid grid-cols-12 gap-2 pt-1.5 border-t border-line items-center">
                    {/* Quantity */}
                    <div className="col-span-3 flex items-center gap-1">
                      <label className="text-xs text-muted font-medium">Qty:</label>
                      <input
                        type="number"
                        min="1"
                        value={item.quantity}
                        onChange={(e) =>
                          handleUpdateItem(item.id, 'quantity', Math.max(1, parseInt(e.target.value) || 1))
                        }
                        className="w-12 px-1.5 py-1 bg-raised border border-line rounded-md text-center text-xs font-bold text-ink focus:outline-none focus:ring-1 focus:ring-brand"
                      />
                    </div>

                    {/* Unit Price */}
                    <div className="col-span-4 flex items-center gap-1">
                      <label className="text-xs text-muted font-medium">@</label>
                      <input
                        type="text"
                        inputMode="numeric"
                        value={item.unitPrice ? item.unitPrice.toLocaleString('id-ID') : ''}
                        onChange={(e) =>
                          handleUpdateItem(item.id, 'unitPrice', parseCurrencyInput(e.target.value, initialReceipt.currency))
                        }
                        placeholder="0"
                        className="w-full px-2 py-1 bg-raised border border-line rounded-md text-xs font-semibold text-ink focus:outline-none focus:ring-1 focus:ring-brand"
                      />
                    </div>

                    {/* Gross (when item discounts exist) or Total Price */}
                    <div className="col-span-5 flex items-center justify-end gap-1">
                      <label className="text-xs text-muted font-medium">
                        {hasItemDiscounts ? 'Awal:' : '='}
                      </label>
                      <input
                        type="text"
                        inputMode="numeric"
                        value={
                          hasItemDiscounts
                            ? itemGross
                              ? itemGross.toLocaleString('id-ID')
                              : ''
                            : item.totalPrice
                              ? item.totalPrice.toLocaleString('id-ID')
                              : ''
                        }
                        onChange={(e) =>
                          handleUpdateItem(
                            item.id,
                            hasItemDiscounts ? 'grossTotalPrice' : 'totalPrice',
                            parseCurrencyInput(e.target.value, initialReceipt.currency)
                          )
                        }
                        placeholder="0"
                        className="w-24 px-2 py-1 bg-raised border border-line rounded-md text-right text-xs font-bold text-brand-ink focus:outline-none focus:ring-1 focus:ring-brand"
                      />
                    </div>
                  </div>

                  {/* Per-item Multi-Discount Editor (only expanded when item has >= 1 discounts; clean subtle "+ Diskon Item" button otherwise) */}
                  {hasItemDiscounts ? (
                    <div className="pt-2 border-t border-line space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-success flex items-center gap-1">
                          <Tag className="w-3 h-3 text-success" />
                          <span>Diskon Khusus Item ({itemDiscounts.length})</span>
                        </span>
                        <button
                          type="button"
                          onClick={() => handleAddItemDiscount(item.id)}
                          className="text-xs font-bold text-success hover:text-success flex items-center gap-0.5 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                          <span>Tambah Diskon</span>
                        </button>
                      </div>

                      <div className="space-y-1.5">
                        {itemDiscounts.map((entry) => {
                          const statusColor =
                            entry.ocrStatus === 'unclear'
                              ? 'border-danger-line bg-danger-soft'
                              : entry.ocrStatus === 'needs_verification'
                                ? 'border-warn-line bg-warn-soft'
                                : 'border-success-line bg-success-soft';
                          return (
                            <div
                              key={entry.id}
                              className={`p-2 rounded-lg border space-y-1.5 ${statusColor}`}
                            >
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="text"
                                  value={entry.name}
                                  onChange={(e) =>
                                    handleUpdateItemDiscount(item.id, entry.id, { name: e.target.value })
                                  }
                                  placeholder="Nama diskon (contoh: Item Promo, AEON Card Discount)"
                                  className="flex-1 min-w-0 px-2 py-1 bg-surface border border-line rounded text-xs font-semibold text-ink focus:outline-none focus:ring-1 focus:ring-success-line"
                                />
                                <div className="flex items-center gap-1 shrink-0">
                                  <span className="text-xs font-bold text-danger">-Rp</span>
                                  <input
                                    type="text"
                                    inputMode="numeric"
                                    value={entry.amount ? entry.amount.toLocaleString('id-ID') : ''}
                                    onChange={(e) =>
                                      handleUpdateItemDiscount(item.id, entry.id, {
                                        amount: parseCurrencyInput(e.target.value, initialReceipt.currency),
                                      })
                                    }
                                    placeholder="0"
                                    className="w-20 sm:w-24 px-2 py-1 bg-surface border border-danger-line rounded text-right text-xs font-bold text-danger focus:outline-none focus:ring-1 focus:ring-danger-line"
                                  />
                                </div>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteItemDiscount(item.id, entry.id)}
                                  className="p-1 text-muted hover:text-danger rounded transition-colors cursor-pointer"
                                  title="Hapus diskon item"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                                <div className="flex items-center gap-1">
                                  <span className="text-muted font-semibold">%</span>
                                  <input
                                    type="number"
                                    min="0"
                                    max="100"
                                    step="0.1"
                                    value={entry.percentage ?? ''}
                                    onChange={(e) => {
                                      const raw = e.target.value.trim();
                                      handleUpdateItemDiscount(item.id, entry.id, {
                                        percentage: raw === '' ? null : Math.max(0, Math.min(100, Number(raw) || 0)),
                                      });
                                    }}
                                    placeholder="-"
                                    className="w-12 px-1.5 py-0.5 bg-surface rounded text-center text-xs font-semibold text-ink"
                                  />
                                </div>

                                <select
                                  value={entry.source || 'item_promo'}
                                  onChange={(e) =>
                                    handleUpdateItemDiscount(item.id, entry.id, {
                                      source: e.target.value,
                                    })
                                  }
                                  className="px-1.5 py-0.5 bg-surface rounded text-xs font-semibold text-ink-soft"
                                  title="Sumber diskon"
                                >
                                  <option value="item_promo">Item Promo</option>
                                  <option value="aeon_card">AEON Card</option>
                                  <option value="member_card">Member Discount</option>
                                  <option value="voucher">Voucher</option>
                                  <option value="merchant_promo">Promo Merchant</option>
                                  <option value="other">Lainnya</option>
                                </select>

                                <select
                                  value={entry.ocrStatus || 'identified'}
                                  onChange={(e) =>
                                    handleUpdateItemDiscount(item.id, entry.id, {
                                      ocrStatus: e.target.value as ItemDiscountOcrStatus,
                                    })
                                  }
                                  className="px-1.5 py-0.5 bg-surface rounded text-xs font-semibold text-ink-soft"
                                  title="Status hasil OCR"
                                >
                                  <option value="identified">Teridentifikasi</option>
                                  <option value="needs_verification">Perlu Verifikasi</option>
                                  <option value="unclear">Belum Jelas</option>
                                </select>

                                {otherItems.length > 0 && (
                                  <select
                                    value=""
                                    onChange={(e) => {
                                      if (e.target.value) {
                                        handleMoveItemDiscount(item.id, entry.id, e.target.value);
                                      }
                                    }}
                                    className="px-1.5 py-0.5 bg-surface border border-brand-line text-brand-ink rounded text-xs font-semibold cursor-pointer ml-auto"
                                    title="Pindahkan diskon ini ke item lain"
                                  >
                                    <option value="">Pindah ke item...</option>
                                    {otherItems.map((other, oIdx) => (
                                      <option key={other.id} value={other.id}>
                                        #{items.findIndex((x) => x.id === other.id) + 1 || oIdx + 1}{' '}
                                        {(other.name || 'Item').slice(0, 24)}
                                      </option>
                                    ))}
                                  </select>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      <div className="flex items-center justify-between pt-1.5 border-t border-line text-xs">
                        <span className="text-danger font-semibold">
                          Total Diskon Item: -{formatCurrency(itemDiscTotal, initialReceipt.currency)}
                        </span>
                        <span className="font-bold text-ink">
                          Harga setelah diskon{' '}
                          <span className="text-brand-ink">
                            {formatCurrency(item.totalPrice, initialReceipt.currency)}
                          </span>
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="flex justify-end pt-0.5">
                      <button
                        type="button"
                        onClick={() => handleAddItemDiscount(item.id)}
                        className="text-xs font-semibold text-muted hover:text-success flex items-center gap-1 cursor-pointer transition-colors"
                      >
                        <Tag className="w-3 h-3" />
                        <span>+ Diskon Item</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <button
            type="button"
            onClick={handleAddItem}
            className="w-full py-2.5 border border-dashed border-line hover:border-brand rounded-lg text-xs font-bold text-ink-soft hover:text-brand-ink bg-surface hover:bg-brand-soft transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Tambah Item Lain</span>
          </button>
        </div>

        {/* DYNAMIC CHARGES SECTION (Fitur 1: Intelligent Charge Detection & Classification) */}
        <div className="bg-surface rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-line pb-3">
            <div>
              <h3 className="text-xs font-bold text-ink">
                Komponen Biaya & Potongan Struk ({charges.length})
              </h3>
              <p className="text-xs text-muted">
                Semua pajak, service charge, diskon, ongkir, packaging, atau biaya lainnya.
              </p>
            </div>
            <button
              type="button"
              onClick={handleAddCharge}
              className="px-2.5 py-1.5 bg-brand-soft hover:bg-brand-soft text-brand-ink border border-brand-line text-xs font-bold rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Tambah Biaya / Potongan</span>
            </button>
          </div>

          {/* Quick Presets for Common Charges */}
          <div className="flex items-center flex-wrap gap-1.5 bg-raised p-2.5 rounded-lg">
            <span className="text-xs font-bold text-muted mr-1">
              Preset Cepat:
            </span>
            <button
              type="button"
              onClick={() => handleQuickAddOrUpdateTax(10)}
              className="text-xs font-semibold px-2 py-0.5 bg-surface hover:bg-raised-2 rounded text-ink-soft transition-colors cursor-pointer"
            >
              + 10% PB1
            </button>
            <button
              type="button"
              onClick={() => handleQuickAddOrUpdateTax(11)}
              className="text-xs font-semibold px-2 py-0.5 bg-surface hover:bg-raised-2 rounded text-ink-soft transition-colors cursor-pointer"
            >
              + 11% PPN
            </button>
            <button
              type="button"
              onClick={() => handleQuickAddOrUpdateService(5)}
              className="text-xs font-semibold px-2 py-0.5 bg-surface hover:bg-raised-2 rounded text-ink-soft transition-colors cursor-pointer"
            >
              + 5% SC
            </button>
            <button
              type="button"
              onClick={() => handleQuickAddOrUpdateService(10)}
              className="text-xs font-semibold px-2 py-0.5 bg-surface hover:bg-raised-2 rounded text-ink-soft transition-colors cursor-pointer"
            >
              + 10% SC
            </button>
          </div>

          {/* Charges List */}
          {charges.length === 0 ? (
            <div className="py-4 text-center border border-dashed border-line rounded-lg text-muted text-xs">
              Belum ada komponen biaya atau diskon pada struk ini.
            </div>
          ) : (
            <div className="space-y-3">
              {charges.map((charge, idx) => {
                const isDiscount = charge.type === 'discount' || charge.category === 'discount';
                const catConfig = CHARGE_CATEGORY_CONFIG[charge.category] || CHARGE_CATEGORY_CONFIG.other_charge;

                return (
                  <div
                    key={charge.id}
                    className="p-3 bg-raised rounded-xl space-y-2 transition-colors"
                  >
                    {/* Row 1: Name and Amount */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex-1 min-w-0">
                        <input
                          type="text"
                          value={charge.name}
                          onChange={(e) => handleUpdateCharge(charge.id, 'name', e.target.value)}
                          placeholder="Nama Biaya (contoh: PB1 10%, Box Packaging, Diskon BCA)"
                          className="font-bold text-ink text-xs sm:text-sm w-full bg-transparent border-none focus:outline-none focus:ring-1 focus:ring-brand rounded px-1"
                        />
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className={`text-xs font-bold ${isDiscount ? 'text-danger' : 'text-ink-soft'}`}>
                          {isDiscount ? '-Rp' : 'Rp'}
                        </span>
                        <input
                          type="text"
                          inputMode="numeric"
                          value={charge.amount ? charge.amount.toLocaleString('id-ID') : ''}
                          onChange={(e) =>
                            handleUpdateCharge(
                              charge.id,
                              'amount',
                              parseCurrencyInput(e.target.value, initialReceipt.currency)
                            )
                          }
                          placeholder="0"
                          className={`w-24 sm:w-28 px-2 py-1 bg-surface border border-line rounded text-right text-xs font-bold focus:outline-none focus:ring-1 ${
                            isDiscount
                              ? 'text-danger focus:ring-danger-line border-danger-line'
                              : 'text-ink focus:ring-brand'
                          }`}
                        />
                        <button
                          type="button"
                          onClick={() => handleDeleteCharge(charge.id)}
                          className="p-1 text-muted hover:text-danger transition-colors cursor-pointer"
                          title="Hapus biaya"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Row 2: Category Selector and Distribution Method */}
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 pt-1.5 border-t border-line items-center text-xs">
                      {/* Category select */}
                      <div className="sm:col-span-6 flex items-center gap-1">
                        <label className="text-xs text-muted font-semibold shrink-0">Kategori:</label>
                        <select
                          value={charge.category}
                          onChange={(e) =>
                            handleUpdateCharge(charge.id, 'category', e.target.value as ChargeCategory)
                          }
                          className="w-full py-1 px-1.5 bg-surface border border-line rounded text-xs font-semibold text-ink focus:outline-none focus:ring-1 focus:ring-brand"
                        >
                          {Object.entries(CHARGE_CATEGORY_CONFIG).map(([key, cfg]) => (
                            <option key={key} value={key}>
                              {cfg.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* Distribution method toggle */}
                      <div className="sm:col-span-6 flex items-center justify-between sm:justify-end gap-1.5">
                        <label className="text-xs text-muted font-semibold shrink-0">Bagi:</label>
                        <div className="flex items-center gap-1 bg-surface p-0.5 rounded">
                          <button
                            type="button"
                            onClick={() => handleUpdateCharge(charge.id, 'distributionMethod', 'proportional')}
                            className={`px-1.5 py-0.5 rounded text-xs font-bold cursor-pointer transition-colors ${
                              charge.distributionMethod !== 'equal'
                                ? 'bg-brand text-white'
                                : 'text-ink-soft hover:text-ink'
                            }`}
                          >
                            Proporsional
                          </button>
                          <button
                            type="button"
                            onClick={() => handleUpdateCharge(charge.id, 'distributionMethod', 'equal')}
                            className={`px-1.5 py-0.5 rounded text-xs font-bold cursor-pointer transition-colors ${
                              charge.distributionMethod === 'equal'
                                ? 'bg-brand text-white'
                                : 'text-ink-soft hover:text-ink'
                            }`}
                          >
                            Bagi Rata
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Row 3: Inclusive toggle & Confidence / Notes */}
                    <div className="flex items-center justify-between flex-wrap gap-2 pt-1 text-xs">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer text-ink-soft hover:text-ink">
                        <input
                          type="checkbox"
                          checked={Boolean(charge.isInclusive)}
                          onChange={(e) => handleUpdateCharge(charge.id, 'isInclusive', e.target.checked)}
                          className="rounded border-line text-brand-ink focus:ring-brand w-3.5 h-3.5"
                        />
                        <span className="font-medium">
                          Harga sudah termasuk pajak/biaya ini (Tax Inc, tidak menambah total)
                        </span>
                      </label>

                      {charge.notes && (
                        <span className="text-xs text-muted italic">
                          Catatan AI: {charge.notes}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Diskon Per Orang Section */}
          {members && members.length > 0 && (
            <div className="pt-3 border-t border-danger-line">
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setShowPersonalDiscountSection(!showPersonalDiscountSection)}
                  className="flex items-center gap-1.5 text-xs font-bold text-danger hover:text-danger transition-colors cursor-pointer"
                >
                  <Tag className="w-3.5 h-3.5" />
                  <span>Diskon Khusus Per Orang (Voucher Pribadi)</span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 transition-transform duration-200 ${
                      showPersonalDiscountSection ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                <div className="flex items-center gap-2">
                  {totalMemberDiscounts > 0 ? (
                    <span className="text-xs font-bold text-danger bg-danger-soft px-2 py-0.5 rounded-md">
                      -{formatCurrency(totalMemberDiscounts, initialReceipt.currency)}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setShowPersonalDiscountSection(true)}
                      className="text-xs font-semibold text-brand-ink hover:underline cursor-pointer"
                    >
                      + Atur per orang
                    </button>
                  )}
                </div>
              </div>

              {showPersonalDiscountSection && (
                <div className="mt-2.5 p-2.5 bg-danger-soft rounded-xl border border-danger-line space-y-2">
                  <div className="flex items-center justify-between flex-wrap gap-1">
                    <p className="text-xs text-muted">
                      Diskon atau voucher tambahan khusus anggota tertentu:
                    </p>
                    {totalDiscounts > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          const perMember = Math.floor(totalDiscounts / members.length);
                          const updated: Record<string, number> = {};
                          members.forEach((m) => {
                            updated[m.id] = perMember;
                          });
                          // Remove the general discount charge so it's not double-counted
                          setCharges((prev) =>
                            prev.filter((c) => c.type !== 'discount' && c.category !== 'discount')
                          );
                          setMemberDiscounts(updated);
                        }}
                        className="text-xs font-bold text-danger hover:text-danger bg-danger-soft hover:bg-danger-soft px-2 py-0.5 rounded cursor-pointer transition-colors"
                        title="Bagi rata diskon struk umum langsung ke nominal diskon masing-masing anggota"
                      >
                        ⚡ Konversi Diskon Struk Jadi Bagi Rata Per Orang
                      </button>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    {members.map((m) => {
                      const mVal = memberDiscounts[m.id] || 0;
                      return (
                        <div
                          key={m.id}
                          className="flex items-center justify-between gap-2 p-1.5 bg-surface rounded-lg"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <div
                              className="w-5 h-5 rounded-full flex items-center justify-center text-xs font-bold text-white shrink-0"
                              style={{ backgroundColor: m.color || '#8A5A5E' }}
                            >
                              {m.name.charAt(0).toUpperCase()}
                            </div>
                            <span className="text-xs font-semibold text-ink truncate">
                              {m.name}
                            </span>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <span className="text-danger text-xs font-semibold">-Rp</span>
                            <input
                              type="text"
                              inputMode="numeric"
                              value={mVal ? mVal.toLocaleString('id-ID') : ''}
                              onChange={(e) => {
                                const val = parseCurrencyInput(e.target.value, initialReceipt.currency);
                                setMemberDiscounts((prev) => {
                                  if (val <= 0) {
                                    const copy = { ...prev };
                                    delete copy[m.id];
                                    return copy;
                                  }
                                  return { ...prev, [m.id]: val };
                                });
                              }}
                              placeholder="0"
                              className="w-24 px-1.5 py-0.5 bg-danger-soft border border-danger-line rounded text-right text-xs font-bold text-danger focus:outline-none focus:ring-1 focus:ring-danger-line"
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Subtotal & Fee Breakdown Summary */}
          <div className="pt-3 border-t border-line space-y-1.5 text-xs">
            {itemsDiscountTotal > 0 ? (
              <>
                <div className="flex items-center justify-between text-ink-soft">
                  <span>Subtotal Sebelum Diskon Item:</span>
                  <span className="font-semibold text-ink">
                    {formatCurrency(itemsGrossSubtotal, initialReceipt.currency)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-success font-medium">
                  <span>Total Diskon Item:</span>
                  <span className="font-bold">
                    -{formatCurrency(itemsDiscountTotal, initialReceipt.currency)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-ink-soft font-semibold">
                  <span>Subtotal Setelah Diskon Item:</span>
                  <span className="font-bold text-ink">
                    {formatCurrency(computedSubtotal, initialReceipt.currency)}
                  </span>
                </div>
              </>
            ) : (
              <div className="flex items-center justify-between text-ink-soft">
                <span>Subtotal Menu:</span>
                <span className="font-semibold text-ink">
                  {formatCurrency(computedSubtotal, initialReceipt.currency)}
                </span>
              </div>
            )}

            {netAddedCharges > 0 && (
              <div className="flex items-center justify-between text-ink-soft">
                <span>Total Biaya & Pajak Tambahan:</span>
                <span className="font-semibold text-ink">
                  +{formatCurrency(netAddedCharges, initialReceipt.currency)}
                </span>
              </div>
            )}

            {totalDiscounts > 0 && (
              <div className="space-y-0.5 bg-success-soft p-2 rounded-lg border border-success-line">
                <div className="flex items-center justify-between text-success font-medium">
                  <div className="flex items-center gap-1.5">
                    <span>Diskon Struk:</span>
                    <span className="text-xs font-bold bg-success-soft text-success px-1.5 py-0.2 rounded border border-success-line">
                      {charges.some((c) => (c.type === 'discount' || c.category === 'discount') && c.distributionMethod === 'equal')
                        ? 'Bagi Rata'
                        : 'Bagi Proporsional (%)'}
                    </span>
                  </div>
                  <span className="font-bold text-success">
                    -{formatCurrency(totalDiscounts, initialReceipt.currency)}
                  </span>
                </div>
                <div className="text-xs text-success leading-tight">
                  💡 Diskon ini otomatis dipotong dari tagihan tiap orang secara proporsional sesuai porsi/persentase pesanan mereka.
                </div>
              </div>
            )}

            {totalMemberDiscounts > 0 && (
              <div className="flex items-center justify-between text-danger">
                <span>Diskon Khusus Per Orang:</span>
                <span className="font-semibold">
                  -{formatCurrency(totalMemberDiscounts, initialReceipt.currency)}
                </span>
              </div>
            )}

            {totalAllDiscounts > 0 && (itemsDiscountTotal > 0 || totalDiscounts > 0 || totalMemberDiscounts > 0) && (
              <div className="flex items-center justify-between pt-1 border-t border-line text-danger font-bold">
                <span>Total Seluruh Diskon Struk Ini:</span>
                <span>-{formatCurrency(totalAllDiscounts, initialReceipt.currency)}</span>
              </div>
            )}
          </div>

          {/* GRAND TOTAL ROW */}
          <div className="pt-3 border-t-2 border-line flex items-center justify-between">
            <span className="text-sm font-bold text-ink">Grand Total</span>
            <span className="text-xl font-bold text-brand-ink">
              {formatCurrency(computedGrandTotal, initialReceipt.currency)}
            </span>
          </div>

          {reconciliation.hasMismatch && (
            <div className="mt-3 p-3 bg-warn-soft border border-warn-line text-warn text-xs rounded-xl space-y-1">
              <div className="font-bold flex items-center gap-1.5">
                <AlertCircle className="w-4 h-4 text-warn shrink-0" />
                <span>Total Tercetak Struk Berbeda dengan Total Hitung Sistem</span>
              </div>
              <p className="text-xs text-warn">
                {reconciliation.printedGrandTotal !== undefined &&
                  `Total tercetak pada struk: ${formatCurrency(reconciliation.printedGrandTotal, initialReceipt.currency)} • `}
                {reconciliation.printedSubtotal !== undefined &&
                  `Subtotal tercetak: ${formatCurrency(reconciliation.printedSubtotal, initialReceipt.currency)} • `}
                Total hitung sistem: {formatCurrency(computedGrandTotal, initialReceipt.currency)}. Angka tercetak tidak diubah otomatis — harap periksa nominal item atau diskon di atas.
              </p>
            </div>
          )}

          {formError && (
            <div className="mt-3 p-3 bg-danger-soft border border-danger-line text-danger text-xs font-medium rounded-xl flex items-center gap-2">
              <span className="font-bold">Perhatian:</span>
              <span>{formError}</span>
            </div>
          )}
        </div>

        {/* Fixed Bottom Action Bar */}
        <div className="fixed bottom-0 inset-x-0 bg-surface border-t py-3 px-4 z-20">
          <div className="max-w-2xl mx-auto flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={onBack}
              className="px-4 py-2 text-sm font-medium text-ink-soft hover:text-ink hover:bg-raised-2 rounded-lg transition-colors flex items-center gap-1.5"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back</span>
            </button>

            <button
              id="review-save-continue-btn"
              type="submit"
              className="px-5 py-2.5 bg-brand hover:bg-card active:bg-card text-white font-medium text-sm rounded-full transition-colors flex items-center gap-2"
            >
              <span>Save & Allocate Items</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </form>

      {showReceiptPhotoModal && (
        <Suspense fallback={null}>
          <ReceiptPhotoModal
            receipt={{
              ...initialReceipt,
              merchantName: merchantName || initialReceipt.merchantName,
              name: receiptName || initialReceipt.name,
              hasReceiptImage: receiptMediaState.hasReceiptImage ?? initialReceipt.hasReceiptImage,
              scanImageStatus: receiptMediaState.scanImageStatus ?? initialReceipt.scanImageStatus,
            }}
            isOpen={showReceiptPhotoModal}
            sessionId={sessionId}
            ownerUid={ownerUid}
            shareToken={shareToken}
            receiptIndex={receiptIndex}
            onClose={() => setShowReceiptPhotoModal(false)}
            onUpdateReceipt={(updated) => {
              setReceiptMediaState({
                hasReceiptImage: updated.hasReceiptImage,
                scanImageStatus: updated.scanImageStatus,
              });
              onUpdateReceipt?.(updated);
            }}
          />
        </Suspense>
      )}
    </div>
  );
};
