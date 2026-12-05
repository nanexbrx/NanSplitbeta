import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  X,
  Loader2,
  ScanLine,
  FileText,
  Sparkles,
  Image as ImageIcon,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  RefreshCw,
  Upload,
  CloudCheck,
} from 'lucide-react';
import { Receipt } from '../types';
import {
  ReceiptImageStore,
  blobToDataUrl,
  normalizeToStorableJpegBlob,
} from '../services/receiptImageStore';
import { processReceiptScan } from '../services/receiptScannerEnhancer';
import { PaymentHubService } from '../services/paymentHubService';
import { FirebaseService } from '../services/firebase';

interface ReceiptPhotoModalProps {
  receipt: Receipt | null;
  isOpen: boolean;
  onClose: () => void;
  onUpdateReceipt?: (updated: Receipt) => void;
  sessionId?: string;
  ownerUid?: string;
  shareToken?: string;
  receiptIndex?: number;
}

export const ReceiptPhotoModal: React.FC<ReceiptPhotoModalProps> = ({
  receipt,
  isOpen,
  onClose,
  onUpdateReceipt,
  sessionId,
  ownerUid,
  shareToken,
  receiptIndex,
}) => {
  const [primaryUrl, setPrimaryUrl] = useState<string | null>(null);
  const [originalUrl, setOriginalUrl] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'enhanced' | 'original'>('enhanced');
  const [zoom, setZoom] = useState(1);
  const [loading, setLoading] = useState(false);
  const [enhancingLegacy, setEnhancingLegacy] = useState(false);
  const [uploadingReplacement, setUploadingReplacement] = useState(false);
  const [sourceOrigin, setSourceOrigin] = useState<'local' | 'owner_cloud' | 'hub_cloud' | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [loadingOriginal, setLoadingOriginal] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadReceiptFromLocalOrCloud = useCallback(
    async (forceCloudRefresh = false) => {
      if (!receipt) return;
      setLoading(true);
      setErrorMsg(null);
      try {
        if (!forceCloudRefresh) {
          const localPrimary = await ReceiptImageStore.getReceiptImageDataUrl(receipt.id).catch(
            () => null
          );
          if (localPrimary) {
            setPrimaryUrl(localPrimary);
            setSourceOrigin('local');
            return;
          }
          if (receipt.imageUrl?.startsWith('data:')) {
            setPrimaryUrl(receipt.imageUrl);
            setSourceOrigin('local');
            return;
          }
        }

        const currentUser = FirebaseService.getCurrentUser();
        const effectiveOwnerUid =
          currentUser && !currentUser.isAnonymous ? currentUser.uid : ownerUid;

        const resolved = await PaymentHubService.resolveOwnerReceiptImage({
          ownerUid: effectiveOwnerUid,
          sessionId,
          receiptId: receipt.id,
          receiptIndex,
          shareToken,
          variant: 'primary',
          forceCloudRefresh,
        });

        if (resolved.dataUrl) {
          setPrimaryUrl(resolved.dataUrl);
          setSourceOrigin(resolved.source === 'none' ? 'local' : resolved.source);
          return;
        }

        if (receipt.imageUrl?.startsWith('data:')) {
          setPrimaryUrl(receipt.imageUrl);
          setSourceOrigin('local');
          return;
        }

        if (resolved.permissionDenied) {
          setErrorMsg(
            'Izin arsip foto cloud (owner_receipts) belum aktif di Realtime Database Rules. Publikasikan database.rules.json terbaru di Firebase Console.'
          );
        } else if (!currentUser || currentUser.isAnonymous) {
          setErrorMsg(
            'Masuk dengan akun Google pemilik di perangkat ini untuk mengunduh foto struk dari cloud.'
          );
        } else {
          setErrorMsg(
            'Foto struk belum tersinkron ke cloud dari perangkat yang mengunggahnya. Buka NanSplit di perangkat asal dalam kondisi online lalu tekan "Periksa Ulang Cloud".'
          );
        }
      } catch {
        setErrorMsg('Gagal memuat foto struk dari penyimpanan lokal maupun cloud.');
      } finally {
        setLoading(false);
      }
    },
    [receipt, sessionId, ownerUid, shareToken, receiptIndex]
  );

  useEffect(() => {
    if (!isOpen || !receipt) return;
    setLoadingOriginal(false);
    setErrorMsg(null);
    setPrimaryUrl(null);
    setOriginalUrl(null);
    setSourceOrigin(null);
    setViewMode('enhanced');
    setZoom(1);
    void loadReceiptFromLocalOrCloud(false);
  }, [isOpen, receipt?.id, loadReceiptFromLocalOrCloud]);

  const handleSelectOriginalView = async () => {
    if (!receipt) return;
    setViewMode('original');
    if (originalUrl || loadingOriginal) return;
    setLoadingOriginal(true);
    try {
      const currentUser = FirebaseService.getCurrentUser();
      const effectiveOwnerUid =
        currentUser && !currentUser.isAnonymous ? currentUser.uid : ownerUid;
      const resolvedOrig = await PaymentHubService.resolveOwnerReceiptImage({
        ownerUid: effectiveOwnerUid,
        sessionId,
        receiptId: receipt.id,
        receiptIndex,
        shareToken,
        variant: 'original',
      });
      if (resolvedOrig.dataUrl && resolvedOrig.dataUrl !== primaryUrl) {
        setOriginalUrl(resolvedOrig.dataUrl);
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
      if (sessionId) {
        await PaymentHubService.syncSingleReceiptToOwnerVault({
          sessionId,
          receiptId: receipt.id,
          receiptIndex,
          primarySource: result.primaryBlob,
          originalSource: result.originalBlob,
          shareToken,
        }).catch(() => {});
      }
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

  const handleUploadFromThisDevice = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !receipt) return;
    setUploadingReplacement(true);
    setErrorMsg(null);
    try {
      const normalizedBlob = await normalizeToStorableJpegBlob(file);
      const dataUrl = await blobToDataUrl(normalizedBlob);
      await ReceiptImageStore.saveOriginalReceiptImage(receipt.id, normalizedBlob).catch(() => {});
      await ReceiptImageStore.saveReceiptImage(receipt.id, normalizedBlob);

      if (sessionId) {
        await PaymentHubService.syncSingleReceiptToOwnerVault({
          sessionId,
          receiptId: receipt.id,
          receiptIndex,
          primarySource: normalizedBlob,
          originalSource: normalizedBlob,
          shareToken,
        }).catch(() => {});
      }

      setPrimaryUrl(dataUrl);
      setSourceOrigin('local');
      onUpdateReceipt?.({
        ...receipt,
        hasReceiptImage: true,
      });
    } catch (err: any) {
      setErrorMsg(err?.message || 'Gagal memproses foto struk yang dipilih.');
    } finally {
      setUploadingReplacement(false);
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
              {(sourceOrigin === 'owner_cloud' || sourceOrigin === 'hub_cloud') && (
                <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 inline-flex items-center gap-1">
                  <CloudCheck className="w-3 h-3" />
                  <span>Tersinkron Cloud</span>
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
            aria-label="Tutup modal foto struk"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Switcher + Zoom Controls */}
        {(hasOriginalOption || activeImageSrc) && (
          <div className="flex items-center justify-between gap-2 flex-wrap bg-slate-50 p-1.5 rounded-xl border border-slate-200">
            {hasOriginalOption ? (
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
            ) : (
              <span className="text-[11px] font-semibold text-slate-600 px-2">
                Perbesar untuk cek detail struk
              </span>
            )}

            {activeImageSrc && (
              <div className="flex items-center gap-1 ml-auto">
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(1, Number((z - 0.25).toFixed(2))))}
                  disabled={zoom <= 1}
                  className="p-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                  title="Perkecil"
                >
                  <ZoomOut className="w-3.5 h-3.5 text-slate-700" />
                </button>
                <span className="text-[11px] font-bold text-slate-700 w-11 text-center tabular-nums">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
                  disabled={zoom >= 3}
                  className="p-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                  title="Perbesar"
                >
                  <ZoomIn className="w-3.5 h-3.5 text-slate-700" />
                </button>
                {zoom > 1 && (
                  <button
                    type="button"
                    onClick={() => setZoom(1)}
                    className="p-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 cursor-pointer"
                    title="Reset Zoom"
                  >
                    <RotateCcw className="w-3.5 h-3.5 text-slate-700" />
                  </button>
                )}
              </div>
            )}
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

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          onChange={handleUploadFromThisDevice}
          className="hidden"
        />

        {loading ||
        enhancingLegacy ||
        uploadingReplacement ||
        (viewMode === 'original' && loadingOriginal) ? (
          <div className="py-12 text-center space-y-2">
            <Loader2 className="w-6 h-6 text-sky-600 animate-spin mx-auto" />
            <p className="text-xs text-slate-500">
              {enhancingLegacy
                ? 'Merapikan & memperjelas scan struk...'
                : uploadingReplacement
                  ? 'Menyimpan & menyinkronkan foto ke cloud...'
                  : viewMode === 'original' && loadingOriginal
                    ? 'Memuat foto asli dari cloud...'
                    : 'Memuat gambar struk...'}
            </p>
          </div>
        ) : errorMsg ? (
          <div className="p-4 text-center space-y-3 bg-amber-50/80 rounded-xl border border-amber-200">
            <p className="text-xs text-amber-950 leading-relaxed font-medium">{errorMsg}</p>
            <div className="flex items-center justify-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => void loadReceiptFromLocalOrCloud(true)}
                className="px-3 py-1.5 bg-white hover:bg-amber-100 text-amber-950 border border-amber-300 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Periksa Ulang Cloud</span>
              </button>
              {onUpdateReceipt && (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-3 py-1.5 bg-sky-600 hover:bg-sky-700 text-white rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Unggah Foto di Perangkat Ini</span>
                </button>
              )}
            </div>
          </div>
        ) : activeImageSrc ? (
          <div className="max-h-[66vh] overflow-auto rounded-xl bg-slate-100 border border-slate-200 p-2">
            <div className={zoom === 1 ? 'flex justify-center' : 'inline-block min-w-full'}>
              <img
                src={activeImageSrc}
                alt={`Struk ${receipt.merchantName || receipt.name}`}
                style={{ width: `${Math.round(zoom * 100)}%` }}
                className="max-w-none h-auto object-contain rounded-lg mx-auto"
              />
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
};
