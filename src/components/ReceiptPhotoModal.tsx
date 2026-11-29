import React, { useEffect, useState } from 'react';
import { X, Loader2, ScanLine, FileText, Sparkles, Image as ImageIcon } from 'lucide-react';
import { Receipt } from '../types';
import { ReceiptImageStore } from '../services/receiptImageStore';
import { processReceiptScan } from '../services/receiptScannerEnhancer';

interface ReceiptPhotoModalProps {
  receipt: Receipt | null;
  isOpen: boolean;
  onClose: () => void;
  onUpdateReceipt?: (updated: Receipt) => void;
}

export const ReceiptPhotoModal: React.FC<ReceiptPhotoModalProps> = ({
  receipt,
  isOpen,
  onClose,
  onUpdateReceipt,
}) => {
  const [primaryUrl, setPrimaryUrl] = useState<string | null>(null);
  const [originalUrl, setOriginalUrl] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'enhanced' | 'original'>('enhanced');
  const [loading, setLoading] = useState(false);
  const [enhancingLegacy, setEnhancingLegacy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [loadingOriginal, setLoadingOriginal] = useState(false);

  useEffect(() => {
    if (!isOpen || !receipt) return;
    let cancelled = false;
    setLoading(true);
    setLoadingOriginal(false);
    setErrorMsg(null);
    setPrimaryUrl(null);
    setOriginalUrl(null);
    setViewMode('enhanced');

    ReceiptImageStore.getReceiptImageDataUrl(receipt.id)
      .then((primary) => {
        if (cancelled) return;
        const resolvedPrimary =
          primary || (receipt.imageUrl?.startsWith('data:') ? receipt.imageUrl : null);
        if (!resolvedPrimary) {
          setErrorMsg(
            'Foto struk belum tersimpan di perangkat ini. Jika dibuat dari perangkat lain, aktifkan Payment Hub untuk menyinkronkan foto.'
          );
        } else {
          setPrimaryUrl(resolvedPrimary);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setErrorMsg('Gagal memuat foto struk dari penyimpanan lokal.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, receipt?.id]);

  const handleSelectOriginalView = async () => {
    if (!receipt) return;
    setViewMode('original');
    if (originalUrl || loadingOriginal) return;
    setLoadingOriginal(true);
    try {
      const orig = await ReceiptImageStore.getOriginalReceiptImageDataUrl(receipt.id);
      if (orig && orig !== primaryUrl) {
        setOriginalUrl(orig);
      }
    } catch {
      // Keep primary view fallback if unavailable
    } finally {
      setLoadingOriginal(false);
    }
  };

  if (!isOpen || !receipt) return null;

  const canEnhanceLegacy =
    !enhancingLegacy &&
    Boolean(primaryUrl) &&
    receipt.scanImageStatus !== 'enhanced' &&
    receipt.scanImageStatus !== 'original_fallback' &&
    Boolean(onUpdateReceipt);

  const handleEnhanceLegacyOnce = async () => {
    if (!primaryUrl || !onUpdateReceipt || receipt.scanImageStatus === 'enhanced') return;
    setEnhancingLegacy(true);
    setErrorMsg(null);
    try {
      await ReceiptImageStore.saveOriginalReceiptImage(receipt.id, primaryUrl);
      const result = await processReceiptScan(primaryUrl);
      await ReceiptImageStore.saveReceiptImage(receipt.id, result.primaryBlob);
      setOriginalUrl(result.originalDataUrl);
      setPrimaryUrl(result.primaryDataUrl);
      setViewMode('enhanced');
      onUpdateReceipt({
        ...receipt,
        hasReceiptImage: true,
        scanImageStatus: result.status,
        scanMode: result.scanMode,
      });
    } catch {
      setErrorMsg('Tidak dapat memperjelas foto struk ini; foto asli tetap dipertahankan.');
    } finally {
      setEnhancingLegacy(false);
    }
  };

  const activeImageSrc =
    viewMode === 'original' && originalUrl ? originalUrl : primaryUrl || originalUrl;

  const scanModeLabel =
    receipt.scanMode === 'document'
      ? 'Document'
      : receipt.scanMode === 'original_color'
        ? 'Original Color'
        : 'Enhanced Color';

  const hasOriginalOption =
    Boolean(originalUrl && primaryUrl && originalUrl !== primaryUrl) ||
    (receipt.scanImageStatus === 'enhanced' && Boolean(primaryUrl));

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl max-w-lg w-full p-4 sm:p-5 space-y-3 shadow-2xl border border-slate-200 max-h-[92vh] flex flex-col">
        <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <FileText className="w-4 h-4 text-sky-600 shrink-0" />
              <h3 className="font-extrabold text-slate-900 text-sm truncate">
                Struk • {receipt.merchantName || receipt.name}
              </h3>
              {receipt.scanImageStatus === 'enhanced' && (
                <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-sky-50 text-sky-800 border border-sky-200">
                  Hasil Scan • {scanModeLabel}
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-500 mt-0.5">
              {receipt.date} • Foto asli tetap tersimpan aman sebagai cadangan
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Switcher between Enhanced Scan and Immutable Original (lazy-loaded on click) */}
        {hasOriginalOption && (
          <div className="flex items-center justify-between gap-2 flex-wrap bg-slate-50 p-1.5 rounded-xl border border-slate-200">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setViewMode('enhanced')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors flex items-center gap-1.5 ${
                  viewMode === 'enhanced'
                    ? 'bg-sky-600 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <ScanLine className="w-3.5 h-3.5" />
                <span>Hasil Scan (Utama)</span>
              </button>
              <button
                type="button"
                onClick={() => void handleSelectOriginalView()}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors flex items-center gap-1.5 ${
                  viewMode === 'original'
                    ? 'bg-slate-800 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <ImageIcon className="w-3.5 h-3.5" />
                <span>Foto Asli</span>
              </button>
            </div>
          </div>
        )}

        {canEnhanceLegacy && (
          <div className="flex items-center justify-between gap-2 bg-sky-50 border border-sky-200 rounded-xl px-3 py-2">
            <span className="text-[11px] text-sky-900 font-medium">
              Tingkatkan kontras &amp; rapikan foto struk lama agar lebih mudah dibaca.
            </span>
            <button
              type="button"
              onClick={handleEnhanceLegacyOnce}
              className="px-2.5 py-1.5 bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-bold rounded-lg flex items-center gap-1 shrink-0"
            >
              <Sparkles className="w-3 h-3" />
              <span>Rapikan Scan</span>
            </button>
          </div>
        )}

        {loading || enhancingLegacy || (viewMode === 'original' && loadingOriginal) ? (
          <div className="py-12 text-center space-y-2">
            <Loader2 className="w-6 h-6 text-sky-600 animate-spin mx-auto" />
            <p className="text-xs text-slate-500">
              {enhancingLegacy
                ? 'Merapikan & memperjelas scan struk...'
                : viewMode === 'original' && loadingOriginal
                  ? 'Memuat foto asli...'
                  : 'Memuat gambar struk...'}
            </p>
          </div>
        ) : errorMsg ? (
          <div className="p-5 text-center text-xs text-rose-700 bg-rose-50 rounded-xl border border-rose-200">
            {errorMsg}
          </div>
        ) : activeImageSrc ? (
          <div className="max-h-[66vh] overflow-auto rounded-xl bg-slate-100 border border-slate-200 flex items-center justify-center p-2">
            <img
              src={activeImageSrc}
              alt={`Struk ${receipt.merchantName || receipt.name}`}
              className="max-w-full h-auto object-contain rounded-lg"
            />
          </div>
        ) : null}
      </div>
    </div>
  );
};
