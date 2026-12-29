import { createProofChime, playSound, useErrorSound } from '../utils/sound';
import { SoundButton } from './SoundToggle';
import React, { startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Banknote,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Copy,
  Crown,
  FileText,
  Image as ImageIcon,
  Loader2,
  Lock,
  QrCode,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  Share2,
  ShieldCheck,
  Sparkles,
  Upload,
  WalletCards,
  X,
  ZoomIn,
  ZoomOut,
  Camera,
} from 'lucide-react';
import { Logo } from './Logo';
import { Sheet } from './Sheet';
import { BottomNav, type BottomNavItem } from './BottomNav';
import { Collapsible, IconSwap, Morph, Odometer, TextMorph } from './MotionKit';
import { PaidMark } from './PaidMark';
import { HubSkeleton } from './HubSkeleton';
import { barPrimaryClass, barSecondaryClass } from './BottomBar';
import { openHubCurtain } from '../utils/hubCurtain';
import { formatMemberQuantity } from '../services/calculationEngine';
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
import { motionDone } from '../utils/afterMotion';
import { avatarColor } from '../utils/avatarColor';
import { formatCurrency } from '../utils/currency';
import { formatDateId } from '../utils/date';
import { parseTLV, findTag, generateMemberPaymentQris } from '../services/qrisEngine';
import { getShortfall } from '../utils/outstandingAmount';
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
import { SearchList } from './SearchList';

type HubTab = 'bill' | 'receipts' | 'accounts' | 'proof';

const HUB_TAB_ORDER: HubTab[] = ['bill', 'receipts', 'accounts', 'proof'];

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
    playSound('copy');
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
          'min-h-11 min-w-11 p-2 rounded-xl bg-raised hover:bg-raised-2 text-ink-soft transition-colors flex items-center justify-center cursor-pointer'
        }
        title={title || label}
        aria-label={title || label}
      >
        <IconSwap on={copied} off={<Copy className="w-4 h-4" />} active={<Check className="w-4 h-4 text-success" />} />
        <span className="sr-only" role="status">{copied ? copiedLabel : ''}</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      className={
        className ||
        'px-3 py-2 min-h-11 bg-surface hover:bg-raised-2 rounded-xl text-xs font-bold text-ink-soft flex items-center gap-1.5 shrink-0 transition-colors whitespace-nowrap cursor-pointer'
      }
      title={title}
    >
      <IconSwap on={copied} off={<Copy className="w-3.5 h-3.5" />} active={<Check className="w-3.5 h-3.5 text-success" />} />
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
  useErrorSound(uploadError);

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
    <div className="bg-raised rounded-2xl p-4 space-y-3">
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
            className="fade-in w-16 h-20 object-cover rounded-xl border border-line"
          />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="text-xs font-bold text-ink truncate">
              {selectedFile?.name || 'Bukti Transfer'}
            </div>
            <button
              type="button"
              onClick={() => proofInputRef.current?.click()}
              className="text-xs font-semibold text-brand-ink hover:underline cursor-pointer"
            >
              Ganti gambar
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => proofInputRef.current?.click()}
          className="w-full min-h-[104px] py-5 px-4 border-2 border-dashed border-brand-line hover:border-brand hover:bg-raised rounded-xl flex flex-col items-center justify-center gap-1.5 text-ink-soft transition-colors cursor-pointer"
        >
          <div className="w-9 h-9 rounded-xl bg-brand-soft border border-brand-line text-brand-ink flex items-center justify-center">
            <Camera className="w-5 h-5" />
          </div>
          <span className="text-xs font-extrabold text-ink">
            Pilih atau ambil foto bukti
          </span>
          <span className="text-xs text-muted">
            Screenshot dari aplikasi bank juga bisa
          </span>
        </button>
      )}

      <input
        type="text"
        maxLength={200}
        value={senderNote}
        onChange={(e) => setSenderNote(e.target.value)}
        placeholder="Catatan (boleh kosong)"
        className="w-full min-h-11 px-3 py-2 text-xs bg-surface border border-line rounded-xl focus:outline-hidden focus:ring-2 focus:ring-brand focus:border-brand"
      />

      {uploadError && (
        <div role="alert" className="shake p-2.5 rounded-xl bg-danger-soft border border-danger-line text-danger text-xs flex items-center justify-between gap-2 flex-wrap">
          <span className="break-words font-semibold">Upload gagal: {uploadError}</span>
          <button
            type="button"
            disabled={uploadingProof || !selectedFile}
            onClick={handleUploadProof}
            className="px-2.5 py-1 rounded-lg bg-surface border border-danger-line hover:bg-danger-soft text-danger text-xs font-extrabold inline-flex items-center gap-1 cursor-pointer shrink-0"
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
            ? 'bg-raised-2 text-muted border-line shadow-none cursor-not-allowed'
            : 'bg-brand hover:bg-card text-white border-brand cursor-pointer'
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
  useErrorSound(detailError);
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
  const [hubTab, setHubTab] = useState<HubTab>('bill');
  const [tabSlide, setTabSlide] = useState(0);

  // Receipt photo viewer modal (displays final processed scan only, zoom 100%-300%)
  const [viewingReceiptId, setViewingReceiptId] = useState<string | null>(null);
  const [receiptImgDataUrl, setReceiptImgDataUrl] = useState<string | null>(null);
  const [loadingReceiptImg, setLoadingReceiptImg] = useState(false);
  const [receiptImgError, setReceiptImgError] = useState<string | null>(null);
  const [receiptZoomIdx, setReceiptZoomIdx] = useState(0);

  // Progressive list slices for large receipts on mobile
  const [visibleReceiptBreakdownCount, setVisibleReceiptBreakdownCount] = useState(12);
  const [showOrderBreakdown, setShowOrderBreakdown] = useState(true);

  // Proof upload + automatic AI verification state (Member's own proof only)
  // Bukti lama tetap tampil; formulir unggah dibuka di bawahnya
  const [addingProof, setAddingProof] = useState(false);
  const proofFormRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (addingProof) proofFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [addingProof]);
  const [submittedProof, setSubmittedProof] = useState<TransferProofSubmission | null>(null);
  const [ownProofs, setOwnProofs] = useState<TransferProofSubmission[]>([]);
  const [payFullAnyway, setPayFullAnyway] = useState(false);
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
    setAddingProof(false);
    setOwnProofs([]);
    setPayFullAnyway(false);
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
      (existing, allProofs) => {
        if (!existing) return;
        if (allProofs) setOwnProofs(allProofs);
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

  // Bunyi untuk teman saat statusnya berubah selagi halaman terbuka
  const ownStatus = hub?.membersSummary?.find((m) => m.memberId === selectedMemberId)?.paymentStatus;
  const ownProof = submittedProof ? `${submittedProof.proofId}:${submittedProof.status || ''}` : '';
  const seenStatus = useRef<{ member: string; status?: string; proof: string } | null>(null);
  useEffect(() => {
    // Data simpanan yang belum diperbarui tidak dihitung sebagai perubahan
    if (!selectedMemberId || payerKey || connectionState !== 'live') return;
    const seen = seenStatus.current;
    if (seen?.member === selectedMemberId) {
      if (ownStatus === 'manually_paid' && seen.status && seen.status !== ownStatus) playSound('paid');
      else if (ownProof.endsWith(':rejected') && seen.proof === ownProof.replace(':rejected', ':pending_review')) playSound('rejected');
    }
    seenStatus.current = { member: selectedMemberId, status: ownStatus, proof: ownProof };
  }, [selectedMemberId, payerKey, connectionState, ownStatus, ownProof]);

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

    const chime = createProofChime();
    const unsubProofs = PaymentHubService.subscribePayerProofs(
      hub.ownerUid,
      shareToken,
      (list) => {
        if (cancelled) return;
        setPayerProofs(list);
        chime(list);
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

  // Transfer sebelumnya kurang: QR dan nominal yang disalin berisi sisanya, bukan tagihan penuh
  const shortfall = useMemo(() => {
    if (!memberDetail || memberDetail.isPayer || memberDetail.paymentStatus === 'manually_paid') return null;
    const latest = submittedProof?.memberId === memberDetail.memberId ? submittedProof : null;
    const proofs = ownProofs.filter(
      (p) => p.memberId === memberDetail.memberId && p.proofId !== latest?.proofId
    );
    return getShortfall(memberDetail.finalTotal ?? 0, latest ? [latest, ...proofs] : proofs);
  }, [memberDetail, submittedProof, ownProofs]);
  const isPayingRest = Boolean(shortfall && !payFullAnyway);
  const amountToPay = shortfall && !payFullAnyway ? shortfall.remaining : (memberDetail?.finalTotal ?? 0);

  const fullAmountQrisPayload =
    selectedMemberQrisOption?.payload || (hub?.hasQris ? memberDetail?.qrisPayload : null) || null;
  const activeMemberQrisPayload = useMemo(() => {
    if (!fullAmountQrisPayload || !isPayingRest) return fullAmountQrisPayload;
    return generateMemberPaymentQris(fullAmountQrisPayload, amountToPay).payload || null;
  }, [fullAmountQrisPayload, isPayingRest, amountToPay]);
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
    const total = amountToPay;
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
  }, [isVerifiedPayerMode, hub?.hasQris, activeMemberQrisPayload, amountToPay, memberDetail?.isPayer]);

  // Pre-build framed QRIS PNG File in the background so iOS navigator.share({ files }) runs synchronously inside user gesture
  useEffect(() => {
    setQrisShareNotice(null);
    if (isVerifiedPayerMode || !hub?.hasQris) return;
    const payload = activeMemberQrisPayload;
    const total = amountToPay;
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
    const promise = motionDone()
      .then(() => import('../utils/qrisCardGenerator'))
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
    amountToPay,
    memberDetail?.memberName,
    memberDetail?.isPayer,
    hub?.currency,
    qrisVerified,
  ]);

  // Animasi pembuka selesai begitu isi halaman siap
  const isHubReady = hubStatus !== 'loading' && !(payerKey && payerAccess.status === 'verifying');
  useEffect(() => {
    if (isHubReady) openHubCurtain();
  }, [isHubReady]);

  const handleToggleMemberSelection = (memberId: string) => {
    startTransition(() => {
      setSelectedMemberId((prev) => getNextSelectedMemberId(prev, memberId));
    });
  };

  const handleClearMemberSelection = () => {
    startTransition(() => setSelectedMemberId(null));
  };

  // Daftar nama bisa panjang. Begitu nama dipilih, kartu tagihannya harus langsung terlihat.
  useLayoutEffect(() => {
    setHubTab('bill');
    setTabSlide(0);
    const card = personalCardRef.current;
    if (selectedMemberId && card && card.getBoundingClientRect().top < 0) {
      card.scrollIntoView({ behavior: 'instant' as ScrollBehavior, block: 'start' });
    }
  }, [selectedMemberId]);

  const handleCopyHubLink = () => {
    const url = buildPublicHubUrl(shareToken);
    navigator.clipboard.writeText(url).catch(() => {});
    playSound('copy');
    setCopiedHubLink(true);
    setTimeout(() => setCopiedHubLink(false), 1800);
  };

  const handleDownloadQrisPng = async () => {
    if (!activeMemberQrisPayload || sharingQris) return;
    setQrisShareNotice(null);

    const memberName = memberDetail?.memberName || 'Anggota';
    const total = amountToPay;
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
              ? 'Gambar QRIS sudah siap! Ketuk "Bayar QRIS" sekali lagi untuk membuka menu Share ke app bank/e-wallet.'
              : 'Menu Share memerlukan ketukan langsung. Ketuk "Bayar QRIS" sekali lagi.',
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
    } catch (err: any) {
      if (viewingReceiptRequestRef.current === reqKey) {
        setReceiptImgError(
          err?.message || 'Hasil scan struk tidak tersedia atau akses link telah dicabut.'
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
                'Pemeriksaan AI sedang sibuk atau koneksi terputus. Buktimu tetap aman tersimpan.',
            }
          : prev
      );
    } finally {
      setVerifyingProofAi(false);
    }
  };

  const handleProofSubmittedFromComposer = (proof: TransferProofSubmission) => {
    playSound('sent');
    setAddingProof(false);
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
    return <HubSkeleton />;
  }

  if (hubStatus === 'invalid' || hubStatus === 'unavailable' || hubStatus === 'error' || !hub) {
    return (
      <div className="min-h-dvh bg-base flex items-center justify-center p-4">
        <div className="bg-surface rounded-2xl p-6 sm:p-8 max-w-md w-full text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-warn-soft text-warn border border-warn-line flex items-center justify-center mx-auto">
            <AlertCircle className="w-6 h-6" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-lg font-extrabold text-ink">
              {hubStatus === 'invalid'
                ? 'Link Payment Hub Tidak Valid'
                : hubStatus === 'error'
                  ? 'Gagal Menghubungi Server'
                  : 'Tagihan Tidak Tersedia'}
            </h1>
            <p className="text-xs text-muted leading-relaxed">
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
              className="min-h-11 px-4 py-2 bg-raised-2 hover:bg-raised-2 text-ink text-xs font-bold rounded-xl transition-colors flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{hubStatus === 'error' ? 'Coba Sekarang' : 'Muat Ulang'}</span>
            </button>
            {onExitToApp && (
              <button
                type="button"
                onClick={onExitToApp}
                className="min-h-11 px-4 py-2 bg-surface hover:bg-raised text-ink-soft text-xs font-semibold rounded-xl transition-colors cursor-pointer"
              >
                Buka NanSplit
              </button>
            )}
            {!onExitToApp && onOpenPortal && (
              <button
                type="button"
                onClick={onOpenPortal}
                className="min-h-11 px-4 py-2 bg-surface hover:bg-raised text-ink-soft text-xs font-semibold rounded-xl transition-colors cursor-pointer"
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
    return <HubSkeleton label="Membuka Payment Management..." />;
  }

  const goToTab = (next: HubTab) => {
    if (next === hubTab) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    setTabSlide(Math.sign(HUB_TAB_ORDER.indexOf(next) - HUB_TAB_ORDER.indexOf(hubTab)));
    setHubTab(next);
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  };

  const ownSubmittedProofForSelected =
    submittedProof && selectedMemberId && submittedProof.memberId === selectedMemberId
      ? submittedProof
      : null;

  const selectedMemberSummary =
    safeMembersSummary.find((m) => m.memberId === selectedMemberId) || null;
  const isDetailReady = Boolean(memberDetail && memberDetail.memberId === selectedMemberId);
  // Belum ada data dan belum ada kesalahan berarti masih dimuat, termasuk sesaat sebelum permintaannya mulai
  const isDetailPending = Boolean(selectedMemberId && !isDetailReady && (loadingDetail || !detailError));

  // Selama rincian dimuat, pakai status dari daftar supaya bagian pembayaran tidak muncul lalu hilang
  const isSelectedMemberPaid = memberDetail
    ? Boolean(
        memberDetail.isPayer ||
          memberDetail.paymentStatus === 'manually_paid' ||
          isProofAutoLunas
      )
    : Boolean(
        selectedMemberSummary &&
          (selectedMemberSummary.isPayer ||
            selectedMemberSummary.paymentStatus === 'manually_paid')
      );

  return (
    <div className="min-h-dvh bg-base text-ink">
      {/* Top Bar — Role-Specific Title & Badge */}
      <header className="sticky top-0 z-30 bg-base ">
        <div
          className={`${
            isVerifiedPayerMode ? 'max-w-5xl' : 'max-w-xl'
          } mx-auto px-4 h-14 flex items-center justify-between gap-4`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Logo />
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-semibold text-base tracking-tight text-ink whitespace-nowrap shrink-0">
                {isVerifiedPayerMode ? 'Payment Management' : 'Payment Hub'}
              </span>
              {isVerifiedPayerMode ? (
                <span className="hidden sm:inline text-sm text-warn whitespace-nowrap shrink-0">
                  <span>Mode payer</span>
                </span>
              ) : (
                <span className="hidden sm:inline text-sm text-muted whitespace-nowrap shrink-0">
                  <span>Mode anggota</span>
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={handleCopyHubLink}
            className="min-h-11 px-4 bg-raised hover:bg-raised-2 text-ink-soft text-sm font-medium rounded-full transition-colors flex items-center gap-1.5 shrink-0 whitespace-nowrap cursor-pointer"
            title={
              isVerifiedPayerMode
                ? 'Salin Member Link aman untuk anggota (tidak menyertakan akses Payer)'
                : 'Salin Link Payment Hub'
            }
          >
            <IconSwap
              on={copiedHubLink}
              off={<Share2 className="w-3.5 h-3.5 text-brand-ink" />}
              active={<Check className="w-3.5 h-3.5 text-success" />}
            />
            <span>
              {copiedHubLink
                ? 'Link Tersalin'
                : 'Salin Link'}
              {isVerifiedPayerMode && !copiedHubLink && <span className="hidden sm:inline"> Anggota</span>}
            </span>
          </button>
        </div>
      </header>

      <main
        className={`${
          isVerifiedPayerMode ? 'max-w-5xl' : 'max-w-xl'
        } hub-main fade-in mx-auto px-4 pt-3 pb-nav ${isVerifiedPayerMode ? 'space-y-5' : 'space-y-6'}`}
      >
        {connectionState === 'reconnecting' && (
          <div
            role="status"
            className="bg-warn-soft border border-warn-line rounded-xl px-4 py-2.5 flex items-center justify-between gap-3 text-warn"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <Loader2 className="w-4 h-4 text-warn animate-spin shrink-0" />
              <span className="text-xs font-semibold truncate">
                Menghubungkan kembali... Menampilkan data terakhir yang tersimpan.
              </span>
            </div>
            <button
              type="button"
              onClick={() => hubHandleRef.current?.retryNow()}
              className="min-h-11 px-2.5 py-1 bg-warn-soft hover:bg-warn-soft text-warn text-xs font-bold rounded-lg transition-colors shrink-0 flex items-center gap-1 whitespace-nowrap cursor-pointer"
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
              className="bg-danger-soft border border-danger-line rounded-2xl px-4 py-3 flex items-start justify-between gap-3 text-danger text-xs"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <AlertCircle className="w-4 h-4 text-danger shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="font-extrabold">Akses Mode Payer Ditolak</div>
                  <p className="text-danger leading-relaxed">
                    {payerAccess.reason ||
                      'Kunci Payer Link tidak valid atau sudah dicabut.'}{' '}
                    Kamu diarahkan ke tampilan anggota.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPayerRejectionDismissed(true)}
                className="p-1 text-danger hover:text-danger rounded-lg cursor-pointer shrink-0"
                aria-label="Tutup peringatan akses Payer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

        {hasUnsupportedRoleParam && !payerRejectionDismissed && (
          <div
            role="alert"
            className="bg-warn-soft border border-warn-line rounded-2xl px-4 py-3 flex items-start justify-between gap-3 text-warn text-xs"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertCircle className="w-4 h-4 text-warn shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="font-extrabold">Tautan Anggota</div>
                <p className="text-warn leading-relaxed">
                  Parameter URL tidak dapat mengaktifkan Mode Payer tanpa Payer Link resmi dari pemilik tagihan. Kamu berada di tampilan anggota.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setPayerRejectionDismissed(true)}
              className="p-1 text-warn hover:text-warn rounded-lg cursor-pointer shrink-0"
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

            const payQrisReady = Boolean(
              hasActiveQris && activeMemberQrisPayload && !qrisError
            );
            // Bar bawah hanya muncul selama teman masih harus membayar
            const showPayBar = Boolean(
              memberDetail &&
                memberDetail.memberId === selectedMemberId &&
                !isSelectedMemberPaid &&
                memberDetail.finalTotal > 0 &&
                !isHubClosed &&
                (!ownSubmittedProofForSelected ||
                  ownSubmittedProofForSelected.status === 'rejected' ||
                  Boolean(shortfall))
            );
            const tabClass = 'hub-tab space-y-6';
            const tabStyle = { '--from-x': `calc(var(--slide) * ${tabSlide})` } as React.CSSProperties;
            const expectsQris = Boolean(hub.hasQris && !isSelectedMemberPaid && !isHubClosed);
            const navItems: BottomNavItem<HubTab>[] = [
              { key: 'bill', label: 'Tagihan', icon: Banknote },
              { key: 'receipts', label: 'Struk', icon: ReceiptText },
              ...(isSelectedMemberPaid
                ? []
                : [{ key: 'accounts' as const, label: 'Rekening', icon: WalletCards }]),
              {
                key: 'proof',
                label: 'Bukti',
                icon: Upload,
                badge: ownSubmittedProofForSelected?.status === 'rejected' ? 1 : 0,
              },
            ];
            const currentTab = navItems.some((item) => item.key === hubTab) ? hubTab : 'bill';
            const payNoticeNode = qrisShareNotice && (
                  <p
                    role="status"
                    className={`fade-in text-sm rounded-2xl px-4 py-3 ${
                      qrisShareNotice.tone === 'warning'
                        ? 'bg-warn-soft text-warn'
                        : 'bg-raised text-ink-soft'
                    }`}
                  >
                    {qrisShareNotice.message}
                  </p>
                );
            const payQrisNode = (
              <button
                type="button"
                data-sound="tap"
                onClick={handleDownloadQrisPng}
                disabled={sharingQris}
                className={barPrimaryClass}
              >
                {sharingQris ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <QrCode className="w-5 h-5" />
                )}
                <span>Bayar QRIS</span>
              </button>
            );

            return (
              <>
                {/* 1. Judul Tagihan */}
                <section className="space-y-3">
                  <div>
                    <h1
                      className={`font-semibold tracking-tight text-ink break-words ${
                        selectedMemberId ? 'text-lg' : 'text-2xl'
                      }`}
                    >
                      {hub.sessionName}
                    </h1>
                    <p className="text-sm text-muted">
                      <span>Tagihan Bersama</span>
                      <span> · {formatDateId(hub.date)}</span>
                      {hub.location && <span> · {hub.location}</span>}
                    </p>
                  </div>

                  {isHubClosed && (
                    <div className="p-4 rounded-2xl bg-warn-soft flex items-start gap-3 text-warn text-sm">
                      <Lock className="w-5 h-5 shrink-0" />
                      <span>Tagihan sudah ditutup. Kamu masih bisa melihat rincian, tapi tidak bisa mengirim bukti baru.</span>
                    </div>
                  )}
                </section>

                {/* 2. Kartu Anggota dan Nominal Tagihan */}
                <div ref={personalCardRef} className="scroll-mt-20 !mt-4">
                  {!selectedMemberId ? (
                    <Morph default="none" enter="rise-up" exit="fade-away">
                    <section className="space-y-4">
                      {/* Kartu Anggota &amp; Tagihan Pribadi */}
                      <div>
                        <h2 className="text-xl font-semibold text-ink">Kamu yang mana?</h2>
                        <p className="text-sm text-muted">
                          Pilih namamu untuk melihat tagihan.
                        </p>
                      </div>

                      <SearchList<(typeof safeMembersSummary)[number]> items={safeMembersSummary} idOf={(m) => m.memberId} textOf={(m) => m.name} label="Cari namamu">
                      {(shown) => (
                      <div className="stagger rounded-3xl bg-surface border border-line divide-y divide-line overflow-hidden">
                        {shown.map((m, mi) => {
                          const isPaid = m.paymentStatus === 'manually_paid' || Boolean(m.isPayer);
                          return (
                            <Morph key={m.memberId} name={`tagihan-${m.memberId}`} default="none" share="card-morph">
                            <button
                              type="button"
                              onClick={() => handleToggleMemberSelection(m.memberId)}
                              style={{ ['--i' as string]: mi }}
                              className="w-full min-h-16 px-4 py-3 text-left hover:bg-raised transition-colors flex items-center gap-3 cursor-pointer"
                            >
                              <span
                                aria-hidden="true"
                                className="w-10 h-10 shrink-0 rounded-full text-white font-semibold flex items-center justify-center"
                                style={{ backgroundColor: avatarColor(m.color) }}
                              >
                                {m.name.charAt(0).toUpperCase()}
                              </span>
                              <span className="flex-1 min-w-0">
                                <span className="block text-base font-medium text-ink truncate">
                                  {m.name}
                                </span>
                                <span
                                  className={`flex items-center gap-1 text-sm ${
                                    isPaid ? 'text-success' : 'text-muted'
                                  }`}
                                >
                                  {isPaid && <CheckCircle2 className="w-4 h-4 shrink-0" />}
                                  {m.isPayer ? 'Talangan' : isPaid ? 'Lunas' : 'Belum bayar'}
                                </span>
                              </span>
                              <span className="text-base text-ink tabular-nums whitespace-nowrap">
                                {formatCurrency(m.finalTotal ?? 0, hub.currency || 'IDR')}
                              </span>
                              <ChevronRight className="w-5 h-5 text-muted shrink-0" />
                            </button>
                            </Morph>
                          );
                        })}
                      </div>
                      )}
                      </SearchList>
                    </section>
                    </Morph>
                  ) : (
                    <AppErrorBoundary
                      compact
                      title="Gagal menampilkan kartu tagihan pribadi"
                      description="Terjadi kendala saat menampilkan rincian tagihanmu."
                      resetKey={`${shareToken}:${selectedMemberId}:${memberDetail?.updatedAt ?? 0}`}
                      onResetAction={() => setDetailRetryNonce((n) => n + 1)}
                    >
                      <Morph name={`tagihan-${selectedMemberId}`} default="none" share="card-morph">
                      <section className="genie bg-card text-white rounded-3xl pl-5 pr-3 pt-2 pb-4">
                        {!isDetailPending && !isDetailReady ? (
                          <div className="space-y-3">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm text-on-card">Kartu Tagihan Pribadi</span>
                              <button
                                type="button"
                                onClick={handleClearMemberSelection}
                                className="min-h-11 px-4 bg-white/15 hover:bg-white/25 text-white text-sm font-medium rounded-full shrink-0 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
                              >
                                <RotateCcw className="w-4 h-4 shrink-0" />
                                <span>Ganti Nama</span>
                              </button>
                            </div>
                            <div className="p-4 rounded-xl bg-danger-soft border border-danger-line text-danger text-xs font-medium flex items-center justify-between gap-3 flex-wrap">
                              <div className="flex items-center gap-2">
                                <AlertCircle className="w-4 h-4 shrink-0" />
                                <span>{detailError || 'Rincian tidak tersedia.'}</span>
                              </div>
                              <button
                                type="button"
                                onClick={() => setDetailRetryNonce((n) => n + 1)}
                                className="min-h-11 px-3 py-1.5 bg-surface border border-danger-line hover:bg-danger-soft text-danger text-xs font-bold rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
                              >
                                <RefreshCw className="w-3.5 h-3.5" />
                                <span>Coba Lagi</span>
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            {detailError && (
                              <div className="px-3 py-2 rounded-xl bg-warn-soft border border-warn-line text-warn text-xs font-medium flex items-center justify-between gap-2">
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

                            <div className="flex items-center justify-between gap-3">
                              <h2 className="text-base font-medium text-white min-w-0 truncate">
                                {memberDetail?.memberName || selectedMemberSummary?.name || 'Kartu Tagihan Pribadi'}
                              </h2>
                              <button
                                type="button"
                                onClick={() => {
                                  if (isDetailReady && memberDetail) handleToggleMemberSelection(memberDetail.memberId);
                                  else handleClearMemberSelection();
                                }}
                                className="min-h-11 px-4 bg-white/15 hover:bg-white/25 text-white text-sm font-medium rounded-full shrink-0 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
                              >
                                <RotateCcw className="w-4 h-4 shrink-0" />
                                <span>Ganti Nama</span>
                              </button>
                            </div>
                            <div className="min-h-11 flex items-center text-[clamp(1.75rem,8.5vw,2.25rem)] leading-[1.2] font-semibold tracking-tight break-all">
                              {isDetailReady || selectedMemberSummary ? (
                                <Odometer
                                  text={formatCurrency(
                                    isDetailReady ? amountToPay : (selectedMemberSummary?.finalTotal ?? 0),
                                    hub.currency || 'IDR'
                                  )}
                                />
                              ) : (
                                <span className="skeleton skeleton-on-card h-8 w-44 rounded-xl" />
                              )}
                            </div>
                            {isDetailReady && !isSelectedMemberPaid && (
                              <CopyTextButton
                                text={String(Math.round(amountToPay))}
                                label="Salin nominal"
                                copiedLabel="Tersalin"
                                className="mt-1 min-h-11 px-4 self-start rounded-full bg-white/15 hover:bg-white/25 text-white text-sm font-medium transition-colors inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                                title="Salin nominal pas"
                              />
                            )}
                            <div className="mt-1 min-h-6 pr-2 flex items-center gap-2 text-sm text-on-card">
                              {isDetailReady && (
                                <PaidMark
                                  key={selectedMemberId}
                                  paid={isSelectedMemberPaid}
                                  prepare={Boolean(ownSubmittedProofForSelected)}
                                />
                              )}
                              <span
                                key={`${isDetailPending}-${isSelectedMemberPaid}-${isAiCurrentlyActive}-${ownSubmittedProofForSelected?.status ?? 'none'}`}
                                role="status"
                                className="text-morph"
                              >
                                {isDetailPending
                                  ? 'Menyiapkan rincian...'
                                  : memberDetail?.isPayer
                                  ? 'Kamu yang menalangi tagihan ini'
                                  : isSelectedMemberPaid
                                    ? 'Lunas'
                                    : isAiCurrentlyActive
                                      ? 'Buktimu sedang dicek'
                                      : ownSubmittedProofForSelected?.status === 'rejected'
                                        ? 'Ditolak, kirim ulang buktimu'
                                        : ownSubmittedProofForSelected?.status === 'approved'
                                          ? 'Bukti disetujui, menunggu ditandai lunas'
                                          : ownSubmittedProofForSelected
                                            ? `Menunggu dicek ${hub.payerName || 'pemilik tagihan'}`
                                            : hub.payerName
                                              ? `Bayar ke ${hub.payerName}`
                                              : 'Belum bayar'}
                              </span>
                            </div>
                            {shortfall && !isSelectedMemberPaid && (
                              <div className="mt-3 pt-3 pr-2 border-t border-white/15 text-sm text-on-card">
                                <p>
                                  {`Transfer yang terbaca ${formatCurrency(shortfall.paid, hub.currency || 'IDR')} dari ${formatCurrency(memberDetail?.finalTotal ?? 0, hub.currency || 'IDR')}.`}
                                </p>
                                <button
                                  type="button"
                                  onClick={() => setPayFullAnyway((v) => !v)}
                                  className="mt-1 min-h-11 text-white font-medium underline underline-offset-4 cursor-pointer"
                                >
                                  {isPayingRest ? 'Salah baca? Pakai tagihan penuh' : 'Bayar sisanya saja'}
                                </button>
                              </div>
                            )}
                          </>
                        )}
                      </section>
                      </Morph>
                    </AppErrorBoundary>
                  )}
                </div>

                {!selectedMemberId && safeReceiptsMeta.length > 0 && (
                  <section className="space-y-4">
                  {safeReceiptsMeta.length > 0 && (
                    <HubReceiptGallery
                      ownerUid={hub.ownerUid}
                      shareToken={shareToken}
                      hubUpdatedAt={hub.updatedAt}
                      currency={hub.currency || 'IDR'}
                      receiptsMeta={safeReceiptsMeta}
                      onOpenReceiptPhoto={handleOpenReceiptPhoto}
                      title={`Struk Tagihan Asli (${safeReceiptsMeta.length})`}
                      subtitle="Ketuk foto untuk memperbesar."
                    />
                  )}
                  </section>
                )}

                {selectedMemberId && (
                  <Morph default="none" enter="rise-up" exit="fade-away">
                    <div>
                      {/* 3. Tagihan: QRIS dan pesanan */}
                      <div hidden={currentTab !== 'bill'} className={tabClass} style={tabStyle}>
                        {!isSelectedMemberPaid && hasActiveQris && (
                        <div className="w-full bg-surface border border-line rounded-3xl p-5 flex flex-col items-center space-y-3">
                          <div className="flex items-center justify-between w-full gap-2">
                            <span className="text-base font-semibold text-ink flex items-center gap-1.5 min-w-0">
                              <QrCode className="w-4 h-4 shrink-0" />
                              <span className="truncate">
                                {activeHubQrisOptions.length > 1
                                  ? 'Pilih QRIS'
                                  : 'QRIS Pembayaran'}
                              </span>
                            </span>
                            <span className="bg-white rounded-md px-2 py-1 shrink-0">
                              <img src={QRIS_LOGO_DATA_URI} alt="QRIS" className="h-4 w-auto object-contain" />
                            </span>
                          </div>

                          {activeHubQrisOptions.length > 1 && (
                            <div className="snap-row self-stretch !gap-2">
                              {activeHubQrisOptions.map((q) => {
                                const isSelectedQris =
                                  (selectedMemberQrisOption?.qrisId || activeHubQrisOptions[0]?.id) === q.id;
                                return (
                                  <button
                                    key={q.id}
                                    type="button"
                                    onClick={() => setSelectedMemberQrisId(q.id)}
                                    className={`snap-start shrink-0 px-4 min-h-11 rounded-full text-sm font-medium border transition-colors cursor-pointer ${
                                      isSelectedQris
                                        ? 'bg-brand text-white border-brand'
                                        : 'bg-raised text-ink-soft border-raised hover:bg-raised-2'
                                    }`}
                                  >
                                    {q.name}
                                  </button>
                                );
                              })}
                            </div>
                          )}

                          {isDetailPending ? (
                            <div className="w-full flex flex-col items-center space-y-3" aria-hidden="true">
                              <div className="skeleton w-full max-w-[228px] aspect-square rounded-xl" />
                              <div className="skeleton h-6 w-32 rounded-lg" />
                              <div className="skeleton h-4 w-24 rounded-md" />
                            </div>
                          ) : !memberDetail || memberDetail.isPayer || memberDetail.finalTotal <= 0 ? (
                            <p className="text-xs text-ink-soft py-4 text-center">
                              Tidak ada tagihan yang perlu dibayar untuk anggota ini.
                            </p>
                          ) : qrisError ? (
                            <div className="text-xs text-danger bg-danger-soft border border-danger-line rounded-xl p-3 text-center w-full">
                              {qrisError}
                            </div>
                          ) : activeMemberQrisPayload ? (
                            <>
                              <div className="fade-in w-full max-w-[228px] aspect-square mx-auto bg-white p-2 rounded-xl border border-line overflow-hidden flex items-center justify-center">
                                <canvas
                                  ref={qrisCanvasRef}
                                  className="block w-full h-full max-w-full max-h-full"
                                />
                              </div>
                              {activeMemberQrisMerchantName && (
                                <div className="text-sm text-muted text-center truncate w-full">{activeMemberQrisMerchantName}</div>
                              )}
                              {qrisVerified && (
                                <div className="inline-flex items-center gap-1 text-sm text-success">
                                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                                  <span>Nominal otomatis terisi di QR</span>
                                </div>
                              )}
                              <p className="text-sm text-muted text-center">
                                Tombol Bayar QRIS membuka menu bagikan. Pilih aplikasi bank atau e-wallet kamu.
                              </p>
                              {payNoticeNode}
                              <div className="w-full flex gap-2">
                                {payQrisNode}
                                {showPayBar && (
                                  <button type="button" onClick={() => goToTab('proof')} className={barSecondaryClass}>
                                    Kirim bukti
                                  </button>
                                )}
                              </div>
                            </>
                          ) : (
                            <p className="text-xs text-muted py-4 text-center">
                              QRIS personal sedang disiapkan.
                            </p>
                          )}
                        </div>
                        )}
                        {!isSelectedMemberPaid && hasActiveQris && (safeBankAccounts.length + safeEWallets.length > 0) && (
                          <button
                            type="button"
                            onClick={() => goToTab('accounts')}
                            className="press-squish w-full bg-brand-soft border border-brand-line rounded-3xl px-4 py-4 flex items-center gap-3 text-left cursor-pointer hover:bg-brand-soft transition-colors"
                          >
                            <span className="w-11 h-11 rounded-full bg-brand text-white flex items-center justify-center shrink-0">
                              <WalletCards className="w-5 h-5" />
                            </span>
                            <span className="flex-1 min-w-0">
                              <span className="block text-base font-semibold text-brand-ink">Atau transfer ke rekening</span>
                              <span className="block text-sm text-brand-ink/75 truncate">
                                {[
                                  ...safeBankAccounts.map((b) => b.bankName),
                                  ...safeEWallets.map((w) => w.walletType),
                                ].join(' · ')}
                              </span>
                            </span>
                            <ChevronRight className="w-5 h-5 text-brand-ink shrink-0" />
                          </button>
                        )}
                        {showPayBar && !hasActiveQris && (
                          <div className="flex gap-2">
                            {hasAnyActiveMethod ? (
                              <button type="button" onClick={() => goToTab('accounts')} className={barPrimaryClass}>
                                Lihat rekening
                              </button>
                            ) : (
                              <p className="flex-1 p-4 rounded-2xl bg-raised text-sm text-ink-soft">
                                Belum ada metode pembayaran yang diaktifkan Payer. Tanya {hub.payerName || 'penalang'} dulu.
                              </p>
                            )}
                          </div>
                        )}
                        {isDetailPending && <div className="skeleton h-28 rounded-3xl" aria-hidden="true" />}
                  {selectedMemberId && memberDetail && memberDetail.memberId === selectedMemberId && (
                    <div className="rounded-3xl px-5 py-2 bg-surface border border-line">
                      <button
                        type="button"
                        onClick={() => setShowOrderBreakdown((v) => !v)}
                        aria-expanded={showOrderBreakdown}
                        className="w-full min-h-11 flex items-center justify-between text-base font-semibold text-ink cursor-pointer"
                      >
                        <span>
                          Pesananmu (
                          {Array.isArray(memberDetail.receiptBreakdowns)
                            ? memberDetail.receiptBreakdowns.length
                            : 0}{' '}
                          struk)
                        </span>
                        <ChevronRight
                          className={`w-5 h-5 transition-transform ${
                            showOrderBreakdown ? 'rotate-90 text-brand-ink' : 'text-muted'
                          }`}
                        />
                      </button>

                      <Collapsible open={showOrderBreakdown}>
                      {(() => {
                        const safeBreakdowns = Array.isArray(memberDetail.receiptBreakdowns)
                          ? memberDetail.receiptBreakdowns
                          : [];
                        if (safeBreakdowns.length === 0) {
                          return (
                            <p className="text-xs text-muted italic pt-2">
                              Tidak ada item pesanan untuk anggota ini.
                            </p>
                          );
                        }
                        return (
                          <div className="space-y-2.5 pt-3 mt-2.5 border-t border-line">
                            {safeBreakdowns.slice(0, visibleReceiptBreakdownCount).map((b) => {
                              const safeItems = Array.isArray(b.items) ? b.items : [];
                              return (
                                <div
                                  key={b.receiptId}
                                  className="py-2 space-y-2 text-sm"
                                >
                                  <div className="flex items-center justify-between border-b border-line pb-1.5">
                                    <span className="font-bold text-ink">
                                      {b.receiptName || b.merchantName || 'Struk'}
                                    </span>
                                    <span className="font-bold text-ink tabular-nums">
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
                                            className="flex justify-between gap-2 text-ink-soft"
                                          >
                                            <span>
                                              <strong className="text-ink mr-1">
                                                {formatMemberQuantity(it.memberQuantity ?? it.quantity ?? 1)}
                                              </strong>
                                              {it.itemName}
                                              {it.isShared ? (
                                                <span className="text-xs text-brand-ink ml-1">
                                                  (patungan)
                                                </span>
                                              ) : null}
                                            </span>
                                            <span className="font-semibold tabular-nums shrink-0">
                                              {formatCurrency(it.amount ?? 0, hub.currency || 'IDR')}
                                            </span>
                                          </div>
                                        );
                                      }
                                      return (
                                        <div key={it.itemId} className="space-y-0.5 py-0.5 text-ink-soft">
                                          <div className="flex justify-between gap-2">
                                            <span>
                                              <strong className="text-ink mr-1">
                                                {formatMemberQuantity(it.memberQuantity ?? it.quantity ?? 1)}
                                              </strong>
                                              {it.itemName}
                                              {it.isShared ? (
                                                <span className="text-xs text-brand-ink ml-1">
                                                  (patungan)
                                                </span>
                                              ) : null}
                                            </span>
                                            <span className="tabular-nums text-muted shrink-0">
                                              {formatCurrency(it.grossAmount ?? it.amount ?? 0, hub.currency || 'IDR')}
                                            </span>
                                          </div>
                                          <div className="pl-3 space-y-0.5 text-xs">
                                            {it.discountEntries!.map((de, dIdx) => (
                                              <div
                                                key={`${it.itemId}_disc_${dIdx}`}
                                                className="flex justify-between gap-2 text-success"
                                              >
                                                <span>{de.name}</span>
                                                <span className="tabular-nums shrink-0">
                                                  −{formatCurrency(de.amount ?? 0, hub.currency || 'IDR')}
                                                </span>
                                              </div>
                                            ))}
                                            <div className="flex justify-between gap-2 font-semibold text-ink">
                                              <span>Harga setelah diskon</span>
                                              <span className="tabular-nums shrink-0">
                                                {formatCurrency(it.amount ?? 0, hub.currency || 'IDR')}
                                              </span>
                                            </div>
                                          </div>
                                        </div>
                                      );
                                    })}
                                    {(b.taxShare ?? 0) > 0 && (
                                      <div className="flex justify-between text-muted">
                                        <span>Pajak</span>
                                        <span className="tabular-nums">
                                          {formatCurrency(b.taxShare, hub.currency || 'IDR')}
                                        </span>
                                      </div>
                                    )}
                                    {(b.serviceShare ?? 0) > 0 && (
                                      <div className="flex justify-between text-muted">
                                        <span>Layanan</span>
                                        <span className="tabular-nums">
                                          {formatCurrency(b.serviceShare, hub.currency || 'IDR')}
                                        </span>
                                      </div>
                                    )}
                                    {(b.feeShare ?? 0) !== 0 && (
                                      <div className="flex justify-between text-muted">
                                        <span>Biaya Tambahan / Pembulatan</span>
                                        <span className="tabular-nums">
                                          {formatCurrency(b.feeShare, hub.currency || 'IDR')}
                                        </span>
                                      </div>
                                    )}
                                    {(b.totalDiscount ?? 0) > 0 && (
                                      <div className="flex justify-between text-success font-semibold">
                                        <span>Diskon Struk / Pribadi</span>
                                        <span className="tabular-nums">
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
                                className="w-full py-2 bg-surface hover:bg-raised-2 rounded-xl text-xs font-bold text-brand-ink cursor-pointer"
                              >
                                Tampilkan lebih banyak (
                                {safeBreakdowns.length - visibleReceiptBreakdownCount} struk lagi)
                              </button>
                            )}
                            {(memberDetail.globalDiscountShare || 0) > 0 && (
                              <div className="bg-danger-soft border border-danger-line rounded-xl p-3 space-y-1 text-xs">
                                {memberDetail.preGlobalTotal !== undefined && (
                                  <div className="flex justify-between text-ink-soft">
                                    <span>Subtotal Sebelum Diskon Total</span>
                                    <span className="font-semibold tabular-nums">
                                      {formatCurrency(
                                        memberDetail.preGlobalTotal,
                                        hub.currency || 'IDR'
                                      )}
                                    </span>
                                  </div>
                                )}
                                <div className="flex justify-between text-danger font-bold">
                                  <span>
                                    Diskon Total Semua Bill ({memberDetail.memberName})
                                  </span>
                                  <span className="tabular-nums">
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
                      </Collapsible>
                    </div>
                  )}

                      </div>

                      {/* 4. Struk asli */}
                      <div hidden={currentTab !== 'receipts'} className={tabClass} style={tabStyle}>
                  {((hub.globalDiscount || 0) > 0 || (hub.totalDiscount || 0) > 0 || (hub.itemDiscountTotal || 0) > 0) && (
                    <div className="p-2.5 rounded-xl bg-raised flex items-center gap-4 flex-wrap text-xs text-ink-soft">
                      {(hub.itemDiscountTotal || 0) > 0 && (
                        <span>
                          Diskon Item:{' '}
                          <strong className="tabular-nums text-success">
                            -{formatCurrency(hub.itemDiscountTotal || 0, hub.currency || 'IDR')}
                          </strong>
                        </span>
                      )}
                      <span>
                        Diskon Struk:{' '}
                        <strong className="tabular-nums text-success">
                          -{formatCurrency(hub.receiptDiscountTotal || 0, hub.currency || 'IDR')}
                        </strong>
                      </span>
                      <span>
                        Diskon Total Bill:{' '}
                        <strong className="tabular-nums text-success">
                          -{formatCurrency(hub.globalDiscount || 0, hub.currency || 'IDR')}
                        </strong>
                      </span>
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
                      subtitle="Ketuk foto untuk memperbesar."
                    />
                  )}
                        {safeReceiptsMeta.length === 0 && (
                          <p className="py-10 text-center text-base text-muted">Belum ada foto struk.</p>
                        )}
                      </div>

                      {/* 5. Rekening tujuan */}
                      {!isSelectedMemberPaid && (
                        <div hidden={currentTab !== 'accounts'} className={tabClass} style={tabStyle}>
                      {/* Rekening Bank Aktif (Read-Only) */}
                      {safeBankAccounts.length > 0 && (
                        <div className="space-y-2.5">
                          <div className="flex items-center gap-1.5 text-base font-semibold text-ink">
                            <span>Transfer Rekening Bank</span>
                          </div>
                          <div className="bg-surface border border-line rounded-3xl divide-y divide-line overflow-hidden">
                            {safeBankAccounts.map((bank) => (
                              <div
                                key={bank.id}
                                className="px-4 py-3.5 flex items-center justify-between gap-3"
                              >
                                <div className="min-w-0 space-y-1">
                                  <div className="flex items-center gap-2">
                                    <PaymentMethodLogo name={bank.bankName} category="bank" size="sm" />
                                    <span className="text-sm text-muted truncate">{bank.bankName}</span>
                                  </div>
                                  <div className="text-lg font-medium tabular-nums text-ink break-all">
                                    {bank.accountNumber}
                                  </div>
                                  <div className="text-sm text-muted truncate">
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
                          <div className="flex items-center gap-1.5 text-base font-semibold text-ink">
                            <span>Transfer E-Wallet</span>
                          </div>
                          <div className="bg-surface border border-line rounded-3xl divide-y divide-line overflow-hidden">
                            {safeEWallets.map((ew) => (
                              <div
                                key={ew.id}
                                className="px-4 py-3.5 flex items-center justify-between gap-3"
                              >
                                <div className="min-w-0 space-y-1">
                                  <div className="flex items-center gap-2">
                                    <PaymentMethodLogo name={ew.walletType} category="ewallet" size="sm" />
                                    <span className="text-sm text-muted truncate">{ew.walletType}</span>
                                  </div>
                                  <div className="text-lg font-medium tabular-nums text-ink break-all">
                                    {ew.accountNumber}
                                  </div>
                                  <div className="text-sm text-muted truncate">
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
                          {safeBankAccounts.length === 0 && safeEWallets.length === 0 && (
                            <p className="py-10 text-center text-base text-muted">
                              {hasActiveQris ? 'Tidak ada rekening. Bayar lewat QRIS.' : 'Belum ada rekening tujuan.'}
                            </p>
                          )}
                        </div>
                      )}

                      {/* 6. Bukti pembayaran */}
                      <div hidden={currentTab !== 'proof'} className={tabClass} style={tabStyle}>
                {/* 4. Upload Bukti Pembayaran (Separated Upload Status vs AI Verification Status + Member Proof Only) */}
                <section
                  className="space-y-4 "
                >
                  <div>
                    <h2 className="text-xl font-semibold text-ink">
                      {isSelectedMemberPaid ? 'Status pembayaran' : 'Kirim bukti pembayaran'}
                    </h2>
                    <p className="text-xs text-muted">
                      Fotonya hanya bisa dilihat kamu, penalang, dan pemilik tagihan.
                    </p>
                  </div>

                  {isDetailPending ? (
                    <div className="skeleton h-28 rounded-3xl" aria-hidden="true" />
                  ) : !isDetailReady || !memberDetail ? (
                    <p className="p-4 rounded-2xl bg-raised text-sm text-ink-soft">Rincian tagihan belum bisa dimuat.</p>
                  ) : memberDetail.isPayer ? (
                    <div className="p-4 rounded-2xl bg-warn-soft border border-warn-line flex items-start gap-2.5 text-warn">
                      <Crown className="w-5 h-5 text-warn shrink-0 mt-0.5" />
                      <div className="space-y-0.5">
                        <div className="text-sm font-extrabold">
                          Kamu yang menalangi
                        </div>
                        <p className="text-xs text-warn">
                          Bagianmu otomatis lunas, jadi tidak perlu kirim bukti.
                        </p>
                      </div>
                    </div>
                  ) : isSelectedMemberPaid ? (
                    <div className="p-4 rounded-2xl bg-success-soft border border-success-line space-y-3">
                      <div className="flex items-start gap-2.5 text-success">
                        <CheckCircle2 className="w-5 h-5 text-success shrink-0 mt-0.5" />
                        <div className="space-y-0.5">
                          <div className="text-sm font-extrabold">
                            Pembayaran Berhasil / Lunas
                          </div>
                          <p className="text-xs text-success">
                            Pembayaran Anda sudah LUNAS. Anda tidak perlu mengunggah bukti tambahan.
                          </p>
                        </div>
                      </div>
                      {ownProofThumbnailNode}
                    </div>
                  ) : memberDetail.finalTotal <= 0 ? (
                    <div className="p-3.5 rounded-xl bg-raised text-xs text-ink-soft">
                      Tidak ada tagihan yang perlu dibayar untuk anggota ini.
                    </div>
                  ) : (
                    <div className="space-y-3.5">
                      {ownSubmittedProofForSelected && (
                        <div className="p-4 rounded-3xl bg-surface space-y-3">
                          {/* Upload Persistence Status (Always distinct from AI check) */}
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="text-xs font-extrabold text-success inline-flex items-center gap-1.5">
                              <CheckCircle2 className="w-4 h-4 text-success shrink-0" />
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
                                aria-expanded={addingProof}
                                onClick={() => setAddingProof((v) => !v)}
                                className="text-xs font-bold text-brand-ink hover:underline cursor-pointer"
                              >
                                {addingProof ? 'Batal' : 'Unggah bukti tambahan'}
                              </button>
                            )}
                          </div>

                          {/* AI Verification Status (Bounded & Non-blocking) */}
                          <div className="p-3 rounded-2xl bg-raised text-sm text-ink-soft flex items-center justify-between gap-2 flex-wrap">
                            <div className="flex items-center gap-1.5 font-semibold min-w-0">
                              {ownSubmittedProofForSelected.aiJobState === 'retrying_auto' && isAiCurrentlyActive ? (
                                <>
                                  <Loader2 className="w-3.5 h-3.5 animate-spin text-warn shrink-0" />
                                  <span className="text-warn">
                                    Layanan AI sedang sibuk, mencoba kembali otomatis...
                                  </span>
                                </>
                              ) : isAiCurrentlyActive ? (
                                <>
                                  <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-ink shrink-0" />
                                  <span>Sedang memeriksa bukti pembayaran (AI)...</span>
                                </>
                              ) : ownSubmittedProofForSelected.status === 'rejected' ? (
                                <>
                                  <AlertCircle className="w-3.5 h-3.5 text-danger shrink-0" />
                                  <span className="text-danger">
                                    {ownSubmittedProofForSelected.reviewNote
                                      ? `Bukti ditolak: ${ownSubmittedProofForSelected.reviewNote}`
                                      : 'Bukti ditolak. Silakan unggah ulang bukti yang sesuai.'}
                                  </span>
                                </>
                              ) : hasAiCompleted ? (
                                <>
                                  <Sparkles className="w-3.5 h-3.5 text-brand-ink shrink-0" />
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
                                  <Clock className="w-3.5 h-3.5 text-warn shrink-0" />
                                  <span>
                                    Menunggu Verifikasi Pemilik / Payer · Pemeriksaan AI belum selesai (bukti tetap tersimpan)
                                  </span>
                                </>
                              ) : (
                                <>
                                  <Clock className="w-3.5 h-3.5 text-warn shrink-0" />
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
                                className="px-2.5 py-1 rounded-lg bg-brand-soft hover:bg-brand-soft border border-brand-line text-brand-ink text-xs font-bold inline-flex items-center gap-1 cursor-pointer shrink-0"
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
                        <div className="p-3.5 rounded-xl bg-warn-soft border border-warn-line flex items-start gap-2.5 text-warn text-xs">
                          <Lock className="w-4 h-4 text-warn shrink-0 mt-0.5" />
                          <span>
                            <strong>Upload Bukti Ditutup:</strong> Sesi pembayaran telah ditutup. Hubungi Payer secara langsung jika perlu konfirmasi.
                          </span>
                        </div>
                      ) : (addingProof ||
                          !ownSubmittedProofForSelected ||
                          ownSubmittedProofForSelected.status === 'rejected') ? (
                        <div ref={proofFormRef}>
                          <ProofUploadComposer
                            shareToken={shareToken}
                            ownerUid={hub.ownerUid}
                            sessionId={hub.sessionId}
                            memberId={selectedMemberId}
                            memberName={memberDetail.memberName}
                            onProofSubmitted={handleProofSubmittedFromComposer}
                          />
                        </div>
                      ) : null}
                    </div>
                  )}
                </section>

                      </div>
                    </div>
                  </Morph>
                )}

                {selectedMemberId && (
                  <BottomNav
                    label="Navigasi tagihan"
                    items={navItems}
                    active={currentTab}
                    onSelect={goToTab}
                    action={
                      showPayBar && payQrisReady
                        ? { label: 'Bayar QRIS', text: 'Bayar', icon: sharingQris ? Loader2 : QrCode, busy: sharingQris, onClick: handleDownloadQrisPng }
                        : isDetailPending && expectsQris
                          ? { label: 'Bayar QRIS', text: 'Bayar', icon: QrCode, disabled: true, onClick: () => {} }
                          : undefined
                    }
                  />
                )}
              </>
            );
          })()
        )}

        {/* Footer note */}
        <footer className="text-center text-xs text-muted pt-2 space-y-1">
          <div className="flex items-center justify-center gap-1">
            <Clock className="w-3 h-3" />
            <span>Status diperbarui otomatis</span>
          </div>
          <SoundButton />
          {onExitToApp && (
            <button
              type="button"
              onClick={onExitToApp}
              className="text-brand-ink hover:underline font-semibold cursor-pointer"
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
          const activeSrc = receiptImgDataUrl;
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
            <Sheet key="struk" width="max-w-lg" className="px-4 pb-4 sm:p-5 space-y-3 flex flex-col min-h-0" label={`Struk ${meta?.merchantName || meta?.name || ''}`} onClose={() => {
                viewingReceiptRequestRef.current = null;
                setViewingReceiptId(null);
                setReceiptImgDataUrl(null);
                setReceiptImgError(null);
                setReceiptZoomIdx(0);
              }}>
                <div className="flex items-start justify-between gap-2 border-b border-line pb-2.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <FileText className="w-4 h-4 text-ink-soft shrink-0" />
                      <h3 className="font-extrabold text-ink text-sm truncate">
                        Struk · {meta?.merchantName || meta?.name || 'Rincian Belanja'}
                      </h3>
                      <span className="text-xs font-bold px-2 py-0.5 rounded bg-raised text-ink-soft">
                        Hasil Scan
                      </span>
                    </div>
                    {meta?.date && (
                      <p className="text-xs text-muted mt-0.5 tabular-nums">
                        {formatDateId(meta.date)} · {formatCurrency(meta.grandTotal ?? 0, hub.currency || 'IDR')}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      viewingReceiptRequestRef.current = null;
                      setViewingReceiptId(null);
                      setReceiptImgDataUrl(null);
                      setReceiptImgError(null);
                      setReceiptZoomIdx(0);
                    }}
                    aria-label="Tutup foto struk"
                    className="p-1.5 text-muted hover:text-ink-soft rounded-lg hover:bg-raised-2 shrink-0 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {activeSrc && !loadingReceiptImg && !receiptImgError && (
                  <div className="flex items-center justify-between gap-2 bg-raised rounded-xl px-3 py-1.5 text-xs">
                    <span className="text-muted font-semibold tabular-nums">Zoom: {receiptZoomPct}%</span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={receiptZoomIdx <= 0}
                        onClick={() => setReceiptZoomIdx((i) => Math.max(0, i - 1))}
                        aria-label="Perkecil struk"
                        className="p-1.5 rounded-lg bg-surface hover:bg-raised-2 disabled:opacity-40 text-ink-soft cursor-pointer"
                      >
                        <ZoomOut className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={receiptZoomIdx === 0}
                        onClick={() => setReceiptZoomIdx(0)}
                        aria-label="Reset zoom struk"
                        className="px-2 py-1 rounded-lg bg-surface hover:bg-raised-2 disabled:opacity-40 text-xs font-bold text-ink-soft flex items-center gap-1 cursor-pointer"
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
                        className="p-1.5 rounded-lg bg-surface hover:bg-raised-2 disabled:opacity-40 text-ink-soft cursor-pointer"
                      >
                        <ZoomIn className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}

                {loadingReceiptImg ? (
                  <div className="h-[45dvh] flex flex-col items-center justify-center gap-2 text-center">
                    <Loader2 className="w-6 h-6 text-ink-soft animate-spin mx-auto" />
                    <p className="text-xs text-muted">Memuat hasil scan struk...</p>
                  </div>
                ) : receiptImgError ? (
                  <div className="p-6 text-center text-xs text-danger bg-danger-soft rounded-xl border border-danger-line">
                    {receiptImgError}
                  </div>
                ) : activeSrc ? (
                  <div data-no-drag="" className="max-h-[68dvh] min-h-0 overflow-auto rounded-xl bg-raised p-2">
                    <img
                      src={activeSrc}
                      alt="Foto struk"
                      className={`${receiptWidthClass} fade-in h-auto object-contain rounded-lg mx-auto block`}
                    />
                  </div>
                ) : null}
            </Sheet>
          );
        })()}

        {/* Uploaded Proof Preview Modal */}
        {previewingSubmittedProof && submittedProof?.imageDataUrl && (
          <Sheet key="terkirim" width="max-w-lg" className="px-4 pb-4 sm:p-5 space-y-3 flex flex-col min-h-0" label="Bukti Transfer Terkirim" onClose={() => setPreviewingSubmittedProof(false)}>
              <div className="flex items-center justify-between gap-2 border-b border-line pb-2.5">
                <div className="flex items-center gap-2 min-w-0">
                  <ImageIcon className="w-4 h-4 text-brand-ink shrink-0" />
                  <h3 className="font-extrabold text-ink text-sm truncate">
                    Bukti Transfer Terkirim
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewingSubmittedProof(false)}
                  aria-label="Tutup foto bukti"
                  className="p-1.5 text-muted hover:text-ink-soft rounded-lg hover:bg-raised-2 shrink-0 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div data-no-drag="" className="max-h-[68dvh] min-h-0 overflow-auto rounded-xl bg-raised flex items-center justify-center p-2">
                <img
                  src={submittedProof.imageDataUrl}
                  alt="Preview bukti transfer terkirim"
                  className="max-w-full h-auto object-contain rounded-lg"
                />
              </div>
          </Sheet>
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
            <Sheet key="bukti" width="max-w-lg" className="px-4 pb-4 sm:p-5 space-y-3 flex flex-col min-h-0" label={`Bukti Pembayaran ${viewingProofModal.memberName}`} onClose={handleClosePublicProofViewer}>
                <div className="flex items-start justify-between gap-2 border-b border-line pb-2.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <ImageIcon className="w-4 h-4 text-brand-ink shrink-0" />
                      <h3 className="font-extrabold text-ink text-sm truncate">
                        Bukti Pembayaran · {viewingProofModal.memberName}
                      </h3>
                      <span className="text-xs font-bold px-2 py-0.5 rounded bg-brand-soft text-brand-ink border border-brand-line">
                        {statusLabel}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleClosePublicProofViewer}
                    aria-label="Tutup pratinjau bukti pembayaran"
                    className="p-1.5 text-muted hover:text-ink-soft rounded-lg hover:bg-raised-2 shrink-0 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {proofViewerImageDataUrl && !loadingProofViewer && !proofViewerError && (
                  <div className="flex items-center justify-between gap-2 bg-raised rounded-xl px-3 py-1.5 text-xs">
                    <span className="text-muted font-semibold tabular-nums">Zoom: {zoomPct}%</span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={proofViewerZoomIdx <= 0}
                        onClick={() => setProofViewerZoomIdx((i) => Math.max(0, i - 1))}
                        aria-label="Perkecil gambar"
                        className="p-1.5 rounded-lg bg-surface hover:bg-raised-2 disabled:opacity-40 text-ink-soft cursor-pointer"
                      >
                        <ZoomOut className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={proofViewerZoomIdx === 0}
                        onClick={() => setProofViewerZoomIdx(0)}
                        aria-label="Reset zoom"
                        className="px-2 py-1 rounded-lg bg-surface hover:bg-raised-2 disabled:opacity-40 text-xs font-bold text-ink-soft flex items-center gap-1 cursor-pointer"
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
                        className="p-1.5 rounded-lg bg-surface hover:bg-raised-2 disabled:opacity-40 text-ink-soft cursor-pointer"
                      >
                        <ZoomIn className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}

                {loadingProofViewer ? (
                  <div className="h-[45dvh] flex flex-col items-center justify-center gap-2 text-center">
                    <Loader2 className="w-6 h-6 text-brand-ink animate-spin mx-auto" />
                    <p className="text-xs text-muted">Memuat foto bukti pembayaran...</p>
                  </div>
                ) : proofViewerError ? (
                  <div className="p-5 text-center space-y-3 bg-danger-soft rounded-xl border border-danger-line">
                    <p className="text-xs text-danger font-medium">{proofViewerError}</p>
                    <button
                      type="button"
                      onClick={() =>
                        void loadPublicProofImageForModal({
                          memberId: viewingProofModal.memberId,
                          proofRef: viewingProofModal.proofRef,
                          directImageDataUrl: viewingProofModal.directImageDataUrl,
                        })
                      }
                      className="px-3.5 py-1.5 bg-surface border border-danger-line hover:bg-danger-soft text-danger text-xs font-bold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Coba Lagi</span>
                    </button>
                  </div>
                ) : proofViewerImageDataUrl ? (
                  <div data-no-drag="" className="max-h-[68dvh] min-h-0 overflow-auto rounded-xl bg-raised p-2">
                    <img
                      src={proofViewerImageDataUrl}
                      alt={`Bukti pembayaran ${viewingProofModal.memberName}`}
                      className={`${widthClass} fade-in h-auto object-contain rounded-lg mx-auto block`}
                    />
                  </div>
                ) : null}
            </Sheet>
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
