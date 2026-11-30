import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Copy,
  Check,
  Crown,
  QrCode,
  Receipt as ReceiptIcon,
  Upload,
  AlertCircle,
  Loader2,
  RefreshCw,
  Image as ImageIcon,
  Share2,
  ShieldCheck,
  ChevronRight,
  X,
  FileText,
  ScanLine,
  Lock,
  Camera,
  Eye,
  ZoomIn,
  ZoomOut,
  RotateCcw,
} from 'lucide-react';
import {
  PublicMemberPaymentDetail,
  PublicPaymentHubSummary,
  PublicProofRef,
  TransferProofSubmission,
} from '../types';
import {
  PaymentHubService,
  buildPublicHubUrl,
  resolveProofVerificationLifecycle,
  type PublicHubConnectionState,
  type ResilientPublicHubHandle,
} from '../services/paymentHubService';
import { formatCurrency } from '../utils/currency';
import { parseTLV, findTag } from '../services/qrisEngine';
import { QRIS_LOGO_DATA_URI } from '../assets/qrisLogoDataUri';
import { PaymentMethodLogo } from './PaymentMethodLogo';
import { AppErrorBoundary } from './AppErrorBoundary';
import {
  buildPureImageShareData,
  buildQrisShareFileName,
  createValidPngFile,
  isLikelyIosDevice,
  triggerPngBlobDownload,
  type QrisShareFileResult,
} from '../utils/qrisShare';

// Isolated copy button so copy feedback state never re-renders the entire PaymentHubPage
const CopyTextButton: React.FC<{
  text: string;
  label?: string;
  copiedLabel?: string;
  compactIconOnly?: boolean;
  className?: string;
  title?: string;
}> = React.memo(({ text, label = 'Salin', copiedLabel = 'Tersalin', compactIconOnly = false, className, title }) => {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = () => {
    if (!text) return;
    navigator.clipboard.writeText(text).catch(() => {});
    setCopied(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopied(false), 1800);
  };

  if (compactIconOnly) {
    return (
      <button
        type="button"
        onClick={handleCopy}
        className={className || 'p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors'}
        title={title || label}
      >
        {copied ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      className={
        className ||
        'px-2.5 py-2 min-h-[38px] bg-white border border-slate-200 hover:bg-slate-100 rounded-lg text-xs font-bold text-slate-700 flex items-center gap-1 shrink-0 transition-colors'
      }
      title={title}
    >
      {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
      <span>{copied ? copiedLabel : label}</span>
    </button>
  );
});

// Isolated proof upload composer so typing senderNote or previewing image never re-renders PaymentHubPage
interface ProofUploadComposerProps {
  shareToken: string;
  ownerUid: string;
  sessionId: string;
  memberId: string;
  memberName: string;
  onProofSubmitted: (proof: TransferProofSubmission) => void;
}

const ProofUploadComposer: React.FC<ProofUploadComposerProps> = React.memo(({
  shareToken,
  ownerUid,
  sessionId,
  memberId,
  memberName,
  onProofSubmitted,
}) => {
  const proofInputRef = useRef<HTMLInputElement>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewObjectUrl, setPreviewObjectUrl] = useState<string | null>(null);
  const [senderNote, setSenderNote] = useState('');
  const [uploadingProof, setUploadingProof] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  useEffect(() => {
    setSelectedFile(null);
    setSenderNote('');
    setUploadError(null);
    setPreviewObjectUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
  }, [shareToken, memberId]);

  useEffect(() => {
    return () => {
      if (previewObjectUrl) {
        URL.revokeObjectURL(previewObjectUrl);
      }
    };
  }, [previewObjectUrl]);

  const handleProofFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSelectedFile(file);
    setUploadError(null);
    const nextUrl = URL.createObjectURL(file);
    setPreviewObjectUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return nextUrl;
    });
  };

  const handleUploadProof = async () => {
    if (!selectedFile) {
      setUploadError('Pilih foto bukti transfer terlebih dahulu.');
      return;
    }

    setUploadingProof(true);
    setUploadError(null);
    try {
      const proof = await PaymentHubService.submitProofToRtdb({
        shareToken,
        ownerUid,
        sessionId,
        memberId,
        memberName,
        file: selectedFile,
        senderNote,
      });
      setSelectedFile(null);
      setSenderNote('');
      setPreviewObjectUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      onProofSubmitted(proof);
    } catch (err: any) {
      setUploadError(err?.message || 'Gagal mengunggah bukti transfer.');
    } finally {
      setUploadingProof(false);
    }
  };

  return (
    <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3">
      <input
        ref={proofInputRef}
        type="file"
        accept="image/*"
        onChange={handleProofFileSelected}
        className="hidden"
      />

      {previewObjectUrl ? (
        <div className="flex items-center gap-3">
          <img
            src={previewObjectUrl}
            alt="Preview bukti transfer"
            className="w-16 h-20 object-cover rounded-xl border border-slate-200 shadow-2xs"
          />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="text-xs font-bold text-slate-900 truncate">
              {selectedFile?.name || 'Bukti Transfer'}
            </div>
            <button
              type="button"
              onClick={() => proofInputRef.current?.click()}
              className="text-xs font-semibold text-indigo-600 hover:underline"
            >
              Ganti gambar
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => proofInputRef.current?.click()}
          className="w-full min-h-[104px] py-5 px-4 border-2 border-dashed border-indigo-300 hover:border-indigo-500 hover:bg-white rounded-xl flex flex-col items-center justify-center gap-1.5 text-slate-600 transition-colors"
        >
          <div className="w-9 h-9 rounded-xl bg-indigo-50 border border-indigo-100 text-indigo-600 flex items-center justify-center">
            <Camera className="w-5 h-5" />
          </div>
          <span className="text-xs font-extrabold text-slate-900">
            Pilih / Ambil Foto Bukti Transfer
          </span>
          <span className="text-[11px] text-slate-500">
            Otomatis dikonversi ke JPEG &le; 200 KB &amp; diverifikasi
          </span>
        </button>
      )}

      <input
        type="text"
        maxLength={200}
        value={senderNote}
        onChange={(e) => setSenderNote(e.target.value)}
        placeholder="Catatan opsional (misal: transfer dari BCA a.n. Dika)"
        className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
      />

      {uploadError && (
        <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center justify-between gap-2">
          <span className="break-words">{uploadError}</span>
        </div>
      )}

      <button
        type="button"
        disabled={uploadingProof || !selectedFile}
        onClick={handleUploadProof}
        className={`w-full min-h-[44px] py-2.5 px-4 text-xs font-extrabold rounded-xl transition-colors flex items-center justify-center gap-2 border ${
          uploadingProof || !selectedFile
            ? 'bg-slate-200 text-slate-500 border-slate-300 shadow-none cursor-not-allowed'
            : 'bg-indigo-600 hover:bg-indigo-700 text-white border-indigo-600 shadow-xs cursor-pointer'
        }`}
      >
        {uploadingProof ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Mengunggah &amp; Menyimpan...</span>
          </>
        ) : (
          <>
            <Upload className="w-4 h-4" />
            <span>Kirim Bukti Transfer</span>
          </>
        )}
      </button>
    </div>
  );
});

interface PaymentHubPageProps {
  shareToken: string;
  initialMemberId?: string | null;
  onExitToApp?: () => void;
  onOpenPortal?: () => void;
}

export const PaymentHubPage: React.FC<PaymentHubPageProps> = ({
  shareToken,
  initialMemberId = null,
  onExitToApp,
  onOpenPortal,
}) => {
  const [hub, setHub] = useState<PublicPaymentHubSummary | null>(null);
  const [hubStatus, setHubStatus] = useState<'loading' | 'active' | 'invalid' | 'unavailable' | 'error'>('loading');
  const [connectionState, setConnectionState] = useState<PublicHubConnectionState>('connecting');
  const hubHandleRef = useRef<ResilientPublicHubHandle | null>(null);
  const [isHubClosed, setIsHubClosed] = useState(false);
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(initialMemberId);
  const [memberDetail, setMemberDetail] = useState<PublicMemberPaymentDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailRetryNonce, setDetailRetryNonce] = useState(0);

  const [copiedHubLink, setCopiedHubLink] = useState(false);
  const [qrisVerified, setQrisVerified] = useState(false);
  const [qrisError, setQrisError] = useState<string | null>(null);
  const [sharingQris, setSharingQris] = useState(false);
  const [qrisShareNotice, setQrisShareNotice] = useState<{
    tone: 'info' | 'warning';
    message: string;
  } | null>(null);
  const qrisCanvasRef = useRef<HTMLCanvasElement>(null);
  const qrisAssetCacheRef = useRef<(QrisShareFileResult & { cacheKey: string }) | null>(null);
  const qrisAssetPromiseRef = useRef<{
    cacheKey: string;
    promise: Promise<QrisShareFileResult>;
  } | null>(null);

  // Receipt photo viewer modal (primary loads first, original fetched lazily in background)
  const [viewingReceiptId, setViewingReceiptId] = useState<string | null>(null);
  const [receiptImgDataUrl, setReceiptImgDataUrl] = useState<string | null>(null);
  const [receiptOrigDataUrl, setReceiptOrigDataUrl] = useState<string | null>(null);
  const [receiptImgMode, setReceiptImgMode] = useState<'primary' | 'original'>('primary');
  const [loadingReceiptImg, setLoadingReceiptImg] = useState(false);
  const [receiptImgError, setReceiptImgError] = useState<string | null>(null);

  // Progressive list slices for large sessions on mobile
  const [visibleMemberCount, setVisibleMemberCount] = useState(20);
  const [visibleReceiptBreakdownCount, setVisibleReceiptBreakdownCount] = useState(12);

  // Proof upload + automatic AI verification state
  const [submittedProof, setSubmittedProof] = useState<TransferProofSubmission | null>(null);
  const [verifyingProofAi, setVerifyingProofAi] = useState(false);
  const [previewingSubmittedProof, setPreviewingSubmittedProof] = useState(false);

  // Public proof refs (lightweight RTDB pointers; imageDataUrl fetched ONLY on click)
  const [publicProofRefs, setPublicProofRefs] = useState<Record<string, PublicProofRef>>({});
  const [viewingProofModal, setViewingProofModal] = useState<{
    memberId: string;
    memberName: string;
    proofRef?: PublicProofRef;
    directImageDataUrl?: string | null;
  } | null>(null);
  const [proofViewerImageDataUrl, setProofViewerImageDataUrl] = useState<string | null>(null);
  const [loadingProofViewer, setLoadingProofViewer] = useState(false);
  const [proofViewerError, setProofViewerError] = useState<string | null>(null);
  const [proofViewerZoomIdx, setProofViewerZoomIdx] = useState(0);
  const savedScrollYRef = useRef<number>(0);
  const proofViewerRequestRef = useRef<string | null>(null);
  const viewingReceiptRequestRef = useRef<string | null>(null);

  // Subscribe to public Payment Hub summary document with resilient reconnect (no login required)
  useEffect(() => {
    if (!shareToken || !/^[A-Za-z0-9_-]{32,64}$/.test(shareToken)) {
      hubHandleRef.current = null;
      setHub(null);
      setIsHubClosed(false);
      setConnectionState('live');
      setHubStatus('invalid');
      return;
    }

    setHubStatus('loading');
    setConnectionState('connecting');
    const handle = PaymentHubService.subscribeResilientPublicHub(shareToken, (state) => {
      setConnectionState(state.connectionState);
      if (state.status === 'invalid') {
        setHub(null);
        setIsHubClosed(false);
        setHubStatus('invalid');
        return;
      }
      if (state.status === 'unavailable') {
        setHub(null);
        setIsHubClosed(false);
        setHubStatus('unavailable');
        return;
      }
      if (state.status === 'error') {
        setHub(null);
        setIsHubClosed(false);
        setHubStatus('error');
        return;
      }
      if (state.status === 'loading') {
        setHubStatus('loading');
        return;
      }
      if (state.hub) {
        setHub(state.hub);
        setHubStatus('active');
      }
    });
    hubHandleRef.current = handle;
    return () => {
      if (hubHandleRef.current === handle) {
        hubHandleRef.current = null;
      }
      handle.unsubscribe();
    };
  }, [shareToken]);

  // Subscribe to RTDB closed flag while hub is active
  useEffect(() => {
    if (!hub || hubStatus !== 'active') {
      setIsHubClosed(false);
      return;
    }
    const unsubClosed = PaymentHubService.subscribeHubClosedState(
      hub.ownerUid,
      shareToken,
      (closed) => setIsHubClosed(closed)
    );
    return () => unsubClosed();
  }, [hub?.ownerUid, shareToken, hubStatus]);

  // Lightweight one-shot fetch of public proof pointers (never downloads images eagerly)
  useEffect(() => {
    if (!hub?.ownerUid || hubStatus !== 'active') {
      setPublicProofRefs({});
      return;
    }
    let cancelled = false;
    PaymentHubService.fetchPublicProofRefsForHub(hub.ownerUid, shareToken)
      .then((refs) => {
        if (!cancelled) {
          setPublicProofRefs(refs);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [hub?.ownerUid, shareToken, hubStatus, hub?.updatedAt]);

  useEffect(() => {
    proofViewerRequestRef.current = null;
    setViewingProofModal(null);
    setProofViewerImageDataUrl(null);
    setProofViewerError(null);
    setLoadingProofViewer(false);
    setProofViewerZoomIdx(0);
  }, [shareToken]);

  // Reset proof preview & breakdown pagination ONLY when switching member or shareToken (not when hub.updatedAt ticks)
  useEffect(() => {
    setSubmittedProof(null);
    setVerifyingProofAi(false);
    setPreviewingSubmittedProof(false);
    setVisibleReceiptBreakdownCount(12);
  }, [shareToken, selectedMemberId]);

  // Silently hydrate visitor's previously uploaded proof for this member ONLY if already authenticated
  useEffect(() => {
    if (!hub?.ownerUid || !shareToken || !selectedMemberId) return;
    let cancelled = false;
    PaymentHubService.fetchVisitorLatestProofForMember(hub.ownerUid, shareToken, selectedMemberId)
      .then((existing) => {
        if (cancelled || !existing) return;
        setSubmittedProof((prev) => {
          if (!prev) return existing;
          if (
            existing.proofId !== prev.proofId ||
            existing.status !== prev.status ||
            existing.aiHintStatus !== prev.aiHintStatus ||
            (existing.verificationReport && !prev.verificationReport)
          ) {
            return existing;
          }
          return prev;
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [hub?.ownerUid, shareToken, selectedMemberId, hub?.updatedAt]);

  // Automatically re-sync selected member detail when hub connection transitions back to live
  useEffect(() => {
    if (
      hub &&
      hubStatus === 'active' &&
      connectionState === 'live' &&
      selectedMemberId &&
      (detailError || !memberDetail || memberDetail.memberId !== selectedMemberId)
    ) {
      setDetailRetryNonce((n) => n + 1);
    }
  }, [connectionState, hubStatus]);

  // Lazy load personal breakdown & QRIS only when a member is selected (re-fetches silently on hub.updatedAt)
  useEffect(() => {
    if (!hub || !selectedMemberId) {
      setMemberDetail(null);
      setDetailError(null);
      return;
    }

    let cancelled = false;
    const isSameMember = memberDetail?.memberId === selectedMemberId;
    if (!isSameMember) {
      setMemberDetail(null);
    }
    setLoadingDetail(!isSameMember);
    setDetailError(null);

    PaymentHubService.fetchMemberPaymentDetail(shareToken, selectedMemberId)
      .then((detail) => {
        if (cancelled) return;
        if (!detail) {
          if (!isSameMember) {
            setDetailError('Rincian pembayaran anggota tidak ditemukan.');
          }
        } else {
          setDetailError(null);
          setMemberDetail(detail);
        }
      })
      .catch((err: any) => {
        if (!cancelled) {
          if (err?.code === 'permission-denied') {
            // Never destroy active hub blindly on member detail permission-denied; ask hub verifier to confirm server state
            hubHandleRef.current?.retryNow();
          }
          setDetailError(
            isSameMember
              ? 'Sedang menyinkronkan pembaruan rincian tagihan...'
              : 'Gagal memuat rincian tagihan anggota. Coba muat ulang.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });

    return () => {
      cancelled = true;
    };
  }, [shareToken, selectedMemberId, hub?.updatedAt, detailRetryNonce]);

  // Render scannable dynamic QRIS canvas when selected member's QRIS payload or amount changes (dynamic qrcode import)
  useEffect(() => {
    let cancelled = false;
    setQrisVerified(false);
    setQrisError(null);
    const payload = memberDetail?.qrisPayload;
    const total = memberDetail?.finalTotal ?? 0;
    const isPayer = Boolean(memberDetail?.isPayer);
    if (!payload || total <= 0 || isPayer) return;

    const finalAmount = Math.round(total);
    try {
      const nodes = parseTLV(payload);
      const tag54 = findTag(nodes, '54');
      const tag54Val = tag54 ? parseInt(tag54.value, 10) : 0;
      if (tag54 && tag54Val !== finalAmount) {
        setQrisError(`Nominal QRIS (${tag54Val}) tidak cocok dengan total tagihan (${finalAmount}).`);
        return;
      }
      setQrisVerified(true);

      import('qrcode')
        .then(({ default: QRCode }) => {
          if (cancelled || !qrisCanvasRef.current) return;
          const canvas = qrisCanvasRef.current;
          QRCode.toCanvas(
            canvas,
            payload,
            {
              width: 480,
              margin: 3,
              errorCorrectionLevel: 'M',
              color: { dark: '#0F172A', light: '#FFFFFF' },
            },
            () => {
              if (cancelled) return;
              canvas.style.width = '100%';
              canvas.style.height = '100%';
            }
          );
          canvas.style.width = '100%';
          canvas.style.height = '100%';
        })
        .catch(() => {
          if (!cancelled) {
            setQrisError('Payload QRIS tidak dapat dirender.');
          }
        });
    } catch {
      setQrisError('Payload QRIS tidak dapat dirender.');
    }

    return () => {
      cancelled = true;
    };
  }, [memberDetail?.qrisPayload, memberDetail?.finalTotal, memberDetail?.isPayer]);

  // Pre-build framed QRIS PNG File in the background so iOS navigator.share({ files }) runs synchronously inside user gesture
  useEffect(() => {
    setQrisShareNotice(null);
    const payload = memberDetail?.qrisPayload;
    const total = memberDetail?.finalTotal ?? 0;
    const isPayer = Boolean(memberDetail?.isPayer);
    if (!payload || total <= 0 || isPayer || !qrisVerified) {
      return;
    }

    const memberName = memberDetail?.memberName || 'Anggota';
    const currency = hub?.currency || 'IDR';
    const fallbackMerchantName = hub?.qrisMerchantName || hub?.sessionName || '';
    const cacheKey = `${payload}|${Math.round(total)}|${memberName}|${currency}|${fallbackMerchantName}`;

    if (
      qrisAssetCacheRef.current?.cacheKey === cacheKey ||
      qrisAssetPromiseRef.current?.cacheKey === cacheKey
    ) {
      return;
    }

    let cancelled = false;
    const fileName = buildQrisShareFileName(memberName, total);
    const promise = import('../utils/qrisCardGenerator')
      .then(({ createFramedQrisPngBlob }) =>
        createFramedQrisPngBlob({
          payload,
          memberName,
          amount: total,
          currency,
          fallbackMerchantName,
        })
      )
      .then((blob) => {
        const asset = createValidPngFile(blob, fileName);
        if (!cancelled) {
          qrisAssetCacheRef.current = { ...asset, cacheKey };
        }
        return asset;
      })
      .finally(() => {
        if (qrisAssetPromiseRef.current?.cacheKey === cacheKey) {
          qrisAssetPromiseRef.current = null;
        }
      });

    qrisAssetPromiseRef.current = { cacheKey, promise };
    promise.catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [
    memberDetail?.qrisPayload,
    memberDetail?.finalTotal,
    memberDetail?.memberName,
    memberDetail?.isPayer,
    hub?.currency,
    hub?.qrisMerchantName,
    hub?.sessionName,
    qrisVerified,
  ]);

  const handleCopyHubLink = () => {
    const url = buildPublicHubUrl(shareToken);
    navigator.clipboard.writeText(url).catch(() => {});
    setCopiedHubLink(true);
    setTimeout(() => setCopiedHubLink(false), 1800);
  };

  const handleDownloadQrisPng = async () => {
    if (!memberDetail?.qrisPayload || sharingQris) return;
    setQrisShareNotice(null);

    const memberName = memberDetail.memberName || 'Anggota';
    const total = memberDetail.finalTotal ?? 0;
    const currency = hub?.currency || 'IDR';
    const fallbackMerchantName = hub?.qrisMerchantName || hub?.sessionName || '';
    const fileName = buildQrisShareFileName(memberName, total);
    const cacheKey = `${memberDetail.qrisPayload}|${Math.round(total)}|${memberName}|${currency}|${fallbackMerchantName}`;

    const deliverFallbackDownload = (blob: Blob, targetFileName: string) => {
      triggerPngBlobDownload(blob, targetFileName);
      setQrisShareNotice({
        tone: 'info',
        message: isLikelyIosDevice()
          ? 'File QRIS PNG sudah diunduh. Buka app Photos / File, lalu pilih Share untuk membuka aplikasi bank atau e-wallet.'
          : 'Browser tidak mendukung Share file langsung. File QRIS PNG berhasil diunduh untuk dibayar dari aplikasi bank atau e-wallet.',
      });
    };

    const attemptNativeImageShare = async (
      asset: QrisShareFileResult,
      fromAsyncPrep: boolean
    ): Promise<void> => {
      const shareData = buildPureImageShareData(asset.file);
      let canShareFile = false;
      try {
        canShareFile =
          typeof navigator !== 'undefined' &&
          typeof navigator.canShare === 'function' &&
          typeof navigator.share === 'function' &&
          navigator.canShare(shareData);
      } catch {
        canShareFile = false;
      }

      if (!canShareFile) {
        deliverFallbackDownload(asset.blob, asset.fileName);
        return;
      }

      try {
        // Send ONLY { files: [asset.file] } so iOS UIActivityViewController recognizes it as a pure single image
        // matching Photos sharing behavior and allowing banking / e-wallet Share Extensions to appear.
        await navigator.share(shareData);
      } catch (shareErr: any) {
        if (shareErr?.name === 'AbortError') {
          return;
        }
        if (shareErr?.name === 'NotAllowedError') {
          setQrisShareNotice({
            tone: 'warning',
            message: fromAsyncPrep
              ? 'Gambar QRIS sudah siap! Ketuk "Bayar dengan QRIS" sekali lagi untuk membuka menu Share ke app bank/e-wallet.'
              : 'Menu Share memerlukan ketukan langsung. Ketuk "Bayar dengan QRIS" sekali lagi.',
          });
          return;
        }
        deliverFallbackDownload(asset.blob, asset.fileName);
      }
    };

    // Fast synchronous path: file already prepared in background -> invoke navigator.share synchronously inside tap gesture
    const cachedAsset =
      qrisAssetCacheRef.current?.cacheKey === cacheKey ? qrisAssetCacheRef.current : null;
    if (cachedAsset) {
      setSharingQris(true);
      try {
        await attemptNativeImageShare(cachedAsset, false);
      } finally {
        setSharingQris(false);
      }
      return;
    }

    // Fallback async path if user tapped immediately before background preparation finished
    setSharingQris(true);
    try {
      let asset: QrisShareFileResult | null = null;
      try {
        if (qrisAssetPromiseRef.current?.cacheKey === cacheKey) {
          asset = await qrisAssetPromiseRef.current.promise;
        } else {
          const { createFramedQrisPngBlob } = await import('../utils/qrisCardGenerator');
          const blob = await createFramedQrisPngBlob({
            payload: memberDetail.qrisPayload,
            memberName,
            amount: total,
            currency,
            fallbackMerchantName,
          });
          asset = createValidPngFile(blob, fileName);
          qrisAssetCacheRef.current = { ...asset, cacheKey };
        }
      } catch {
        asset = null;
      }

      if (!asset) {
        // Last-resort export from rendered QR canvas if framed generator failed
        if (qrisCanvasRef.current) {
          const fallbackBlob = await new Promise<Blob | null>((resolve) => {
            try {
              qrisCanvasRef.current?.toBlob((b) => resolve(b), 'image/png');
            } catch {
              resolve(null);
            }
          });
          if (fallbackBlob && fallbackBlob.size > 0) {
            deliverFallbackDownload(fallbackBlob, fileName);
            return;
          }
        }
        setQrisShareNotice({
          tone: 'warning',
          message: 'Gagal menyiapkan file QRIS. Silakan coba lagi atau scan QR langsung dari layar.',
        });
        return;
      }

      await attemptNativeImageShare(asset, true);
    } finally {
      setSharingQris(false);
    }
  };

  const handleOpenReceiptPhoto = async (receiptId: string) => {
    if (!hub) return;
    const reqKey = `${receiptId}:${Date.now()}`;
    viewingReceiptRequestRef.current = reqKey;
    setViewingReceiptId(receiptId);
    setReceiptImgDataUrl(null);
    setReceiptOrigDataUrl(null);
    setReceiptImgMode('primary');
    setReceiptImgError(null);
    setLoadingReceiptImg(true);
    try {
      // Load primary enhanced receipt first so modal opens immediately without waiting for secondary original
      const primaryUrl = await PaymentHubService.fetchPublicReceiptImageDataUrl(
        hub.ownerUid,
        shareToken,
        receiptId,
        hub.updatedAt,
        'primary'
      );
      if (viewingReceiptRequestRef.current !== reqKey) return;
      setReceiptImgDataUrl(primaryUrl);
      setLoadingReceiptImg(false);

      // Quietly check original backup image after primary paints
      PaymentHubService.fetchPublicReceiptImageDataUrl(
        hub.ownerUid,
        shareToken,
        receiptId,
        hub.updatedAt,
        'original'
      )
        .then((origUrl) => {
          if (viewingReceiptRequestRef.current === reqKey && origUrl && origUrl !== primaryUrl) {
            setReceiptOrigDataUrl(origUrl);
          }
        })
        .catch(() => {});
    } catch (err: any) {
      if (viewingReceiptRequestRef.current === reqKey) {
        setReceiptImgError(
          err?.message || 'Foto struk tidak tersedia atau akses link telah dicabut.'
        );
        setLoadingReceiptImg(false);
      }
    }
  };

  const runAutomaticVisitorAiCheck = async (
    proof: TransferProofSubmission,
    activeHub: PublicPaymentHubSummary,
    activeMemberDetail: PublicMemberPaymentDetail
  ) => {
    setVerifyingProofAi(true);
    try {
      const result = await PaymentHubService.verifyVisitorUploadedProof({
        shareToken,
        proof,
        hub: activeHub,
        memberDetail: activeMemberDetail,
      });
      setSubmittedProof((prev) =>
        prev && prev.proofId === proof.proofId
          ? {
              ...prev,
              aiHintStatus: 'available',
              aiHint: result.aiHint,
              verificationReport: result.report,
              verificationReportJson: result.verificationReportJson,
              reportSignature: result.reportSignature,
              aiLastError: null,
            }
          : prev
      );
    } catch {
      // Proof remains safely stored in RTDB with status "Menunggu Verifikasi Pemilik"
    } finally {
      setVerifyingProofAi(false);
    }
  };

  const handleProofSubmittedFromComposer = (proof: TransferProofSubmission) => {
    setSubmittedProof(proof);
    setPublicProofRefs((prev) => ({
      ...prev,
      [proof.memberId]: {
        proofId: proof.proofId,
        visitorUid: proof.visitorUid,
        slotId: proof.slotId,
        status: proof.status,
        submittedAt: proof.submittedAt,
      },
    }));
    if (hub && memberDetail) {
      void runAutomaticVisitorAiCheck(proof, hub, memberDetail);
    }
  };

  const loadPublicProofImageForModal = async (params: {
    memberId: string;
    proofRef?: PublicProofRef;
    directImageDataUrl?: string | null;
  }) => {
    const { memberId, proofRef, directImageDataUrl } = params;
    const reqKey = `${memberId}:${proofRef?.proofId || 'direct'}:${Date.now()}`;
    proofViewerRequestRef.current = reqKey;

    if (directImageDataUrl && directImageDataUrl.startsWith('data:image/jpeg;base64,')) {
      setProofViewerImageDataUrl(directImageDataUrl);
      setProofViewerError(null);
      setLoadingProofViewer(false);
      return;
    }

    if (!hub || !proofRef) {
      setProofViewerImageDataUrl(null);
      setProofViewerError('Bukti pembayaran belum tersedia untuk anggota ini.');
      setLoadingProofViewer(false);
      return;
    }

    setProofViewerImageDataUrl(null);
    setProofViewerError(null);
    setLoadingProofViewer(true);
    try {
      const dataUrl = await PaymentHubService.fetchPublicMemberProofImageDataUrl(
        hub.ownerUid,
        shareToken,
        memberId,
        proofRef
      );
      if (proofViewerRequestRef.current !== reqKey) return;
      setProofViewerImageDataUrl(dataUrl);
      setLoadingProofViewer(false);
    } catch (err: any) {
      if (proofViewerRequestRef.current !== reqKey) return;
      setProofViewerError(err?.message || 'Gagal memuat foto bukti pembayaran.');
      setLoadingProofViewer(false);
    }
  };

  const handleOpenPublicProofViewer = (
    memberId: string,
    memberName: string,
    proofRef?: PublicProofRef,
    directImageDataUrl?: string | null
  ) => {
    if (typeof window !== 'undefined') {
      savedScrollYRef.current = window.scrollY;
    }
    setProofViewerZoomIdx(0);
    setViewingProofModal({ memberId, memberName, proofRef, directImageDataUrl });
    void loadPublicProofImageForModal({ memberId, proofRef, directImageDataUrl });
  };

  const handleClosePublicProofViewer = () => {
    proofViewerRequestRef.current = null;
    setViewingProofModal(null);
    setProofViewerImageDataUrl(null);
    setProofViewerError(null);
    setLoadingProofViewer(false);
    setProofViewerZoomIdx(0);
    if (typeof window !== 'undefined') {
      const targetY = savedScrollYRef.current;
      requestAnimationFrame(() => {
        window.scrollTo({ top: targetY, behavior: 'instant' as ScrollBehavior });
      });
    }
  };

  const submittedProofLifecycle = useMemo(
    () =>
      resolveProofVerificationLifecycle({
        proof: submittedProof,
        memberPaymentStatus: memberDetail?.paymentStatus || 'unpaid',
        isPayer: Boolean(memberDetail?.isPayer),
        isQueueAnalyzing: verifyingProofAi,
      }),
    [submittedProof, memberDetail?.paymentStatus, memberDetail?.isPayer, verifyingProofAi]
  );

  const safeMembersSummary = useMemo(
    () => (Array.isArray(hub?.membersSummary) ? hub.membersSummary : []),
    [hub?.membersSummary]
  );

  const safeReceiptsMeta = useMemo(
    () => (Array.isArray(hub?.receiptsMeta) ? hub.receiptsMeta : []),
    [hub?.receiptsMeta]
  );

  const safeBankAccounts = useMemo(
    () => (Array.isArray(hub?.bankAccounts) ? hub.bankAccounts : []),
    [hub?.bankAccounts]
  );

  const safeEWallets = useMemo(
    () => (Array.isArray(hub?.eWallets) ? hub.eWallets : []),
    [hub?.eWallets]
  );

  const isProofAutoLunas = Boolean(
    submittedProof &&
      submittedProofLifecycle.status === 'AUTO_PAID' &&
      (!hub?.updatedAt ||
        !submittedProof.verificationReport?.analyzedAt ||
        submittedProof.verificationReport.analyzedAt >= hub.updatedAt - 5000)
  );

  const { paidMembersCount, totalMembersCount, paidAmount, visibleMembers } = useMemo(() => {
    let paidCnt = 0;
    let paidSum = 0;
    for (const m of safeMembersSummary) {
      if (
        m.paymentStatus === 'manually_paid' ||
        m.isPayer ||
        (isProofAutoLunas && selectedMemberId === m.memberId)
      ) {
        paidCnt += 1;
        paidSum += Number.isFinite(Number(m.finalTotal)) ? Number(m.finalTotal) : 0;
      }
    }
    return {
      paidMembersCount: paidCnt,
      totalMembersCount: safeMembersSummary.length,
      paidAmount: paidSum,
      visibleMembers:
        safeMembersSummary.length > visibleMemberCount
          ? safeMembersSummary.slice(0, visibleMemberCount)
          : safeMembersSummary,
    };
  }, [safeMembersSummary, isProofAutoLunas, selectedMemberId, visibleMemberCount]);

  if (hubStatus === 'loading') {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-6">
        <div className="bg-white border border-slate-200 rounded-2xl p-8 max-w-sm w-full text-center space-y-3 shadow-xs">
          <Loader2 className="w-8 h-8 text-indigo-600 animate-spin mx-auto" />
          <h2 className="font-bold text-slate-900 text-base">Memuat Payment Hub...</h2>
          <p className="text-xs text-slate-500">Mengambil ringkasan tagihan patungan tanpa perlu login.</p>
        </div>
      </div>
    );
  }

  if (hubStatus === 'invalid' || hubStatus === 'unavailable' || hubStatus === 'error' || !hub) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 max-w-md w-full text-center space-y-4 shadow-sm">
          <div className="w-12 h-12 rounded-2xl bg-amber-50 text-amber-600 border border-amber-200 flex items-center justify-center mx-auto">
            <AlertCircle className="w-6 h-6" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-lg font-extrabold text-slate-900">
              {hubStatus === 'invalid'
                ? 'Link Payment Hub Tidak Valid'
                : hubStatus === 'error'
                  ? 'Gagal Menghubungi Server'
                  : 'Tagihan Tidak Tersedia'}
            </h1>
            <p className="text-xs text-slate-500 leading-relaxed">
              {hubStatus === 'invalid'
                ? 'Token tautan Payment Hub tidak lengkap atau formatnya tidak valid. Minta link terbaru dari pemilik tagihan.'
                : hubStatus === 'error'
                  ? 'Koneksi internet atau layanan sedang terkendala. Halaman akan otomatis menghubungkan kembali saat koneksi pulih.'
                  : 'Tagihan ini sudah dihapus atau tidak lagi tersedia.'}
            </p>
          </div>
          <div className="flex items-center justify-center gap-2 pt-2">
            <button
              type="button"
              onClick={() => {
                if (hubStatus === 'error' && hubHandleRef.current) {
                  hubHandleRef.current.retryNow();
                } else {
                  window.location.reload();
                }
              }}
              className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl transition-colors flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{hubStatus === 'error' ? 'Coba Sekarang' : 'Muat Ulang'}</span>
            </button>
            {onExitToApp && (
              <button
                type="button"
                onClick={onExitToApp}
                className="px-4 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-xl transition-colors"
              >
                Buka NanSplit
              </button>
            )}
            {!onExitToApp && onOpenPortal && (
              <button
                type="button"
                onClick={onOpenPortal}
                className="px-4 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-xl transition-colors"
              >
                Buka Link Lain
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-900 pb-16">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 bg-white border-b border-slate-200 shadow-2xs">
        <div className="max-w-3xl mx-auto px-4 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 bg-indigo-600 rounded-lg flex items-center justify-center text-white shrink-0">
              <ReceiptIcon className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-bold text-sm tracking-tight text-slate-900">
                  Nan<span className="text-indigo-600">Split</span>
                </span>
                <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-100">
                  Payment Hub
                </span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleCopyHubLink}
            className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition-colors flex items-center gap-1.5 shrink-0"
          >
            {copiedHubLink ? (
              <Check className="w-3.5 h-3.5 text-emerald-600" />
            ) : (
              <Share2 className="w-3.5 h-3.5 text-indigo-600" />
            )}
            <span>{copiedHubLink ? 'Link Tersalin' : 'Salin Link'}</span>
          </button>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 py-6 space-y-5">
        {connectionState === 'reconnecting' && (
          <div
            role="status"
            className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-2.5 flex items-center justify-between gap-3 text-amber-950 shadow-2xs"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <Loader2 className="w-4 h-4 text-amber-600 animate-spin shrink-0" />
              <span className="text-xs font-semibold truncate">
                Menghubungkan kembali... Menampilkan data terakhir yang tersimpan.
              </span>
            </div>
            <button
              type="button"
              onClick={() => hubHandleRef.current?.retryNow()}
              className="px-2.5 py-1 bg-amber-100 hover:bg-amber-200 text-amber-900 text-[11px] font-bold rounded-lg transition-colors shrink-0 flex items-center gap-1"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Coba Sekarang</span>
            </button>
          </div>
        )}

        {/* Session Summary Hero Card */}
        <section className="bg-slate-900 text-white rounded-2xl p-5 sm:p-6 shadow-sm space-y-4">
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div className="space-y-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-300">
                  Ringkasan Tagihan Publik
                </span>
                {isHubClosed && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-400/20 text-amber-200 border border-amber-400/30 text-[10px] font-extrabold uppercase">
                    <Lock className="w-2.5 h-2.5" />
                    <span>Tagihan Ditutup</span>
                  </span>
                )}
              </div>
              <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-white">
                {hub.sessionName}
              </h1>
              <p className="text-xs text-slate-300">
                {hub.date}
                {hub.location ? ` • ${hub.location}` : ''}
                {hub.payerName ? ` • Payer: ${hub.payerName}` : ''}
              </p>
            </div>

            <div className="text-left sm:text-right">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                Total Tagihan Sesi
              </span>
              {(hub.globalDiscount || 0) > 0 &&
                hub.preGlobalGrandTotal !== undefined &&
                hub.preGlobalGrandTotal > (hub.grandTotal ?? 0) && (
                  <span className="text-xs text-slate-400 line-through block">
                    {formatCurrency(hub.preGlobalGrandTotal, hub.currency || 'IDR')}
                  </span>
                )}
              <span className="text-2xl font-black text-indigo-300">
                {formatCurrency(hub.grandTotal ?? 0, hub.currency || 'IDR')}
              </span>
            </div>
          </div>

          {((hub.globalDiscount || 0) > 0 || (hub.totalDiscount || 0) > 0) && (
            <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-3 flex-wrap text-[11px] text-slate-300">
              <span>
                Diskon Per Struk:{' '}
                <strong className="text-emerald-300">
                  -{formatCurrency(hub.receiptDiscountTotal || 0, hub.currency || 'IDR')}
                </strong>
              </span>
              <span>
                Diskon Total Bill:{' '}
                <strong className="text-rose-300">
                  -{formatCurrency(hub.globalDiscount || 0, hub.currency || 'IDR')}
                </strong>
              </span>
              <span>
                Total Diskon:{' '}
                <strong className="text-white">
                  -{formatCurrency(hub.totalDiscount || 0, hub.currency || 'IDR')}
                </strong>
              </span>
            </div>
          )}

          <div className="space-y-1.5 pt-3 border-t border-slate-800">
            <div className="flex items-center justify-between text-xs text-slate-300">
              <span>
                Status Pelunasan:{' '}
                <strong className="text-white">
                  {paidMembersCount} dari {totalMembersCount} anggota lunas
                </strong>
              </span>
              <span className="font-bold text-emerald-300">
                {formatCurrency(paidAmount, hub.currency || 'IDR')}
              </span>
            </div>
            <div className="w-full bg-slate-800 h-2 rounded-full overflow-hidden">
              <div
                className="bg-indigo-500 h-full transition-all duration-300"
                style={{
                  width: `${totalMembersCount > 0 ? (paidMembersCount / totalMembersCount) * 100 : 0}%`,
                }}
              />
            </div>
          </div>

          {/* Receipt Meta Cards with Eye-Catching Foto Struk Action */}
          {safeReceiptsMeta.length > 0 && (
            <div className="pt-3 border-t border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-200 flex items-center gap-1.5">
                  <Camera className="w-3.5 h-3.5 text-indigo-300" />
                  <span>Foto Struk Belanja ({safeReceiptsMeta.length})</span>
                </div>
                <span className="text-[10px] font-medium text-slate-400">
                  Ketuk untuk cek struk asli
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {safeReceiptsMeta.map((rec) => (
                  <div
                    key={rec.receiptId}
                    className="flex items-center justify-between gap-3 bg-slate-800/95 hover:bg-slate-800 border border-slate-700/90 rounded-xl px-3.5 py-2.5 transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-lg bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center text-indigo-300 shrink-0">
                        <ReceiptIcon className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="font-bold text-slate-100 text-xs truncate">
                          {rec.merchantName || rec.name || 'Struk Belanja'}
                        </div>
                        <div className="text-slate-300 font-mono text-[11px]">
                          {formatCurrency(rec.grandTotal ?? 0, hub.currency || 'IDR')}
                        </div>
                      </div>
                    </div>
                    {rec.hasImage && (
                      <button
                        type="button"
                        onClick={() => handleOpenReceiptPhoto(rec.receiptId)}
                        className="px-3.5 py-2 min-h-[40px] bg-indigo-500 hover:bg-indigo-400 active:scale-[0.97] text-white text-xs font-extrabold rounded-xl shadow-sm transition-all flex items-center gap-1.5 shrink-0"
                      >
                        <Camera className="w-3.5 h-3.5 shrink-0" />
                        <span>Lihat Struk</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        {isHubClosed && (
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex items-start gap-3 text-amber-950 shadow-2xs">
            <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
              <Lock className="w-4 h-4" />
            </div>
            <div className="space-y-0.5">
              <h2 className="text-xs font-extrabold uppercase tracking-wider text-amber-900">
                Tagihan Telah Ditutup (Final)
              </h2>
              <p className="text-xs text-amber-900/90 leading-relaxed">
                Pemilik telah menutup sesi tagihan ini. Anda masih dapat melihat ringkasan akhir dan status pelunasan, namun upload bukti transfer baru tidak lagi diterima.
              </p>
            </div>
          </div>
        )}

        {/* Step 1: Member Directory (Select Member to Pay) */}
        <section className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <div>
              <h2 className="text-sm font-extrabold text-slate-900">
                {isHubClosed
                  ? 'Pilih Nama untuk Melihat Rincian Final'
                  : 'Pilih Nama Anda untuk Bayar & Upload Bukti'}
              </h2>
              <p className="text-xs text-slate-500">
                {isHubClosed
                  ? 'Rincian pesanan dan status akhir hanya dimuat untuk anggota yang Anda pilih.'
                  : 'Rincian belanja dan QRIS personal hanya dimuat untuk anggota yang Anda pilih.'}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {visibleMembers.map((m) => {
              const isSelected = selectedMemberId === m.memberId;
              const isPaid =
                m.paymentStatus === 'manually_paid' ||
                m.isPayer ||
                (isProofAutoLunas && isSelected);
              const sameBrowserProof =
                isSelected && submittedProof && submittedProof.memberId === m.memberId
                  ? submittedProof
                  : null;
              const effectiveProofRef: PublicProofRef | undefined =
                publicProofRefs[m.memberId] ||
                (sameBrowserProof
                  ? {
                      proofId: sameBrowserProof.proofId,
                      visitorUid: sameBrowserProof.visitorUid,
                      slotId: sameBrowserProof.slotId,
                      status: sameBrowserProof.status,
                      submittedAt: sameBrowserProof.submittedAt,
                    }
                  : undefined);
              const hasProof = Boolean(effectiveProofRef || sameBrowserProof?.imageDataUrl);

              return (
                <div
                  key={m.memberId}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedMemberId(m.memberId)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedMemberId(m.memberId);
                    }
                  }}
                  className={`text-left p-3.5 rounded-2xl border transition-colors flex flex-col gap-2.5 cursor-pointer ${
                    isSelected
                      ? 'bg-indigo-50/70 border-indigo-500 ring-2 ring-indigo-500/20 shadow-xs'
                      : 'bg-white border-slate-200 hover:border-slate-300 shadow-2xs'
                  }`}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        className="w-9 h-9 rounded-xl text-white font-bold text-sm flex items-center justify-center shrink-0"
                        style={{ backgroundColor: m.color || '#4F46E5' }}
                      >
                        {(m.name || 'A').charAt(0).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <div className="font-bold text-slate-900 text-sm truncate flex items-center gap-1.5">
                          <span className="truncate">{m.name || 'Anggota'}</span>
                          {m.isPayer && (
                            <Crown className="w-3.5 h-3.5 text-amber-500 fill-amber-400 shrink-0" />
                          )}
                        </div>
                        <div className="mt-0.5">
                          {m.isPayer ? (
                            <span className="text-[10px] font-bold text-amber-800 bg-amber-100 px-1.5 py-0.5 rounded">
                              Payer • Lunas
                            </span>
                          ) : isPaid ? (
                            <span className="text-[10px] font-bold text-emerald-700 bg-emerald-100 px-1.5 py-0.5 rounded">
                              Lunas
                            </span>
                          ) : (
                            <span className="text-[10px] font-bold text-rose-700 bg-rose-50 border border-rose-200 px-1.5 py-0.5 rounded">
                              Belum Bayar
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <div className="text-right">
                        <div className="text-sm font-black text-slate-900">
                          {formatCurrency(m.finalTotal ?? 0, hub.currency || 'IDR')}
                        </div>
                      </div>
                      <ChevronRight
                        className={`w-4 h-4 ${isSelected ? 'text-indigo-600' : 'text-slate-300'}`}
                      />
                    </div>
                  </div>

                  {!m.isPayer && (
                    <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
                      {hasProof ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenPublicProofViewer(
                              m.memberId,
                              m.name || 'Anggota',
                              effectiveProofRef,
                              sameBrowserProof?.imageDataUrl || null
                            );
                          }}
                          className="w-full py-1.5 px-2.5 bg-indigo-50 hover:bg-indigo-100 active:scale-[0.99] text-indigo-800 border border-indigo-200 rounded-xl text-[11px] font-bold transition-colors flex items-center justify-center gap-1.5"
                        >
                          <Eye className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                          <span>Lihat Bukti Pembayaran</span>
                        </button>
                      ) : (
                        <span className="text-[11px] font-medium text-slate-400">
                          Belum ada bukti pembayaran
                        </span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {safeMembersSummary.length > visibleMemberCount && (
            <button
              type="button"
              onClick={() => setVisibleMemberCount((c) => c + 20)}
              className="w-full py-2.5 bg-white hover:bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-indigo-600 transition-colors shadow-2xs"
            >
              Tampilkan lebih banyak ({safeMembersSummary.length - visibleMemberCount} anggota lagi)
            </button>
          )}
        </section>

        {/* Step 2: Lazy-Loaded Selected Member Detail + Payment Methods + Proof Upload */}
        {selectedMemberId && (
          <AppErrorBoundary
            compact
            title="Gagal menampilkan rincian tagihan anggota"
            description="Terjadi kendala saat merender rincian pesanan atau QRIS untuk anggota ini."
            resetKey={`${shareToken}:${selectedMemberId}:${memberDetail?.updatedAt ?? 0}`}
            onResetAction={() => setDetailRetryNonce((n) => n + 1)}
          >
            <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-xs space-y-5">
            {loadingDetail && (!memberDetail || memberDetail.memberId !== selectedMemberId) ? (
              <div className="py-10 text-center space-y-2">
                <Loader2 className="w-6 h-6 text-indigo-600 animate-spin mx-auto" />
                <p className="text-xs font-medium text-slate-500">Memuat rincian tagihan & QRIS...</p>
              </div>
            ) : !memberDetail || memberDetail.memberId !== selectedMemberId ? (
              <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{detailError || 'Rincian tidak tersedia.'}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setDetailRetryNonce((n) => n + 1)}
                  className="px-3 py-1.5 bg-white border border-rose-200 hover:bg-rose-100 text-rose-800 text-[11px] font-bold rounded-lg transition-colors flex items-center gap-1.5"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Coba Lagi</span>
                </button>
              </div>
            ) : (
              <>
                {detailError && (
                  <div className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-[11px] font-medium flex items-center justify-between gap-2">
                    <span>{detailError}</span>
                    <button
                      type="button"
                      onClick={() => setDetailRetryNonce((n) => n + 1)}
                      className="font-bold underline shrink-0"
                    >
                      Sinkronkan
                    </button>
                  </div>
                )}
                {/* Personal Header & Copy Amount */}
                <div className="flex items-start justify-between gap-3 flex-wrap border-b border-slate-100 pb-4">
                  <div className="space-y-1">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-indigo-600">
                      Tagihan Personal
                    </div>
                    <h2 className="text-xl font-extrabold text-slate-900 flex items-center gap-2">
                      <span>{memberDetail.memberName}</span>
                      {memberDetail.isPayer ? (
                        <span className="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 border border-amber-200">
                          Payer (Lunas)
                        </span>
                      ) : memberDetail.paymentStatus === 'manually_paid' || isProofAutoLunas ? (
                        <span className="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 border border-emerald-200">
                          Pembayaran Berhasil / Lunas
                        </span>
                      ) : verifyingProofAi ? (
                        <span className="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-md bg-sky-50 text-sky-800 border border-sky-200">
                          Sedang Memeriksa Bukti Pembayaran.
                        </span>
                      ) : submittedProof ? (
                        <span className="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200">
                          Menunggu Verifikasi Pemilik
                        </span>
                      ) : (
                        <span className="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200">
                          Menunggu Pembayaran
                        </span>
                      )}
                    </h2>
                  </div>

                  <div className="flex items-center gap-2">
                    <div className="text-right">
                      <div className="text-[10px] font-bold uppercase text-slate-400">Total Bayar</div>
                      <div className="text-2xl font-black text-indigo-700">
                        {formatCurrency(memberDetail.finalTotal ?? 0, hub.currency || 'IDR')}
                      </div>
                    </div>
                    <CopyTextButton
                      text={String(Math.round(memberDetail.finalTotal ?? 0))}
                      compactIconOnly
                      title="Salin angka nominal"
                    />
                  </div>
                </div>

                {/* Selected member proof status & on-demand viewer action */}
                {!memberDetail.isPayer && (() => {
                  const selectedProofRef =
                    publicProofRefs[memberDetail.memberId] ||
                    (submittedProof && submittedProof.memberId === memberDetail.memberId
                      ? {
                          proofId: submittedProof.proofId,
                          visitorUid: submittedProof.visitorUid,
                          slotId: submittedProof.slotId,
                          status: submittedProof.status,
                          submittedAt: submittedProof.submittedAt,
                        }
                      : undefined);
                  const selectedDirectUrl =
                    submittedProof && submittedProof.memberId === memberDetail.memberId
                      ? submittedProof.imageDataUrl
                      : null;
                  const selectedHasProof = Boolean(selectedProofRef || selectedDirectUrl);

                  return (
                    <div className="flex items-center justify-between gap-2 flex-wrap bg-slate-50 border border-slate-200/80 rounded-xl px-3.5 py-2.5 text-xs">
                      <span className="font-semibold text-slate-700">
                        {selectedHasProof
                          ? 'Bukti pembayaran tersedia untuk anggota ini'
                          : 'Belum ada bukti pembayaran'}
                      </span>
                      {selectedHasProof && (
                        <button
                          type="button"
                          onClick={() =>
                            handleOpenPublicProofViewer(
                              memberDetail.memberId,
                              memberDetail.memberName,
                              selectedProofRef,
                              selectedDirectUrl
                            )
                          }
                          className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-lg transition-colors flex items-center gap-1.5 shrink-0"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Lihat Bukti Pembayaran</span>
                        </button>
                      )}
                    </div>
                  );
                })()}

                {/* Personal Receipt Breakdown */}
                <div className="space-y-3">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Rincian Pesanan Anda
                  </h3>
                  {(() => {
                    const safeBreakdowns = Array.isArray(memberDetail.receiptBreakdowns)
                      ? memberDetail.receiptBreakdowns
                      : [];
                    if (safeBreakdowns.length === 0) {
                      return (
                        <p className="text-xs text-slate-500 italic">
                          Tidak ada item pesanan untuk anggota ini.
                        </p>
                      );
                    }
                    return (
                      <div className="space-y-3">
                        {safeBreakdowns
                          .slice(0, visibleReceiptBreakdownCount)
                          .map((b) => {
                            const safeItems = Array.isArray(b.items) ? b.items : [];
                            return (
                              <div
                                key={b.receiptId}
                                className="bg-slate-50 border border-slate-200/80 rounded-xl p-3.5 space-y-2 text-xs"
                              >
                                <div className="flex items-center justify-between border-b border-slate-200 pb-1.5">
                                  <span className="font-bold text-slate-800">
                                    {b.receiptName || b.merchantName || 'Struk'}
                                  </span>
                                  <span className="font-bold text-slate-900">
                                    {formatCurrency(b.netTotal ?? 0, hub.currency || 'IDR')}
                                  </span>
                                </div>
                                <div className="space-y-1">
                                  {safeItems.map((it) => (
                                    <div key={it.itemId} className="flex justify-between gap-2 text-slate-700">
                                      <span>
                                        <strong className="text-slate-900 mr-1">
                                          {it.memberQuantity ?? it.quantity ?? 1}x
                                        </strong>
                                        {it.itemName}
                                        {it.isShared ? (
                                          <span className="text-[10px] text-indigo-600 ml-1">(patungan)</span>
                                        ) : null}
                                      </span>
                                      <span className="font-semibold shrink-0">
                                        {formatCurrency(it.amount ?? 0, hub.currency || 'IDR')}
                                      </span>
                                    </div>
                                  ))}
                                  {(b.taxShare ?? 0) > 0 && (
                                    <div className="flex justify-between text-slate-500">
                                      <span>Pajak</span>
                                      <span>{formatCurrency(b.taxShare, hub.currency || 'IDR')}</span>
                                    </div>
                                  )}
                                  {(b.serviceShare ?? 0) > 0 && (
                                    <div className="flex justify-between text-slate-500">
                                      <span>Layanan</span>
                                      <span>{formatCurrency(b.serviceShare, hub.currency || 'IDR')}</span>
                                    </div>
                                  )}
                                  {(b.feeShare ?? 0) !== 0 && (
                                    <div className="flex justify-between text-slate-500">
                                      <span>Biaya Tambahan / Pembulatan</span>
                                      <span>{formatCurrency(b.feeShare, hub.currency || 'IDR')}</span>
                                    </div>
                                  )}
                                  {(b.totalDiscount ?? 0) > 0 && (
                                    <div className="flex justify-between text-emerald-700 font-semibold">
                                      <span>Diskon</span>
                                      <span>-{formatCurrency(b.totalDiscount, hub.currency || 'IDR')}</span>
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        {safeBreakdowns.length > visibleReceiptBreakdownCount && (
                          <button
                            type="button"
                            onClick={() => setVisibleReceiptBreakdownCount((c) => c + 12)}
                            className="w-full py-2 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-xl text-xs font-bold text-indigo-600 transition-colors"
                          >
                            Tampilkan lebih banyak ({safeBreakdowns.length - visibleReceiptBreakdownCount} struk lagi)
                          </button>
                        )}
                        {(memberDetail.globalDiscountShare || 0) > 0 && (
                          <div className="bg-rose-50/70 border border-rose-200/80 rounded-xl p-3 space-y-1 text-xs">
                            {memberDetail.preGlobalTotal !== undefined && (
                              <div className="flex justify-between text-slate-600">
                                <span>Subtotal Sebelum Diskon Total</span>
                                <span className="font-semibold">
                                  {formatCurrency(memberDetail.preGlobalTotal, hub.currency || 'IDR')}
                                </span>
                              </div>
                            )}
                            <div className="flex justify-between text-rose-700 font-bold">
                              <span>Diskon Total Semua Bill ({memberDetail.memberName})</span>
                              <span>
                                -{formatCurrency(memberDetail.globalDiscountShare || 0, hub.currency || 'IDR')}
                              </span>
                            </div>
                            {(memberDetail.totalDiscount || 0) > 0 && (
                              <div className="flex justify-between text-emerald-700 font-bold pt-1 border-t border-rose-200/60">
                                <span>Total Diskon Anda</span>
                                <span>
                                  -{formatCurrency(memberDetail.totalDiscount || 0, hub.currency || 'IDR')}
                                </span>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>

                {/* Payment Destinations (QRIS + Bank Accounts + E-Wallets) */}
                {!memberDetail.isPayer && memberDetail.finalTotal > 0 && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start pt-2 border-t border-slate-100">
                    {/* Personal Dynamic QRIS */}
                    {hub.hasQris && memberDetail.qrisPayload && (
                      <div className="min-w-0 w-full overflow-hidden bg-slate-50 border border-slate-200 rounded-2xl p-4 flex flex-col items-center space-y-3">
                        <div className="flex items-center justify-between w-full gap-2">
                          <span className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-700 flex items-center gap-1 min-w-0">
                            <QrCode className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">QRIS Personal</span>
                          </span>
                          <img src={QRIS_LOGO_DATA_URI} alt="QRIS" className="h-4 w-auto object-contain shrink-0" />
                        </div>

                        {qrisError ? (
                          <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-3 text-center w-full">
                            {qrisError}
                          </div>
                        ) : (
                          <>
                            <div className="w-full max-w-[236px] aspect-square mx-auto bg-white p-2 rounded-xl border border-slate-200 shadow-2xs overflow-hidden flex items-center justify-center">
                              <canvas
                                ref={qrisCanvasRef}
                                className="block w-full h-full max-w-full max-h-full"
                              />
                            </div>
                            <div className="text-center w-full">
                              <div className="text-sm font-black text-slate-900">
                                {formatCurrency(memberDetail.finalTotal, hub.currency)}
                              </div>
                              {hub.qrisMerchantName && (
                                <div className="text-[11px] text-slate-500 truncate">
                                  {hub.qrisMerchantName}
                                </div>
                              )}
                            </div>
                            {qrisVerified && (
                              <div className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">
                                <ShieldCheck className="w-3 h-3 shrink-0" />
                                <span>Nominal otomatis terisi di QR</span>
                              </div>
                            )}

                            {/* Integrated QRIS Direct Share Highlight + Single Bayar dengan QRIS Action */}
                            <div className="w-full rounded-xl bg-indigo-50/90 border border-indigo-200/90 p-3 space-y-2.5 text-left">
                              <div className="space-y-1">
                                <div className="text-[13px] sm:text-sm font-black tracking-tight text-indigo-950 leading-snug">
                                  ⚡ BAYAR LANGSUNG DARI APP BANK!
                                </div>
                                <p className="text-[11px] sm:text-xs text-indigo-900/85 leading-relaxed">
                                  QRIS ini bisa langsung dishare ke aplikasi bank atau e-wallet kamu untuk langsung melakukan pembayaran!.
                                </p>
                              </div>

                              <button
                                type="button"
                                onClick={handleDownloadQrisPng}
                                disabled={sharingQris}
                                className="w-full min-h-[44px] py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 active:scale-[0.98] disabled:opacity-60 text-white text-xs sm:text-sm font-extrabold rounded-xl shadow-xs transition-all flex items-center justify-center gap-2 cursor-pointer"
                              >
                                {sharingQris ? (
                                  <Loader2 className="w-4 h-4 animate-spin" />
                                ) : (
                                  <QrCode className="w-4 h-4" />
                                )}
                                <span>Bayar dengan QRIS</span>
                              </button>

                              {qrisShareNotice && (
                                <p
                                  role="status"
                                  className={`text-[11px] leading-relaxed rounded-lg px-2.5 py-2 border ${
                                    qrisShareNotice.tone === 'warning'
                                      ? 'bg-amber-50 text-amber-900 border-amber-200'
                                      : 'bg-white text-slate-700 border-indigo-200'
                                  }`}
                                >
                                  {qrisShareNotice.message}
                                </p>
                              )}
                            </div>
                          </>
                        )}
                      </div>
                    )}

                    {/* Bank Accounts & E-Wallets */}
                    <div className="min-w-0 w-full space-y-3">
                      <div className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">
                        Transfer Rekening &amp; E-Wallet
                      </div>

                      {safeBankAccounts.length === 0 && safeEWallets.length === 0 ? (
                        <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-500">
                          {hub.hasQris
                            ? 'Gunakan QRIS personal di samping untuk pembayaran.'
                            : 'Hubungi pemilik tagihan untuk informasi rekening tujuan.'}
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {safeBankAccounts.map((b) => (
                            <div
                              key={b.id}
                              className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2.5"
                            >
                              <div className="min-w-0 space-y-1">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <PaymentMethodLogo name={b.bankName} category="bank" size="sm" />
                                  <span className="text-xs font-extrabold text-slate-900 truncate">
                                    {b.bankName}
                                  </span>
                                </div>
                                <div className="font-mono text-sm font-bold text-indigo-700">
                                  {b.accountNumber}
                                </div>
                                <div className="text-[11px] text-slate-500 truncate">
                                  a.n. {b.accountHolder}
                                </div>
                              </div>
                              <CopyTextButton text={b.accountNumber} />
                            </div>
                          ))}

                          {safeEWallets.map((w) => (
                            <div
                              key={w.id}
                              className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2.5"
                            >
                              <div className="min-w-0 space-y-1">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <PaymentMethodLogo name={w.walletType} category="ewallet" size="sm" />
                                  <span className="text-xs font-extrabold text-slate-900 truncate">
                                    {w.walletType}
                                  </span>
                                </div>
                                <div className="font-mono text-sm font-bold text-emerald-700">
                                  {w.accountNumber}
                                </div>
                                <div className="text-[11px] text-slate-500 truncate">
                                  a.n. {w.accountHolder}
                                </div>
                              </div>
                              <CopyTextButton text={w.accountNumber} />
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Transfer Proof Upload Section */}
                {!memberDetail.isPayer &&
                  memberDetail.paymentStatus !== 'manually_paid' &&
                  !isProofAutoLunas &&
                  memberDetail.finalTotal > 0 &&
                  (isHubClosed ? (
                    <div className="pt-4 border-t border-slate-100">
                      <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex items-start gap-2.5 text-amber-950 text-xs">
                        <Lock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                        <div className="space-y-0.5">
                          <div className="font-extrabold">Upload Bukti Transfer Ditutup</div>
                          <p className="text-amber-900/90 leading-relaxed">
                            Tagihan ini telah ditutup oleh pemilik. Jika masih ada pembayaran tertunda, hubungi pemilik tagihan secara langsung.
                          </p>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="pt-4 border-t border-slate-100 space-y-3">
                      <div>
                        <h3 className="text-sm font-extrabold text-slate-900">
                          Upload Bukti Transfer
                        </h3>
                        <p className="text-xs text-slate-500">
                          Unggah screenshot mutasi/QRIS Anda (JPEG maks 200 KB otomatis terkompresi). Hanya pemilik tagihan yang dapat melihat bukti Anda.
                        </p>
                      </div>

                      {submittedProof ? (
                        <div className="p-4 rounded-2xl bg-emerald-50/90 border border-emerald-200 space-y-3">
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex items-start gap-2.5 min-w-0">
                              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                              <div className="space-y-1 min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-sm font-extrabold text-emerald-950">
                                    Bukti Transfer Terkirim!
                                  </span>
                                  {verifyingProofAi || (submittedProofLifecycle.isAnalyzing && !submittedProofLifecycle.isFinal) ? (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-100 text-sky-900 border border-sky-200 text-[10px] font-bold">
                                      <Loader2 className="w-3 h-3 animate-spin" />
                                      <span>Sedang Memeriksa Bukti Pembayaran.</span>
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-extrabold">
                                      <Clock className="w-3 h-3 text-amber-700" />
                                      <span>Menunggu Verifikasi Pemilik</span>
                                    </span>
                                  )}
                                </div>
                                <p className="text-xs text-emerald-900/85 leading-relaxed">
                                  {verifyingProofAi || (submittedProofLifecycle.isAnalyzing && !submittedProofLifecycle.isFinal)
                                    ? 'Sedang Memeriksa Bukti Pembayaran. Mohon tunggu sebentar...'
                                    : 'Bukti transfer Anda telah diterima dan berstatus Menunggu Verifikasi Pemilik.'}
                                </p>
                              </div>
                            </div>

                            {submittedProof.imageDataUrl && (
                              <button
                                type="button"
                                onClick={() => setPreviewingSubmittedProof(true)}
                                className="group relative w-14 h-16 rounded-xl overflow-hidden border border-emerald-300 bg-white shrink-0 shadow-2xs"
                                title="Lihat foto bukti transfer yang diunggah"
                              >
                                <img
                                  src={submittedProof.imageDataUrl}
                                  alt="Bukti terkirim"
                                  className="w-full h-full object-cover"
                                />
                                <span className="absolute inset-x-0 bottom-0 bg-slate-900/75 text-white text-[9px] font-bold py-0.5 flex items-center justify-center gap-0.5">
                                  <Eye className="w-2.5 h-2.5" />
                                  <span>Lihat</span>
                                </span>
                              </button>
                            )}
                          </div>

                          <div className="flex items-center justify-between gap-2 flex-wrap pt-0.5">
                            {submittedProof.imageDataUrl && (
                              <button
                                type="button"
                                onClick={() => setPreviewingSubmittedProof(true)}
                                className="text-xs font-bold text-indigo-700 hover:text-indigo-900 flex items-center gap-1"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span>Lihat Foto Bukti</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setSubmittedProof(null);
                                setVerifyingProofAi(false);
                                setPreviewingSubmittedProof(false);
                              }}
                              className="text-xs font-bold text-emerald-800 underline"
                            >
                              Kirim bukti tambahan lainnya
                            </button>
                          </div>
                        </div>
                      ) : (
                        <ProofUploadComposer
                          shareToken={shareToken}
                          ownerUid={hub.ownerUid}
                          sessionId={hub.sessionId}
                          memberId={selectedMemberId}
                          memberName={memberDetail.memberName}
                          onProofSubmitted={handleProofSubmittedFromComposer}
                        />
                      )}
                    </div>
                  ))}

                {(memberDetail.paymentStatus === 'manually_paid' || isProofAutoLunas) && !memberDetail.isPayer && (
                  <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center gap-2.5 text-emerald-900 text-xs font-bold">
                    <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                    <span>Pembayaran Berhasil / Lunas</span>
                  </div>
                )}
              </>
            )}
          </section>
          </AppErrorBoundary>
        )}

        {/* Footer note */}
        <footer className="text-center text-[11px] text-slate-400 pt-2 space-y-1">
          <div className="flex items-center justify-center gap-1">
            <Clock className="w-3 h-3" />
            <span>Status pembayaran diperbarui real-time setelah konfirmasi pemilik.</span>
          </div>
          {onExitToApp && (
            <button
              type="button"
              onClick={onExitToApp}
              className="text-indigo-600 hover:underline font-semibold"
            >
              Buat Split Bill Sendiri dengan NanSplit
            </button>
          )}
        </footer>
      </main>

      {/* Receipt Photo Modal + Proof Viewer Modals (Error-isolated) */}
      <AppErrorBoundary
        compact
        title="Gagal membuka pratinjau gambar"
        description="Pratinjau foto mengalami kendala, namun data tagihan tetap aman."
        resetKey={`${viewingReceiptId ?? ''}:${viewingProofModal?.memberId ?? ''}:${previewingSubmittedProof ? 1 : 0}`}
        onResetAction={() => {
          viewingReceiptRequestRef.current = null;
          setViewingReceiptId(null);
          setPreviewingSubmittedProof(false);
          handleClosePublicProofViewer();
        }}
      >
        {viewingReceiptId && (() => {
          const meta = safeReceiptsMeta.find((r) => r.receiptId === viewingReceiptId);
          const activeSrc =
            receiptImgMode === 'original' && receiptOrigDataUrl
              ? receiptOrigDataUrl
              : receiptImgDataUrl;
          return (
            <div className="fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center p-4">
              <div className="bg-white rounded-2xl max-w-lg w-full p-4 sm:p-5 space-y-3 shadow-2xl border border-slate-200 max-h-[92vh] flex flex-col">
                <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-2.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <FileText className="w-4 h-4 text-sky-600 shrink-0" />
                      <h3 className="font-extrabold text-slate-900 text-sm truncate">
                        Struk • {meta?.merchantName || meta?.name || 'Rincian Belanja'}
                      </h3>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-sky-50 text-sky-800 border border-sky-200">
                        {receiptImgMode === 'original' ? 'Foto Asli' : 'Hasil Scan'}
                      </span>
                    </div>
                    {meta?.date && (
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {meta.date} • {formatCurrency(meta.grandTotal ?? 0, hub.currency || 'IDR')}
                      </p>
                    )}
                  </div>
                <button
                  type="button"
                  onClick={() => {
                    viewingReceiptRequestRef.current = null;
                    setViewingReceiptId(null);
                    setReceiptImgDataUrl(null);
                    setReceiptOrigDataUrl(null);
                    setReceiptImgError(null);
                  }}
                  className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {receiptOrigDataUrl && receiptImgDataUrl && (
                <div className="flex items-center gap-1 bg-slate-50 p-1.5 rounded-xl border border-slate-200">
                  <button
                    type="button"
                    onClick={() => setReceiptImgMode('primary')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors flex items-center gap-1.5 ${
                      receiptImgMode === 'primary'
                        ? 'bg-sky-600 text-white shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <ScanLine className="w-3.5 h-3.5" />
                    <span>Hasil Scan (Utama)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setReceiptImgMode('original')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors flex items-center gap-1.5 ${
                      receiptImgMode === 'original'
                        ? 'bg-slate-800 text-white shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <ImageIcon className="w-3.5 h-3.5" />
                    <span>Foto Asli</span>
                  </button>
                </div>
              )}

              {loadingReceiptImg ? (
                <div className="py-12 text-center space-y-2">
                  <Loader2 className="w-6 h-6 text-sky-600 animate-spin mx-auto" />
                  <p className="text-xs text-slate-500">Memuat hasil scan struk...</p>
                </div>
              ) : receiptImgError ? (
                <div className="p-6 text-center text-xs text-rose-700 bg-rose-50 rounded-xl border border-rose-200">
                  {receiptImgError}
                </div>
              ) : activeSrc ? (
                <div className="max-h-[68vh] overflow-auto rounded-xl bg-slate-100 border border-slate-200 flex items-center justify-center p-2">
                  <img
                    src={activeSrc}
                    alt="Foto struk"
                    className="max-w-full h-auto object-contain rounded-lg"
                  />
                </div>
              ) : null}
            </div>
          </div>
        );
      })()}

      {/* Uploaded Proof Preview Modal (Visitor view of their own just-submitted proof) */}
      {previewingSubmittedProof && submittedProof?.imageDataUrl && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-4 space-y-3 shadow-2xl border border-slate-200 max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
              <div className="flex items-center gap-2 min-w-0">
                <ImageIcon className="w-4 h-4 text-indigo-600 shrink-0" />
                <h3 className="font-extrabold text-slate-900 text-sm truncate">
                  Bukti Transfer Terkirim
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setPreviewingSubmittedProof(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="max-h-[68vh] overflow-auto rounded-xl bg-slate-100 border border-slate-200 flex items-center justify-center p-2">
              <img
                src={submittedProof.imageDataUrl}
                alt="Preview bukti transfer terkirim"
                className="max-w-full h-auto object-contain rounded-lg"
              />
            </div>
          </div>
        </div>
      )}

      {/* Public On-Demand Proof Image Modal (Privacy-safe, Zoomable 1x-3x, Scroll-preserving) */}
      {viewingProofModal && (() => {
        const ZOOM_LEVELS = [1, 1.5, 2, 2.5, 3] as const;
        const ZOOM_WIDTH_CLASSES = [
          'w-full max-w-full',
          'w-[150%] max-w-none',
          'w-[200%] max-w-none',
          'w-[250%] max-w-none',
          'w-[300%] max-w-none',
        ] as const;
        const zoomPct = Math.round((ZOOM_LEVELS[proofViewerZoomIdx] || 1) * 100);
        const widthClass = ZOOM_WIDTH_CLASSES[proofViewerZoomIdx] || ZOOM_WIDTH_CLASSES[0];
        const statusLabel =
          viewingProofModal.proofRef?.status === 'approved'
            ? 'Terverifikasi'
            : viewingProofModal.proofRef?.status === 'rejected'
              ? 'Ditolak'
              : 'Menunggu Verifikasi';

        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Bukti Pembayaran ${viewingProofModal.memberName}`}
            className="fixed inset-0 z-50 bg-slate-950/80 flex items-center justify-center p-3 sm:p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                handleClosePublicProofViewer();
              }
            }}
          >
            <div className="bg-white rounded-2xl max-w-lg w-full p-4 space-y-3 shadow-2xl border border-slate-200 max-h-[92vh] flex flex-col">
              <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-2.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <ImageIcon className="w-4 h-4 text-indigo-600 shrink-0" />
                    <h3 className="font-extrabold text-slate-900 text-sm truncate">
                      Bukti Pembayaran • {viewingProofModal.memberName}
                    </h3>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200">
                      {statusLabel}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleClosePublicProofViewer}
                  aria-label="Tutup pratinjau bukti pembayaran"
                  className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {proofViewerImageDataUrl && !loadingProofViewer && !proofViewerError && (
                <div className="flex items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 text-xs">
                  <span className="text-slate-500 font-semibold">Zoom: {zoomPct}%</span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={proofViewerZoomIdx <= 0}
                      onClick={() => setProofViewerZoomIdx((i) => Math.max(0, i - 1))}
                      aria-label="Perkecil gambar"
                      className="p-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-40 text-slate-700"
                    >
                      <ZoomOut className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={proofViewerZoomIdx === 0}
                      onClick={() => setProofViewerZoomIdx(0)}
                      aria-label="Reset zoom"
                      className="px-2 py-1 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-40 text-[11px] font-bold text-slate-700 flex items-center gap-1"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>100%</span>
                    </button>
                    <button
                      type="button"
                      disabled={proofViewerZoomIdx >= ZOOM_LEVELS.length - 1}
                      onClick={() =>
                        setProofViewerZoomIdx((i) => Math.min(ZOOM_LEVELS.length - 1, i + 1))
                      }
                      aria-label="Perbesar gambar"
                      className="p-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-40 text-slate-700"
                    >
                      <ZoomIn className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}

              {loadingProofViewer ? (
                <div className="py-12 text-center space-y-2">
                  <Loader2 className="w-6 h-6 text-indigo-600 animate-spin mx-auto" />
                  <p className="text-xs text-slate-500">Memuat foto bukti pembayaran...</p>
                </div>
              ) : proofViewerError ? (
                <div className="p-5 text-center space-y-3 bg-rose-50 rounded-xl border border-rose-200">
                  <p className="text-xs text-rose-800 font-medium">{proofViewerError}</p>
                  <button
                    type="button"
                    onClick={() =>
                      void loadPublicProofImageForModal({
                        memberId: viewingProofModal.memberId,
                        proofRef: viewingProofModal.proofRef,
                        directImageDataUrl: viewingProofModal.directImageDataUrl,
                      })
                    }
                    className="px-3.5 py-1.5 bg-white border border-rose-200 hover:bg-rose-100 text-rose-800 text-xs font-bold rounded-lg inline-flex items-center gap-1.5"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Coba Lagi</span>
                  </button>
                </div>
              ) : proofViewerImageDataUrl ? (
                <div className="max-h-[68vh] overflow-auto rounded-xl bg-slate-100 border border-slate-200 p-2">
                  <img
                    src={proofViewerImageDataUrl}
                    alt={`Bukti pembayaran ${viewingProofModal.memberName}`}
                    className={`${widthClass} h-auto object-contain rounded-lg mx-auto block`}
                  />
                </div>
              ) : null}
            </div>
          </div>
        );
        })()}
      </AppErrorBoundary>
    </div>
  );
};
