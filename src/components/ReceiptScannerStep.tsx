import React, { useState, useRef } from 'react';
import {
  Camera,
  Upload,
  Edit3,
  Sparkles,
  AlertCircle,
  ArrowLeft,
  RefreshCw,
  Clipboard,
  ScanLine,
  Eye,
  Crop,
  Loader2,
  Image as ImageIcon,
} from 'lucide-react';
import { BillSession, Receipt, ReceiptItem, ReceiptScanMode } from '../types';
import { ReceiptImageStore } from '../services/receiptImageStore';
import {
  prepareReceiptScanDraft,
  renderReceiptScanDraft,
  preserveAnchorOrderQuad,
  ReceiptScanDraft,
  ReceiptScanProcessResult,
  ReceiptQuad,
} from '../services/receiptScannerEnhancer';
import { parseIndonesianDateTime } from '../../server/paymentHubHelpers';
import { ReceiptCornerEditor } from './ReceiptCornerEditor';

const SCAN_MODE_OPTIONS: Array<{
  id: ReceiptScanMode;
  label: string;
  desc: string;
}> = [
  {
    id: 'enhanced_color',
    label: 'Enhanced Color',
    desc: 'Rekomendasi • Warna natural dengan kontras & pencahayaan diperbaiki',
  },
  {
    id: 'document',
    label: 'Document',
    desc: 'Latar bersih, teks hitam lebih tegas',
  },
  {
    id: 'original_color',
    label: 'Original',
    desc: 'Foto asli tanpa perubahan',
  },
];

interface ReceiptScannerStepProps {
  session: BillSession;
  receiptNumber: number;
  onReceiptReady: (receipt: Receipt) => void;
  onBack: () => void;
}

export const ReceiptScannerStep: React.FC<ReceiptScannerStepProps> = ({
  session,
  receiptNumber,
  onReceiptReady,
  onBack,
}) => {
  const [isScanning, setIsScanning] = useState(false);
  const [isPreparingScan, setIsPreparingScan] = useState(false);
  const [isRenderingPreview, setIsRenderingPreview] = useState(false);
  const [scanStepMessage, setScanStepMessage] = useState('Menganalisis struk...');
  const [scanError, setScanError] = useState<string | null>(null);
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [scanDraft, setScanDraft] = useState<ReceiptScanDraft | null>(null);
  const [scanProcessResult, setScanProcessResult] = useState<ReceiptScanProcessResult | null>(null);
  const [scanMode, setScanMode] = useState<ReceiptScanMode>('enhanced_color');
  const [activeQuad, setActiveQuad] = useState<ReceiptQuad | null>(null);
  const [hasCustomQuad, setHasCustomQuad] = useState(false);
  const [isEditingCorners, setIsEditingCorners] = useState(false);
  const [previewMode, setPreviewMode] = useState<'enhanced' | 'compare' | 'original'>('enhanced');
  const [compressionMetrics, setCompressionMetrics] = useState<{ originalKB: number; compressedKB: number } | null>(null);

  // Pre-scan stage state (Fitur 2: Natural Language Contextual Receipt Processing)
  const [isPreScanStage, setIsPreScanStage] = useState(false);
  const [userInstructions, setUserInstructions] = useState('');

  // Fallback modal: Paste text from WhatsApp / GoFood / GrabFood / SMS
  const [showPasteModal, setShowPasteModal] = useState(false);
  const [pastedText, setPastedText] = useState('');
  const [pastedMerchant, setPastedMerchant] = useState('');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  const rerenderFromDraft = async (
    draft: ReceiptScanDraft,
    mode: ReceiptScanMode,
    quad: ReceiptQuad | null,
    originalKB?: number,
    preserveCompare = false
  ) => {
    setIsRenderingPreview(true);
    try {
      const result = await renderReceiptScanDraft(draft, { mode, quad });
      setScanProcessResult(result);
      setPreviewImage(result.primaryDataUrl);
      if (!preserveCompare) {
        setPreviewMode(result.status === 'enhanced' || result.wasCropped ? 'enhanced' : 'original');
      }
      setCompressionMetrics((prev) => ({
        originalKB: originalKB ?? prev?.originalKB ?? Math.max(1, Math.round(draft.originalSizeBytes / 1024)),
        compressedKB: Math.max(1, Math.round(result.primarySizeBytes / 1024)),
      }));
      return result;
    } finally {
      setIsRenderingPreview(false);
    }
  };

  // Called when user selects or captures a photo: prepares interactive draft + default Enhanced Color preview
  const handleSelectImage = async (file: File) => {
    try {
      setScanError(null);
      setIsPreparingScan(true);
      setIsEditingCorners(false);
      const originalKB = Math.max(1, Math.round(file.size / 1024));
      const draft = await prepareReceiptScanDraft(file);
      const defaultMode: ReceiptScanMode = 'enhanced_color';
      const defaultQuad = draft.detectedQuad;
      setScanDraft(draft);
      setScanMode(defaultMode);
      setActiveQuad(defaultQuad);
      setHasCustomQuad(false);
      await rerenderFromDraft(draft, defaultMode, defaultQuad, originalKB);
      setIsPreScanStage(true);
    } catch (err: any) {
      setScanError(err?.message || 'Gagal memuat gambar struk.');
    } finally {
      setIsPreparingScan(false);
    }
  };

  const handleChangeScanMode = async (nextMode: ReceiptScanMode) => {
    setScanMode(nextMode);
    if (!scanDraft) return;
    // Original mode strictly preserves the unmodified original photo (no crop, warp, or filter)
    const effectiveQuad = nextMode === 'original_color' ? null : activeQuad;
    await rerenderFromDraft(
      scanDraft,
      nextMode,
      effectiveQuad,
      undefined,
      previewMode === 'compare'
    );
  };

  const handleApplyCustomQuad = async (rawQuad: ReceiptQuad) => {
    if (!scanDraft) return;
    const ordered = preserveAnchorOrderQuad(rawQuad);
    const nextMode = scanMode === 'original_color' ? 'enhanced_color' : scanMode;
    setScanMode(nextMode);
    setActiveQuad(ordered);
    setHasCustomQuad(true);
    setIsEditingCorners(false);
    await rerenderFromDraft(
      scanDraft,
      nextMode,
      ordered,
      undefined,
      previewMode === 'compare'
    );
  };

  const handleUseFullFrame = async () => {
    if (!scanDraft) return;
    setActiveQuad(null);
    setHasCustomQuad(true);
    setIsEditingCorners(false);
    await rerenderFromDraft(scanDraft, scanMode, null);
  };

  const persistReceiptImageIfAvailable = async (targetReceiptId: string): Promise<boolean> => {
    if (!scanProcessResult && !previewImage) return false;
    if (scanProcessResult) {
      await ReceiptImageStore.saveOriginalReceiptImage(
        targetReceiptId,
        scanProcessResult.originalBlob
      ).catch(() => {});
      await ReceiptImageStore.saveReceiptImage(
        targetReceiptId,
        scanProcessResult.primaryBlob
      ).catch(() => {});
    } else if (previewImage) {
      await ReceiptImageStore.saveOriginalReceiptImage(targetReceiptId, previewImage).catch(() => {});
      await ReceiptImageStore.saveReceiptImage(targetReceiptId, previewImage).catch(() => {});
    }

    await Promise.race([
      import('../services/paymentHubService')
        .then(({ PaymentHubService }) =>
          PaymentHubService.syncSingleReceiptToOwnerVault({
            sessionId: session.id,
            receiptId: targetReceiptId,
            receiptIndex: Math.max(0, receiptNumber - 1),
            primarySource: scanProcessResult ? scanProcessResult.primaryBlob : previewImage!,
            originalSource: scanProcessResult ? scanProcessResult.originalBlob : previewImage!,
            shareToken: session.paymentHub?.shareToken,
          })
        )
        .catch(() => {}),
      new Promise<void>((resolve) => setTimeout(resolve, 3500)),
    ]);
    return true;
  };

  // Triggered when user clicks "Process Receipt" / "Proses Struk dengan AI"
  const handleExecuteScan = async () => {
    if (!previewImage) return;

    try {
      setIsScanning(true);
      setScanError(null);
      setScanStepMessage('Gemini AI sedang membaca menu, mendeteksi semua biaya, dan menerapkan instruksi Anda...');

      const callScanEndpoint = async () => {
        let response: Response | null = null;
        let lastFetchErr: any = null;

        // Resilient fetch with automatic single retry for transient socket drops
        for (let attempt = 1; attempt <= 2; attempt++) {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 85000);

          try {
            if (attempt > 1) {
              setScanStepMessage('Menghubungkan ulang ke server (percobaan 2)...');
              await new Promise((r) => setTimeout(r, 1200));
            }

            response = await fetch('/api/scan-receipt', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                imageBase64: previewImage,
                mimeType: 'image/jpeg',
                userInstructions: userInstructions.trim() || undefined,
              }),
              signal: controller.signal,
            });

            clearTimeout(timeoutId);
            if (response) {
              break;
            }
          } catch (fetchErr: any) {
            clearTimeout(timeoutId);
            lastFetchErr = fetchErr;
            if (fetchErr?.name === 'AbortError') {
              break;
            }
            console.warn(`Scan fetch attempt ${attempt} warning:`, fetchErr);
          }
        }

        if (!response) {
          if (lastFetchErr?.name === 'AbortError') {
            throw new Error('Waktu tunggu pemrosesan struk habis. Silakan klik "Coba Scan Ulang" atau gunakan opsi Tempel Teks / Input Manual.');
          }
          throw new Error('Koneksi terputus saat mengunggah struk. Silakan klik "Coba Scan Ulang" di bawah atau gunakan opsi Tempel Teks / Manual.');
        }

        const responseText = await response.text();
        let parsed: any = null;
        try {
          parsed = JSON.parse(responseText);
        } catch {
          if (response.status === 413) {
            throw new Error('Ukuran foto struk terlalu besar. Silakan pilih foto lain atau gunakan Input Teks / Manual.');
          }
          if (response.status === 504 || response.status === 502) {
            throw new Error('Waktu tunggu koneksi server habis saat memproses struk. Silakan coba scan ulang.');
          }
          throw new Error('Server mengembalikan respons yang tidak terduga. Silakan coba scan ulang atau gunakan Fallback Input Teks.');
        }
        return { response, result: parsed };
      };

      let { response, result } = await callScanEndpoint();

      // If upstream Gemini returned a transient 503/429/timeout error, perform one cooled-down retry automatically
      if (
        (!response.ok || !result?.success) &&
        result?.retryable === true &&
        (result?.errorCode === 'overloaded' ||
          result?.errorCode === 'rate_limited' ||
          result?.errorCode === 'timeout' ||
          result?.errorCode === 'network_error')
      ) {
        const waitMs = Math.min(5000, Math.max(2500, Number(result?.retryAfterMs) || 3000));
        const waitSec = Math.max(2, Math.round(waitMs / 1000));
        setScanStepMessage(
          `Layanan AI Gemini sedang padat sementara, mencoba ulang otomatis dalam ${waitSec} detik...`
        );
        await new Promise((r) => setTimeout(r, waitMs));
        setScanStepMessage('Mengirim ulang foto struk ke layanan AI Gemini...');
        ({ response, result } = await callScanEndpoint());
      }

      if (!response.ok || !result?.success) {
        throw new Error(result?.error || 'Gagal memproses struk belanja.');
      }

      setScanStepMessage('Struk terdeteksi! Mengisi nama merchant, rincian biaya, dan pesanan...');

      const data = result.data;

      // Transform extracted items into internal Receipt structure
      const items: ReceiptItem[] = (data.items || []).map((itm: any, index: number) => ({
        id: `item_${Date.now()}_${index}`,
        name: itm.name || `Item #${index + 1}`,
        quantity: itm.quantity || 1,
        unitPrice: itm.unitPrice || Math.round((itm.totalPrice || 0) / (itm.quantity || 1)),
        totalPrice: itm.totalPrice || (itm.quantity || 1) * (itm.unitPrice || 0),
        allocations: [],
        confidence: itm.confidence || 'high',
      }));

      if (items.length === 0) {
        if ((data.grandTotal && data.grandTotal > 0) || (data.subtotal && data.subtotal > 0)) {
          const totalVal = data.grandTotal || data.subtotal;
          items.push({
            id: `item_${Date.now()}_0`,
            name: 'Total Belanja Struk',
            quantity: 1,
            unitPrice: totalVal,
            totalPrice: totalVal,
            allocations: [],
            confidence: 'medium',
          });
        } else {
          throw new Error(
            'Teks atau menu pada struk tidak terbaca jelas. Pastikan foto tegak, tidak blur, atau silakan gunakan opsi "Tempel Teks" / "Isi Manual" di bawah.'
          );
        }
      }

      const subtotal =
        data.subtotal || items.reduce((acc, itm) => acc + itm.totalPrice, 0);
      const tax = data.tax || 0;
      const serviceCharge = data.serviceCharge || 0;
      const discount = data.discount || 0;
      const additionalFees = data.additionalFees || 0;
      const grandTotal =
        data.grandTotal || subtotal + tax + serviceCharge + additionalFees - discount;

      const detectedMerchant = (data.merchantName || '').trim();
      const isGeneric =
        !detectedMerchant ||
        detectedMerchant.toLowerCase() === 'resto / merchant' ||
        detectedMerchant.toLowerCase() === 'merchant' ||
        detectedMerchant.toLowerCase() === 'resto';
      const finalMerchantName = isGeneric ? 'Resto / Merchant' : detectedMerchant;
      const receiptLabel = isGeneric ? `Struk #${receiptNumber}` : detectedMerchant;

      const newReceiptId = `rec_${Date.now()}`;
      await persistReceiptImageIfAvailable(newReceiptId);

      const parsedReceiptDate =
        typeof data.date === 'string' && data.date.trim()
          ? parseIndonesianDateTime(data.date).calendarDateIso || data.date.trim()
          : '';
      const fallbackDate =
        session.date?.trim() || new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);

      const newReceipt: Receipt = {
        id: newReceiptId,
        name: receiptLabel,
        merchantName: finalMerchantName,
        date: parsedReceiptDate || fallbackDate,
        currency: session.currency || 'IDR',
        hasReceiptImage: true,
        scanImageStatus: scanProcessResult?.status || 'original_fallback',
        scanMode: scanProcessResult?.scanMode || scanMode,
        items,
        subtotal,
        tax,
        serviceCharge,
        discount,
        additionalFees,
        charges: data.charges || [],
        userContext: userInstructions.trim() || undefined,
        aiInterpretations: {
          appliedInterpretations: data.appliedInterpretations,
          unresolvedAmbiguities: data.unresolvedAmbiguities,
          validationWarnings: data.validationWarnings,
        },
        grandTotal,
        feeDistribution: 'proportional',
        discountDistribution: 'proportional',
      };

      setIsPreScanStage(false);
      onReceiptReady(newReceipt);
    } catch (err: any) {
      console.warn('Scan notice:', err?.message || err);
      setScanError(
        err?.message ||
          'Struk belum berhasil terbaca secara otomatis. Jangan khawatir! Anda bisa mencoba scan ulang, tempel teks dari chat/e-receipt, atau input menu langsung.'
      );
    } finally {
      setIsScanning(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      handleSelectImage(file);
    }
  };

  const handleAppendInstructionChip = (text: string) => {
    setUserInstructions((prev) => {
      const trimmed = prev.trim();
      if (!trimmed) return text;
      return `${trimmed}. ${text}`;
    });
  };

  // Fallback: Parse pasted text from WhatsApp / Notes / Grab / GoFood
  const handleParsePastedText = async () => {
    if (!pastedText.trim()) return;

    const lines = pastedText.split('\n').map((l) => l.trim()).filter(Boolean);
    const parsedItems: ReceiptItem[] = [];

    lines.forEach((line, idx) => {
      // Find all numbers in the line that look like prices (e.g. 25000, 25.000, 25,000)
      const cleanLine = line.replace(/rp\.?/gi, '').trim();
      const match = cleanLine.match(/^(.*?)(?:\s+(\d+)\s*x)?\s+([\d.,]+)$/i) ||
                    cleanLine.match(/^(.*?)\s+([\d.,]+)\s*(?:x\s*(\d+))?$/i);

      if (match) {
        const name = (match[1] || `Item #${idx + 1}`).trim();
        const priceStr = (match[3] || match[2] || '').replace(/[.,]/g, '');
        const unitPrice = parseInt(priceStr, 10) || 0;
        const qty = parseInt(match[2] || match[3] || '1', 10) || 1;

        if (unitPrice > 0) {
          parsedItems.push({
            id: `item_paste_${Date.now()}_${idx}`,
            name,
            quantity: qty,
            unitPrice,
            totalPrice: unitPrice * qty,
            allocations: [],
            confidence: 'high',
          });
        }
      } else {
        // Simple fallback extraction
        const numbers = cleanLine.match(/\d[\d.,]*/g);
        if (numbers && numbers.length > 0) {
          const lastNum = numbers[numbers.length - 1].replace(/[.,]/g, '');
          const price = parseInt(lastNum, 10) || 0;
          const name = cleanLine.replace(numbers[numbers.length - 1], '').trim() || `Item #${idx + 1}`;
          if (price > 100) {
            parsedItems.push({
              id: `item_paste_${Date.now()}_${idx}`,
              name,
              quantity: 1,
              unitPrice: price,
              totalPrice: price,
              allocations: [],
              confidence: 'medium',
            });
          }
        }
      }
    });

    const itemsToUse = parsedItems.length > 0 ? parsedItems : [
      {
        id: `item_paste_${Date.now()}_0`,
        name: 'Item 1',
        quantity: 1,
        unitPrice: 50000,
        totalPrice: 50000,
        allocations: [],
      },
    ];

    const subtotal = itemsToUse.reduce((acc, itm) => acc + itm.totalPrice, 0);

    const userPastedMerchant = pastedMerchant.trim();
    const finalMerchantName = userPastedMerchant || 'Resto / Toko';
    const receiptLabel = userPastedMerchant || `Struk #${receiptNumber}`;

    const fallbackDate =
      session.date?.trim() || new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);

    const newReceiptId = `rec_${Date.now()}`;
    const hasAttachedImage = await persistReceiptImageIfAvailable(newReceiptId);

    const newReceipt: Receipt = {
      id: newReceiptId,
      name: receiptLabel,
      merchantName: finalMerchantName,
      date: fallbackDate,
      currency: session.currency || 'IDR',
      ...(hasAttachedImage
        ? {
            hasReceiptImage: true,
            scanImageStatus: scanProcessResult?.status || 'original_fallback',
            scanMode: scanProcessResult?.scanMode || scanMode,
          }
        : {}),
      items: itemsToUse,
      subtotal,
      tax: 0,
      serviceCharge: 0,
      discount: 0,
      additionalFees: 0,
      grandTotal: subtotal,
      feeDistribution: 'proportional',
      discountDistribution: 'proportional',
    };

    setShowPasteModal(false);
    setIsPreScanStage(false);
    onReceiptReady(newReceipt);
  };

  // Manual entry fallback
  const handleManualEntry = async () => {
    const defaultLabel = `Struk #${receiptNumber}`;
    const fallbackDate =
      session.date?.trim() || new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
    const newReceiptId = `rec_${Date.now()}`;
    const hasAttachedImage = await persistReceiptImageIfAvailable(newReceiptId);

    const emptyReceipt: Receipt = {
      id: newReceiptId,
      name: defaultLabel,
      merchantName: defaultLabel,
      date: fallbackDate,
      currency: session.currency || 'IDR',
      ...(hasAttachedImage
        ? {
            hasReceiptImage: true,
            scanImageStatus: scanProcessResult?.status || 'original_fallback',
            scanMode: scanProcessResult?.scanMode || scanMode,
          }
        : {}),
      items: [
        {
          id: `item_${Date.now()}_1`,
          name: 'Menu 1',
          quantity: 1,
          unitPrice: 35000,
          totalPrice: 35000,
          allocations: [],
        },
      ],
      subtotal: 35000,
      tax: 0,
      serviceCharge: 0,
      discount: 0,
      additionalFees: 0,
      grandTotal: 35000,
      feeDistribution: 'proportional',
      discountDistribution: 'proportional',
    };

    setIsPreScanStage(false);
    onReceiptReady(emptyReceipt);
  };

  return (
    <div className="max-w-xl mx-auto px-4 py-6 sm:py-8 space-y-6">
      {/* Header */}
      <div>
        <div className="text-[10px] uppercase font-bold tracking-wider text-indigo-600 mb-1">
          Langkah 3 • Tambah Struk #{receiptNumber}
        </div>
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
          Upload atau Masukkan Struk
        </h1>
        <p className="text-sm text-slate-500 mt-1">
          Foto struk akan otomatis mengisi nama merchant ke sesi split bill serta mengekstrak rincian menu secara cerdas.
        </p>
      </div>

      {/* Hidden inputs for Camera and File upload */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleFileChange}
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={handleFileChange}
      />

      {/* Preparing CamScanner enhancement state */}
      {isPreparingScan && !isScanning && (
        <div className="bg-white border border-indigo-200 rounded-2xl p-6 text-center space-y-3 shadow-xs">
          <div className="w-12 h-12 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center mx-auto border border-indigo-100">
            <ScanLine className="w-6 h-6 animate-pulse" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900">Merapikan &amp; Memperjelas Scan Struk...</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Mendeteksi batas kertas, meluruskan perspektif, dan membersihkan pencahayaan tanpa memotong isi struk.
            </p>
          </div>
        </div>
      )}

      {/* Scanning loading card */}
      {isScanning ? (
        <div className="bg-[#0F172A] text-white rounded-2xl p-8 text-center space-y-4 shadow-lg border border-slate-800">
          <div className="w-14 h-14 rounded-2xl bg-indigo-500/20 text-indigo-400 flex items-center justify-center mx-auto border border-indigo-500/30">
            <Sparkles className="w-7 h-7 animate-spin" />
          </div>
          <div>
            <h3 className="text-lg font-bold">Memindai Struk dengan Gemini AI</h3>
            <p className="text-xs text-slate-300 mt-1">{scanStepMessage}</p>
            {compressionMetrics && (
              <div className="inline-flex items-center gap-1.5 mt-3 px-2.5 py-1 bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 rounded-full text-[11px] font-medium">
                <span>⚡ Auto-compressed: {compressionMetrics.originalKB} KB → {compressionMetrics.compressedKB} KB</span>
              </div>
            )}
          </div>
          <div className="w-48 h-1.5 bg-slate-800 rounded-full mx-auto overflow-hidden">
            <div className="w-full h-full bg-indigo-500 animate-pulse" />
          </div>
        </div>
      ) : null}

      {/* Error state card with MULTIPLE fallbacks */}
      {scanError && !isScanning && (
        <div className="bg-rose-50 border border-rose-200 rounded-2xl p-5 space-y-4 shadow-xs">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-rose-100 text-rose-600 flex items-center justify-center shrink-0">
              <AlertCircle className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <h3 className="text-sm font-bold text-rose-900">Pembacaan Struk Terkendala</h3>
              <p className="text-xs text-rose-700 leading-relaxed">{scanError}</p>
            </div>
          </div>

          <div className="bg-white/80 rounded-xl p-3 border border-rose-200 space-y-2">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
              Pilihan Solusi Cepat (Fallback):
            </div>
            <div className="flex flex-wrap gap-2">
              {previewImage && (
                <button
                  type="button"
                  onClick={handleExecuteScan}
                  className="px-3 py-2 bg-rose-600 hover:bg-rose-700 text-white font-medium text-xs rounded-lg transition-colors flex items-center gap-1.5 shadow-xs"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>1. Coba Scan Ulang</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setShowPasteModal(true)}
                className="px-3 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-medium text-xs rounded-lg transition-colors flex items-center gap-1.5 shadow-xs"
              >
                <Clipboard className="w-3.5 h-3.5" />
                <span>2. Tempel Teks / Chat WA</span>
              </button>

              <button
                type="button"
                onClick={handleManualEntry}
                className="px-3 py-2 bg-slate-900 hover:bg-slate-800 text-white font-medium text-xs rounded-lg transition-colors flex items-center gap-1.5 shadow-xs"
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>3. Isi Manual</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Pre-scan CamScanner Preview + Mode Switcher + 4-Corner Correction + Contextual Instruction */}
      {isPreScanStage && previewImage && !isScanning && !isPreparingScan && (
        <div className="bg-white border-2 border-indigo-500/30 rounded-2xl p-5 sm:p-6 shadow-md space-y-5 animate-in fade-in duration-150">
          {/* Header & Status Badges */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                  <ScanLine className="w-3 h-3" />
                  {scanProcessResult?.status === 'enhanced'
                    ? 'Scan Struk Siap'
                    : 'Foto Struk Siap'}
                </span>
                {scanProcessResult?.wasCropped ? (
                  <span className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md">
                    {hasCustomQuad ? 'Kustom 4 Sudut + Perspektif' : 'Auto-Crop + Luruskan Perspektif'}
                  </span>
                ) : (
                  <span className="text-[10px] font-semibold text-slate-600 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded-md">
                    Full Frame
                  </span>
                )}
              </div>

              {compressionMetrics && (
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                  {compressionMetrics.compressedKB} KB JPEG
                </span>
              )}
            </div>

            <h2 className="text-lg font-bold text-slate-900">
              Pratinjau Scan &amp; Instruksi AI
            </h2>
            <p className="text-xs text-slate-500">
              Periksa hasil scan atau atur 4 sudut kertas sebelum diproses AI. Foto asli selalu tersimpan utuh sebagai cadangan.
            </p>
          </div>

          {/* Interactive Scanner Preview or 4-Corner Editor */}
          <div className="bg-slate-50 border border-slate-200 rounded-2xl p-3.5 space-y-3">
            {/* Top View Switcher: Hasil Scan / Bandingkan / Foto Asli / Atur 4 Sudut */}
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="inline-flex items-center gap-1 bg-white p-1 rounded-xl border border-slate-200">
                <button
                  type="button"
                  onClick={() => {
                    setIsEditingCorners(false);
                    setPreviewMode('enhanced');
                  }}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-bold transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
                    !isEditingCorners && previewMode === 'enhanced'
                      ? 'bg-sky-600 text-white shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <ScanLine className="w-3.5 h-3.5" />
                  <span>Hasil Scan</span>
                </button>
                {scanProcessResult?.originalDataUrl && (
                  <button
                    type="button"
                    onClick={() => {
                      setIsEditingCorners(false);
                      setPreviewMode('compare');
                    }}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-bold transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
                      !isEditingCorners && previewMode === 'compare'
                        ? 'bg-indigo-600 text-white shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>Bandingkan</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setIsEditingCorners(false);
                    setPreviewMode('original');
                  }}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-bold transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
                    !isEditingCorners && previewMode === 'original'
                      ? 'bg-slate-800 text-white shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  <span>Foto Asli</span>
                </button>
              </div>

              {scanDraft && (
                <button
                  type="button"
                  onClick={() => setIsEditingCorners((prev) => !prev)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
                    isEditingCorners
                      ? 'bg-sky-50 border-sky-300 text-sky-800'
                      : 'bg-white border-slate-200 hover:border-sky-300 text-slate-700 hover:text-sky-800'
                  }`}
                >
                  <Crop className="w-3.5 h-3.5" />
                  <span>{isEditingCorners ? 'Tutup Editor Sudut' : 'Atur 4 Sudut'}</span>
                </button>
              )}
            </div>

            {isEditingCorners && scanDraft ? (
              <ReceiptCornerEditor
                imageUrl={scanDraft.sourcePreviewDataUrl}
                imgW={scanDraft.workW}
                imgH={scanDraft.workH}
                initialQuad={activeQuad || scanDraft.editableDefaultQuad}
                hasAutoDetectedQuad={Boolean(scanDraft.detectedQuad)}
                isRendering={isRenderingPreview}
                onAutoDetect={() => scanDraft.detectedQuad || scanDraft.editableDefaultQuad}
                onUseFullFrame={handleUseFullFrame}
                onApply={handleApplyCustomQuad}
                onCancel={() => setIsEditingCorners(false)}
              />
            ) : (
              <>
                {/* Scan Preview Container (Single or Side-by-Side Comparison) */}
                {previewMode === 'compare' && scanProcessResult?.originalDataUrl ? (
                  <div className="relative rounded-xl bg-slate-900/5 border border-slate-200 p-2">
                    {isRenderingPreview && (
                      <div className="absolute inset-0 z-10 bg-white/75 backdrop-blur-2xs flex flex-col items-center justify-center gap-1.5 rounded-xl">
                        <Loader2 className="w-5 h-5 text-sky-600 animate-spin" />
                        <span className="text-[11px] font-bold text-slate-700">Menerapkan mode scan...</span>
                      </div>
                    )}
                    <div className="grid grid-cols-2 gap-2 items-start">
                      <div className="space-y-1">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-600 text-center">
                          Original
                        </div>
                        <div className="bg-white rounded-lg p-1 border border-slate-200 flex items-center justify-center h-64 sm:h-72 overflow-hidden">
                          <img
                            src={scanProcessResult.originalDataUrl}
                            alt="Foto asli struk"
                            className="max-h-full w-auto max-w-full object-contain rounded-sm"
                          />
                        </div>
                      </div>
                      <div className="space-y-1">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-sky-700 text-center">
                          Hasil Scan ({SCAN_MODE_OPTIONS.find((m) => m.id === scanMode)?.label})
                        </div>
                        <div className="bg-white rounded-lg p-1 border border-sky-200 flex items-center justify-center h-64 sm:h-72 overflow-hidden">
                          <img
                            src={previewImage}
                            alt="Hasil scan struk"
                            className="max-h-full w-auto max-w-full object-contain rounded-sm"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="relative rounded-xl bg-slate-900/5 border border-slate-200 flex items-center justify-center p-2 max-h-80 overflow-auto">
                    {isRenderingPreview && (
                      <div className="absolute inset-0 z-10 bg-white/75 backdrop-blur-2xs flex flex-col items-center justify-center gap-1.5 rounded-xl">
                        <Loader2 className="w-5 h-5 text-sky-600 animate-spin" />
                        <span className="text-[11px] font-bold text-slate-700">Menerapkan mode scan...</span>
                      </div>
                    )}
                    <img
                      src={
                        previewMode === 'original' && scanProcessResult?.originalDataUrl
                          ? scanProcessResult.originalDataUrl
                          : previewImage
                      }
                      alt={previewMode === 'original' ? 'Foto asli struk' : 'Hasil scan struk'}
                      className="max-h-72 w-auto max-w-full object-contain rounded-lg shadow-2xs bg-white"
                    />
                  </div>
                )}

                {/* 3 Scan Enhancement Modes */}
                {scanDraft && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-bold text-slate-700 uppercase tracking-wider">
                        Mode Scan
                      </span>
                      <span className="text-slate-500">
                        {SCAN_MODE_OPTIONS.find((m) => m.id === scanMode)?.desc}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {SCAN_MODE_OPTIONS.map((modeOpt) => {
                        const selected = scanMode === modeOpt.id;
                        return (
                          <button
                            key={modeOpt.id}
                            type="button"
                            disabled={isRenderingPreview}
                            onClick={() => handleChangeScanMode(modeOpt.id)}
                            className={`px-2.5 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer text-center ${
                              selected
                                ? 'bg-indigo-600 border-indigo-600 text-white shadow-xs'
                                : 'bg-white border-slate-200 text-slate-700 hover:border-indigo-300 hover:text-indigo-700'
                            }`}
                          >
                            {modeOpt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {scanDraft && !scanDraft.detectedQuad && !scanDraft.isAlreadyTightFrame && !hasCustomQuad && (
                  <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 flex items-center justify-between gap-2">
                    <span>Batas kertas tidak terdeteksi otomatis; frame penuh dipertahankan agar tidak terpotong.</span>
                    <button
                      type="button"
                      onClick={() => setIsEditingCorners(true)}
                      className="font-bold text-amber-950 underline shrink-0 cursor-pointer"
                    >
                      Pilih Manual
                    </button>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Context Textarea */}
          <div className="space-y-2">
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-700">
              Instruksi Struk (Opsional):
            </label>
            <textarea
              rows={3}
              value={userInstructions}
              onChange={(e) => setUserInstructions(e.target.value)}
              placeholder='Contoh: "Diskon 20rb berlaku untuk semua", "Biaya packaging dibagi rata", "Service charge dibagi proporsional", "Harga sudah termasuk PB1"...'
              className="w-full px-3.5 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 outline-none transition-all"
            />

            {/* Suggested Quick Chips */}
            <div>
              <div className="text-[11px] font-semibold text-slate-500 mb-1.5">
                Saran Cepat:
              </div>
              <div className="flex flex-wrap gap-1.5">
                {[
                  '📦 Biaya packaging dibagi rata',
                  '🏷️ Diskon berlaku untuk seluruh pesanan',
                  '🧾 Harga makanan sudah termasuk PB1 (Tax Inc)',
                  '🛵 Ongkir dibagi rata semua orang',
                  '☕ Service charge proporsional harga pesanan',
                  '🚫 Jangan masukkan biaya parkir',
                ].map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => handleAppendInstructionChip(chip)}
                    className="text-[11px] font-medium px-2.5 py-1 bg-slate-100 hover:bg-indigo-50 hover:text-indigo-700 hover:border-indigo-200 text-slate-700 border border-slate-200/80 rounded-lg transition-colors cursor-pointer"
                  >
                    + {chip}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Pre-scan Actions */}
          <div className="flex items-center justify-between gap-3 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={() => {
                setIsPreScanStage(false);
                setIsEditingCorners(false);
                setPreviewImage(null);
                setScanDraft(null);
                setScanProcessResult(null);
                setActiveQuad(null);
                setHasCustomQuad(false);
              }}
              className="px-3.5 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer inline-flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Ulangi Scan</span>
            </button>

            <button
              type="button"
              disabled={isRenderingPreview}
              onClick={handleExecuteScan}
              className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 active:bg-indigo-800 text-white font-bold text-xs rounded-xl shadow-sm transition-all flex items-center gap-2 cursor-pointer"
            >
              <Sparkles className="w-4 h-4" />
              <span>Simpan &amp; Proses Struk</span>
            </button>
          </div>
        </div>
      )}

      {/* Main Options Grid */}
      {!isScanning && !isPreparingScan && !isPreScanStage && (
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Option 1: Take Photo */}
            <button
              id="scan-camera-btn"
              type="button"
              onClick={() => cameraInputRef.current?.click()}
              className="p-5 bg-white hover:bg-slate-50 border-2 border-indigo-500/40 hover:border-indigo-600 rounded-2xl text-left transition-all group flex flex-col justify-between shadow-xs cursor-pointer"
            >
              <div className="w-11 h-11 rounded-xl bg-indigo-50 text-indigo-700 group-hover:bg-indigo-600 group-hover:text-white transition-colors flex items-center justify-center mb-3 shadow-xs">
                <Camera className="w-6 h-6" />
              </div>
              <div>
                <span className="inline-block text-[10px] font-bold uppercase tracking-wider text-indigo-700 bg-indigo-50 border border-indigo-100 px-2 py-0.5 rounded-md mb-1.5">
                  Kamera Handphone
                </span>
                <h3 className="font-bold text-slate-900 text-base">Foto Struk Langsung</h3>
                <p className="text-xs text-slate-500 mt-0.5 leading-normal">
                  Ambil foto struk kertas dengan kamera perangkat. Otomatis dikompres & dibaca AI.
                </p>
              </div>
            </button>

            {/* Option 2: Upload Image */}
            <button
              id="scan-upload-btn"
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="p-5 bg-white hover:bg-slate-50 border border-slate-200 hover:border-slate-300 rounded-2xl text-left transition-all group flex flex-col justify-between shadow-xs cursor-pointer"
            >
              <div className="w-11 h-11 rounded-xl bg-slate-100 text-slate-700 group-hover:bg-slate-900 group-hover:text-white transition-colors flex items-center justify-center mb-3 shadow-xs">
                <Upload className="w-6 h-6" />
              </div>
              <div>
                <span className="inline-block text-[10px] font-bold uppercase tracking-wider text-slate-500 bg-slate-100 px-2 py-0.5 rounded-md mb-1.5">
                  Galeri / File
                </span>
                <h3 className="font-bold text-slate-900 text-base">Pilih Dari Galeri</h3>
                <p className="text-xs text-slate-500 mt-0.5 leading-normal">
                  Upload screenshot e-struk atau foto struk dari album foto Anda.
                </p>
              </div>
            </button>
          </div>

          {/* Fallback Option 1: Paste Text from WA/Chat */}
          <button
            type="button"
            onClick={() => setShowPasteModal(true)}
            className="w-full p-4 bg-white hover:bg-indigo-50/50 border border-indigo-200 rounded-2xl text-left transition-all flex items-center justify-between gap-3 shadow-xs cursor-pointer"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-700 flex items-center justify-center shrink-0">
                <Clipboard className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="font-bold text-slate-900 text-sm">Tempel Teks Struk / Chat WA</h3>
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-100 text-emerald-800">
                    Sangat Cepat
                  </span>
                </div>
                <p className="text-xs text-slate-500">
                  Salin rincian pesanan dari chat WhatsApp, GoFood, atau GrabFood langsung jadi split bill.
                </p>
              </div>
            </div>
            <span className="text-xs font-semibold text-indigo-600 shrink-0">Tempel →</span>
          </button>

          {/* Fallback Option 2: Manual Entry */}
          <button
            id="scan-manual-btn"
            type="button"
            onClick={handleManualEntry}
            className="w-full p-4 bg-white hover:bg-slate-50 border border-slate-200 rounded-2xl text-left transition-all flex items-center justify-between gap-3 shadow-xs cursor-pointer"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-700 flex items-center justify-center shrink-0">
                <Edit3 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-slate-900 text-sm">Input Menu Manual</h3>
                <p className="text-xs text-slate-500">
                  Ketik nama menu, porsi, dan nominal harga sendiri tanpa gambar.
                </p>
              </div>
            </div>
            <span className="text-xs font-semibold text-indigo-600 shrink-0">Mulai →</span>
          </button>
        </div>
      )}

      {/* Fallback Paste Text Modal */}
      {showPasteModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-5 sm:p-6 shadow-xl border border-slate-200 space-y-4 max-h-[90vh] overflow-y-auto animate-in fade-in zoom-in-95 duration-150">
            <div>
              <h3 className="text-lg font-bold text-slate-900">Tempel Teks Struk / Chat WhatsApp</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Format fleksibel per baris: nama menu diikuti harga (contoh: "Nasi Goreng 35000" atau "Es Teh 8000 x 2").
              </p>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Nama Tempat / Resto (Opsional)</label>
                <input
                  type="text"
                  value={pastedMerchant}
                  onChange={(e) => setPastedMerchant(e.target.value)}
                  placeholder="Contoh: Kopi Kenangan / Warung Padang"
                  className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-hidden"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Teks Pesanan / Struk</label>
                <textarea
                  rows={6}
                  value={pastedText}
                  onChange={(e) => setPastedText(e.target.value)}
                  placeholder={`Contoh:\nAyam Geprek Sambal Matah 28000\nNasi Putih 6000 x 2\nEs Teh Manis 5000`}
                  className="w-full px-3.5 py-2.5 text-sm font-mono border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-hidden"
                />
              </div>
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowPasteModal(false)}
                className="flex-1 py-2.5 px-4 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={!pastedText.trim()}
                onClick={handleParsePastedText}
                className="flex-1 py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl text-xs font-semibold transition-colors shadow-xs"
              >
                Ekstrak Menu Sekarang
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Back button */}
      <div className="pt-4 border-t border-slate-200">
        <button
          type="button"
          onClick={onBack}
          className="px-4 py-2 text-sm font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition-colors flex items-center gap-1.5"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Kembali ke Daftar Anggota</span>
        </button>
      </div>
    </div>
  );
};
