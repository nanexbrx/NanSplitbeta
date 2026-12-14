import React, { useState, useRef, useEffect } from 'react';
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
import { BillSession, Receipt, ReceiptCharge, ReceiptItem, ReceiptScanMode } from '../types';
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
import {
  computeClientAutoRetryDelayMs,
  computeFastContentHash,
  PersistedReceiptOcrJob,
  ReceiptOcrJobStatus,
  ReceiptOcrJobStore,
  ReceiptScanQueue,
} from '../services/receiptOcrJobStore';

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

  const [ocrJobStatus, setOcrJobStatus] = useState<ReceiptOcrJobStatus | null>(null);
  const [ocrStatusBadge, setOcrStatusBadge] = useState<string | null>(null);
  const [scanErrorCode, setScanErrorCode] = useState<string | null>(null);
  const [cooldownUntil, setCooldownUntil] = useState<number>(0);
  const [cooldownSecondsLeft, setCooldownSecondsLeft] = useState<number>(0);
  const [autoRetryCount, setAutoRetryCount] = useState<number>(0);
  const [autoRetryAt, setAutoRetryAt] = useState<number>(0);
  const [autoRetrySecondsLeft, setAutoRetrySecondsLeft] = useState<number>(0);

  // Pre-scan stage state (Fitur 2: Natural Language Contextual Receipt Processing)
  const [isPreScanStage, setIsPreScanStage] = useState(false);
  const [userInstructions, setUserInstructions] = useState('');

  // Fallback modal: Paste text from WhatsApp / GoFood / GrabFood / SMS
  const [showPasteModal, setShowPasteModal] = useState(false);
  const [pastedText, setPastedText] = useState('');
  const [pastedMerchant, setPastedMerchant] = useState('');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const prepareAbortRef = useRef<AbortController | null>(null);
  const scanAbortRef = useRef<AbortController | null>(null);
  const inFlightScanPromiseRef = useRef<Promise<void> | null>(null);
  const autoRetryTimerRef = useRef<number | null>(null);
  const failedProvidersRef = useRef<string[]>([]);
  const draftReceiptIdRef = useRef<string>(`rec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
  const isMountedRef = useRef<boolean>(true);
  const isUnloadingRef = useRef<boolean>(false);

  const clearAutoRetryTimer = () => {
    if (autoRetryTimerRef.current !== null) {
      window.clearTimeout(autoRetryTimerRef.current);
      autoRetryTimerRef.current = null;
    }
    if (isMountedRef.current) {
      setAutoRetryAt(0);
      setAutoRetrySecondsLeft(0);
    }
  };

  useEffect(() => {
    isMountedRef.current = true;
    isUnloadingRef.current = false;
    const handleUnload = () => {
      isUnloadingRef.current = true;
    };
    window.addEventListener('beforeunload', handleUnload);
    window.addEventListener('pagehide', handleUnload);
    const preloadTimer = window.setTimeout(() => {
      import('./ReceiptReviewStep').catch(() => {});
    }, 350);
    return () => {
      window.removeEventListener('beforeunload', handleUnload);
      window.removeEventListener('pagehide', handleUnload);
      window.clearTimeout(preloadTimer);
      clearAutoRetryTimer();
      isMountedRef.current = false;
      prepareAbortRef.current?.abort();
      scanAbortRef.current?.abort();
    };
  }, []);

  // Cooldown & auto-retry countdown ticker
  useEffect(() => {
    if (
      (!cooldownUntil || cooldownUntil <= Date.now()) &&
      (!autoRetryAt || autoRetryAt <= Date.now())
    ) {
      setCooldownSecondsLeft(0);
      setAutoRetrySecondsLeft(0);
      return;
    }
    const updateTick = () => {
      const now = Date.now();
      setCooldownSecondsLeft(cooldownUntil > now ? Math.ceil((cooldownUntil - now) / 1000) : 0);
      setAutoRetrySecondsLeft(autoRetryAt > now ? Math.ceil((autoRetryAt - now) / 1000) : 0);
    };
    updateTick();
    const id = window.setInterval(updateTick, 1000);
    return () => window.clearInterval(id);
  }, [cooldownUntil, autoRetryAt]);

  // Recover persisted OCR job & photo after page reload / navigation back
  useEffect(() => {
    const recovered = ReceiptOcrJobStore.recoverAfterReload(session.id, receiptNumber);
    if (!recovered) return;

    let cancelled = false;
    draftReceiptIdRef.current = recovered.draftReceiptId || draftReceiptIdRef.current;
    setOcrJobStatus(recovered.status);
    setScanErrorCode(recovered.errorCode || null);
    if (recovered.errorMessage) setScanError(recovered.errorMessage);
    if (Array.isArray(recovered.attemptedProviders)) {
      failedProvidersRef.current = recovered.attemptedProviders;
    }
    if (typeof recovered.autoRetryCount === 'number') {
      setAutoRetryCount(recovered.autoRetryCount);
    }
    if (recovered.cooldownUntil && recovered.cooldownUntil > Date.now()) {
      setCooldownUntil(recovered.cooldownUntil);
    }

    if (recovered.draftReceiptId) {
      Promise.all([
        ReceiptImageStore.getReceiptImageDataUrl(recovered.draftReceiptId).catch(() => null),
        ReceiptImageStore.getOriginalReceiptImageDataUrl(recovered.draftReceiptId).catch(() => null),
      ]).then(([savedPrimary, savedOriginal]) => {
        if (cancelled || !isMountedRef.current) return;
        const primaryUrl = savedPrimary || savedOriginal;
        if (primaryUrl) {
          setPreviewImage(primaryUrl);
          setIsPreScanStage(true);
        }
      });
    }

    return () => {
      cancelled = true;
    };
  }, [session.id, receiptNumber]);

  const persistDraftPhotoLocally = async (
    targetReceiptId: string,
    result: ReceiptScanProcessResult | null,
    fallbackUrl: string | null
  ) => {
    try {
      if (result) {
        await ReceiptImageStore.saveOriginalReceiptImage(targetReceiptId, result.originalBlob).catch(() => {});
        await ReceiptImageStore.saveReceiptImage(targetReceiptId, result.primaryBlob).catch(() => {});
      } else if (fallbackUrl) {
        await ReceiptImageStore.saveOriginalReceiptImage(targetReceiptId, fallbackUrl).catch(() => {});
        await ReceiptImageStore.saveReceiptImage(targetReceiptId, fallbackUrl).catch(() => {});
      }
    } catch {
      // Ignore IndexedDB transient failures
    }
  };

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
      // Save photo eagerly so it survives reload or Gemini errors
      void persistDraftPhotoLocally(draftReceiptIdRef.current, result, result.primaryDataUrl);
      return result;
    } finally {
      setIsRenderingPreview(false);
    }
  };

  // Called when user selects or captures a photo: prepares interactive draft locally (0 Gemini quota consumed)
  const handleSelectImage = async (file: File) => {
    clearAutoRetryTimer();
    prepareAbortRef.current?.abort();
    scanAbortRef.current?.abort();
    const controller = new AbortController();
    prepareAbortRef.current = controller;

    const freshReceiptId = `rec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    draftReceiptIdRef.current = freshReceiptId;
    failedProvidersRef.current = [];
    setAutoRetryCount(0);
    setCooldownUntil(0);
    setScanError(null);
    setScanErrorCode(null);
    setOcrJobStatus(null);
    setOcrStatusBadge(null);

    try {
      setIsPreparingScan(true);
      setIsEditingCorners(false);
      const originalKB = Math.max(1, Math.round(file.size / 1024));
      // Hybrid AI Vision + local Web Worker boundary detection -> automatic 4-point homography crop
      const draft = await prepareReceiptScanDraft(file, {
        signal: controller.signal,
        enableAiDetection: true,
      });
      if (controller.signal.aborted) return;

      const defaultMode: ReceiptScanMode = 'enhanced_color';
      const defaultQuad = draft.detectedQuad;
      setScanDraft(draft);
      setScanMode(defaultMode);
      setActiveQuad(defaultQuad);
      setHasCustomQuad(false);
      await rerenderFromDraft(draft, defaultMode, defaultQuad, originalKB);
      if (!controller.signal.aborted) {
        setIsPreScanStage(true);
      }
    } catch (err: any) {
      if (controller.signal.aborted) return;
      setScanError(err?.message || 'Gagal memuat gambar struk.');
    } finally {
      if (prepareAbortRef.current === controller) {
        setIsPreparingScan(false);
      }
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
    await persistDraftPhotoLocally(targetReceiptId, scanProcessResult, previewImage);

    await Promise.race([
      import('../services/paymentHubService')
        .then(({ PaymentHubService }) =>
          PaymentHubService.syncSingleReceiptToOwnerVault({
            sessionId: session.id,
            receiptId: targetReceiptId,
            receiptIndex: Math.max(0, receiptNumber - 1),
            primarySource: scanProcessResult ? scanProcessResult.primaryBlob : previewImage!,
            originalSource: scanProcessResult ? scanProcessResult.originalBlob : previewImage!,
            isProcessedScan: scanProcessResult ? scanProcessResult.status === 'enhanced' : false,
            shareToken: session.paymentHub?.shareToken,
          })
        )
        .catch(() => {}),
      new Promise<void>((resolve) => setTimeout(resolve, 3500)),
    ]);
    return true;
  };

  const buildAndCompleteReceipt = async (payload: {
    merchantName?: string;
    date?: string;
    currency?: string;
    paymentMethod?: string;
    items: ReceiptItem[];
    charges?: ReceiptCharge[];
    subtotal?: number;
    tax?: number;
    serviceCharge?: number;
    discount?: number;
    additionalFees?: number;
    grandTotal?: number;
    printedSubtotal?: number;
    printedGrandTotal?: number;
    fieldsToVerify?: string[];
    appliedInterpretations?: string[];
    unresolvedAmbiguities?: string[];
    validationWarnings?: string[];
    providerUsed?: string;
    modelUsed?: string;
    fallbackLayer?: number;
    requiresUserVerification?: boolean;
  }) => {
    const detectedMerchant = (payload.merchantName || '').trim();
    const isGeneric =
      !detectedMerchant ||
      detectedMerchant.toLowerCase() === 'resto / merchant' ||
      detectedMerchant.toLowerCase() === 'merchant' ||
      detectedMerchant.toLowerCase() === 'resto';
    const finalMerchantName = isGeneric ? 'Resto / Merchant' : detectedMerchant;
    const receiptLabel = isGeneric ? `Struk #${receiptNumber}` : detectedMerchant;

    const targetReceiptId = draftReceiptIdRef.current || `rec_${Date.now()}`;
    await persistReceiptImageIfAvailable(targetReceiptId);

    const parsedReceiptDate =
      typeof payload.date === 'string' && payload.date.trim()
        ? parseIndonesianDateTime(payload.date).calendarDateIso || payload.date.trim()
        : '';
    const fallbackDate =
      session.date?.trim() || new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);

    const subtotal =
      payload.subtotal ?? payload.items.reduce((acc, itm) => acc + (itm.totalPrice || 0), 0);
    const tax = payload.tax || 0;
    const serviceCharge = payload.serviceCharge || 0;
    const discount = payload.discount || 0;
    const additionalFees = payload.additionalFees || 0;
    const grandTotal =
      payload.grandTotal ?? Math.max(0, subtotal + tax + serviceCharge + additionalFees - discount);

    const hasAiInterpretationData = Boolean(
      payload.providerUsed ||
        payload.requiresUserVerification ||
        (payload.appliedInterpretations && payload.appliedInterpretations.length > 0) ||
        (payload.unresolvedAmbiguities && payload.unresolvedAmbiguities.length > 0) ||
        (payload.validationWarnings && payload.validationWarnings.length > 0) ||
        (payload.fieldsToVerify && payload.fieldsToVerify.length > 0)
    );

    const newReceipt: Receipt = {
      id: targetReceiptId,
      name: receiptLabel,
      merchantName: finalMerchantName,
      date: parsedReceiptDate || fallbackDate,
      currency: session.currency || 'IDR',
      ...(payload.paymentMethod ? { paymentMethod: payload.paymentMethod } : {}),
      hasReceiptImage: Boolean(previewImage || scanProcessResult),
      scanImageStatus: scanProcessResult?.status || 'original_fallback',
      scanMode: scanProcessResult?.scanMode || scanMode,
      items: payload.items,
      subtotal,
      tax,
      serviceCharge,
      discount,
      additionalFees,
      charges: payload.charges || [],
      ...(typeof payload.printedSubtotal === 'number' && payload.printedSubtotal > 0
        ? { printedSubtotal: payload.printedSubtotal }
        : {}),
      ...(typeof payload.printedGrandTotal === 'number' && payload.printedGrandTotal > 0
        ? { printedGrandTotal: payload.printedGrandTotal }
        : {}),
      userContext: userInstructions.trim() || undefined,
      ...(hasAiInterpretationData
        ? {
            aiInterpretations: {
              ...(payload.providerUsed ? { providerUsed: payload.providerUsed } : {}),
              ...(payload.modelUsed ? { modelUsed: payload.modelUsed } : {}),
              ...(typeof payload.fallbackLayer === 'number'
                ? { fallbackLayer: payload.fallbackLayer }
                : {}),
              ...(payload.requiresUserVerification ? { requiresUserVerification: true } : {}),
              appliedInterpretations: payload.appliedInterpretations,
              unresolvedAmbiguities: payload.unresolvedAmbiguities,
              validationWarnings: payload.validationWarnings,
              fieldsToVerify: payload.fieldsToVerify,
            },
          }
        : {}),
      grandTotal,
      feeDistribution: 'proportional',
      discountDistribution: 'proportional',
    };

    clearAutoRetryTimer();
    ReceiptOcrJobStore.clearJob(session.id, receiptNumber);
    setOcrJobStatus('completed');
    setIsPreScanStage(false);
    onReceiptReady(newReceipt);
  };

  // Triggered when user clicks "Simpan & Proses Struk", "Coba Lagi Sekarang", "Proses Ulang", or Layer 5 auto-recovery
  const handleExecuteScan = async (options?: { bypassCache?: boolean; isAutoRetry?: boolean; autoRetryAttempt?: number }) => {
    if (!previewImage) return;
    if (inFlightScanPromiseRef.current) {
      return inFlightScanPromiseRef.current;
    }

    const bypassCache = Boolean(options?.bypassCache);
    const isAutoRetry = Boolean(options?.isAutoRetry);
    const currentRetryIndex = isAutoRetry ? Math.max(1, options?.autoRetryAttempt ?? autoRetryCount + 1) : 0;

    if (!isAutoRetry) {
      clearAutoRetryTimer();
      setAutoRetryCount(0);
    }
    if (bypassCache) {
      failedProvidersRef.current = [];
    }

    const targetReceiptId = draftReceiptIdRef.current || `rec_${Date.now()}`;
    draftReceiptIdRef.current = targetReceiptId;
    const imageHash = computeFastContentHash(previewImage);
    const instrTrimmed = userInstructions.trim();
    const instrHash = computeFastContentHash(instrTrimmed.toLowerCase());
    const queueDedupKey = `${session.id}::${receiptNumber}::${imageHash}::${instrHash}${bypassCache ? '::fresh' : ''}`;

    const runPromise = ReceiptScanQueue.enqueue(
      queueDedupKey,
      async () => {
        const controller = new AbortController();
        scanAbortRef.current?.abort();
        scanAbortRef.current = controller;

        const saveJobSnapshot = (patch: Partial<PersistedReceiptOcrJob>) => {
          const current = ReceiptOcrJobStore.getJob(session.id, receiptNumber);
          const now = Date.now();
          const nextJob: PersistedReceiptOcrJob = {
            jobId: current?.jobId || `ocr_${targetReceiptId}`,
            sessionId: session.id,
            receiptNumber,
            draftReceiptId: targetReceiptId,
            scanMode: scanProcessResult?.scanMode || scanMode,
            scanImageStatus: scanProcessResult?.status || 'original_fallback',
            status: 'queued',
            attempts: current?.attempts ?? 0,
            createdAt: current?.createdAt ?? now,
            ...current,
            ...patch,
            imageHash,
            instructionsHash: instrHash,
            updatedAt: now,
          };
          ReceiptOcrJobStore.saveJob(nextJob);
        };

        const markAiFailure = (params: {
          error: string;
          errorCode: string;
          upstreamStatus?: number | null;
          retryable?: boolean;
          isDailyQuotaExhausted?: boolean;
          cooldownMs?: number;
          activeProvider?: string;
          activeModel?: string;
          attemptedProviders?: string[];
        }) => {
          const until =
            params.cooldownMs && params.cooldownMs > 0 ? Date.now() + params.cooldownMs : undefined;
          if (until) {
            setCooldownUntil(until);
          }
          if (Array.isArray(params.attemptedProviders)) {
            failedProvidersRef.current = params.attemptedProviders;
          }

          const shouldScheduleAutoRetry =
            Boolean(params.retryable) &&
            !params.isDailyQuotaExhausted &&
            params.errorCode !== 'auth' &&
            params.errorCode !== 'invalid_request' &&
            currentRetryIndex < 3 &&
            isMountedRef.current &&
            !isUnloadingRef.current;

          let nextRetryTime: number | undefined;
          if (shouldScheduleAutoRetry) {
            const delayMs = computeClientAutoRetryDelayMs(currentRetryIndex, params.cooldownMs || 0);
            nextRetryTime = Date.now() + delayMs;
            setAutoRetryCount(currentRetryIndex);
            setAutoRetryAt(nextRetryTime);
            autoRetryTimerRef.current = window.setTimeout(() => {
              autoRetryTimerRef.current = null;
              if (isMountedRef.current && !isUnloadingRef.current) {
                void handleExecuteScan({
                  bypassCache: false,
                  isAutoRetry: true,
                  autoRetryAttempt: currentRetryIndex + 1,
                });
              }
            }, delayMs);
          } else {
            setAutoRetryAt(0);
          }

          setOcrJobStatus('failed');
          setOcrStatusBadge('Pembacaan AI Terkendala');
          setScanErrorCode(params.errorCode);
          setScanError(params.error);
          saveJobSnapshot({
            status: 'failed',
            errorCode: params.errorCode,
            errorMessage: params.error,
            retryable: params.retryable ?? true,
            isDailyQuotaExhausted: params.isDailyQuotaExhausted,
            upstreamStatus: params.upstreamStatus ?? undefined,
            cooldownUntil: until,
            activeProvider: params.activeProvider,
            activeModel: params.activeModel,
            attemptedProviders: params.attemptedProviders,
            autoRetryCount: currentRetryIndex,
            nextAutoRetryAt: nextRetryTime,
          });
        };

        try {
          setIsScanning(true);
          setScanError(null);
          setScanErrorCode(null);
          setOcrJobStatus('queued');
          setOcrStatusBadge('Menyimpan Foto & Antrean AI');
          setScanStepMessage('Menyimpan foto struk ke perangkat agar aman...');

          // 1. Save photo locally BEFORE calling AI so failures/reloads never lose it
          await persistDraftPhotoLocally(targetReceiptId, scanProcessResult, previewImage);
          if (controller.signal.aborted) return;

          if (bypassCache) {
            ReceiptOcrJobStore.removeCachedOcrResult(imageHash, instrTrimmed);
          } else {
            // 2. Check idempotent hash cache (0 AI requests when identical receipt + instructions)
            const cached = ReceiptOcrJobStore.getCachedOcrResult(imageHash, instrTrimmed);
            if (cached && cached.items && cached.items.length > 0) {
              setOcrJobStatus('completed');
              setOcrStatusBadge('Pembacaan struk berhasil');
              setScanStepMessage('Pembacaan struk berhasil! Memuat hasil tersimpan...');
              await buildAndCompleteReceipt(cached);
              return;
            }
          }

          // 3. Respect offline state without losing photo
          const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
          if (isOffline) {
            markAiFailure({
              error:
                'Koneksi internet perangkat terputus. Foto struk Anda tetap aman — NanSplit akan mencoba kembali saat koneksi pulih atau gunakan Tempel Teks / Isi Manual.',
              errorCode: 'network_error',
              retryable: true,
            });
            return;
          }

          // 4. Multi-Provider Intelligent Fallback Routing (Layers 1-4)
          setOcrJobStatus('analyzing');
          setOcrStatusBadge('Gemini • AI Utama');
          setScanStepMessage('Membaca struk dengan Gemini...');
          saveJobSnapshot({
            status: 'analyzing',
            attempts: currentRetryIndex + 1,
            activeProvider: 'gemini',
            activeModel: 'gemini-3.5-flash-lite',
          });

          const reqController = new AbortController();
          const timer = window.setTimeout(
            () => reqController.abort(new Error('Client OCR timeout')),
            65000
          );
          const onOuter = () => reqController.abort(controller.signal.reason);
          controller.signal.addEventListener('abort', onOuter, { once: true });

          let result: any;
          try {
            const resp = await fetch('/api/scan-receipt', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                imageBase64: previewImage,
                mimeType: 'image/jpeg',
                userInstructions: instrTrimmed || undefined,
                bypassCache,
                failedProvidersHint: bypassCache ? [] : failedProvidersRef.current,
                streamProgress: true,
              }),
              signal: reqController.signal,
            });

            const contentType = (resp.headers.get('content-type') || '').toLowerCase();
            if (contentType.includes('application/x-ndjson') && resp.body) {
              const reader = resp.body.getReader();
              const decoder = new TextDecoder();
              let buffer = '';
              let finalOutcome: { httpStatus: number; json: any } | null = null;

              const processLine = (line: string) => {
                const trimmed = line.trim();
                if (!trimmed) return;
                let ev: any = null;
                try {
                  ev = JSON.parse(trimmed);
                } catch {
                  return;
                }
                if (!isMountedRef.current || controller.signal.aborted) return;
                if (ev.type === 'status') {
                  if (ev.phase === 'validating') {
                    setOcrJobStatus('validating');
                    setOcrStatusBadge('Validasi Hasil');
                    setScanStepMessage('Memvalidasi hasil pembacaan...');
                  } else if (ev.phase === 'document_ocr') {
                    setOcrJobStatus('document_ocr');
                    setOcrStatusBadge('Document OCR Cadangan');
                    setScanStepMessage('Mengalihkan ke layanan pembacaan dokumen...');
                    saveJobSnapshot({
                      status: 'document_ocr',
                      activeProvider: ev.provider,
                      activeModel: ev.model,
                      fallbackLayer: ev.layer,
                    });
                  } else if (ev.phase === 'alternative_provider') {
                    setOcrJobStatus('switching_provider');
                    setOcrStatusBadge(
                      ev.provider
                        ? `Provider Alternatif • ${String(ev.provider).toUpperCase()}`
                        : 'AI Provider Alternatif'
                    );
                    setScanStepMessage('Mengalihkan ke AI provider alternatif...');
                    saveJobSnapshot({
                      status: 'switching_provider',
                      activeProvider: ev.provider,
                      activeModel: ev.model,
                      fallbackLayer: ev.layer,
                    });
                  } else if (ev.phase === 'alternative_model') {
                    setOcrJobStatus('switching_model');
                    setOcrStatusBadge(
                      ev.model ? `Model Alternatif • ${ev.model}` : 'Model AI Alternatif'
                    );
                    setScanStepMessage('Model utama sedang sibuk, mencoba model alternatif...');
                    saveJobSnapshot({
                      status: 'switching_model',
                      activeProvider: ev.provider || 'gemini',
                      activeModel: ev.model,
                      fallbackLayer: ev.layer || 2,
                      attempts: Math.max(1, Number(ev.attempt) || 1),
                    });
                  } else if (ev.phase === 'retrying_primary') {
                    setOcrJobStatus('retrying');
                    setOcrStatusBadge(
                      ev.model ? `Mencoba Ulang • ${ev.model}` : 'Mencoba Ulang Model Utama'
                    );
                    setScanStepMessage('Model utama sedang sibuk, mencoba ulang sebentar...');
                    saveJobSnapshot({
                      status: 'retrying',
                      activeProvider: 'gemini',
                      activeModel: ev.model,
                      fallbackLayer: 1,
                      attempts: Math.max(2, Number(ev.attempt) || 2),
                    });
                  } else {
                    setOcrJobStatus('analyzing');
                    setOcrStatusBadge(ev.model ? `Gemini • ${ev.model}` : 'Gemini AI');
                    setScanStepMessage('Membaca struk dengan Gemini...');
                  }
                } else if (ev.type === 'result') {
                  finalOutcome = {
                    httpStatus: Number(ev.httpStatus) || resp.status,
                    json: ev.body,
                  };
                }
              };

              while (true) {
                const { value, done } = await reader.read();
                if (value) {
                  buffer += decoder.decode(value, { stream: !done });
                  const lines = buffer.split('\n');
                  buffer = lines.pop() ?? '';
                  for (const l of lines) {
                    processLine(l);
                  }
                }
                if (done) {
                  if (buffer.trim()) {
                    processLine(buffer);
                  }
                  break;
                }
              }

              if (finalOutcome && finalOutcome.json) {
                result = {
                  ok:
                    finalOutcome.httpStatus >= 200 &&
                    finalOutcome.httpStatus < 300 &&
                    finalOutcome.json?.success === true,
                  status: finalOutcome.httpStatus,
                  ...finalOutcome.json,
                };
              } else {
                result = {
                  ok: false,
                  status: resp.status || 500,
                  errorCode: 'invalid_json',
                  retryable: true,
                  isDailyQuotaExhausted: false,
                  error:
                    'Aliran respons server terputus sebelum hasil pembacaan struk lengkap diterima. Foto struk Anda tetap aman.',
                };
              }
            } else {
              const text = await resp.text();
              let json: any = null;
              try {
                json = JSON.parse(text);
              } catch {
                json = null;
              }
              if (!json) {
                result = {
                  ok: false,
                  status: resp.status,
                  errorCode:
                    resp.status === 413
                      ? 'invalid_request'
                      : resp.status >= 500
                        ? 'server_error'
                        : 'invalid_json',
                  retryable: resp.status >= 500,
                  isDailyQuotaExhausted: false,
                  error:
                    resp.status === 413
                      ? 'Ukuran foto struk melebihi batas server.'
                      : resp.status >= 500
                        ? `Server mengembalikan HTTP ${resp.status} tanpa respons JSON valid. Foto struk Anda tetap aman.`
                        : `Respons server (HTTP ${resp.status}) tidak berbentuk JSON valid. Foto struk Anda tetap aman.`,
                };
              } else {
                result = {
                  ok: resp.ok && json?.success === true,
                  status: resp.status,
                  ...json,
                };
              }
            }
          } catch (err: any) {
            if (controller.signal.aborted) throw err;
            const isTimeout =
              err?.name === 'AbortError' ||
              String(err?.message || '').toLowerCase().includes('timeout');
            result = {
              ok: false,
              status: 0,
              errorCode: isTimeout ? 'timeout' : 'network_error',
              retryable: true,
              isDailyQuotaExhausted: false,
              error: isTimeout
                ? 'Permintaan pembacaan struk melewati batas waktu tunggu (58 detik). Foto struk Anda tetap aman.'
                : 'Koneksi jaringan ke server terputus saat memproses foto struk. Foto struk Anda tetap aman.',
            };
          } finally {
            window.clearTimeout(timer);
            controller.signal.removeEventListener('abort', onOuter);
          }

          if (controller.signal.aborted || isUnloadingRef.current) return;

          if (result.ok && result.data) {
            const data = result.data;
            const items: ReceiptItem[] = (data.items || []).map((itm: any, index: number) => {
              const discountEntries =
                Array.isArray(itm.discountEntries) && itm.discountEntries.length > 0
                  ? itm.discountEntries.map((d: any, dIdx: number) => ({
                      id: d.id || `disc_${Date.now()}_${index}_${dIdx}`,
                      name: String(d.name || `Diskon #${dIdx + 1}`).trim(),
                      amount: Math.max(0, Number(d.amount) || 0),
                      ...(d.percentage !== undefined && d.percentage !== null
                        ? { percentage: Number(d.percentage) }
                        : {}),
                      ...(d.source ? { source: String(d.source) } : {}),
                      ocrStatus:
                        d.ocrStatus === 'needs_verification' || d.ocrStatus === 'unclear'
                          ? d.ocrStatus
                          : 'identified',
                    }))
                  : undefined;
              const qty = itm.quantity || 1;
              const totalNet = Number(itm.totalPrice ?? qty * (itm.unitPrice || 0)) || 0;
              const grossVal =
                typeof itm.grossTotalPrice === 'number' && itm.grossTotalPrice > 0
                  ? itm.grossTotalPrice
                  : undefined;
              return {
                id: `item_${Date.now()}_${index}`,
                name: itm.name || `Item #${index + 1}`,
                quantity: qty,
                unitPrice: itm.unitPrice || Math.round((grossVal || totalNet) / qty),
                ...(grossVal !== undefined ? { grossTotalPrice: grossVal } : {}),
                ...(discountEntries ? { discountEntries } : {}),
                totalPrice: totalNet,
                allocations: [],
                confidence: itm.confidence || 'medium',
              };
            });

            if (
              items.length === 0 &&
              ((data.grandTotal && data.grandTotal > 0) || (data.subtotal && data.subtotal > 0))
            ) {
              const totalVal = data.grandTotal || data.subtotal;
              items.push({
                id: `item_${Date.now()}_0`,
                name: 'Total Belanja Struk',
                quantity: 1,
                unitPrice: totalVal,
                totalPrice: totalVal,
                allocations: [],
                confidence: 'low',
              });
            }

            if (items.length > 0) {
              const payloadToCache = {
                merchantName: data.merchantName,
                date: data.date,
                currency: data.currency,
                paymentMethod: data.paymentMethod,
                items,
                charges: data.charges || [],
                subtotal: data.subtotal,
                tax: data.tax,
                serviceCharge: data.serviceCharge,
                discount: data.discount,
                additionalFees: data.additionalFees,
                grandTotal: data.grandTotal,
                printedSubtotal: data.printedSubtotal,
                printedGrandTotal: data.printedGrandTotal,
                fieldsToVerify: data.fieldsToVerify,
                appliedInterpretations: data.appliedInterpretations,
                unresolvedAmbiguities: data.unresolvedAmbiguities,
                validationWarnings: data.validationWarnings,
                providerUsed: result.providerUsed,
                modelUsed: result.model,
                fallbackLayer: result.fallbackLayer,
                requiresUserVerification: Boolean(data.requiresUserVerification),
              };
              ReceiptOcrJobStore.saveCachedOcrResult(imageHash, instrTrimmed, payloadToCache);
              setOcrStatusBadge('Pembacaan struk berhasil');
              setScanStepMessage('Pembacaan struk berhasil');
              await buildAndCompleteReceipt(payloadToCache);
              return;
            }

            markAiFailure({
              error:
                'AI tidak menemukan baris menu maupun nominal yang terbaca pada foto struk ini. Pastikan foto jelas lalu tekan Coba Lagi Sekarang atau gunakan Tempel Teks / Isi Manual.',
              errorCode: 'empty_items',
              retryable: true,
              activeProvider: result.providerUsed,
              activeModel: result.model,
              attemptedProviders: result.attemptedProviders,
            });
            return;
          }

          let cooldownMs = 0;
          if (result.isDailyQuotaExhausted || result.errorCode === 'quota_exhausted') {
            cooldownMs = Math.max(
              30_000,
              Math.min(180_000, Number(result.cooldownRemainingMs) || 60_000)
            );
          } else if (result.errorCode === 'rate_limited' && result.retryAfterMs) {
            cooldownMs = Math.min(30_000, Math.max(3000, Number(result.retryAfterMs)));
          }

          markAiFailure({
            error:
              result.error ||
              'Pembacaan struk gagal diproses oleh layanan AI. Foto struk Anda tetap aman — tekan Coba Lagi Sekarang atau gunakan Tempel Teks / Isi Manual.',
            errorCode: result.errorCode || 'unknown',
            upstreamStatus: result.upstreamStatus ?? result.status,
            retryable: result.retryable ?? true,
            isDailyQuotaExhausted: Boolean(result.isDailyQuotaExhausted),
            cooldownMs,
            attemptedProviders: result.attemptedProviders,
          });
        } catch (err: any) {
          if (controller.signal.aborted || isUnloadingRef.current || err?.name === 'AbortError') {
            return;
          }
          markAiFailure({
            error:
              'Terjadi gangguan tidak terduga saat memproses struk. Foto struk Anda tetap aman — tekan Coba Lagi Sekarang atau gunakan Tempel Teks / Isi Manual.',
            errorCode: 'unknown',
            retryable: true,
          });
        } finally {
          if (isMountedRef.current) {
            setIsScanning(false);
          }
          if (scanAbortRef.current === controller) {
            scanAbortRef.current = null;
          }
          inFlightScanPromiseRef.current = null;
        }
      },
      (ahead) => {
        if (isMountedRef.current) {
          setIsScanning(true);
          setOcrJobStatus('queued');
          setOcrStatusBadge(`Antrean Struk (${ahead})`);
          setScanStepMessage('Menunggu proses struk sebelumnya selesai agar tidak bertabrakan...');
        }
      }
    ).promise;

    inFlightScanPromiseRef.current = runPromise;
    return runPromise;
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

    const newReceiptId = draftReceiptIdRef.current || `rec_${Date.now()}`;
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

    ReceiptOcrJobStore.clearJob(session.id, receiptNumber);
    setShowPasteModal(false);
    setIsPreScanStage(false);
    onReceiptReady(newReceipt);
  };

  // Manual entry fallback
  const handleManualEntry = async () => {
    const defaultLabel = `Struk #${receiptNumber}`;
    const fallbackDate =
      session.date?.trim() || new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
    const newReceiptId = draftReceiptIdRef.current || `rec_${Date.now()}`;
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

    ReceiptOcrJobStore.clearJob(session.id, receiptNumber);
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
            <h3 className="text-sm font-bold text-slate-900">
              Mendeteksi Sudut Dokumen &amp; Merapikan Scan...
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Mengenali 4 sudut kertas dengan AI Vision, meluruskan perspektif, dan membersihkan pencahayaan otomatis.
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
          <div className="space-y-1.5">
            {ocrStatusBadge && (
              <span
                data-ocr-status={ocrJobStatus || 'analyzing'}
                className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-indigo-500/20 text-indigo-200 border border-indigo-400/30"
              >
                {ocrStatusBadge}
              </span>
            )}
            <h3 className="text-lg font-bold">
              {ocrJobStatus === 'switching_provider'
                ? 'Mengalihkan ke AI provider alternatif...'
                : ocrJobStatus === 'document_ocr'
                  ? 'Mengalihkan ke layanan pembacaan dokumen...'
                  : ocrJobStatus === 'switching_model'
                    ? 'Model utama sedang sibuk, mencoba model alternatif...'
                    : ocrJobStatus === 'validating'
                      ? 'Memvalidasi hasil pembacaan...'
                      : ocrJobStatus === 'queued'
                        ? 'Menunggu antrean pemrosesan struk...'
                        : 'Membaca struk dengan Gemini...'}
            </h3>
            <p className="text-xs text-slate-300 mt-1">{scanStepMessage}</p>
            {compressionMetrics && (
              <div className="inline-flex items-center gap-1.5 mt-3 px-2.5 py-1 bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 rounded-full text-[11px] font-medium">
                <span>Foto Struk Tersimpan Aman: {compressionMetrics.compressedKB} KB</span>
              </div>
            )}
          </div>
          <div className="w-48 h-1.5 bg-slate-800 rounded-full mx-auto overflow-hidden">
            <div className="w-full h-full bg-indigo-500 animate-pulse" />
          </div>
        </div>
      ) : null}

      {/* Error state card with accurate diagnosis, auto-recovery countdown & manual actions */}
      {scanError && !isScanning && (
        <div
          className="bg-rose-50 border border-rose-200 rounded-2xl p-5 space-y-4 shadow-xs"
          data-ocr-status={ocrJobStatus || 'failed'}
          data-ocr-error-code={scanErrorCode || 'unknown'}
        >
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-rose-100 text-rose-600 flex items-center justify-center shrink-0">
              <AlertCircle className="w-5 h-5" />
            </div>
            <div className="space-y-1 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm font-bold text-rose-900">Pembacaan Struk Terkendala</h3>
                {previewImage && (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-100 text-emerald-800">
                    Foto Struk Tetap Tersimpan
                  </span>
                )}
              </div>
              <p className="text-xs text-rose-700 leading-relaxed">{scanError}</p>
              {autoRetrySecondsLeft > 0 ? (
                <div className="mt-2 inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-amber-100/80 border border-amber-300 text-[11px] font-semibold text-amber-900">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>
                    Mencoba kembali otomatis dalam {autoRetrySecondsLeft} detik (percobaan #{autoRetryCount + 1}/3)...
                  </span>
                  <button
                    type="button"
                    onClick={() => clearAutoRetryTimer()}
                    className="underline font-bold ml-1 cursor-pointer"
                  >
                    Batalkan
                  </button>
                </div>
              ) : autoRetryCount >= 3 ? (
                <div className="mt-2 inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-slate-100 border border-slate-300 text-[11px] font-medium text-slate-700">
                  <span>
                    3x percobaan otomatis telah selesai dijalankan. Tekan Coba Lagi Sekarang atau pilih Tempel Teks / Isi Manual.
                  </span>
                </div>
              ) : null}
            </div>
          </div>

          <div className="bg-white/80 rounded-xl p-3 border border-rose-200 space-y-2">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
              Pilihan Tindakan (Foto Struk Tetap Aman):
            </div>
            <div className="flex flex-wrap gap-2">
              {previewImage && (
                <>
                  <button
                    type="button"
                    disabled={cooldownSecondsLeft > 0 || isScanning}
                    onClick={() => void handleExecuteScan({ bypassCache: false })}
                    className="px-3 py-2 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white font-medium text-xs rounded-lg transition-colors flex items-center gap-1.5 shadow-xs cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>
                      {cooldownSecondsLeft > 0
                        ? `Coba Lagi Sekarang (${cooldownSecondsLeft}s)`
                        : 'Coba Lagi Sekarang'}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={isScanning}
                    onClick={() => void handleExecuteScan({ bypassCache: true })}
                    className="px-3 py-2 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white font-medium text-xs rounded-lg transition-colors flex items-center gap-1.5 shadow-xs cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Proses Ulang</span>
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => {
                  clearAutoRetryTimer();
                  setShowPasteModal(true);
                }}
                className="px-3 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-medium text-xs rounded-lg transition-colors flex items-center gap-1.5 shadow-xs cursor-pointer"
              >
                <Clipboard className="w-3.5 h-3.5" />
                <span>Tempel Teks / Chat WA</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  clearAutoRetryTimer();
                  void handleManualEntry();
                }}
                className="px-3 py-2 bg-slate-900 hover:bg-slate-800 text-white font-medium text-xs rounded-lg transition-colors flex items-center gap-1.5 shadow-xs cursor-pointer"
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>Isi Manual</span>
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
                  <span
                    data-crop-source={hasCustomQuad ? 'custom' : scanDraft?.detectionSource || 'auto'}
                    className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md"
                  >
                    {hasCustomQuad
                      ? 'Kustom 4 Sudut + Perspektif'
                      : scanDraft?.detectionSource === 'gemini_vision'
                        ? 'Auto-Crop AI + Luruskan Perspektif'
                        : 'Auto-Crop + Luruskan Perspektif'}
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

                {scanDraft?.aiQualityIssues?.hasFingerCoveringText && (
                  <div className="text-[11px] text-rose-800 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2 flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                    <span>
                      {scanDraft.aiQualityIssues.occludedTextWarning ||
                        'Sebagian tulisan struk terlihat tertutup jari/objek. Sistem tidak dapat menebak tulisan yang tertutup; periksa total akhir atau foto ulang bila angka penting terhalang.'}
                    </span>
                  </div>
                )}

                {scanDraft &&
                  !hasCustomQuad &&
                  (Boolean(scanDraft.lowConfidenceWarning) ||
                    (!scanDraft.detectedQuad && !scanDraft.isAlreadyTightFrame)) && (
                    <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 flex items-center justify-between gap-2">
                      <span>
                        {scanDraft.lowConfidenceWarning ||
                          'Batas kertas tidak terdeteksi otomatis; frame penuh dipertahankan agar tidak terpotong.'}
                      </span>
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
                prepareAbortRef.current?.abort();
                scanAbortRef.current?.abort();
                ReceiptOcrJobStore.clearJob(session.id, receiptNumber);
                setIsPreScanStage(false);
                setIsEditingCorners(false);
                setPreviewImage(null);
                setScanDraft(null);
                setScanProcessResult(null);
                setActiveQuad(null);
                setHasCustomQuad(false);
                setScanError(null);
                setOcrJobStatus(null);
              }}
              className="px-3.5 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer inline-flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Ulangi Scan</span>
            </button>

            <button
              type="button"
              disabled={isRenderingPreview || isScanning}
              onClick={() => handleExecuteScan()}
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
