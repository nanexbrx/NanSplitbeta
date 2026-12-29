import { playSound, useErrorSound } from '../utils/sound';
import { parsePastedItem } from '../utils/pastedItem';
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
  ArrowRight,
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
import { Sheet } from './Sheet';
import { StepBar } from './StepBar';
import { isScanTrusted } from '../utils/receiptDraft';
import { PerfProfiler } from '../utils/perfInstrumentation';

interface ReceiptScannerStepProps {
  session: BillSession;
  receiptNumber: number;
  /** `trusted`: tidak perlu dicek lagi sebelum dibagi */
  onReceiptReady: (receipt: Receipt, trusted: boolean) => void;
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
  useErrorSound(scanError);
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [scanDraft, setScanDraft] = useState<ReceiptScanDraft | null>(null);
  const [scanProcessResult, setScanProcessResult] = useState<ReceiptScanProcessResult | null>(null);
  const [scanMode, setScanMode] = useState<ReceiptScanMode>('enhanced_color');
  const [activeQuad, setActiveQuad] = useState<ReceiptQuad | null>(null);
  const [hasCustomQuad, setHasCustomQuad] = useState(false);
  const [isEditingCorners, setIsEditingCorners] = useState(false);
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
    PerfProfiler.markSetupMounted();
    isMountedRef.current = true;
    isUnloadingRef.current = false;
    const handleUnload = () => {
      isUnloadingRef.current = true;
    };
    window.addEventListener('beforeunload', handleUnload);
    window.addEventListener('pagehide', handleUnload);
    const preloadTimer = window.setTimeout(() => {
      import('./MembersStep').catch(() => {});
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
    originalKB?: number
  ) => {
    setIsRenderingPreview(true);
    try {
      const result = await renderReceiptScanDraft(draft, { mode, quad });
      setScanProcessResult(result);
      setPreviewImage(result.primaryDataUrl);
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

  const handleApplyCustomQuad = async (rawQuad: ReceiptQuad) => {
    if (!scanDraft) return;
    const ordered = preserveAnchorOrderQuad(rawQuad);
    const nextMode = scanMode === 'original_color' ? 'enhanced_color' : scanMode;
    setScanMode(nextMode);
    setActiveQuad(ordered);
    setHasCustomQuad(true);
    setIsEditingCorners(false);
    await rerenderFromDraft(scanDraft, nextMode, ordered);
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
    playSound('ready');
    onReceiptReady(newReceipt, isScanTrusted(newReceipt));
  };

  // Triggered when user clicks "Simpan & Proses Struk", "Coba lagi", "Proses Ulang", or Layer 5 auto-recovery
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
                'Koneksi internet perangkat terputus. Foto struk Anda tetap aman — NanSplit akan mencoba kembali saat koneksi pulih atau gunakan Tempel Teks / Ketik sendiri.',
              errorCode: 'network_error',
              retryable: true,
            });
            return;
          }

          // 4. Multi-Provider Intelligent Fallback Routing (Layers 1-4)
          setOcrJobStatus('analyzing');
          setOcrStatusBadge('Gemini • AI Utama');
          setScanStepMessage('Memproses struk...');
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
                    setScanStepMessage('Memproses struk...');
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
                'AI tidak menemukan baris menu maupun nominal yang terbaca pada foto struk ini. Pastikan foto jelas lalu tekan Coba lagi atau gunakan Tempel Teks / Ketik sendiri.',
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
              'Pembacaan struk gagal diproses oleh layanan AI. Foto struk Anda tetap aman — tekan Coba lagi atau gunakan Tempel Teks / Ketik sendiri.',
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
              'Terjadi gangguan tidak terduga saat memproses struk. Foto struk Anda tetap aman — tekan Coba lagi atau gunakan Tempel Teks / Ketik sendiri.',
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

  // Fallback: Parse pasted text from WhatsApp / Notes / Grab / GoFood
  const handleParsePastedText = async () => {
    if (!pastedText.trim()) return;

    const lines = pastedText.split('\n').map((l) => l.trim()).filter(Boolean);
    const parsedItems: ReceiptItem[] = [];

    lines.forEach((line, idx) => {
      // Find all numbers in the line that look like prices (e.g. 25000, 25.000, 25,000)
      const cleanLine = line.replace(/rp\.?/gi, '').trim();
      const parsed = parsePastedItem(line);

      if (parsed) {
        parsedItems.push({
          id: `item_paste_${Date.now()}_${idx}`,
          name: parsed.name || `Item #${idx + 1}`,
          quantity: parsed.quantity,
          unitPrice: parsed.unitPrice,
          totalPrice: parsed.unitPrice * parsed.quantity,
          allocations: [],
          confidence: 'high',
        });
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
    onReceiptReady(newReceipt, true);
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
    onReceiptReady(emptyReceipt, false);
  };

  const handleRetakePhoto = () => {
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
  };

  const isCheckingPhoto = isPreScanStage && Boolean(previewImage) && !isScanning && !isPreparingScan;

  /** Paling banyak satu peringatan, yang paling penting dulu */
  const photoWarning = ((): string | null => {
    if (!scanDraft) return null;
    if (scanDraft.receiptCount === 0) return 'Struknya tidak ketemu di foto ini. Coba foto ulang.';
    if (scanDraft.aiQualityIssues?.hasFingerCoveringText) {
      return 'Ada tulisan yang tertutup. Foto ulang kalau itu nama pesanan atau harga.';
    }
    if (hasCustomQuad) return null;
    if ((scanDraft.receiptCount ?? 0) > 1) {
      return `Ada ${scanDraft.receiptCount} struk di foto. Yang dibaca cuma yang ini, sisanya tambahkan satu-satu.`;
    }
    if (scanDraft.isApproximateCrop) return 'Tepi struk kurang jelas. Pastikan tidak ada tulisan yang terpotong.';
    if (!scanDraft.detectedQuad && !scanDraft.isAlreadyTightFrame) {
      return 'Fotonya dipakai utuh. Potong ulang kalau ada barang lain yang ikut.';
    }
    return null;
  })();

  return (
    <div className="max-w-xl mx-auto px-4 py-6 sm:py-8 space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-ink">
          {!isCheckingPhoto ? 'Tambah struk' : isEditingCorners ? 'Potong foto' : 'Cek fotonya'}
        </h1>
        <p className="text-sm text-muted mt-1">
          {!isCheckingPhoto
            ? 'Foto struknya, pesanan dan harga terisi sendiri.'
            : isEditingCorners
              ? 'Geser 4 titik ke sudut struk.'
              : 'Semua tulisan di struk harus kelihatan.'}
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
        <div className="bg-surface border border-brand-line rounded-2xl p-6 text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-brand-soft text-brand-ink flex items-center justify-center mx-auto border border-brand-line">
            <ScanLine className="w-6 h-6 animate-pulse" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-ink">
              Mencari struk di foto
            </h3>
            <p className="text-xs text-muted mt-0.5">
              Sebentar ya.
            </p>
          </div>
        </div>
      )}

      {/* Scanning loading card */}
      {isScanning ? (
        <div className="bg-card text-white rounded-3xl p-8 text-center space-y-4">
          <div className="w-14 h-14 rounded-2xl bg-white/15 text-white flex items-center justify-center mx-auto">
            <Loader2 className="w-7 h-7 animate-spin" />
          </div>
          <div className="space-y-1.5">
            {ocrStatusBadge && (
              <span
                data-ocr-status={ocrJobStatus || 'analyzing'}
                className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-white/15 text-white"
              >
                {ocrStatusBadge}
              </span>
            )}
            <h3 className="text-lg font-semibold">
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
                        : 'Memproses struk...'}
            </h3>
            <p className="text-sm text-on-card mt-1">{scanStepMessage}</p>
            {compressionMetrics && (
              <div className="inline-flex items-center gap-1.5 mt-3 px-2.5 py-1 bg-white/15 text-white rounded-full text-xs font-medium">
                <span>Foto Struk Tersimpan Aman: {compressionMetrics.compressedKB} KB</span>
              </div>
            )}
          </div>
          <div className="w-48 h-1.5 bg-white/20 rounded-full mx-auto overflow-hidden">
            <div className="w-full h-full bg-white animate-pulse" />
          </div>
        </div>
      ) : null}

      {/* Error state card with accurate diagnosis, auto-recovery countdown & manual actions */}
      {scanError && !isScanning && (
        <div
          className="bg-danger-soft border border-danger-line rounded-2xl p-5 space-y-4"
          data-ocr-status={ocrJobStatus || 'failed'}
          data-ocr-error-code={scanErrorCode || 'unknown'}
        >
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-danger-soft text-danger flex items-center justify-center shrink-0">
              <AlertCircle className="w-5 h-5" />
            </div>
            <div className="space-y-1 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm font-semibold text-danger">Struk belum terbaca</h3>
                {previewImage && (
                  <span className="text-xs font-semibold px-2 py-0.5 rounded bg-success-soft text-success">
                    Fotonya aman
                  </span>
                )}
              </div>
              <p className="text-xs text-danger leading-relaxed">{scanError}</p>
              {autoRetrySecondsLeft > 0 ? (
                <div className="mt-2 inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-warn-soft border border-warn-line text-xs font-semibold text-warn">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>
                    Mencoba kembali otomatis dalam {autoRetrySecondsLeft} detik (percobaan #{autoRetryCount + 1}/3)...
                  </span>
                  <button
                    type="button"
                    onClick={() => clearAutoRetryTimer()}
                    className="underline font-semibold ml-1 cursor-pointer"
                  >
                    Batalkan
                  </button>
                </div>
              ) : autoRetryCount >= 3 ? (
                <div className="mt-2 inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-raised text-xs font-medium text-ink-soft">
                  <span>
                    3x percobaan otomatis telah selesai dijalankan. Tekan Coba lagi atau pilih Tempel Teks / Ketik sendiri.
                  </span>
                </div>
              ) : null}
            </div>
          </div>

          <div className="bg-base/90 rounded-xl p-3 border border-danger-line space-y-2">
            <div className="text-xs font-semibold text-ink-soft">
              Mau diapakan?
            </div>
            <div className="flex flex-wrap gap-2">
              {previewImage && (
                <>
                  <button
                    type="button"
                    disabled={cooldownSecondsLeft > 0 || isScanning}
                    onClick={() => void handleExecuteScan({ bypassCache: false })}
                    className="px-3 py-2 bg-danger-strong hover:bg-danger-strong disabled:opacity-50 text-white font-medium text-xs rounded-full transition-colors flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>
                      {cooldownSecondsLeft > 0
                        ? `Coba lagi (${cooldownSecondsLeft}s)`
                        : 'Coba lagi'}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={isScanning}
                    onClick={() => void handleExecuteScan({ bypassCache: true })}
                    className="px-3 py-2 bg-warn-strong hover:bg-warn-strong disabled:opacity-50 text-white font-medium text-xs rounded-full transition-colors flex items-center gap-1.5 cursor-pointer"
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
                className="px-3 py-2 bg-brand hover:bg-card text-white font-medium text-xs rounded-full transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <Clipboard className="w-3.5 h-3.5" />
                <span>Tempel teks</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  clearAutoRetryTimer();
                  void handleManualEntry();
                }}
                className="px-3 py-2 bg-raised-2 hover:bg-raised-2 text-ink font-medium text-xs rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>Ketik sendiri</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cek foto: hasil potongan, satu peringatan kalau perlu, dan catatan */}
      {isCheckingPhoto && (
        <div className="space-y-5 fade-in pb-28">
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
              <div className="relative bg-surface rounded-3xl p-3 flex items-center justify-center overflow-hidden">
                {isRenderingPreview && (
                  <div className="absolute inset-0 z-10 bg-white/80 flex items-center justify-center">
                    <Loader2 className="w-6 h-6 text-ink-soft animate-spin" />
                  </div>
                )}
                <img
                  id="scan-preview"
                  src={previewImage}
                  alt="Struk yang akan dibaca"
                  className="max-h-[38vh] w-auto max-w-full object-contain rounded-xl"
                />
              </div>

              {scanDraft && (
                <button
                  id="scan-crop-btn"
                  type="button"
                  onClick={() => setIsEditingCorners(true)}
                  className="mx-auto px-5 min-h-11 rounded-full bg-raised hover:bg-raised-2 text-ink text-sm font-medium flex items-center gap-2 cursor-pointer"
                >
                  <Crop className="w-4 h-4" />
                  <span>Potong ulang</span>
                </button>
              )}

              {photoWarning && (
                <p
                  id="scan-photo-warning"
                  className="text-sm text-warn bg-warn-soft border border-warn-line rounded-2xl px-4 py-3 flex items-start gap-2"
                >
                  <AlertCircle className="w-5 h-5 shrink-0" />
                  <span>{photoWarning}</span>
                </p>
              )}

              <div className="space-y-2">
                <label htmlFor="scan-note" className="block text-sm font-medium text-ink-soft">
                  Catatan (opsional)
                </label>
                <textarea
                  id="scan-note"
                  rows={1}
                  value={userInstructions}
                  onChange={(e) => setUserInstructions(e.target.value)}
                  className="w-full px-4 py-3 text-base bg-surface border border-line rounded-2xl focus:ring-2 focus:ring-brand focus:border-brand outline-none transition-all"
                />
              </div>

              <StepBar
                onBack={handleRetakePhoto}
                backLabel="Ganti foto"
                nextLabel="Proses struk"
                nextId="scan-process-btn"
                onNext={() => void handleExecuteScan()}
                disabled={isRenderingPreview || isScanning}
              />
            </>
          )}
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
              className="p-5 bg-surface hover:bg-raised rounded-2xl text-left transition-all group flex flex-col justify-between cursor-pointer"
            >
              <div className="w-11 h-11 rounded-xl bg-brand-soft text-brand-ink group-hover:bg-brand group-hover:text-white transition-colors flex items-center justify-center mb-3">
                <Camera className="w-6 h-6" />
              </div>
              <div>
                <h3 className="font-semibold text-ink text-base">Foto struk</h3>
                <p className="text-xs text-muted mt-0.5 leading-normal">
                  Pakai kamera.
                </p>
              </div>
            </button>

            {/* Option 2: Upload Image */}
            <button
              id="scan-upload-btn"
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="p-5 bg-surface hover:bg-raised rounded-2xl text-left transition-all group flex flex-col justify-between cursor-pointer"
            >
              <div className="w-11 h-11 rounded-xl bg-raised text-ink-soft group-hover:bg-raised-2 group-hover:text-white transition-colors flex items-center justify-center mb-3">
                <Upload className="w-6 h-6" />
              </div>
              <div>
                <h3 className="font-semibold text-ink text-base">Pilih dari galeri</h3>
                <p className="text-xs text-muted mt-0.5 leading-normal">
                  Foto atau screenshot struk.
                </p>
              </div>
            </button>
          </div>

          {/* Fallback Option 1: Paste Text from WA/Chat */}
          <button
            type="button"
            onClick={() => setShowPasteModal(true)}
            className="w-full p-4 bg-surface hover:bg-raised rounded-2xl text-left transition-all flex items-center justify-between gap-3 cursor-pointer"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-brand-soft text-brand-ink flex items-center justify-center shrink-0">
                <Clipboard className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="font-semibold text-ink text-sm">Tempel teks</h3>
                </div>
                <p className="text-xs text-muted">
                  Dari WhatsApp, GoFood, atau GrabFood.
                </p>
              </div>
            </div>
            <ArrowRight className="w-5 h-5 text-muted shrink-0" />
          </button>

          {/* Fallback Option 2: Manual Entry */}
          <button
            id="scan-manual-btn"
            type="button"
            onClick={handleManualEntry}
            className="w-full p-4 bg-surface hover:bg-raised rounded-2xl text-left transition-all flex items-center justify-between gap-3 cursor-pointer"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-brand-soft text-brand-ink flex items-center justify-center shrink-0">
                <Edit3 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-semibold text-ink text-sm">Ketik sendiri</h3>
                <p className="text-xs text-muted">
                  Isi pesanan dan harga satu per satu.
                </p>
              </div>
            </div>
            <ArrowRight className="w-5 h-5 text-muted shrink-0" />
          </button>
        </div>
      )}

      {/* Fallback Paste Text Modal */}
      {showPasteModal && (
        <Sheet label="Tempel teks pesanan" width="max-w-lg" className="px-5 pb-5 sm:p-6 space-y-4 overflow-y-auto" onClose={() => setShowPasteModal(false)}>
            <div>
              <h3 className="text-lg font-semibold text-ink">Tempel teks pesanan</h3>
              <p className="text-xs text-muted mt-0.5">
                Format fleksibel per baris: nama menu diikuti harga (contoh: "Nasi Goreng 35000" atau "Es Teh 8000 x 2").
              </p>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-ink-soft mb-1">Nama tempat (opsional)</label>
                <input
                  type="text"
                  value={pastedMerchant}
                  onChange={(e) => setPastedMerchant(e.target.value)}
                  placeholder="Kopi Kenangan"
                  className="w-full px-3.5 py-2 text-sm border border-line rounded-xl focus:ring-2 focus:ring-brand outline-hidden"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-ink-soft mb-1">Teks Pesanan / Struk</label>
                <textarea
                  rows={6}
                  value={pastedText}
                  onChange={(e) => setPastedText(e.target.value)}
                  placeholder={`Contoh:\nAyam Geprek Sambal Matah 28000\nNasi Putih 6000 x 2\nEs Teh Manis 5000`}
                  className="w-full px-3.5 py-2.5 text-sm border border-line rounded-xl focus:ring-2 focus:ring-brand outline-hidden"
                />
              </div>
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowPasteModal(false)}
                className="flex-1 py-2.5 px-4 border border-line rounded-xl text-xs font-semibold text-ink-soft hover:bg-raised transition-colors"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={!pastedText.trim()}
                onClick={handleParsePastedText}
                className="flex-1 py-2.5 px-4 bg-brand hover:bg-card disabled:opacity-50 text-white rounded-full text-xs font-semibold transition-colors"
              >
                Baca pesanan
              </button>
            </div>
        </Sheet>
      )}

      {/* Back button */}
      <div className={`pt-4 border-t border-line ${isCheckingPhoto ? 'hidden' : ''}`}>
        <button
          type="button"
          onClick={onBack}
          className="px-4 py-2 text-sm font-medium text-ink-soft hover:text-ink hover:bg-raised-2 rounded-xl transition-colors flex items-center gap-1.5"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Kembali</span>
        </button>
      </div>
    </div>
  );
};
