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
  ZoomIn,
  ZoomOut,
  RotateCcw,
  UserCheck,
  Sparkles,
  ArrowDown,
  Landmark,
  Wallet,
} from 'lucide-react';
import {
  PayerAccessState,
  PayerHubMethodsConfig,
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
import { AppErrorBoundary } from './AppErrorBoundary';
import { BlurredProofThumbnailButton } from './BlurredProofThumbnailButton';
import { HubReceiptGallery } from './HubReceiptGallery';
import { PayerPaymentDashboard } from './PayerPaymentDashboard';
import { PayerPaymentMethodsModal } from './PayerPaymentMethodsModal';
import { PaymentMethodLogo } from './PaymentMethodLogo';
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
        className={
          className ||
          'min-h-[40px] min-w-[40px] p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors flex items-center justify-center cursor-pointer'
        }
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
        'px-3 py-2 min-h-[40px] bg-white border border-slate-200 hover:bg-slate-100 rounded-xl text-xs font-bold text-slate-700 flex items-center gap-1.5 shrink-0 transition-colors whitespace-nowrap cursor-pointer'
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
  const pendingRetrySlotRef = useRef<{ slotId: string; proofId: string } | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewObjectUrl, setPreviewObjectUrl] = useState<string | null>(null);
  const [senderNote, setSenderNote] = useState('');
  const [uploadingProof, setUploadingProof] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  useEffect(() => {
    pendingRetrySlotRef.current = null;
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
    pendingRetrySlotRef.current = null;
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
        reuseSlot: pendingRetrySlotRef.current || undefined,
      });
      pendingRetrySlotRef.current = null;
      setSelectedFile(null);
      setSenderNote('');
      setPreviewObjectUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      onProofSubmitted(proof);
    } catch (err: any) {
      if (err?.retrySlot?.slotId && err?.retrySlot?.proofId) {
        pendingRetrySlotRef.current = err.retrySlot;
      }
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
              className="text-xs font-semibold text-indigo-600 hover:underline cursor-pointer"
            >
              Ganti gambar
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => proofInputRef.current?.click()}
          className="w-full min-h-[104px] py-5 px-4 border-2 border-dashed border-indigo-300 hover:border-indigo-500 hover:bg-white rounded-xl flex flex-col items-center justify-center gap-1.5 text-slate-600 transition-colors cursor-pointer"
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
        className="w-full min-h-[42px] px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
      />

      {uploadError && (
        <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center justify-between gap-2 flex-wrap">
          <span className="break-words font-semibold">Upload gagal: {uploadError}</span>
          <button
            type="button"
            disabled={uploadingProof || !selectedFile}
            onClick={handleUploadProof}
            className="px-2.5 py-1 rounded-lg bg-white border border-rose-200 hover:bg-rose-100 text-rose-800 text-[11px] font-extrabold inline-flex items-center gap-1 cursor-pointer shrink-0"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Coba Upload Ulang</span>
          </button>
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
            <span>{uploadError ? 'Coba Upload Ulang' : 'Kirim Bukti Transfer'}</span>
          </>
        )}
      </button>
    </div>
  );
});

export function getNextSelectedMemberId(
  currentSelectedMemberId: string | null,
  clickedMemberId: string
): string | null {
  return currentSelectedMemberId === clickedMemberId ? null : clickedMemberId;
}

interface PaymentHubPageProps {
  shareToken: string;
  initialMemberId?: string | null;
  payerKey?: string | null;
  onExitToApp?: () => void;
  onOpenPortal?: () => void;
}

export const PaymentHubPage: React.FC<PaymentHubPageProps> = ({
  shareToken,
  initialMemberId = null,
  payerKey = null,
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
  const [selectedMemberQrisId, setSelectedMemberQrisId] = useState<string>('');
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

  // Smooth scroll refs for Member Dashboard focal navigation
  const personalCardRef = useRef<HTMLDivElement>(null);
  const destinationsSectionRef = useRef<HTMLDivElement>(null);
  const uploadSectionRef = useRef<HTMLDivElement>(null);

  // Receipt photo viewer modal (primary loads first, original fetched lazily in background, zoom 100%-300%)
  const [viewingReceiptId, setViewingReceiptId] = useState<string | null>(null);
  const [receiptImgDataUrl, setReceiptImgDataUrl] = useState<string | null>(null);
  const [receiptOrigDataUrl, setReceiptOrigDataUrl] = useState<string | null>(null);
  const [receiptImgMode, setReceiptImgMode] = useState<'primary' | 'original'>('primary');
  const [loadingReceiptImg, setLoadingReceiptImg] = useState(false);
  const [receiptImgError, setReceiptImgError] = useState<string | null>(null);
  const [receiptZoomIdx, setReceiptZoomIdx] = useState(0);

  // Progressive list slices for large receipts on mobile
  const [visibleReceiptBreakdownCount, setVisibleReceiptBreakdownCount] = useState(12);
  const [showOrderBreakdown, setShowOrderBreakdown] = useState(true);

  // Proof upload + automatic AI verification state (Member's own proof only)
  const [submittedProof, setSubmittedProof] = useState<TransferProofSubmission | null>(null);
  const [verifyingProofAi, setVerifyingProofAi] = useState(false);
  const [previewingSubmittedProof, setPreviewingSubmittedProof] = useState(false);

  // Public proof refs (lightweight RTDB pointers; image blobs NEVER fetched for other members)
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

  // Payer Link verification & management state (always declared unconditionally before early returns)
  const [payerAccess, setPayerAccess] = useState<PayerAccessState>(() =>
    payerKey ? { status: 'verifying', payerKey } : { status: 'none', payerKey: null }
  );
  const [payerRejectionDismissed, setPayerRejectionDismissed] = useState(false);
  const [payerProofs, setPayerProofs] = useState<TransferProofSubmission[]>([]);
  const [loadingPayerProofs, setLoadingPayerProofs] = useState(false);
  const [payerProofsError, setPayerProofsError] = useState<string | null>(null);
  const [payerMethodsConfig, setPayerMethodsConfig] = useState<PayerHubMethodsConfig | null>(null);
  const [showPayerMethodsModal, setShowPayerMethodsModal] = useState(false);

  const hasUnsupportedRoleParam = useMemo(() => {
    if (typeof window === 'undefined') return false;
    const sp = new URLSearchParams(window.location.search);
    return Boolean(sp.get('role') && !payerKey);
  }, [payerKey]);

  useEffect(() => {
    setSelectedMemberId(initialMemberId ?? null);
  }, [shareToken, initialMemberId]);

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

  // Real-time subscription to lightweight /hub_proof_refs (status & timestamps only; zero image blobs)
  useEffect(() => {
    if (!hub?.ownerUid || hubStatus !== 'active') {
      setPublicProofRefs({});
      return;
    }
    const unsubRefs = PaymentHubService.subscribeHubProofRefs(
      hub.ownerUid,
      shareToken,
      (refs) => {
        setPublicProofRefs(refs);
      }
    );
    return () => unsubRefs();
  }, [hub?.ownerUid, shareToken, hubStatus]);

  useEffect(() => {
    proofViewerRequestRef.current = null;
    setViewingProofModal(null);
    setProofViewerImageDataUrl(null);
    setProofViewerError(null);
    setLoadingProofViewer(false);
    setProofViewerZoomIdx(0);
  }, [shareToken]);

  // Reset proof preview & breakdown pagination ONLY when switching member or shareToken
  useEffect(() => {
    setSubmittedProof(null);
    setVerifyingProofAi(false);
    setPreviewingSubmittedProof(false);
    setVisibleReceiptBreakdownCount(12);
    setShowOrderBreakdown(true);
  }, [shareToken, selectedMemberId]);

  // Real-time listener to visitor's OWN uploaded proof for the selected member (passive auth; never triggers signInAnonymously)
  useEffect(() => {
    if (!hub?.ownerUid || !shareToken || !selectedMemberId) return;
    const unsubOwnProof = PaymentHubService.subscribeVisitorLatestProofForMember(
      hub.ownerUid,
      shareToken,
      selectedMemberId,
      submittedProof?.visitorUid,
      (existing) => {
        if (!existing) return;
        setSubmittedProof((prev) => {
          if (!prev) return existing;
          if (
            existing.proofId !== prev.proofId ||
            existing.status !== prev.status ||
            existing.reviewNote !== prev.reviewNote ||
            existing.reviewedAt !== prev.reviewedAt ||
            existing.aiHintStatus !== prev.aiHintStatus ||
            existing.aiLastError !== prev.aiLastError ||
            existing.aiJobState !== prev.aiJobState ||
            existing.aiRetryCount !== prev.aiRetryCount ||
            existing.aiNextRetryAt !== prev.aiNextRetryAt ||
            Boolean(existing.verificationReport) !== Boolean(prev.verificationReport)
          ) {
            return existing;
          }
          return prev;
        });
      }
    );
    return () => unsubOwnProof();
  }, [hub?.ownerUid, shareToken, selectedMemberId, submittedProof?.visitorUid]);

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
      setLoadingDetail(false);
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

  // Verify Payer Link capability token strictly via Firestore & RTDB security rules
  useEffect(() => {
    setPayerRejectionDismissed(false);
    if (!payerKey) {
      setPayerAccess({ status: 'none', payerKey: null });
      return;
    }
    if (!hub || hubStatus !== 'active') {
      setPayerAccess({ status: 'verifying', payerKey });
      return;
    }

    let cancelled = false;
    setPayerAccess({ status: 'verifying', payerKey });
    PaymentHubService.verifyAndRegisterPayerAccess(shareToken, hub.ownerUid, payerKey)
      .then((res) => {
        if (!cancelled) {
          setPayerAccess(res);
        }
      })
      .catch((err: any) => {
        if (!cancelled) {
          setPayerAccess({
            status: 'error',
            payerKey,
            reason: err?.message || 'Gagal memverifikasi akses Payer Link.',
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [shareToken, payerKey, hub?.ownerUid, hubStatus]);

  const isVerifiedPayerMode = Boolean(
    hub && hubStatus === 'active' && payerKey && payerAccess.status === 'authorized'
  );

  // Subscribe to all proofs & load full Payer methods config only after verified Payer access
  useEffect(() => {
    if (!isVerifiedPayerMode || !hub?.ownerUid) {
      setPayerProofs([]);
      setLoadingPayerProofs(false);
      setPayerProofsError(null);
      setPayerMethodsConfig(null);
      setShowPayerMethodsModal(false);
      return;
    }

    let cancelled = false;
    setLoadingPayerProofs(true);
    setPayerProofsError(null);

    const unsubMethods = PaymentHubService.subscribePayerMethodsConfig(shareToken, (cfg) => {
      if (!cancelled) {
        setPayerMethodsConfig(cfg);
      }
    });

    const unsubProofs = PaymentHubService.subscribePayerProofs(
      hub.ownerUid,
      shareToken,
      (list) => {
        if (cancelled) return;
        setPayerProofs(list);
        setLoadingPayerProofs(false);
        setPayerProofsError(null);
      },
      (errMsg) => {
        if (cancelled) return;
        setPayerProofsError(errMsg);
        setLoadingPayerProofs(false);
      }
    );

    return () => {
      cancelled = true;
      unsubMethods();
      unsubProofs();
    };
  }, [isVerifiedPayerMode, hub?.ownerUid, shareToken]);

  const activeHubQrisOptions = useMemo(() => {
    if (Array.isArray(hub?.qrisOptions) && hub.qrisOptions.length > 0) {
      return hub.qrisOptions;
    }
    if (hub?.hasQris) {
      return [
        {
          id: 'qris_default',
          name: hub.qrisMerchantName || 'QRIS Pembayaran',
          merchantName: hub.qrisMerchantName || undefined,
        },
      ];
    }
    return [];
  }, [hub?.qrisOptions, hub?.hasQris, hub?.qrisMerchantName]);

  const activeMemberQrisOptions = useMemo(() => {
    if (Array.isArray(memberDetail?.qrisOptions) && memberDetail.qrisOptions.length > 0) {
      return memberDetail.qrisOptions;
    }
    if (hub?.hasQris && memberDetail?.qrisPayload) {
      return [
        {
          qrisId: 'qris_default',
          name: hub.qrisMerchantName || 'QRIS Pembayaran',
          merchantName: hub.qrisMerchantName || undefined,
          payload: memberDetail.qrisPayload,
        },
      ];
    }
    return [];
  }, [memberDetail?.qrisOptions, memberDetail?.qrisPayload, hub?.hasQris, hub?.qrisMerchantName]);

  useEffect(() => {
    if (activeMemberQrisOptions.length === 0) {
      if (selectedMemberQrisId) setSelectedMemberQrisId('');
      return;
    }
    const stillExists = activeMemberQrisOptions.some((q) => q.qrisId === selectedMemberQrisId);
    if (!stillExists) {
      setSelectedMemberQrisId(activeMemberQrisOptions[0].qrisId);
    }
  }, [activeMemberQrisOptions, selectedMemberQrisId]);

  const selectedMemberQrisOption = useMemo(() => {
    if (activeMemberQrisOptions.length === 0) return null;
    return (
      activeMemberQrisOptions.find((q) => q.qrisId === selectedMemberQrisId) ||
      activeMemberQrisOptions[0]
    );
  }, [activeMemberQrisOptions, selectedMemberQrisId]);

  const activeMemberQrisPayload =
    selectedMemberQrisOption?.payload || (hub?.hasQris ? memberDetail?.qrisPayload : null) || null;
  const activeMemberQrisMerchantName =
    selectedMemberQrisOption?.merchantName ||
    selectedMemberQrisOption?.name ||
    hub?.qrisMerchantName ||
    hub?.sessionName ||
    '';

  // Render scannable dynamic QRIS canvas when in Member Mode for the selected member
  useEffect(() => {
    let cancelled = false;
    setQrisVerified(false);
    setQrisError(null);
    if (isVerifiedPayerMode || !hub?.hasQris) return;
    const payload = activeMemberQrisPayload;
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
  }, [isVerifiedPayerMode, hub?.hasQris, activeMemberQrisPayload, memberDetail?.finalTotal, memberDetail?.isPayer]);

  // Pre-build framed QRIS PNG File in the background so iOS navigator.share({ files }) runs synchronously inside user gesture
  useEffect(() => {
    setQrisShareNotice(null);
    if (isVerifiedPayerMode || !hub?.hasQris) return;
    const payload = activeMemberQrisPayload;
    const total = memberDetail?.finalTotal ?? 0;
    const isPayer = Boolean(memberDetail?.isPayer);
    if (!payload || total <= 0 || isPayer || !qrisVerified) {
      return;
    }

    const memberName = memberDetail?.memberName || 'Anggota';
    const currency = hub?.currency || 'IDR';
    const fallbackMerchantName = activeMemberQrisMerchantName;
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
    isVerifiedPayerMode,
    hub?.hasQris,
    activeMemberQrisPayload,
    activeMemberQrisMerchantName,
    memberDetail?.finalTotal,
    memberDetail?.memberName,
    memberDetail?.isPayer,
    hub?.currency,
    qrisVerified,
  ]);

  const handleToggleMemberSelection = (memberId: string) => {
    setSelectedMemberId((prev) => getNextSelectedMemberId(prev, memberId));
  };

  const handleCopyHubLink = () => {
    const url = buildPublicHubUrl(shareToken);
    navigator.clipboard.writeText(url).catch(() => {});
    setCopiedHubLink(true);
    setTimeout(() => setCopiedHubLink(false), 1800);
  };

  const handleDownloadQrisPng = async () => {
    if (!activeMemberQrisPayload || sharingQris) return;
    setQrisShareNotice(null);

    const memberName = memberDetail?.memberName || 'Anggota';
    const total = memberDetail?.finalTotal ?? 0;
    const currency = hub?.currency || 'IDR';
    const fallbackMerchantName = activeMemberQrisMerchantName;
    const fileName = buildQrisShareFileName(memberName, total);
    const cacheKey = `${activeMemberQrisPayload}|${Math.round(total)}|${memberName}|${currency}|${fallbackMerchantName}`;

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

    setSharingQris(true);
    try {
      let asset: QrisShareFileResult | null = null;
      try {
        if (qrisAssetPromiseRef.current?.cacheKey === cacheKey) {
          asset = await qrisAssetPromiseRef.current.promise;
        } else {
          const { createFramedQrisPngBlob } = await import('../utils/qrisCardGenerator');
          const blob = await createFramedQrisPngBlob({
            payload: activeMemberQrisPayload,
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
    setReceiptZoomIdx(0);
    setReceiptImgError(null);
    setLoadingReceiptImg(true);
    try {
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
    setSubmittedProof((prev) =>
      prev && prev.proofId === proof.proofId
        ? {
            ...prev,
            aiInProgress: true,
            aiJobState: 'analyzing',
            aiLastError: null,
          }
        : prev
    );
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
              aiInProgress: false,
              aiJobState: 'done',
              aiLastError: null,
            }
          : prev
      );
    } catch (err: any) {
      // Non-blocking: proof remains safely stored in RTDB with status "Menunggu Verifikasi Payer / Pemilik"
      setSubmittedProof((prev) =>
        prev && prev.proofId === proof.proofId
          ? {
              ...prev,
              aiHintStatus: 'failed',
              aiInProgress: false,
              aiJobState: 'pending_reanalysis',
              aiLastError:
                err?.message ||
                'Pemeriksaan AI sedang sibuk atau koneksi terputus. Bukti Anda tetap aman tersimpan.',
            }
          : prev
      );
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

  const isProofAutoLunas = Boolean(
    submittedProof &&
      submittedProofLifecycle.status === 'AUTO_PAID' &&
      (!hub?.updatedAt ||
        !submittedProof.verificationReport?.analyzedAt ||
        submittedProof.verificationReport.analyzedAt >= hub.updatedAt - 5000)
  );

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
              className="min-h-[42px] px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl transition-colors flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{hubStatus === 'error' ? 'Coba Sekarang' : 'Muat Ulang'}</span>
            </button>
            {onExitToApp && (
              <button
                type="button"
                onClick={onExitToApp}
                className="min-h-[42px] px-4 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-xl transition-colors cursor-pointer"
              >
                Buka NanSplit
              </button>
            )}
            {!onExitToApp && onOpenPortal && (
              <button
                type="button"
                onClick={onOpenPortal}
                className="min-h-[42px] px-4 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-xl transition-colors cursor-pointer"
              >
                Buka Link Lain
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Prevent flashing Member Dashboard while Payer capability key is actively verifying
  if (payerKey && payerAccess.status === 'verifying') {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-6">
        <div className="bg-white border border-slate-200 rounded-2xl p-8 max-w-sm w-full text-center space-y-3 shadow-xs">
          <Loader2 className="w-8 h-8 text-amber-500 animate-spin mx-auto" />
          <h2 className="font-extrabold text-slate-900 text-base">
            Membuka Payment Management...
          </h2>
          <p className="text-xs text-slate-500">
            Memverifikasi kunci akses Payer Link secara aman melalui aturan keamanan database.
          </p>
        </div>
      </div>
    );
  }

  const scrollToRef = (ref: React.RefObject<HTMLDivElement | null>) => {
    ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const ownSubmittedProofForSelected =
    submittedProof && selectedMemberId && submittedProof.memberId === selectedMemberId
      ? submittedProof
      : null;

  const isSelectedMemberPaid = Boolean(
    memberDetail &&
      (memberDetail.isPayer ||
        memberDetail.paymentStatus === 'manually_paid' ||
        isProofAutoLunas)
  );

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-900 pb-16">
      {/* Top Bar — Role-Specific Title & Badge */}
      <header className="sticky top-0 z-30 bg-white/98 border-b border-slate-200">
        <div
          className={`${
            isVerifiedPayerMode ? 'max-w-5xl' : 'max-w-4xl'
          } mx-auto px-4 h-14 flex items-center justify-between gap-4`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`w-8 h-8 rounded-lg flex items-center justify-center text-white shrink-0 ${
                isVerifiedPayerMode ? 'bg-slate-900' : 'bg-indigo-600'
              }`}
            >
              {isVerifiedPayerMode ? (
                <Crown className="w-4 h-4 text-amber-400" />
              ) : (
                <ReceiptIcon className="w-4 h-4" />
              )}
            </div>
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-extrabold text-sm tracking-tight text-slate-900 whitespace-nowrap shrink-0">
                {isVerifiedPayerMode ? 'Payment Management' : 'Payment Hub'}
              </span>
              {isVerifiedPayerMode ? (
                <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 whitespace-nowrap shrink-0">
                  <span>MODE PAYER</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[10px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 whitespace-nowrap shrink-0">
                  <span>MODE ANGGOTA</span>
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={handleCopyHubLink}
            className="min-h-[38px] px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition-colors flex items-center gap-1.5 shrink-0 whitespace-nowrap cursor-pointer"
            title={
              isVerifiedPayerMode
                ? 'Salin Member Link aman untuk anggota (tidak menyertakan akses Payer)'
                : 'Salin Link Payment Hub'
            }
          >
            {copiedHubLink ? (
              <Check className="w-3.5 h-3.5 text-emerald-600" />
            ) : (
              <Share2 className="w-3.5 h-3.5 text-indigo-600" />
            )}
            <span>
              {copiedHubLink
                ? 'Link Tersalin'
                : isVerifiedPayerMode
                  ? 'Salin Link Anggota'
                  : 'Salin Link'}
            </span>
          </button>
        </div>
      </header>

      <main
        className={`${
          isVerifiedPayerMode ? 'max-w-5xl' : 'max-w-4xl'
        } mx-auto px-4 py-5 sm:py-6 space-y-5`}
      >
        {connectionState === 'reconnecting' && (
          <div
            role="status"
            className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-2.5 flex items-center justify-between gap-3 text-amber-950"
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
              className="min-h-[36px] px-2.5 py-1 bg-amber-100 hover:bg-amber-200 text-amber-900 text-[11px] font-bold rounded-lg transition-colors shrink-0 flex items-center gap-1 whitespace-nowrap cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Coba Sekarang</span>
            </button>
          </div>
        )}

        {payerKey &&
          (payerAccess.status === 'rejected' || payerAccess.status === 'error') &&
          !payerRejectionDismissed && (
            <div
              role="alert"
              className="bg-rose-50 border border-rose-200 rounded-2xl px-4 py-3 flex items-start justify-between gap-3 text-rose-900 text-xs"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="font-extrabold">Akses Mode Payer Ditolak</div>
                  <p className="text-rose-800/90 leading-relaxed">
                    {payerAccess.reason ||
                      'Kunci Payer Link tidak valid atau sudah dicabut.'}{' '}
                    Anda diarahkan ke tampilan Anggota.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPayerRejectionDismissed(true)}
                className="p-1 text-rose-500 hover:text-rose-800 rounded-lg cursor-pointer shrink-0"
                aria-label="Tutup peringatan akses Payer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

        {hasUnsupportedRoleParam && !payerRejectionDismissed && (
          <div
            role="alert"
            className="bg-amber-50 border border-amber-200 rounded-2xl px-4 py-3 flex items-start justify-between gap-3 text-amber-950 text-xs"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="font-extrabold">Tautan Anggota</div>
                <p className="text-amber-900/90 leading-relaxed">
                  Parameter URL tidak dapat mengaktifkan Mode Payer tanpa Payer Link resmi dari pemilik tagihan. Anda berada di tampilan Anggota.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setPayerRejectionDismissed(true)}
              className="p-1 text-amber-600 hover:text-amber-900 rounded-lg cursor-pointer shrink-0"
              aria-label="Tutup pemberitahuan"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* =================================================================== */}
        {/* ROLE 1: PAYER LINK -> DEDICATED PAYMENT MANAGEMENT DASHBOARD        */}
        {/* =================================================================== */}
        {isVerifiedPayerMode && payerKey ? (
          <PayerPaymentDashboard
            hub={hub}
            isHubClosed={isHubClosed}
            payerKey={payerKey}
            payerAccess={payerAccess}
            proofs={payerProofs}
            publicProofRefs={publicProofRefs}
            loadingProofs={loadingPayerProofs}
            proofsError={payerProofsError}
            selectedMemberId={selectedMemberId}
            memberDetail={memberDetail}
            loadingDetail={loadingDetail}
            detailError={detailError}
            onSelectMember={handleToggleMemberSelection}
            onRetryMemberDetail={() => setDetailRetryNonce((n) => n + 1)}
            onOpenReceiptPhoto={handleOpenReceiptPhoto}
            onOpenMethodsModal={() => setShowPayerMethodsModal(true)}
            methodsConfig={payerMethodsConfig}
            onHubUpdated={(nextHub) => {
              setHub(nextHub);
              setDetailRetryNonce((n) => n + 1);
            }}
            onClosedStateUpdated={(nextClosed) => setIsHubClosed(nextClosed)}
            onProofUpdated={(updatedProof) => {
              setPayerProofs((prev) =>
                prev.map((p) => (p.proofId === updatedProof.proofId ? updatedProof : p))
              );
            }}
            onOpenProofViewer={handleOpenPublicProofViewer}
            onCopyMemberLink={handleCopyHubLink}
            copiedMemberLink={copiedHubLink}
          />
        ) : (
          /* ================================================================= */
          /* ROLE 2: MEMBER LINK -> STREAMLINED MEMBER PAYMENT HUB             */
          /* ================================================================= */
          (() => {
            const ownProofThumbnailNode =
              memberDetail && !memberDetail.isPayer && ownSubmittedProofForSelected ? (
                <BlurredProofThumbnailButton
                  ownerUid={hub.ownerUid}
                  shareToken={shareToken}
                  memberId={memberDetail.memberId}
                  memberName={memberDetail.memberName}
                  proofRef={{
                    proofId: ownSubmittedProofForSelected.proofId,
                    visitorUid: ownSubmittedProofForSelected.visitorUid,
                    slotId: ownSubmittedProofForSelected.slotId,
                    status: ownSubmittedProofForSelected.status,
                    submittedAt: ownSubmittedProofForSelected.submittedAt,
                  }}
                  directImageDataUrl={ownSubmittedProofForSelected.imageDataUrl || null}
                  heightClassName="h-20 sm:h-24"
                  label="Lihat Bukti Pembayaran Saya"
                  onOpenViewer={handleOpenPublicProofViewer}
                />
              ) : null;

            const isAiCurrentlyActive = Boolean(
              verifyingProofAi ||
                (submittedProofLifecycle.isAnalyzing && !submittedProofLifecycle.isFinal)
            );
            const hasAiCompleted = Boolean(
              ownSubmittedProofForSelected?.verificationReport ||
                (ownSubmittedProofForSelected?.aiHintStatus === 'available' &&
                  ownSubmittedProofForSelected?.aiHint)
            );
            const hasAiIssue = Boolean(
              !isAiCurrentlyActive &&
                !hasAiCompleted &&
                ownSubmittedProofForSelected &&
                (ownSubmittedProofForSelected.aiJobState === 'pending_reanalysis' ||
                  ownSubmittedProofForSelected.aiHintStatus === 'failed' ||
                  ownSubmittedProofForSelected.aiLastError ||
                  submittedProofLifecycle.needsManualReview)
            );
            const safeBankAccounts = Array.isArray(hub.bankAccounts) ? hub.bankAccounts : [];
            const safeEWallets = Array.isArray(hub.eWallets) ? hub.eWallets : [];
            const hasActiveQris = Boolean(hub.hasQris && activeHubQrisOptions.length > 0);
            const hasAnyActiveMethod =
              hasActiveQris || safeBankAccounts.length > 0 || safeEWallets.length > 0;

            return (
              <>
                {/* 1. Judul Tagihan */}
                <section className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap text-xs text-slate-500">
                      <span>Tagihan Bersama</span>
                      <span aria-hidden="true">·</span>
                      <span>{hub.date}</span>
                      {hub.location && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{hub.location}</span>
                        </>
                      )}
                      {hub.payerName && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>Payer: {hub.payerName}</span>
                        </>
                      )}
                    </div>
                    <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-slate-900">
                      {hub.sessionName}
                    </h1>
                  </div>

                  {isHubClosed && (
                    <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 flex items-start gap-2.5 text-amber-950 text-xs">
                      <Lock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                      <span>
                        <strong>Sesi Tagihan Ditutup:</strong> Anda masih dapat melihat rincian &amp; status akhir, namun unggah bukti pembayaran baru sudah ditutup.
                      </span>
                    </div>
                  )}
                </section>

                {/* 2. Kartu Anggota dan Nominal Tagihan */}
                <div ref={personalCardRef}>
                  {!selectedMemberId ? (
                    <section className="bg-slate-900 text-white rounded-2xl p-5 sm:p-6 shadow-sm space-y-4">
                      <div className="space-y-1.5">
                        <div className="text-xs font-bold text-indigo-300 inline-flex items-center gap-1.5">
                          <UserCheck className="w-4 h-4" />
                          <span>Kartu Anggota &amp; Tagihan Pribadi</span>
                        </div>
                        <h2 className="text-lg sm:text-xl font-extrabold tracking-tight text-white">
                          Pilih nama Anda untuk melihat tagihan &amp; membayar
                        </h2>
                        <p className="text-xs text-slate-300 leading-relaxed max-w-xl">
                          Ketuk nama Anda di bawah untuk melihat nominal tagihan pribadi, QRIS otomatis, rincian pesanan, dan mengunggah bukti transfer.
                        </p>
                      </div>

                      <div className="flex flex-wrap gap-2">
                        {safeMembersSummary.map((m) => {
                          const isPaid = m.paymentStatus === 'manually_paid' || Boolean(m.isPayer);
                          return (
                            <button
                              key={m.memberId}
                              type="button"
                              onClick={() => handleToggleMemberSelection(m.memberId)}
                              className="min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-indigo-600 border border-slate-700 hover:border-indigo-500 text-left transition-colors flex items-center gap-2.5 cursor-pointer"
                            >
                              <span
                                className="w-6 h-6 rounded-lg text-white font-bold text-[11px] flex items-center justify-center shrink-0"
                                style={{ backgroundColor: m.color || '#4F46E5' }}
                              >
                                {(m.name || 'A').charAt(0).toUpperCase()}
                              </span>
                              <span className="text-xs font-extrabold text-white whitespace-nowrap">
                                {m.name}
                              </span>
                              <span className="text-[11px] font-mono text-indigo-200 tabular-nums whitespace-nowrap">
                                {formatCurrency(m.finalTotal ?? 0, hub.currency || 'IDR')}
                              </span>
                              {isPaid && (
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </section>
                  ) : (
                    <AppErrorBoundary
                      compact
                      title="Gagal menampilkan kartu tagihan pribadi"
                      description="Terjadi kendala saat merender rincian tagihan Anda."
                      resetKey={`${shareToken}:${selectedMemberId}:${memberDetail?.updatedAt ?? 0}`}
                      onResetAction={() => setDetailRetryNonce((n) => n + 1)}
                    >
                      <section className="bg-white border-2 border-indigo-600/80 rounded-2xl p-5 sm:p-6 shadow-sm space-y-4">
                        {loadingDetail && (!memberDetail || memberDetail.memberId !== selectedMemberId) ? (
                          <div className="space-y-4">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-bold text-indigo-700">
                                Kartu Tagihan Pribadi
                              </span>
                              <button
                                type="button"
                                onClick={() => setSelectedMemberId(null)}
                                className="min-h-[40px] px-3.5 py-2 bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-800 text-xs font-extrabold rounded-xl inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
                              >
                                <UserCheck className="w-3.5 h-3.5 text-indigo-600" />
                                <span>Ganti Nama</span>
                              </button>
                            </div>
                            <div className="py-8 text-center space-y-2">
                              <Loader2 className="w-6 h-6 text-indigo-600 animate-spin mx-auto" />
                              <p className="text-xs font-medium text-slate-500">
                                Menyiapkan tagihan pribadi &amp; QRIS...
                              </p>
                            </div>
                          </div>
                        ) : !memberDetail || memberDetail.memberId !== selectedMemberId ? (
                          <div className="space-y-3">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-bold text-indigo-700">
                                Kartu Tagihan Pribadi
                              </span>
                              <button
                                type="button"
                                onClick={() => setSelectedMemberId(null)}
                                className="min-h-[40px] px-3.5 py-2 bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-800 text-xs font-extrabold rounded-xl inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
                              >
                                <UserCheck className="w-3.5 h-3.5 text-indigo-600" />
                                <span>Ganti Nama</span>
                              </button>
                            </div>
                            <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium flex items-center justify-between gap-3 flex-wrap">
                              <div className="flex items-center gap-2">
                                <AlertCircle className="w-4 h-4 shrink-0" />
                                <span>{detailError || 'Rincian tidak tersedia.'}</span>
                              </div>
                              <button
                                type="button"
                                onClick={() => setDetailRetryNonce((n) => n + 1)}
                                className="min-h-[38px] px-3 py-1.5 bg-white border border-rose-200 hover:bg-rose-100 text-rose-800 text-xs font-bold rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
                              >
                                <RefreshCw className="w-3.5 h-3.5" />
                                <span>Coba Lagi</span>
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            {detailError && (
                              <div className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-[11px] font-medium flex items-center justify-between gap-2">
                                <span>{detailError}</span>
                                <button
                                  type="button"
                                  onClick={() => setDetailRetryNonce((n) => n + 1)}
                                  className="font-bold underline shrink-0 cursor-pointer"
                                >
                                  Sinkronkan
                                </button>
                              </div>
                            )}

                            <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-3">
                              <span className="text-xs font-bold text-indigo-700">
                                Kartu Tagihan Pribadi
                              </span>
                              <button
                                type="button"
                                onClick={() => handleToggleMemberSelection(memberDetail.memberId)}
                                className="min-h-[40px] px-3.5 py-2 bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-800 text-xs font-extrabold rounded-xl inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
                              >
                                <UserCheck className="w-3.5 h-3.5 text-indigo-600" />
                                <span>Ganti Nama</span>
                              </button>
                            </div>

                            <div className="flex items-start justify-between gap-4 flex-wrap">
                              <div className="space-y-1.5 min-w-0">
                                <h2 className="text-xl sm:text-2xl font-black text-slate-900">
                                  {memberDetail.memberName}
                                </h2>
                                <div>
                                  {memberDetail.isPayer ? (
                                    <span className="inline-block text-[11px] font-extrabold px-2.5 py-0.5 rounded-md bg-amber-100 text-amber-900 border border-amber-200">
                                      Payer · LUNAS
                                    </span>
                                  ) : isSelectedMemberPaid ? (
                                    <span className="inline-block text-[11px] font-extrabold px-2.5 py-0.5 rounded-md bg-emerald-100 text-emerald-800 border border-emerald-200">
                                      LUNAS
                                    </span>
                                  ) : isAiCurrentlyActive ? (
                                    <span className="inline-block text-[11px] font-extrabold px-2.5 py-0.5 rounded-md bg-sky-100 text-sky-900 border border-sky-200">
                                      Sedang Memeriksa Bukti
                                    </span>
                                  ) : ownSubmittedProofForSelected?.status === 'rejected' ? (
                                    <span className="inline-block text-[11px] font-extrabold px-2.5 py-0.5 rounded-md bg-rose-100 text-rose-800 border border-rose-200">
                                      Bukti Ditolak
                                    </span>
                                  ) : ownSubmittedProofForSelected?.status === 'approved' ? (
                                    <span className="inline-block text-[11px] font-extrabold px-2.5 py-0.5 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200">
                                      Bukti Disetujui · Menunggu Lunas
                                    </span>
                                  ) : ownSubmittedProofForSelected ? (
                                    <span className="inline-block text-[11px] font-extrabold px-2.5 py-0.5 rounded-md bg-amber-100 text-amber-900 border border-amber-200">
                                      Menunggu Verifikasi Pemilik / Payer
                                    </span>
                                  ) : (
                                    <span className="inline-block text-[11px] font-extrabold px-2.5 py-0.5 rounded-md bg-rose-50 text-rose-700 border border-rose-200">
                                      Belum Bayar
                                    </span>
                                  )}
                                </div>
                              </div>

                              <div className="flex items-center gap-2.5">
                                <div className="text-left sm:text-right">
                                  <div className="text-[11px] font-semibold text-slate-500">
                                    Nominal Tagihan Anda
                                  </div>
                                  <div className="text-2xl sm:text-3xl font-black font-mono tabular-nums text-indigo-700">
                                    {formatCurrency(memberDetail.finalTotal ?? 0, hub.currency || 'IDR')}
                                  </div>
                                </div>
                                <CopyTextButton
                                  text={String(Math.round(memberDetail.finalTotal ?? 0))}
                                  compactIconOnly
                                  title="Salin nominal pas"
                                />
                              </div>
                            </div>
                          </>
                        )}
                      </section>
                    </AppErrorBoundary>
                  )}
                </div>

                {/* 3. Rincian Tagihan (Rincian Pesanan Anggota + Seluruh Struk Tagihan Asli) */}
                <section className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-4">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div>
                      <h2 className="text-sm sm:text-base font-extrabold text-slate-900">
                        Rincian Tagihan
                      </h2>
                      <p className="text-xs text-slate-500">
                        {selectedMemberId && memberDetail?.memberId === selectedMemberId
                          ? `Rincian pesanan ${memberDetail.memberName} dan bukti struk asli sumber tagihan.`
                          : 'Foto struk asli tagihan bersama. Pilih nama Anda di atas untuk melihat rincian pesanan pribadi.'}
                      </p>
                    </div>
                  </div>

                  {((hub.globalDiscount || 0) > 0 || (hub.totalDiscount || 0) > 0 || (hub.itemDiscountTotal || 0) > 0) && (
                    <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center gap-4 flex-wrap text-xs text-slate-600">
                      {(hub.itemDiscountTotal || 0) > 0 && (
                        <span>
                          Diskon Item:{' '}
                          <strong className="font-mono tabular-nums text-emerald-700">
                            -{formatCurrency(hub.itemDiscountTotal || 0, hub.currency || 'IDR')}
                          </strong>
                        </span>
                      )}
                      <span>
                        Diskon Struk:{' '}
                        <strong className="font-mono tabular-nums text-emerald-700">
                          -{formatCurrency(hub.receiptDiscountTotal || 0, hub.currency || 'IDR')}
                        </strong>
                      </span>
                      <span>
                        Diskon Total Bill:{' '}
                        <strong className="font-mono tabular-nums text-rose-700">
                          -{formatCurrency(hub.globalDiscount || 0, hub.currency || 'IDR')}
                        </strong>
                      </span>
                    </div>
                  )}

                  {selectedMemberId && memberDetail && memberDetail.memberId === selectedMemberId && (
                    <div className="border border-slate-200 rounded-xl p-3 sm:p-3.5 bg-slate-50/60">
                      <button
                        type="button"
                        onClick={() => setShowOrderBreakdown((v) => !v)}
                        className="w-full min-h-[36px] flex items-center justify-between text-xs sm:text-sm font-extrabold text-slate-800 hover:text-indigo-700 cursor-pointer"
                      >
                        <span>
                          Rincian Pesanan Anda (
                          {Array.isArray(memberDetail.receiptBreakdowns)
                            ? memberDetail.receiptBreakdowns.length
                            : 0}{' '}
                          struk)
                        </span>
                        <ChevronRight
                          className={`w-4 h-4 transition-transform ${
                            showOrderBreakdown ? 'rotate-90 text-indigo-600' : 'text-slate-400'
                          }`}
                        />
                      </button>

                      {showOrderBreakdown && (() => {
                        const safeBreakdowns = Array.isArray(memberDetail.receiptBreakdowns)
                          ? memberDetail.receiptBreakdowns
                          : [];
                        if (safeBreakdowns.length === 0) {
                          return (
                            <p className="text-xs text-slate-500 italic pt-2">
                              Tidak ada item pesanan untuk anggota ini.
                            </p>
                          );
                        }
                        return (
                          <div className="space-y-2.5 pt-3 mt-2.5 border-t border-slate-200/80">
                            {safeBreakdowns.slice(0, visibleReceiptBreakdownCount).map((b) => {
                              const safeItems = Array.isArray(b.items) ? b.items : [];
                              return (
                                <div
                                  key={b.receiptId}
                                  className="bg-white border border-slate-200 rounded-xl p-3 space-y-2 text-xs"
                                >
                                  <div className="flex items-center justify-between border-b border-slate-100 pb-1.5">
                                    <span className="font-bold text-slate-800">
                                      {b.receiptName || b.merchantName || 'Struk'}
                                    </span>
                                    <span className="font-mono font-bold text-slate-900 tabular-nums">
                                      {formatCurrency(b.netTotal ?? 0, hub.currency || 'IDR')}
                                    </span>
                                  </div>
                                  <div className="space-y-1">
                                    {safeItems.map((it) => {
                                      const hasItemDiscounts = Array.isArray(it.discountEntries) && it.discountEntries.length > 0;
                                      if (!hasItemDiscounts) {
                                        return (
                                          <div
                                            key={it.itemId}
                                            className="flex justify-between gap-2 text-slate-700"
                                          >
                                            <span>
                                              <strong className="text-slate-900 mr-1">
                                                {it.memberQuantity ?? it.quantity ?? 1}x
                                              </strong>
                                              {it.itemName}
                                              {it.isShared ? (
                                                <span className="text-[10px] text-indigo-600 ml-1">
                                                  (patungan)
                                                </span>
                                              ) : null}
                                            </span>
                                            <span className="font-mono font-semibold tabular-nums shrink-0">
                                              {formatCurrency(it.amount ?? 0, hub.currency || 'IDR')}
                                            </span>
                                          </div>
                                        );
                                      }
                                      return (
                                        <div key={it.itemId} className="space-y-0.5 py-0.5 text-slate-700">
                                          <div className="flex justify-between gap-2">
                                            <span>
                                              <strong className="text-slate-900 mr-1">
                                                {it.memberQuantity ?? it.quantity ?? 1}x
                                              </strong>
                                              {it.itemName}
                                              {it.isShared ? (
                                                <span className="text-[10px] text-indigo-600 ml-1">
                                                  (patungan)
                                                </span>
                                              ) : null}
                                            </span>
                                            <span className="font-mono tabular-nums text-slate-500 shrink-0">
                                              {formatCurrency(it.grossAmount ?? it.amount ?? 0, hub.currency || 'IDR')}
                                            </span>
                                          </div>
                                          <div className="pl-3 space-y-0.5 text-[11px]">
                                            {it.discountEntries!.map((de, dIdx) => (
                                              <div
                                                key={`${it.itemId}_disc_${dIdx}`}
                                                className="flex justify-between gap-2 text-emerald-700"
                                              >
                                                <span>{de.name}</span>
                                                <span className="font-mono tabular-nums shrink-0">
                                                  −{formatCurrency(de.amount ?? 0, hub.currency || 'IDR')}
                                                </span>
                                              </div>
                                            ))}
                                            <div className="flex justify-between gap-2 font-semibold text-slate-900">
                                              <span>Harga setelah diskon</span>
                                              <span className="font-mono tabular-nums shrink-0">
                                                {formatCurrency(it.amount ?? 0, hub.currency || 'IDR')}
                                              </span>
                                            </div>
                                          </div>
                                        </div>
                                      );
                                    })}
                                    {(b.taxShare ?? 0) > 0 && (
                                      <div className="flex justify-between text-slate-500">
                                        <span>Pajak</span>
                                        <span className="font-mono tabular-nums">
                                          {formatCurrency(b.taxShare, hub.currency || 'IDR')}
                                        </span>
                                      </div>
                                    )}
                                    {(b.serviceShare ?? 0) > 0 && (
                                      <div className="flex justify-between text-slate-500">
                                        <span>Layanan</span>
                                        <span className="font-mono tabular-nums">
                                          {formatCurrency(b.serviceShare, hub.currency || 'IDR')}
                                        </span>
                                      </div>
                                    )}
                                    {(b.feeShare ?? 0) !== 0 && (
                                      <div className="flex justify-between text-slate-500">
                                        <span>Biaya Tambahan / Pembulatan</span>
                                        <span className="font-mono tabular-nums">
                                          {formatCurrency(b.feeShare, hub.currency || 'IDR')}
                                        </span>
                                      </div>
                                    )}
                                    {(b.totalDiscount ?? 0) > 0 && (
                                      <div className="flex justify-between text-emerald-700 font-semibold">
                                        <span>Diskon Struk / Pribadi</span>
                                        <span className="font-mono tabular-nums">
                                          -{formatCurrency(b.totalDiscount, hub.currency || 'IDR')}
                                        </span>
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
                                className="w-full py-2 bg-white hover:bg-slate-100 border border-slate-200 rounded-xl text-xs font-bold text-indigo-600 cursor-pointer"
                              >
                                Tampilkan lebih banyak (
                                {safeBreakdowns.length - visibleReceiptBreakdownCount} struk lagi)
                              </button>
                            )}
                            {(memberDetail.globalDiscountShare || 0) > 0 && (
                              <div className="bg-rose-50/70 border border-rose-200/80 rounded-xl p-3 space-y-1 text-xs">
                                {memberDetail.preGlobalTotal !== undefined && (
                                  <div className="flex justify-between text-slate-600">
                                    <span>Subtotal Sebelum Diskon Total</span>
                                    <span className="font-mono font-semibold tabular-nums">
                                      {formatCurrency(
                                        memberDetail.preGlobalTotal,
                                        hub.currency || 'IDR'
                                      )}
                                    </span>
                                  </div>
                                )}
                                <div className="flex justify-between text-rose-700 font-bold">
                                  <span>
                                    Diskon Total Semua Bill ({memberDetail.memberName})
                                  </span>
                                  <span className="font-mono tabular-nums">
                                    -
                                    {formatCurrency(
                                      memberDetail.globalDiscountShare || 0,
                                      hub.currency || 'IDR'
                                    )}
                                  </span>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  )}

                  {safeReceiptsMeta.length > 0 && (
                    <HubReceiptGallery
                      ownerUid={hub.ownerUid}
                      shareToken={shareToken}
                      hubUpdatedAt={hub.updatedAt}
                      currency={hub.currency || 'IDR'}
                      receiptsMeta={safeReceiptsMeta}
                      onOpenReceiptPhoto={handleOpenReceiptPhoto}
                      title={`Struk Tagihan Asli (${safeReceiptsMeta.length})`}
                      subtitle="Ketuk foto struk untuk membuka ukuran penuh dengan fitur zoom."
                    />
                  )}
                </section>

                {/* 4. Informasi dan QRIS Pembayaran */}
                <section
                  ref={destinationsSectionRef}
                  className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-4"
                >
                  <div>
                    <h2 className="text-sm sm:text-base font-extrabold text-slate-900">
                      Informasi &amp; QRIS Pembayaran
                    </h2>
                    <p className="text-xs text-slate-500">
                      {hasAnyActiveMethod
                        ? 'Gunakan metode pembayaran aktif di bawah ini untuk menyelesaikan tagihan Anda.'
                        : 'Belum ada metode pembayaran yang diaktifkan Payer untuk tagihan ini.'}
                    </p>
                  </div>

                  {!hasAnyActiveMethod ? (
                    <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
                      Belum ada metode pembayaran yang diaktifkan Payer. Hubungi Payer secara langsung untuk konfirmasi tujuan transfer.
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {/* QRIS Aktif (Read-only) */}
                      {hasActiveQris && (
                        <div className="max-w-md mx-auto w-full bg-slate-50 border border-slate-200 rounded-2xl p-4 flex flex-col items-center space-y-3">
                          <div className="flex items-center justify-between w-full gap-2">
                            <span className="text-xs font-extrabold text-indigo-700 flex items-center gap-1.5 min-w-0">
                              <QrCode className="w-4 h-4 shrink-0" />
                              <span className="truncate">
                                {activeHubQrisOptions.length > 1
                                  ? `QRIS Pembayaran (${activeHubQrisOptions.length} Tersedia)`
                                  : 'QRIS Pembayaran'}
                              </span>
                            </span>
                            <img src={QRIS_LOGO_DATA_URI} alt="QRIS" className="h-4 w-auto object-contain shrink-0" />
                          </div>

                          {activeHubQrisOptions.length > 1 && (
                            <div className="w-full flex flex-wrap gap-1.5 justify-center">
                              {activeHubQrisOptions.map((q) => {
                                const isSelectedQris =
                                  (selectedMemberQrisOption?.qrisId || activeHubQrisOptions[0]?.id) === q.id;
                                return (
                                  <button
                                    key={q.id}
                                    type="button"
                                    onClick={() => setSelectedMemberQrisId(q.id)}
                                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                                      isSelectedQris
                                        ? 'bg-indigo-600 text-white border-indigo-600'
                                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                                    }`}
                                  >
                                    {q.name}
                                  </button>
                                );
                              })}
                            </div>
                          )}

                          {!memberDetail ? (
                            <div className="py-5 px-3 text-center space-y-2.5 w-full">
                              <p className="text-xs text-slate-600 leading-relaxed">
                                Pilih nama Anda di <strong>Kartu Tagihan Pribadi</strong> di atas agar kode QRIS menampilkan nominal pas tagihan Anda secara otomatis.
                              </p>
                              <button
                                type="button"
                                onClick={() => scrollToRef(personalCardRef)}
                                className="min-h-[40px] px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
                              >
                                <ArrowDown className="w-3.5 h-3.5 rotate-180" />
                                <span>Pilih Nama Saya</span>
                              </button>
                            </div>
                          ) : memberDetail.isPayer || memberDetail.finalTotal <= 0 ? (
                            <p className="text-xs text-slate-600 py-4 text-center">
                              Tidak ada tagihan yang perlu dibayar untuk anggota ini.
                            </p>
                          ) : qrisError ? (
                            <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-3 text-center w-full">
                              {qrisError}
                            </div>
                          ) : activeMemberQrisPayload ? (
                            <>
                              <div className="w-full max-w-[228px] aspect-square mx-auto bg-white p-2 rounded-xl border border-slate-200 overflow-hidden flex items-center justify-center">
                                <canvas
                                  ref={qrisCanvasRef}
                                  className="block w-full h-full max-w-full max-h-full"
                                />
                              </div>
                              <div className="text-center w-full">
                                <div className="text-base font-black font-mono tabular-nums text-slate-900">
                                  {formatCurrency(memberDetail.finalTotal, hub.currency)}
                                </div>
                                {activeMemberQrisMerchantName && (
                                  <div className="text-[11px] text-slate-500 truncate">
                                    {activeMemberQrisMerchantName}
                                  </div>
                                )}
                              </div>
                              {qrisVerified && (
                                <div className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded">
                                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                                  <span>Nominal otomatis terisi di QR</span>
                                </div>
                              )}
                              <div className="w-full p-2.5 rounded-xl bg-indigo-50 border border-indigo-200 text-left space-y-0.5">
                                <div className="text-[11px] font-black text-indigo-900">
                                  ⚡ BAYAR LANGSUNG DARI APP BANK!
                                </div>
                                <p className="text-[11px] text-indigo-900/85 leading-snug">
                                  QRIS ini bisa langsung dishare ke aplikasi bank atau e-wallet kamu untuk langsung melakukan pembayaran!.
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={handleDownloadQrisPng}
                                disabled={sharingQris}
                                className="w-full min-h-[44px] py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs sm:text-sm font-extrabold rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer"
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
                                  className={`text-[11px] leading-relaxed rounded-lg px-2.5 py-2 border w-full ${
                                    qrisShareNotice.tone === 'warning'
                                      ? 'bg-amber-50 text-amber-900 border-amber-200'
                                      : 'bg-white text-slate-700 border-indigo-200'
                                  }`}
                                >
                                  {qrisShareNotice.message}
                                </p>
                              )}
                            </>
                          ) : (
                            <p className="text-xs text-slate-500 py-4 text-center">
                              QRIS personal sedang disiapkan.
                            </p>
                          )}
                        </div>
                      )}

                      {/* Rekening Bank Aktif (Read-Only) */}
                      {safeBankAccounts.length > 0 && (
                        <div className="space-y-2.5">
                          <div className="flex items-center gap-1.5 text-xs font-extrabold text-slate-700">
                            <Landmark className="w-4 h-4 text-indigo-600 shrink-0" />
                            <span>Transfer Rekening Bank</span>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            {safeBankAccounts.map((bank) => (
                              <div
                                key={bank.id}
                                className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-3"
                              >
                                <div className="min-w-0 space-y-1">
                                  <div className="flex items-center gap-2">
                                    <PaymentMethodLogo name={bank.bankName} category="bank" size="sm" />
                                    <span className="text-xs font-extrabold text-slate-900 truncate">
                                      {bank.bankName}
                                    </span>
                                  </div>
                                  <div className="text-sm font-black font-mono tabular-nums text-slate-900 truncate">
                                    {bank.accountNumber}
                                  </div>
                                  <div className="text-[11px] text-slate-600 truncate">
                                    a.n. {bank.accountHolder}
                                  </div>
                                </div>
                                <CopyTextButton
                                  text={bank.accountNumber}
                                  label="Salin"
                                  copiedLabel="Tersalin"
                                  compactIconOnly
                                  title={`Salin nomor rekening ${bank.bankName}`}
                                />
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* E-Wallet Aktif (Read-Only) */}
                      {safeEWallets.length > 0 && (
                        <div className="space-y-2.5">
                          <div className="flex items-center gap-1.5 text-xs font-extrabold text-slate-700">
                            <Wallet className="w-4 h-4 text-emerald-600 shrink-0" />
                            <span>Transfer E-Wallet</span>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            {safeEWallets.map((ew) => (
                              <div
                                key={ew.id}
                                className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-3"
                              >
                                <div className="min-w-0 space-y-1">
                                  <div className="flex items-center gap-2">
                                    <PaymentMethodLogo name={ew.walletType} category="ewallet" size="sm" />
                                    <span className="text-xs font-extrabold text-slate-900 truncate">
                                      {ew.walletType}
                                    </span>
                                  </div>
                                  <div className="text-sm font-black font-mono tabular-nums text-slate-900 truncate">
                                    {ew.accountNumber}
                                  </div>
                                  <div className="text-[11px] text-slate-600 truncate">
                                    a.n. {ew.accountHolder}
                                  </div>
                                </div>
                                <CopyTextButton
                                  text={ew.accountNumber}
                                  label="Salin"
                                  copiedLabel="Tersalin"
                                  compactIconOnly
                                  title={`Salin nomor ${ew.walletType}`}
                                />
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </section>

                {/* 5. Upload Bukti Pembayaran (Separated Upload Status vs AI Verification Status + Member Proof Only) */}
                <section
                  ref={uploadSectionRef}
                  className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-4"
                >
                  <div>
                    <h2 className="text-sm sm:text-base font-extrabold text-slate-900">
                      Upload Bukti Pembayaran
                    </h2>
                    <p className="text-xs text-slate-500">
                      Screenshot mutasi atau QRIS hanya dapat dilihat oleh Anda, Payer, dan pemilik tagihan.
                    </p>
                  </div>

                  {!selectedMemberId || !memberDetail || memberDetail.memberId !== selectedMemberId ? (
                    <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-3 flex-wrap text-xs text-slate-600">
                      <span>Pilih nama Anda pada kartu anggota di atas untuk mengunggah bukti transfer pribadi.</span>
                      <button
                        type="button"
                        onClick={() => scrollToRef(personalCardRef)}
                        className="min-h-[38px] px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                      >
                        <UserCheck className="w-3.5 h-3.5" />
                        <span>Pilih Nama Saya</span>
                      </button>
                    </div>
                  ) : memberDetail.isPayer ? (
                    <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex items-start gap-2.5 text-amber-950">
                      <Crown className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                      <div className="space-y-0.5">
                        <div className="text-sm font-extrabold">
                          Anda adalah Payer Tagihan Ini
                        </div>
                        <p className="text-xs text-amber-900/85">
                          Tagihan pribadi Anda otomatis berstatus LUNAS dan tidak perlu mengunggah bukti pembayaran.
                        </p>
                      </div>
                    </div>
                  ) : isSelectedMemberPaid ? (
                    <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 space-y-3">
                      <div className="flex items-start gap-2.5 text-emerald-950">
                        <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                        <div className="space-y-0.5">
                          <div className="text-sm font-extrabold">
                            Pembayaran Berhasil / Lunas
                          </div>
                          <p className="text-xs text-emerald-900/85">
                            Pembayaran Anda sudah LUNAS. Anda tidak perlu mengunggah bukti tambahan.
                          </p>
                        </div>
                      </div>
                      {ownProofThumbnailNode}
                    </div>
                  ) : memberDetail.finalTotal <= 0 ? (
                    <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
                      Tidak ada tagihan yang perlu dibayar untuk anggota ini.
                    </div>
                  ) : (
                    <div className="space-y-3.5">
                      {ownSubmittedProofForSelected && (
                        <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
                          {/* Upload Persistence Status (Always distinct from AI check) */}
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="text-xs font-extrabold text-emerald-800 inline-flex items-center gap-1.5">
                              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                              <span>
                                Bukti pembayaran tersimpan
                                {ownSubmittedProofForSelected.submittedAt
                                  ? ` · ${new Date(ownSubmittedProofForSelected.submittedAt).toLocaleTimeString('id-ID', {
                                      hour: '2-digit',
                                      minute: '2-digit',
                                    })}`
                                  : ''}
                              </span>
                            </div>
                            {!isHubClosed && ownSubmittedProofForSelected.status !== 'rejected' && (
                              <button
                                type="button"
                                onClick={() => {
                                  setSubmittedProof(null);
                                  setVerifyingProofAi(false);
                                }}
                                className="text-xs font-bold text-indigo-700 hover:underline cursor-pointer"
                              >
                                Unggah bukti tambahan
                              </button>
                            )}
                          </div>

                          {/* AI Verification Status (Bounded & Non-blocking) */}
                          <div className="p-2.5 rounded-xl bg-white border border-slate-200 text-xs text-slate-700 flex items-center justify-between gap-2 flex-wrap">
                            <div className="flex items-center gap-1.5 font-semibold min-w-0">
                              {ownSubmittedProofForSelected.aiJobState === 'retrying_auto' && isAiCurrentlyActive ? (
                                <>
                                  <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-600 shrink-0" />
                                  <span className="text-amber-900">
                                    Layanan AI sedang sibuk, mencoba kembali otomatis...
                                  </span>
                                </>
                              ) : isAiCurrentlyActive ? (
                                <>
                                  <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600 shrink-0" />
                                  <span>Sedang memeriksa bukti pembayaran (AI)...</span>
                                </>
                              ) : ownSubmittedProofForSelected.status === 'rejected' ? (
                                <>
                                  <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                                  <span className="text-rose-800">
                                    {ownSubmittedProofForSelected.reviewNote
                                      ? `Bukti ditolak: ${ownSubmittedProofForSelected.reviewNote}`
                                      : 'Bukti ditolak. Silakan unggah ulang bukti yang sesuai.'}
                                  </span>
                                </>
                              ) : hasAiCompleted ? (
                                <>
                                  <Sparkles className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                                  <span>
                                    Analisis AI selesai · Menunggu Verifikasi Pemilik / Payer
                                    {(() => {
                                      const amt =
                                        ownSubmittedProofForSelected.verificationReport?.extracted
                                          .transactionAmount ??
                                        ownSubmittedProofForSelected.verificationReport?.extracted
                                          .detectedAmount ??
                                        ownSubmittedProofForSelected.aiHint?.detectedAmount;
                                      return amt != null
                                        ? ` · Terbaca ${formatCurrency(amt, hub.currency || 'IDR')}`
                                        : '';
                                    })()}
                                  </span>
                                </>
                              ) : hasAiIssue ? (
                                <>
                                  <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                                  <span>
                                    Menunggu Verifikasi Pemilik / Payer · Pemeriksaan AI belum selesai (bukti tetap tersimpan)
                                  </span>
                                </>
                              ) : (
                                <>
                                  <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                                  <span>Menunggu Verifikasi Pemilik / Payer</span>
                                </>
                              )}
                            </div>

                            {hasAiIssue && !isHubClosed && (
                              <button
                                type="button"
                                disabled={verifyingProofAi}
                                onClick={() =>
                                  void runAutomaticVisitorAiCheck(
                                    ownSubmittedProofForSelected,
                                    hub,
                                    memberDetail
                                  )
                                }
                                className="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-700 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer shrink-0"
                              >
                                <RefreshCw className="w-3 h-3" />
                                <span>Coba Analisis AI Lagi</span>
                              </button>
                            )}
                          </div>

                          {ownProofThumbnailNode}
                        </div>
                      )}

                      {isHubClosed ? (
                        <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 flex items-start gap-2.5 text-amber-950 text-xs">
                          <Lock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                          <span>
                            <strong>Upload Bukti Ditutup:</strong> Sesi pembayaran telah ditutup. Hubungi Payer secara langsung jika perlu konfirmasi.
                          </span>
                        </div>
                      ) : (!ownSubmittedProofForSelected ||
                          ownSubmittedProofForSelected.status === 'rejected') ? (
                        <ProofUploadComposer
                          shareToken={shareToken}
                          ownerUid={hub.ownerUid}
                          sessionId={hub.sessionId}
                          memberId={selectedMemberId}
                          memberName={memberDetail.memberName}
                          onProofSubmitted={handleProofSubmittedFromComposer}
                        />
                      ) : null}
                    </div>
                  )}
                </section>
              </>
            );
          })()
        )}

        {/* Footer note */}
        <footer className="text-center text-[11px] text-slate-400 pt-2 space-y-1">
          <div className="flex items-center justify-center gap-1">
            <Clock className="w-3 h-3" />
            <span>Status pembayaran tersinkronisasi real-time di seluruh perangkat.</span>
          </div>
          {onExitToApp && (
            <button
              type="button"
              onClick={onExitToApp}
              className="text-indigo-600 hover:underline font-semibold cursor-pointer"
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
          const RECEIPT_ZOOM_LEVELS = [1, 1.5, 2, 2.5, 3] as const;
          const RECEIPT_ZOOM_CLASSES = [
            'w-full max-w-full',
            'w-[150%] max-w-none',
            'w-[200%] max-w-none',
            'w-[250%] max-w-none',
            'w-[300%] max-w-none',
          ] as const;
          const receiptZoomPct = Math.round((RECEIPT_ZOOM_LEVELS[receiptZoomIdx] || 1) * 100);
          const receiptWidthClass = RECEIPT_ZOOM_CLASSES[receiptZoomIdx] || RECEIPT_ZOOM_CLASSES[0];
          return (
            <div className="fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center p-4">
              <div className="bg-white rounded-2xl max-w-lg w-full p-4 sm:p-5 space-y-3 shadow-2xl border border-slate-200 max-h-[92vh] flex flex-col">
                <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-2.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <FileText className="w-4 h-4 text-sky-600 shrink-0" />
                      <h3 className="font-extrabold text-slate-900 text-sm truncate">
                        Struk · {meta?.merchantName || meta?.name || 'Rincian Belanja'}
                      </h3>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-sky-50 text-sky-800 border border-sky-200">
                        {receiptImgMode === 'original' ? 'Foto Asli' : 'Hasil Scan'}
                      </span>
                    </div>
                    {meta?.date && (
                      <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                        {meta.date} · {formatCurrency(meta.grandTotal ?? 0, hub.currency || 'IDR')}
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
                      setReceiptZoomIdx(0);
                    }}
                    className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 shrink-0 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {receiptOrigDataUrl && receiptImgDataUrl && (
                  <div className="flex items-center gap-1 bg-slate-50 p-1.5 rounded-xl border border-slate-200">
                    <button
                      type="button"
                      onClick={() => setReceiptImgMode('primary')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors flex items-center gap-1.5 cursor-pointer ${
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
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors flex items-center gap-1.5 cursor-pointer ${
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

                {activeSrc && !loadingReceiptImg && !receiptImgError && (
                  <div className="flex items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 text-xs">
                    <span className="text-slate-500 font-semibold tabular-nums">Zoom: {receiptZoomPct}%</span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={receiptZoomIdx <= 0}
                        onClick={() => setReceiptZoomIdx((i) => Math.max(0, i - 1))}
                        aria-label="Perkecil struk"
                        className="p-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-40 text-slate-700 cursor-pointer"
                      >
                        <ZoomOut className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={receiptZoomIdx === 0}
                        onClick={() => setReceiptZoomIdx(0)}
                        aria-label="Reset zoom struk"
                        className="px-2 py-1 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-40 text-[11px] font-bold text-slate-700 flex items-center gap-1 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>100%</span>
                      </button>
                      <button
                        type="button"
                        disabled={receiptZoomIdx >= RECEIPT_ZOOM_LEVELS.length - 1}
                        onClick={() =>
                          setReceiptZoomIdx((i) => Math.min(RECEIPT_ZOOM_LEVELS.length - 1, i + 1))
                        }
                        aria-label="Perbesar struk"
                        className="p-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-40 text-slate-700 cursor-pointer"
                      >
                        <ZoomIn className="w-3.5 h-3.5" />
                      </button>
                    </div>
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
                  <div className="max-h-[68vh] overflow-auto rounded-xl bg-slate-100 border border-slate-200 p-2">
                    <img
                      src={activeSrc}
                      alt="Foto struk"
                      className={`${receiptWidthClass} h-auto object-contain rounded-lg mx-auto block`}
                    />
                  </div>
                ) : null}
              </div>
            </div>
          );
        })()}

        {/* Uploaded Proof Preview Modal */}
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
                  className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 shrink-0 cursor-pointer"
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

        {/* Shared Zoomable Proof Image Modal (100%-300%, Scroll-preserving) */}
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
                        Bukti Pembayaran · {viewingProofModal.memberName}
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
                    className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 shrink-0 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {proofViewerImageDataUrl && !loadingProofViewer && !proofViewerError && (
                  <div className="flex items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 text-xs">
                    <span className="text-slate-500 font-semibold tabular-nums">Zoom: {zoomPct}%</span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={proofViewerZoomIdx <= 0}
                        onClick={() => setProofViewerZoomIdx((i) => Math.max(0, i - 1))}
                        aria-label="Perkecil gambar"
                        className="p-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-40 text-slate-700 cursor-pointer"
                      >
                        <ZoomOut className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={proofViewerZoomIdx === 0}
                        onClick={() => setProofViewerZoomIdx(0)}
                        aria-label="Reset zoom"
                        className="px-2 py-1 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-40 text-[11px] font-bold text-slate-700 flex items-center gap-1 cursor-pointer"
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
                        className="p-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-40 text-slate-700 cursor-pointer"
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
                      className="px-3.5 py-1.5 bg-white border border-rose-200 hover:bg-rose-100 text-rose-800 text-xs font-bold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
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

      {isVerifiedPayerMode && (
        <PayerPaymentMethodsModal
          isOpen={showPayerMethodsModal}
          hub={hub}
          methodsConfig={payerMethodsConfig}
          onClose={() => setShowPayerMethodsModal(false)}
          onSaved={({ hub: nextHub, config }) => {
            setHub(nextHub);
            setPayerMethodsConfig(config);
            setDetailRetryNonce((n) => n + 1);
          }}
        />
      )}
    </div>
  );
};
