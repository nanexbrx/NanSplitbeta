import React, { Suspense, lazy, useEffect, useState } from 'react';
import {
  X,
  Link2,
  Copy,
  Check,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Eye,
  Loader2,
  AlertCircle,
  ShieldCheck,
  Sparkles,
  LogIn,
  Share2,
  ExternalLink,
  Crown,
  ShieldAlert,
  AlertTriangle,
  ScanLine,
  Image as ImageIcon,
  Lock,
  Unlock,
  FileText,
  ChevronDown,
  ChevronUp,
  History,
  Clock,
  CloudCheck,
  Upload,
} from 'lucide-react';
import {
  BillSession,
  FieldMatchState,
  MemberConsolidatedBill,
  PaymentStatus,
  ProofIndicatorCategory,
  ProofVerificationReport,
  Receipt,
  TransferProofSubmission,
} from '../types';
import {
  PaymentHubService,
  ProofAutoVerificationQueue,
  PublicOriginStatus,
  ReceiptSyncInspectionItem,
  VISITOR_AI_GRACE_WINDOW_MS,
  buildPayerHubUrl,
  buildPublicHubUrl,
  defaultAutoVerificationQueue,
  isReceiptProcessedScanEligible,
  resolveProofVerificationLifecycle,
} from '../services/paymentHubService';
import { FirebaseService } from '../services/firebase';
import { createEnhancedProofInspectionDataUrl } from '../services/receiptScannerEnhancer';
import { formatCurrency } from '../utils/currency';

const ReceiptPhotoModal = lazy(() =>
  import('./ReceiptPhotoModal').then((m) => ({ default: m.ReceiptPhotoModal }))
);

const MATCH_STATE_BADGE: Record<FieldMatchState, { label: string; className: string }> = {
  MATCH: {
    label: 'MATCH',
    className: 'bg-success-soft text-success border border-success-line',
  },
  MISMATCH: {
    label: 'MISMATCH',
    className: 'bg-danger-soft text-danger border border-danger-line',
  },
  'NOT AVAILABLE': {
    label: 'NOT AVAILABLE',
    className: 'bg-raised text-ink-soft',
  },
};

const INDICATOR_CATEGORY_LABELS: Record<ProofIndicatorCategory, string> = {
  image_manipulation: 'Manipulasi Gambar',
  transaction_mismatch: 'Ketidakcocokan Data',
  ocr_inconsistency: 'Inkonsistensi Teks / Format',
  duplicate_reuse: 'Bukti / Referensi Duplikat',
  prompt_injection: 'Manipulasi Instruksi AI',
  incomplete_evidence: 'Bukti Tidak Lengkap',
};

interface ManageHubReceiptThumbProps {
  ownerUid?: string;
  sessionId: string;
  receipt: Receipt;
  receiptIndex: number;
  shareToken?: string;
  refreshNonce: number;
  onClick: () => void;
}

const ManageHubReceiptThumb: React.FC<ManageHubReceiptThumbProps> = ({
  ownerUid,
  sessionId,
  receipt,
  receiptIndex,
  shareToken,
  refreshNonce,
  onClick,
}) => {
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  useEffect(() => {
    if (!isReceiptProcessedScanEligible(receipt)) {
      setThumbUrl(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    PaymentHubService.resolveOwnerReceiptImage({
      ownerUid,
      sessionId,
      receiptId: receipt.id,
      receiptIndex,
      shareToken: shareToken || undefined,
      variant: 'primary',
      strictProcessedOnly: true,
    })
      .then((res) => {
        if (!cancelled) {
          setThumbUrl(res.dataUrl || null);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setThumbUrl(null);
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [ownerUid, sessionId, receipt.id, receipt.scanImageStatus, receiptIndex, shareToken, receipt.hasReceiptImage, refreshNonce]);

  return (
    <button
      type="button"
      onClick={onClick}
      title={`Buka pratinjau ${receipt.name || receipt.merchantName || `Struk ${receiptIndex + 1}`}`}
      className="w-12 h-12 rounded-lg bg-raised overflow-hidden flex items-center justify-center shrink-0 cursor-pointer transition-colors"
    >
      {thumbUrl ? (
        <img
          src={thumbUrl}
          alt={receipt.name || receipt.merchantName || `Struk ${receiptIndex + 1}`}
          className="w-full h-full object-cover object-top"
        />
      ) : loading ? (
        <Loader2 className="w-4 h-4 text-ink-soft animate-spin" />
      ) : (
        <ImageIcon className="w-4 h-4 text-muted" />
      )}
    </button>
  );
};

interface PaymentHubManageModalProps {
  session: BillSession;
  memberBills: MemberConsolidatedBill[];
  isOpen: boolean;
  onClose: () => void;
  onUpdateSession: (updated: BillSession) => void;
  onRequestGoogleLogin: () => void;
  onPreviewPublicHub?: (shareToken: string) => void;
}

export const PaymentHubManageModal: React.FC<PaymentHubManageModalProps> = ({
  session,
  memberBills,
  isOpen,
  onClose,
  onUpdateSession,
  onRequestGoogleLogin,
  onPreviewPublicHub,
}) => {
  const [currentUser, setCurrentUser] = useState(() => FirebaseService.getCurrentUser());
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [publishStage, setPublishStage] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [warningMsg, setWarningMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedPayerLink, setCopiedPayerLink] = useState(false);
  const [openedNewTabHint, setOpenedNewTabHint] = useState(false);

  const [proofs, setProofs] = useState<TransferProofSubmission[]>([]);
  const [loadingProofs, setLoadingProofs] = useState(false);
  const [proofsError, setProofsError] = useState<string | null>(null);
  const [proofImagePreviewUrl, setProofImagePreviewUrl] = useState<string | null>(null);
  const [proofInspectionUrl, setProofInspectionUrl] = useState<string | null>(null);
  const [proofViewMode, setProofViewMode] = useState<'original' | 'contrast'>('original');
  const [loadingInspection, setLoadingInspection] = useState(false);
  const [previewProofMeta, setPreviewProofMeta] = useState<TransferProofSubmission | null>(null);
  const [originStatus, setOriginStatus] = useState<PublicOriginStatus | null>(null);
  const [expandedOcrProofIds, setExpandedOcrProofIds] = useState<Record<string, boolean>>({});
  const [expandedHistoryProofIds, setExpandedHistoryProofIds] = useState<Record<string, boolean>>({});
  const [proofActionFeedback, setProofActionFeedback] = useState<
    Record<string, { type: 'success' | 'error'; message: string }>
  >({});
  const [, setQueueVersion] = useState(0);
  const [visibleProofCount, setVisibleProofCount] = useState(15);
  const [receiptSyncItems, setReceiptSyncItems] = useState<ReceiptSyncInspectionItem[]>([]);
  const [inspectingReceipts, setInspectingReceipts] = useState(false);
  const [receiptInspectWarning, setReceiptInspectWarning] = useState<string | null>(null);
  const [thumbRefreshNonce, setThumbRefreshNonce] = useState(0);
  const [viewingReceiptInHubModal, setViewingReceiptInHubModal] = useState<{
    receipt: Receipt;
    index: number;
  } | null>(null);
  const actionLockRef = React.useRef<boolean>(false);
  const graceTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoRepairedHubKeyRef = React.useRef<string | null>(null);

  const latestSessionRef = React.useRef<BillSession>(session);
  const latestMemberBillsRef = React.useRef<MemberConsolidatedBill[]>(memberBills);
  const latestOnUpdateSessionRef = React.useRef<(updated: BillSession) => void>(onUpdateSession);
  latestSessionRef.current = session;
  latestMemberBillsRef.current = memberBills;
  latestOnUpdateSessionRef.current = onUpdateSession;

  useEffect(() => {
    const unsub = FirebaseService.subscribeAuth((u) => setCurrentUser(u));
    return () => unsub();
  }, []);

  useEffect(() => {
    return defaultAutoVerificationQueue.subscribe(() => {
      setQueueVersion((v) => v + 1);
    });
  }, []);

  const shareToken = session.paymentHub?.shareToken || '';
  const isActive = session.paymentHub?.isActive ?? false;
  const isClosed = Boolean(session.paymentHub?.isClosed);

  const triggerAutoVerificationForList = React.useCallback(
    (list: TransferProofSubmission[], ownerUid: string, token: string) => {
      const handleProofUpdated = (updatedProof: TransferProofSubmission) => {
        setProofs((prev) =>
          prev.map((p) => (p.proofId === updatedProof.proofId ? updatedProof : p))
        );
        setPreviewProofMeta((prev) =>
          prev?.proofId === updatedProof.proofId ? updatedProof : prev
        );
      };
      const handleSessionUpdated = (updatedSession: BillSession) => {
        latestSessionRef.current = updatedSession;
        latestOnUpdateSessionRef.current(updatedSession);
      };

      for (const proof of list) {
        if (
          proof.verificationReport &&
          proof.status === 'pending_review' &&
          !proof.verificationReport.autoApprovedApplied &&
          defaultAutoVerificationQueue.isAnalyzing(ownerUid, token, proof.proofId)
        ) {
          void defaultAutoVerificationQueue
            .settleFromExternalReport({
              proof,
              allProofs: list,
              getLatestSession: () => latestSessionRef.current,
              onProofUpdated: handleProofUpdated,
              onSessionUpdated: handleSessionUpdated,
            })
            .catch(() => {});
        }
      }

      const now = Date.now();
      const pending = list.filter((p) =>
        ProofAutoVerificationQueue.shouldProcessProof(p, latestSessionRef.current, {
          respectGraceWindow: true,
          now,
        })
      );

      for (const proof of pending) {
        const expectedAmount =
          latestMemberBillsRef.current.find((m) => m.memberId === proof.memberId)?.finalTotal || 0;
        defaultAutoVerificationQueue
          .processSingleProof({
            proof,
            expectedAmount,
            allProofs: list,
            getLatestSession: () => latestSessionRef.current,
            trigger: 'auto',
            onProofUpdated: handleProofUpdated,
            onSessionUpdated: handleSessionUpdated,
          })
          .then((resolved) => {
            if (resolved) {
              handleProofUpdated(resolved);
            }
          })
          .catch(() => {
            if (!defaultAutoVerificationQueue.isAnalyzing(ownerUid, token, proof.proofId)) {
              setProofs((prev) =>
                prev.map((p) =>
                  p.proofId === proof.proofId && p.aiInProgress
                    ? { ...p, aiInProgress: false }
                    : p
                )
              );
            }
          });
      }

      if (graceTimerRef.current) {
        clearTimeout(graceTimerRef.current);
        graceTimerRef.current = null;
      }

      let earliestRemainingMs = Infinity;
      for (const p of list) {
        if (p.aiHintStatus !== 'not_requested' || p.verificationReport || p.status === 'rejected') {
          continue;
        }
        const submittedAt = Number(p.submittedAt) || 0;
        if (submittedAt > 0) {
          const remaining = submittedAt + VISITOR_AI_GRACE_WINDOW_MS - now;
          if (remaining > 0 && remaining < earliestRemainingMs) {
            earliestRemainingMs = remaining;
          }
        }
      }

      if (Number.isFinite(earliestRemainingMs)) {
        graceTimerRef.current = setTimeout(() => {
          setQueueVersion((v) => v + 1);
          triggerAutoVerificationForList(list, ownerUid, token);
        }, Math.max(250, Math.min(earliestRemainingMs + 150, VISITOR_AI_GRACE_WINDOW_MS + 500)));
      }
    },
    []
  );

  const loadProofs = async (token: string) => {
    const owner = FirebaseService.getCurrentUser();
    if (!token || !owner) return;
    setLoadingProofs(true);
    setProofsError(null);
    try {
      const list = await PaymentHubService.fetchOwnerProofs(owner.uid, token);
      setProofs(list);
      triggerAutoVerificationForList(list, owner.uid, token);
    } catch (err: any) {
      setProofsError(err?.message || 'Gagal memuat daftar bukti transfer.');
    } finally {
      setLoadingProofs(false);
    }
  };

  const loadReceiptSyncInspection = React.useCallback(async (): Promise<
    ReceiptSyncInspectionItem[]
  > => {
    const targetSession = latestSessionRef.current;
    if (!targetSession || (targetSession.receipts || []).length === 0) {
      setReceiptSyncItems([]);
      setReceiptInspectWarning(null);
      return [];
    }
    setInspectingReceipts(true);
    try {
      const res = await PaymentHubService.inspectSessionReceiptsCloudStatus(targetSession);
      setReceiptSyncItems(res.items);
      setReceiptInspectWarning(res.warning || null);
      return res.items;
    } catch {
      return [];
    } finally {
      setInspectingReceipts(false);
    }
  }, []);

  const runHubReceiptRepair = React.useCallback(async (opts?: { silentNoOp?: boolean }) => {
    const targetSession = latestSessionRef.current;
    if (!targetSession?.paymentHub?.shareToken || actionLockRef.current) return;
    actionLockRef.current = true;
    setBusyAction('sync_hub_receipts');
    setErrorMsg(null);
    try {
      const res = await PaymentHubService.syncHubReceiptsToExistingHub(targetSession);
      if (res.updatedSession) {
        latestSessionRef.current = res.updatedSession;
        latestOnUpdateSessionRef.current(res.updatedSession);
      }
      setThumbRefreshNonce((n) => n + 1);
      if (res.syncedReceiptIds.length > 0 || res.repairedMetaCount > 0) {
        setSuccessMsg(
          `${res.syncedReceiptIds.length} foto struk berhasil disinkronkan ke Payment Hub!`
        );
        setTimeout(() => setSuccessMsg(null), 3500);
      } else if (!opts?.silentNoOp && res.missingMediaReceipts.length > 0) {
        setWarningMsg(
          'Sebagian foto struk belum tersedia di cloud. Buka NanSplit di perangkat asal dalam kondisi online.'
        );
      }
      if (res.warnings.length > 0 && !opts?.silentNoOp) {
        setReceiptInspectWarning(res.warnings[0]);
      }
      await loadReceiptSyncInspection();
    } catch (err: any) {
      if (!opts?.silentNoOp) {
        setErrorMsg(err?.message || 'Gagal menyinkronkan foto struk ke Payment Hub.');
      }
    } finally {
      actionLockRef.current = false;
      setBusyAction(null);
    }
  }, [loadReceiptSyncInspection]);

  useEffect(() => {
    if (!isOpen) {
      autoRepairedHubKeyRef.current = null;
      return;
    }
    PaymentHubService.checkPublicOriginStatus()
      .then((status) => setOriginStatus(status))
      .catch(() => {});

    let cancelled = false;
    if (shareToken && session.paymentHub?.isActive && currentUser && !currentUser.isAnonymous) {
      void PaymentHubService.syncOwnerPaymentCatalogToActiveHubs([session]).catch(() => {});
    }
    void loadReceiptSyncInspection().then((items) => {
      if (cancelled || !shareToken || !currentUser || currentUser.isAnonymous) return;
      const repairKey = `${session.id}:${shareToken}`;
      if (
        items.some((item) => item.needsHubSync) &&
        autoRepairedHubKeyRef.current !== repairKey
      ) {
        autoRepairedHubKeyRef.current = repairKey;
        void runHubReceiptRepair({ silentNoOp: true });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    isOpen,
    shareToken,
    session.id,
    session.paymentHub?.isActive,
    session.receipts?.length,
    currentUser,
    loadReceiptSyncInspection,
    runHubReceiptRepair,
  ]);

  useEffect(() => {
    if (!isOpen || !shareToken || !currentUser || currentUser.isAnonymous) return;
    setLoadingProofs(true);
    setProofsError(null);
    const unsub = PaymentHubService.subscribeOwnerProofs(
      currentUser.uid,
      shareToken,
      (list) => {
        setProofs(list);
        setLoadingProofs(false);
        setProofsError(null);
        triggerAutoVerificationForList(list, currentUser.uid, shareToken);
      },
      (err) => {
        setProofsError(err || 'Gagal memuat daftar bukti transfer.');
        setLoadingProofs(false);
      }
    );
    return () => {
      if (graceTimerRef.current) {
        clearTimeout(graceTimerRef.current);
        graceTimerRef.current = null;
      }
      unsub();
    };
  }, [isOpen, shareToken, currentUser, triggerAutoVerificationForList]);

  if (!isOpen) return null;

  const preferredOrigin =
    originStatus?.isSuggestedPublicOriginLive && originStatus.suggestedPublicOrigin
      ? originStatus.suggestedPublicOrigin
      : undefined;
  const publicUrl = shareToken ? buildPublicHubUrl(shareToken, preferredOrigin) : '';
  const payerKey = session.paymentHub?.payerKey || '';
  const payerUrl = shareToken && payerKey ? buildPayerHubUrl(shareToken, payerKey, preferredOrigin) : '';

  const showFeedback = (msg: string) => {
    setSuccessMsg(msg);
    setTimeout(() => setSuccessMsg(null), 3500);
  };

  const handlePublishOrSync = async () => {
    if (actionLockRef.current || busyAction === 'publish' || PaymentHubService.isPublishInFlight(session.id)) {
      return;
    }
    actionLockRef.current = true;
    setBusyAction('publish');
    setPublishStage('Menyiapkan aktivasi Payment Hub...');
    setErrorMsg(null);
    setWarningMsg(null);
    try {
      const updated = await PaymentHubService.publishOrSyncHub(session, {
        isActive: true,
        onStage: (stage) => setPublishStage(stage),
        onWarning: (warn) => setWarningMsg(warn),
      });
      onUpdateSession(updated);
      setThumbRefreshNonce((n) => n + 1);
      showFeedback('Link Payment Hub berhasil dibuat & disinkronkan!');
      void loadReceiptSyncInspection();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Gagal mempublikasikan Payment Hub.');
      void loadReceiptSyncInspection();
    } finally {
      actionLockRef.current = false;
      setBusyAction(null);
      setPublishStage(null);
    }
  };

  const handleForceSyncOwnerReceipts = async () => {
    if (actionLockRef.current) return;
    actionLockRef.current = true;
    setBusyAction('sync_receipts');
    setErrorMsg(null);
    try {
      const res = await PaymentHubService.syncSessionReceiptsToOwnerVault(session, { force: true });
      setThumbRefreshNonce((n) => n + 1);
      if (res.hasPermissionDenied) {
        setErrorMsg(
          res.warnings[0] ||
            'Izin RTDB owner_receipts belum aktif. Publikasikan database.rules.json di Firebase Console.'
        );
      } else if (res.syncedReceiptIds.length > 0) {
        showFeedback(`${res.syncedReceiptIds.length} foto struk berhasil disinkronkan ke cloud!`);
      } else if (res.missingReceiptIds.length > 0) {
        setWarningMsg(
          'Sebagian foto struk belum ada di perangkat ini maupun di cloud. Buka NanSplit di perangkat yang mengunggah foto tersebut dalam kondisi online.'
        );
      }
      await loadReceiptSyncInspection();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Gagal menyinkronkan foto struk ke cloud.');
    } finally {
      actionLockRef.current = false;
      setBusyAction(null);
    }
  };

  const handleToggleClosed = async () => {
    if (actionLockRef.current) return;
    actionLockRef.current = true;
    setBusyAction('close_toggle');
    setErrorMsg(null);
    const nextClosed = !isClosed;
    try {
      const updated = await PaymentHubService.setSessionClosedState(session, nextClosed);
      onUpdateSession(updated);
      showFeedback(
        nextClosed
          ? 'Tagihan ditutup. Ringkasan final & status lunas tetap tersimpan, sementara upload bukti transfer baru dinonaktifkan.'
          : 'Tagihan dibuka kembali. Pengunjung dapat kembali mengunggah bukti transfer.'
      );
    } catch (err: any) {
      setErrorMsg(err?.message || 'Gagal mengubah status tutup tagihan.');
    } finally {
      actionLockRef.current = false;
      setBusyAction(null);
    }
  };

  const handleViewProofImage = (proof: TransferProofSubmission) => {
    setErrorMsg(null);
    const dataUrl = PaymentHubService.getCachedProofImageDataUrl(proof);
    if (!dataUrl) {
      setErrorMsg('Foto bukti transfer tidak ditemukan pada node bukti.');
      return;
    }
    setProofImagePreviewUrl(dataUrl);
    setProofInspectionUrl(null);
    setProofViewMode('original');
    setPreviewProofMeta(proof);
  };

  const handleSwitchProofViewMode = async (mode: 'original' | 'contrast') => {
    setProofViewMode(mode);
    if (mode !== 'contrast' || proofInspectionUrl || !proofImagePreviewUrl) return;
    setLoadingInspection(true);
    try {
      const enhanced = await createEnhancedProofInspectionDataUrl(proofImagePreviewUrl);
      setProofInspectionUrl(enhanced);
    } catch {
      setProofInspectionUrl(proofImagePreviewUrl);
    } finally {
      setLoadingInspection(false);
    }
  };

  const setCardFeedback = (
    proofId: string | undefined,
    type: 'success' | 'error',
    message: string
  ) => {
    if (!proofId) return;
    setProofActionFeedback((prev) => ({ ...prev, [proofId]: { type, message } }));
    if (type === 'success') {
      setTimeout(() => {
        setProofActionFeedback((prev) => {
          if (prev[proofId]?.message !== message) return prev;
          const next = { ...prev };
          delete next[proofId];
          return next;
        });
      }, 4000);
    }
  };

  const handleReviewProof = async (
    proof: TransferProofSubmission,
    decision: 'approved' | 'rejected'
  ) => {
    const activeUser = FirebaseService.getCurrentUser() || currentUser;
    if (!shareToken) {
      const msg = 'Payment Hub belum aktif untuk sesi ini.';
      setErrorMsg(msg);
      setCardFeedback(proof.proofId, 'error', msg);
      return;
    }
    if (!activeUser || activeUser.isAnonymous) {
      const msg = 'Login Google pemilik diperlukan untuk meninjau bukti transfer.';
      setErrorMsg(msg);
      setCardFeedback(proof.proofId, 'error', msg);
      return;
    }
    setBusyAction(`rev_${proof.proofId}_${decision}`);
    setErrorMsg(null);
    setProofActionFeedback((prev) => {
      if (!prev[proof.proofId]) return prev;
      const next = { ...prev };
      delete next[proof.proofId];
      return next;
    });
    try {
      const updated = await PaymentHubService.reviewProof(
        activeUser.uid,
        shareToken,
        proof,
        decision
      );
      setProofs((prev) => prev.map((p) => (p.proofId === proof.proofId ? updated : p)));
      if (previewProofMeta?.proofId === proof.proofId) {
        setPreviewProofMeta(updated);
      }
      const okMsg =
        decision === 'approved'
          ? 'Bukti ditandai valid. Silakan klik Konfirmasi Lunas jika dana sudah masuk.'
          : 'Bukti ditolak.';
      showFeedback(okMsg);
      setCardFeedback(proof.proofId, 'success', okMsg);
    } catch (err: any) {
      const errText = err?.message || 'Gagal menyimpan review bukti.';
      setErrorMsg(errText);
      setCardFeedback(proof.proofId, 'error', errText);
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunAiVerification = async (
    proof: TransferProofSubmission,
    expectedAmount: number,
    trigger: 'manual_retry' | 'auto_sync' = 'manual_retry'
  ) => {
    const activeUser = FirebaseService.getCurrentUser() || currentUser;
    if (!shareToken || !activeUser || activeUser.isAnonymous) {
      setErrorMsg('Login Google pemilik diperlukan untuk menjalankan analisis AI.');
      return;
    }
    setBusyAction(`ai_${proof.proofId}`);
    setErrorMsg(null);
    try {
      const updated = await defaultAutoVerificationQueue.processSingleProof({
        proof,
        expectedAmount,
        allProofs: proofs,
        getLatestSession: () => latestSessionRef.current,
        trigger,
        onProofUpdated: (nextProof) => {
          setProofs((prev) => prev.map((p) => (p.proofId === nextProof.proofId ? nextProof : p)));
          if (previewProofMeta?.proofId === nextProof.proofId) {
            setPreviewProofMeta(nextProof);
          }
        },
        onSessionUpdated: (updatedSession) => {
          latestSessionRef.current = updatedSession;
          latestOnUpdateSessionRef.current(updatedSession);
        },
      });

      if (updated?.verificationReport?.autoApprovedApplied) {
        const tierMsg =
          updated.verificationReport.riskLevel === 'medium'
            ? 'Risiko Sedang (tanpa konflik kritis)'
            : 'Risiko Rendah';
        showFeedback(`Analisis AI selesai: ${tierMsg} — status otomatis diperbarui menjadi Lunas.`);
      } else {
        showFeedback('Analisis AI selesai. Silakan cek rincian kecocokan di bawah.');
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Gagal menjalankan analisis AI bukti transfer.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleExplicitOwnerConfirmPayment = async (
    memberId: string,
    nextStatus: PaymentStatus,
    proofId?: string
  ) => {
    if (!shareToken) {
      const msg = 'Payment Hub belum aktif untuk sesi ini.';
      setErrorMsg(msg);
      setCardFeedback(proofId, 'error', msg);
      return;
    }
    setBusyAction(`pay_${memberId}`);
    setErrorMsg(null);
    if (proofId) {
      setProofActionFeedback((prev) => {
        if (!prev[proofId]) return prev;
        const next = { ...prev };
        delete next[proofId];
        return next;
      });
    }
    try {
      const updatedSession = await PaymentHubService.confirmMemberPaymentStatus(
        latestSessionRef.current,
        memberId,
        nextStatus
      );
      latestSessionRef.current = updatedSession;
      latestOnUpdateSessionRef.current(updatedSession);
      const okMsg =
        nextStatus === 'manually_paid'
          ? 'Pembayaran anggota dikonfirmasi Lunas!'
          : 'Status pembayaran dikembalikan ke Belum Bayar.';
      showFeedback(okMsg);
      setCardFeedback(proofId, 'success', okMsg);
    } catch (err: any) {
      const errText = err?.message || 'Gagal mengonfirmasi status pembayaran.';
      setErrorMsg(errText);
      setCardFeedback(proofId, 'error', errText);
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyUrl = () => {
    if (!publicUrl) return;
    navigator.clipboard.writeText(publicUrl).catch(() => {});
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 1800);
  };

  const handleCopyPayerUrl = () => {
    if (!payerUrl) return;
    navigator.clipboard.writeText(payerUrl).catch(() => {});
    setCopiedPayerLink(true);
    setTimeout(() => setCopiedPayerLink(false), 1800);
  };

  const handleSharePayerUrl = async () => {
    if (!payerUrl) return;
    const shareTitle = `Payer Link (Khusus Penanggung Jawab) • ${session.name || 'Split Bill'}`;
    const shareText = `Berikut PAYER LINK khusus untuk Anda mengelola pembayaran & verifikasi bukti patungan ${session.name || 'Split Bill'}. Jangan bagikan link ini ke grup anggota lain:`;
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: shareTitle,
          text: shareText,
          url: payerUrl,
        });
        return;
      } catch (err: any) {
        if (err?.name === 'AbortError') {
          return;
        }
      }
    }
    try {
      await navigator.clipboard.writeText(payerUrl);
      setCopiedPayerLink(true);
      setTimeout(() => setCopiedPayerLink(false), 1800);
      showFeedback('Payer Link berhasil disalin ke clipboard!');
    } catch {
      handleCopyPayerUrl();
      showFeedback('Payer Link berhasil disalin!');
    }
  };

  const handleSharePublicUrl = async () => {
    if (!publicUrl) return;
    const shareTitle = `Member Link Payment Hub • ${session.name || 'Split Bill'}`;
    const shareText = `Berikut link Payment Hub untuk anggota patungan ${session.name || 'Split Bill'}. Buka link untuk cek rincian, metode pembayaran, dan upload bukti transfer:`;
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: shareTitle,
          text: shareText,
          url: publicUrl,
        });
        return;
      } catch (err: any) {
        if (err?.name === 'AbortError') {
          return;
        }
      }
    }
    try {
      await navigator.clipboard.writeText(publicUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
      showFeedback('Member Link berhasil disalin ke clipboard!');
    } catch {
      handleCopyUrl();
      showFeedback('Member Link berhasil disalin!');
    }
  };

  return (
    <div className="dialog-scrim fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-surface rounded-3xl max-w-2xl w-full p-5 sm:p-6 shadow-2xl space-y-5 my-auto max-h-[92vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-line pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-2xl bg-brand-soft border border-brand-line flex items-center justify-center text-brand-ink shrink-0">
              <Link2 className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-extrabold text-ink text-base">
                Payment Hub (Payer Link &amp; Member Link)
              </h3>
              <p className="text-xs text-muted">
                Bagikan Payer Link ke 1 penanggung jawab pembayaran dan Member Link ke seluruh anggota.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-muted hover:text-ink-soft rounded-xl hover:bg-raised-2 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {(errorMsg || warningMsg || successMsg) && (
          <div className="sticky top-0 z-20 space-y-2">
            {errorMsg && (
              <div className="p-3 rounded-xl bg-danger-soft border border-danger-line text-danger text-xs font-medium flex items-start justify-between gap-2">
                <div className="flex items-start gap-2 min-w-0">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span className="break-words">{errorMsg}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setErrorMsg(null)}
                  className="p-0.5 text-danger hover:text-danger rounded cursor-pointer shrink-0"
                  aria-label="Tutup pesan error"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {warningMsg && (
              <div className="p-3 rounded-xl bg-warn-soft border border-warn-line text-warn text-xs font-medium flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-warn" />
                <span className="break-words">{warningMsg}</span>
              </div>
            )}

            {successMsg && (
              <div className="p-3 rounded-xl bg-success-soft border border-success-line text-success text-xs font-semibold flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{successMsg}</span>
              </div>
            )}
          </div>
        )}

        {!currentUser ? (
          <div className="bg-raised rounded-2xl p-6 text-center space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-brand-soft text-brand-ink flex items-center justify-center mx-auto">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <h4 className="font-extrabold text-ink text-sm">
              Login Google Diperlukan untuk Pemilik
            </h4>
            <p className="text-xs text-muted max-w-md mx-auto leading-relaxed">
              Pengunjung link Payment Hub tidak perlu login, tetapi Anda sebagai pemilik perlu login Google agar hanya Anda yang dapat mengelola link, membaca bukti transfer, dan mengonfirmasi status Lunas.
            </p>
            <button
              type="button"
              onClick={() => {
                onClose();
                onRequestGoogleLogin();
              }}
              className="px-4 py-2.5 bg-brand hover:bg-card text-white text-xs font-bold rounded-full inline-flex items-center gap-2"
            >
              <LogIn className="w-4 h-4" />
              <span>Masuk dengan Google</span>
            </button>
          </div>
        ) : !shareToken ? (
          <>
            <div className="bg-brand-soft border border-brand-line rounded-2xl p-5 space-y-4 text-center">
              <div className="space-y-1">
                <h4 className="font-extrabold text-ink text-base">
                  Siapkan Link Payment Hub untuk Sesi Ini
                </h4>
                <p className="text-xs text-ink-soft max-w-md mx-auto">
                  Semua anggota ({memberBills.length} orang), rincian item, foto struk, QRIS, dan rekening tujuan sesi ini akan tersedia dalam satu link publik yang aman.
                </p>
              </div>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={handlePublishOrSync}
                className="px-5 py-2.5 bg-brand hover:bg-card disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold rounded-full inline-flex items-center gap-2"
              >
                {busyAction === 'publish' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Link2 className="w-4 h-4" />
                )}
                <span>
                  {busyAction === 'publish'
                    ? publishStage || 'Mengaktifkan Payment Hub...'
                    : 'Aktifkan & Buat Link Payment Hub'}
                </span>
              </button>
            </div>

            {(session.receipts || []).length > 0 && (
              <div className="bg-raised rounded-2xl p-4 space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div>
                    <h4 className="text-xs font-extrabold text-ink-soft flex items-center gap-1.5">
                      <FileText className="w-3.5 h-3.5 text-ink-soft" />
                      <span>Status Foto Struk Tagihan ({session.receipts.length})</span>
                    </h4>
                    <p className="text-xs text-muted">
                      Foto struk tersinkron otomatis ke cloud agar bisa diakses di iPad, Payer Link, dan Member Link.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {receiptSyncItems.some((i) => i.status === 'local_ready') && (
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={handleForceSyncOwnerReceipts}
                        className="px-2.5 py-1 bg-raised-2 hover:bg-raised-2 disabled:opacity-50 text-white text-xs font-bold rounded-lg inline-flex items-center gap-1 cursor-pointer"
                      >
                        {busyAction === 'sync_receipts' ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Upload className="w-3 h-3" />
                        )}
                        <span>Sync ke Cloud</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={inspectingReceipts}
                      onClick={() => void loadReceiptSyncInspection()}
                      className="text-xs font-bold text-brand-ink hover:underline flex items-center gap-1 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${inspectingReceipts ? 'animate-spin' : ''}`} />
                      <span>Periksa Ulang</span>
                    </button>
                  </div>
                </div>

                {receiptInspectWarning && (
                  <div className="p-2.5 rounded-xl bg-warn-soft border border-warn-line text-xs text-warn font-medium">
                    {receiptInspectWarning}
                  </div>
                )}

                {receiptSyncItems.some((i) => i.status === 'missing_cloud_and_local') && (
                  <div className="p-2.5 rounded-xl bg-danger-soft border border-danger-line text-xs text-danger leading-relaxed">
                    <strong>Perhatian:</strong> Ada foto struk yang belum tersinkron ke cloud dari perangkat asal. Buka NanSplit di perangkat yang mengunggah foto tersebut dalam kondisi online, atau buka &quot;Lihat Foto&quot; untuk unggah ulang sebelum mengaktifkan Payment Hub.
                  </div>
                )}

                <div className="space-y-2">
                  {(session.receipts || []).map((rec, idx) => {
                    const item = receiptSyncItems.find((x) => x.receiptId === rec.id);
                    const statusBadge =
                      !item || inspectingReceipts
                        ? {
                            label: 'Memeriksa...',
                            cls: 'bg-raised text-ink-soft',
                          }
                        : item.status === 'synced_cloud'
                          ? {
                              label: 'Tersedia di Cloud',
                              cls: 'bg-success-soft text-success border-success-line',
                            }
                          : item.status === 'local_ready'
                            ? {
                                label: 'Siap di Perangkat Ini',
                                cls: 'bg-raised text-ink-soft',
                              }
                            : item.status === 'missing_cloud_and_local'
                              ? {
                                  label: 'Belum Tersinkron dari Perangkat Asal',
                                  cls: 'bg-danger-soft text-danger border-danger-line',
                                }
                              : item.status === 'offline_or_unauth'
                                ? {
                                    label: 'Butuh Login Google',
                                    cls: 'bg-warn-soft text-warn border-warn-line',
                                  }
                                : {
                                    label: 'Tanpa Foto',
                                    cls: 'bg-raised text-muted',
                                  };

                    return (
                      <div
                        key={rec.id || idx}
                        className="bg-surface rounded-xl px-3 py-2.5 flex items-center justify-between gap-2.5 flex-wrap"
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <ManageHubReceiptThumb
                            ownerUid={
                              currentUser && !currentUser.isAnonymous
                                ? currentUser.uid
                                : session.userId
                            }
                            sessionId={session.id}
                            receipt={rec}
                            receiptIndex={idx}
                            refreshNonce={thumbRefreshNonce}
                            onClick={() => setViewingReceiptInHubModal({ receipt: rec, index: idx })}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-xs font-bold text-ink truncate">
                                {rec.name || rec.merchantName || `Struk ${idx + 1}`}
                              </span>
                              <span
                                className={`text-xs font-bold px-2 py-0.5 rounded border inline-flex items-center gap-1 ${statusBadge.cls}`}
                              >
                                {item?.status === 'synced_cloud' && <CloudCheck className="w-3 h-3" />}
                                <span>{statusBadge.label}</span>
                              </span>
                            </div>
                            <p className="text-xs text-muted mt-0.5">
                              {rec.date} • {formatCurrency(rec.grandTotal || 0, session.currency)}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setViewingReceiptInHubModal({ receipt: rec, index: idx })}
                          className="px-2.5 py-1.5 bg-raised hover:bg-raised text-ink-soft rounded-lg text-xs font-bold inline-flex items-center gap-1 shrink-0 cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Lihat Foto</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        ) : (
          <>
            {/* Link Controls */}
            <div className="bg-raised rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    className={`text-xs font-extrabold px-2 py-0.5 rounded-md ${
                      isActive
                        ? 'bg-success-soft text-success border border-success-line'
                        : 'bg-raised-2 text-ink-soft'
                    }`}
                  >
                    {isActive ? 'Link Aktif' : 'Link Nonaktif'}
                  </span>
                  {isClosed && (
                    <span className="text-xs font-extrabold px-2 py-0.5 rounded-md bg-warn-soft text-warn border border-warn-line inline-flex items-center gap-1">
                      <Lock className="w-2.5 h-2.5" />
                      <span>Ditutup (Final)</span>
                    </span>
                  )}
                  <span className="text-xs text-muted">
                    Token unik {shareToken.length} karakter
                  </span>
                </div>

                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    disabled={busyAction === 'close_toggle'}
                    onClick={handleToggleClosed}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors flex items-center gap-1 cursor-pointer ${
                      isClosed
                        ? 'bg-brand border-brand text-white hover:bg-card'
                        : 'bg-surface text-ink hover:bg-raised-2'
                    }`}
                    title={
                      isClosed
                        ? 'Buka kembali penerimaan bukti transfer'
                        : 'Tutup tagihan (simpan ringkasan final & blokir upload bukti baru)'
                    }
                  >
                    {isClosed ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                    <span>{isClosed ? 'Buka Kembali' : 'Tutup Tagihan'}</span>
                  </button>
                </div>
              </div>

              {/* PAYER LINK CARD (1 Penanggung Jawab Pembayaran) */}
              <div className="bg-warn-soft border border-warn-line rounded-2xl p-3.5 space-y-2.5">
                <div className="flex items-start justify-between gap-2 flex-wrap">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="inline-flex items-center gap-1 text-xs font-extrabold px-2 py-0.5 rounded-md bg-warn-soft text-warn">
                        <Crown className="w-3 h-3" />
                        <span>PAYER LINK</span>
                      </span>
                      <span className="text-xs font-bold text-warn">
                        Khusus 1 Penanggung Jawab Pembayaran
                      </span>
                    </div>
                    <p className="text-xs text-warn leading-relaxed">
                      Akses penuh kelola pelunasan, review semua bukti transfer, analisa AI, metode QRIS/rekening, dan tutup sesi. <strong>Jangan bagikan ke grup anggota.</strong>
                    </p>
                  </div>
                </div>

                {payerUrl ? (
                  <>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        readOnly
                        value={payerUrl}
                        aria-label="Payer Link"
                        className="flex-1 bg-surface border border-warn-line rounded-xl px-3 py-2 text-xs text-ink select-all"
                      />
                      <button
                        type="button"
                        onClick={handleCopyPayerUrl}
                        className="px-3 py-2 bg-warn-strong hover:bg-warn-strong text-white text-xs font-bold rounded-full flex items-center gap-1 shrink-0 cursor-pointer"
                      >
                        {copiedPayerLink ? (
                          <Check className="w-3.5 h-3.5" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        <span>{copiedPayerLink ? 'Tersalin' : 'Salin'}</span>
                      </button>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={handleSharePayerUrl}
                        className="px-3 py-1.5 bg-warn-strong hover:bg-warn-strong text-white text-xs font-bold rounded-full flex items-center gap-1.5 transition-colors cursor-pointer"
                      >
                        <Share2 className="w-3.5 h-3.5" />
                        <span>Bagikan Payer Link</span>
                      </button>
                      <a
                        href={payerUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => setOpenedNewTabHint(true)}
                        className="px-3 py-1.5 bg-surface border border-warn-line hover:bg-warn-soft text-warn text-xs font-semibold rounded-xl inline-flex items-center gap-1 transition-colors"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>Buka Mode Payer</span>
                      </a>
                    </div>
                  </>
                ) : (
                  <div className="bg-surface border border-warn-line rounded-xl p-3 flex items-center justify-between gap-3 flex-wrap">
                    <span className="text-xs text-warn">
                      Bill lama ini belum memiliki kunci Payer Link. Aktifkan sekarang tanpa mengubah Member Link yang sudah ada.
                    </span>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={handlePublishOrSync}
                      className="px-3 py-1.5 bg-warn-strong hover:bg-warn-strong disabled:opacity-50 text-white text-xs font-bold rounded-full inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                    >
                      {busyAction === 'publish' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Crown className="w-3.5 h-3.5" />
                      )}
                      <span>Aktifkan Payer Link</span>
                    </button>
                  </div>
                )}
              </div>

              {/* MEMBER LINK CARD (Seluruh Anggota) */}
              <div className="bg-surface rounded-2xl p-3.5 space-y-2.5">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="inline-flex items-center gap-1 text-xs font-extrabold px-2 py-0.5 rounded-md bg-brand-soft text-brand-ink">
                      <Link2 className="w-3 h-3" />
                      <span>MEMBER LINK</span>
                    </span>
                    <span className="text-xs font-bold text-ink-soft">
                      Dibagikan ke Seluruh Anggota
                    </span>
                  </div>
                  <p className="text-xs text-muted leading-relaxed">
                    Untuk melihat rincian belanja pribadi, QRIS/rekening pembayaran, serta upload dan memantau bukti transfer masing-masing.
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={publicUrl}
                    aria-label="Member Link"
                    className="flex-1 bg-raised rounded-xl px-3 py-2 text-xs text-ink-soft select-all"
                  />
                  <button
                    type="button"
                    onClick={handleCopyUrl}
                    className="px-3 py-2 bg-brand hover:bg-card text-white text-xs font-bold rounded-full flex items-center gap-1 shrink-0 cursor-pointer"
                  >
                    {copiedLink ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedLink ? 'Tersalin' : 'Salin'}</span>
                  </button>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={handleSharePublicUrl}
                    className="px-3 py-1.5 bg-brand hover:bg-card text-white text-xs font-bold rounded-full flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    <span>Bagikan Member Link</span>
                  </button>

                  {publicUrl ? (
                    <a
                      href={publicUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setOpenedNewTabHint(true)}
                      className="px-3 py-1.5 bg-surface hover:bg-raised-2 text-ink-soft text-xs font-semibold rounded-xl inline-flex items-center gap-1 transition-colors"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Buka Tampilan Anggota</span>
                    </a>
                  ) : (
                    <button
                      type="button"
                      disabled
                      className="px-3 py-1.5 bg-raised text-muted text-xs font-semibold rounded-xl inline-flex items-center gap-1 cursor-not-allowed"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Buka Tampilan Anggota</span>
                    </button>
                  )}
                </div>
              </div>

              {originStatus?.isDevPreviewHost && originStatus.isSuggestedPublicOriginLive && (
                <div className="p-2.5 rounded-xl bg-brand-soft border border-brand-line text-brand-ink text-xs leading-relaxed">
                  <strong>Tautan Publik Independen:</strong> Kedua link di atas langsung membuka Payment Hub publik (<span className="">{originStatus.suggestedPublicOrigin}</span>) tanpa login Google.
                </div>
              )}

              {originStatus?.isDevPreviewHost && !originStatus.isSuggestedPublicOriginLive && (
                <div className="p-2.5 rounded-xl bg-warn-soft border border-warn-line text-warn text-xs leading-relaxed">
                  <strong>Info Preview Privat (`ais-dev`):</strong> URL preview editor AI Studio meminta login Google jika dibuka teman Anda. Gunakan origin Payment Hub publik di Vercel untuk akses tanpa login.
                </div>
              )}

              {isClosed && (
                <div className="p-2.5 rounded-xl bg-warn-soft border border-warn-line text-warn text-xs leading-relaxed">
                  <strong>Mode Tagihan Ditutup:</strong> Pengunjung tetap bisa membuka tautan untuk melihat ringkasan final &amp; riwayat pelunasan, namun upload bukti transfer baru diblokir. Menghapus tagihan akan otomatis menonaktifkan tautan ini.
                </div>
              )}

              {openedNewTabHint && publicUrl && (
                <div className="p-2.5 rounded-xl bg-raised text-xs text-ink-soft flex items-center justify-between gap-2 flex-wrap">
                  <span>
                    Tampilan publik dibuka di tab baru. Jika tab baru terblokir, salin URL-nya langsung.
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyUrl}
                    className="font-bold text-brand-ink hover:underline shrink-0 flex items-center gap-1"
                  >
                    <Copy className="w-3 h-3" />
                    <span>{copiedLink ? 'Tersalin' : 'Salin Member Link'}</span>
                  </button>
                </div>
              )}
            </div>

            {/* Receipt Photos & Cross-Device Cloud Sync Status */}
            {(session.receipts || []).length > 0 && (
              <div className="bg-raised rounded-2xl p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div>
                    <h4 className="text-xs font-extrabold text-ink-soft flex items-center gap-1.5">
                      <FileText className="w-3.5 h-3.5 text-ink-soft" />
                      <span>Struk Hasil Scan Tagihan ({session.receipts.length})</span>
                    </h4>
                    <p className="text-xs text-muted">
                      Hanya hasil scan final yang tampil di Payment Hub. Foto asli tetap tersimpan aman di arsip internal pemilik.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {receiptSyncItems.some((i) => i.needsHubSync) && (
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => void runHubReceiptRepair()}
                        className="px-2.5 py-1 bg-raised-2 hover:bg-raised-2 disabled:opacity-50 text-white text-xs font-bold rounded-lg inline-flex items-center gap-1 cursor-pointer"
                      >
                        {busyAction === 'sync_hub_receipts' || busyAction === 'sync_receipts' ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Upload className="w-3 h-3" />
                        )}
                        <span>Sync Foto ke Hub</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={inspectingReceipts}
                      onClick={() => {
                        setThumbRefreshNonce((n) => n + 1);
                        void loadReceiptSyncInspection();
                      }}
                      className="text-xs font-bold text-brand-ink hover:underline flex items-center gap-1 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${inspectingReceipts ? 'animate-spin' : ''}`} />
                      <span>Cek Foto</span>
                    </button>
                  </div>
                </div>

                {receiptInspectWarning && (
                  <div className="p-2.5 rounded-xl bg-warn-soft border border-warn-line text-xs text-warn font-medium">
                    {receiptInspectWarning}
                  </div>
                )}

                <div className="space-y-2">
                  {(session.receipts || []).map((rec, idx) => {
                    const item = receiptSyncItems.find((x) => x.receiptId === rec.id);
                    const statusBadge =
                      !item || inspectingReceipts || busyAction === 'sync_hub_receipts'
                        ? {
                            label:
                              busyAction === 'sync_hub_receipts'
                                ? 'Menyinkronkan ke Hub...'
                                : 'Memeriksa...',
                            cls: 'bg-raised text-ink-soft',
                          }
                        : !isReceiptProcessedScanEligible(rec)
                          ? {
                              label: 'Belum Ada Hasil Scan',
                              cls: 'bg-warn-soft text-warn border-warn-line',
                            }
                          : item.hasHubPrimary && !item.needsHubSync
                            ? {
                                label: 'Tampil di Hub',
                                cls: 'bg-success-soft text-success border-success-line',
                              }
                            : item.needsHubSync || item.status === 'local_ready'
                              ? {
                                  label: 'Perlu Sync ke Hub',
                                  cls: 'bg-raised text-ink-soft',
                                }
                              : item.status === 'synced_cloud'
                                ? {
                                    label: 'Tersedia di Cloud',
                                    cls: 'bg-success-soft text-success border-success-line',
                                  }
                                : item.status === 'missing_cloud_and_local'
                                  ? {
                                      label: 'Belum Tersinkron dari Perangkat Asal',
                                      cls: 'bg-danger-soft text-danger border-danger-line',
                                    }
                                  : item.status === 'offline_or_unauth'
                                    ? {
                                        label: 'Butuh Login Google',
                                        cls: 'bg-warn-soft text-warn border-warn-line',
                                      }
                                    : {
                                        label: 'Tanpa Foto',
                                        cls: 'bg-raised text-muted',
                                      };
                    return (
                      <div
                        key={rec.id || idx}
                        className="bg-surface rounded-xl px-3 py-2 flex items-center justify-between gap-2.5 flex-wrap"
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <ManageHubReceiptThumb
                            ownerUid={
                              currentUser && !currentUser.isAnonymous
                                ? currentUser.uid
                                : session.userId
                            }
                            sessionId={session.id}
                            receipt={rec}
                            receiptIndex={idx}
                            shareToken={shareToken}
                            refreshNonce={thumbRefreshNonce}
                            onClick={() => setViewingReceiptInHubModal({ receipt: rec, index: idx })}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-xs font-bold text-ink truncate">
                                {rec.name || rec.merchantName || `Struk ${idx + 1}`}
                              </span>
                              <span
                                className={`text-xs font-bold px-2 py-0.5 rounded border inline-flex items-center gap-1 ${statusBadge.cls}`}
                              >
                                {(item?.hasHubPrimary || item?.status === 'synced_cloud') &&
                                  !item?.needsHubSync && <CloudCheck className="w-3 h-3" />}
                                <span>{statusBadge.label}</span>
                              </span>
                            </div>
                            <p className="text-xs text-muted">
                              {rec.date} • {formatCurrency(rec.grandTotal || 0, session.currency)}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setViewingReceiptInHubModal({ receipt: rec, index: idx })}
                          className="px-2.5 py-1.5 bg-raised hover:bg-raised text-ink-soft rounded-lg text-xs font-bold inline-flex items-center gap-1 shrink-0 cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Lihat Foto</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Incoming Proofs Review Section */}
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <h4 className="text-xs font-extrabold text-ink-soft">
                    Bukti Transfer Masuk ({proofs.length})
                  </h4>
                  <p className="text-xs text-muted">
                    AI otomatis memverifikasi bukti masuk. Risiko Rendah &amp; Risiko Sedang (tanpa konflik kritis) otomatis Lunas; Risiko Tinggi atau data belum lengkap ditahan untuk review pemilik.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => loadProofs(shareToken)}
                  disabled={loadingProofs}
                  className="text-xs font-bold text-brand-ink hover:underline flex items-center gap-1"
                >
                  <RefreshCw className={`w-3 h-3 ${loadingProofs ? 'animate-spin' : ''}`} />
                  <span>Muat Ulang</span>
                </button>
              </div>

              {proofs.length > 0 && (() => {
                let analyzingCount = 0;
                let autoApprovedCount = 0;
                let manualReviewCount = 0;
                let failedAiCount = 0;

                for (const p of proofs) {
                  const memberRowForCount = memberBills.find((m) => m.memberId === p.memberId);
                  const isManualRetrying = busyAction === `ai_${p.proofId}`;
                  const isQueueAnalyzing = Boolean(
                    isManualRetrying ||
                      (currentUser &&
                        defaultAutoVerificationQueue.isAnalyzing(currentUser.uid, shareToken, p.proofId))
                  );
                  const lifecycle = resolveProofVerificationLifecycle({
                    proof: p,
                    memberPaymentStatus: memberRowForCount?.paymentStatus || 'unpaid',
                    isPayer: Boolean(memberRowForCount?.isPayer),
                    isQueueAnalyzing,
                  });
                  if (lifecycle.status === 'ANALYZING' || isManualRetrying) {
                    analyzingCount += 1;
                  } else if (lifecycle.status === 'AUTO_PAID' && p.verificationReport) {
                    autoApprovedCount += 1;
                  } else if (lifecycle.status === 'PENDING_OWNER_REVIEW' && p.status !== 'rejected') {
                    manualReviewCount += 1;
                  } else if (lifecycle.status === 'FAILED') {
                    failedAiCount += 1;
                  }
                }

                return (
                  <div className="flex flex-wrap items-center gap-1.5 text-xs bg-raised rounded-xl px-3 py-2">
                    {analyzingCount > 0 && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-brand-soft text-brand-ink font-bold">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        {analyzingCount} sedang dianalisis AI
                      </span>
                    )}
                    {autoApprovedCount > 0 && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-success-soft text-success font-bold">
                        <ShieldCheck className="w-3 h-3" />
                        {autoApprovedCount} Auto-Lunas
                      </span>
                    )}
                    {manualReviewCount > 0 && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-warn-soft text-warn font-bold">
                        <Clock className="w-3 h-3" />
                        {manualReviewCount} Perlu Review Pemilik
                      </span>
                    )}
                    {failedAiCount > 0 && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-danger-soft text-danger font-bold">
                        <AlertCircle className="w-3 h-3" />
                        {failedAiCount} Gagal Analisis (Bisa Coba Lagi)
                      </span>
                    )}
                    {analyzingCount === 0 && autoApprovedCount === 0 && manualReviewCount === 0 && failedAiCount === 0 && (
                      <span className="text-ink-soft font-medium">
                        Memantau bukti transfer masuk secara otomatis...
                      </span>
                    )}
                  </div>
                );
              })()}

              {proofsError && (
                <div className="p-3 rounded-xl bg-warn-soft border border-warn-line text-warn text-xs flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-warn" />
                  <span className="break-words">{proofsError}</span>
                </div>
              )}

              {loadingProofs ? (
                <div className="p-6 text-center text-xs text-muted">
                  <Loader2 className="w-5 h-5 animate-spin mx-auto mb-1 text-brand-ink" />
                  Memuat bukti transfer...
                </div>
              ) : proofs.length === 0 ? (
                <div className="p-4 rounded-2xl bg-raised text-xs text-muted text-center">
                  Belum ada bukti transfer yang diunggah pengunjung melalui Payment Hub.
                </div>
              ) : (
                <div className="space-y-3">
                  {proofs.slice(0, visibleProofCount).map((proof) => {
                    const memberRow = memberBills.find((m) => m.memberId === proof.memberId);
                    const memberPaid = memberRow?.paymentStatus === 'manually_paid' || memberRow?.isPayer;
                    const expectedAmount = memberRow?.finalTotal || 0;
                    const duplicateHashSiblings = proofs.filter(
                      (p) =>
                        p.proofId !== proof.proofId &&
                        p.payloadSha256 &&
                        p.payloadSha256 === proof.payloadSha256
                    );
                    const report: ProofVerificationReport | null = proof.verificationReport || null;
                    const isManualRetrying = busyAction === `ai_${proof.proofId}`;
                    const isQueueAnalyzing = Boolean(
                      currentUser &&
                        defaultAutoVerificationQueue.isAnalyzing(currentUser.uid, shareToken, proof.proofId)
                    );
                    const lifecycle = resolveProofVerificationLifecycle({
                      proof,
                      memberPaymentStatus: memberRow?.paymentStatus || 'unpaid',
                      isPayer: Boolean(memberRow?.isPayer),
                      isQueueAnalyzing,
                    });
                    const isAnalyzingThis = Boolean(
                      isManualRetrying || (lifecycle.isAnalyzing && !lifecycle.isFinal)
                    );
                    const hasAiFailure = lifecycle.isFailed && !isManualRetrying;
                    const riskLevel =
                      report?.riskLevel ||
                      (report?.verdict === 'high_fraud_risk'
                        ? 'high'
                        : report?.verdict === 'likely_valid'
                          ? 'low'
                          : 'medium');
                    const isAutoLunas = Boolean(
                      report &&
                        (report.autoApprovedApplied ||
                          lifecycle.status === 'AUTO_PAID' ||
                          report.decision === 'auto_approved_lunas')
                    );
                    const fieldEvaluations =
                      report?.fieldEvaluations && report.fieldEvaluations.length > 0
                        ? report.fieldEvaluations
                        : report
                          ? [
                              ...report.matchedFields.map((m) => ({ ...m, state: m.state || ('MATCH' as FieldMatchState) })),
                              ...report.mismatchedFields.map((m) => ({
                                ...m,
                                state: m.state || ('MISMATCH' as FieldMatchState),
                              })),
                              ...(report.notAvailableFields || []).map((m) => ({
                                ...m,
                                state: m.state || ('NOT AVAILABLE' as FieldMatchState),
                              })),
                            ]
                          : [];
                    const ocrExpanded = Boolean(expandedOcrProofIds[proof.proofId]);
                    const historyExpanded = Boolean(expandedHistoryProofIds[proof.proofId]);

                    return (
                      <div
                        key={proof.proofId}
                        className="p-3.5 rounded-2xl bg-surface space-y-2.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-bold text-sm text-ink">
                                {proof.memberName}
                              </span>
                              <span
                                className={`text-xs font-bold px-2 py-0.5 rounded ${
                                  proof.status === 'approved'
                                    ? 'bg-success-soft text-success'
                                    : proof.status === 'rejected'
                                      ? 'bg-danger-soft text-danger'
                                      : 'bg-warn-soft text-warn'
                                }`}
                              >
                                {proof.status === 'approved'
                                  ? 'Bukti Valid'
                                  : proof.status === 'rejected'
                                    ? 'Bukti Ditolak'
                                    : 'Menunggu Review'}
                              </span>
                              <span
                                className={`text-xs font-bold px-2 py-0.5 rounded ${
                                  memberPaid
                                    ? 'bg-success-soft text-success border border-success-line'
                                    : 'bg-raised text-ink-soft'
                                }`}
                              >
                                Tagihan: {memberPaid ? 'Lunas' : 'Belum Lunas'}
                              </span>
                              {report &&
                                (report.autoApprovedApplied ||
                                  (proof.status === 'approved' && report.decision === 'auto_approved_lunas')) && (
                                  <span className="text-xs font-extrabold px-2 py-0.5 rounded bg-success-strong text-white inline-flex items-center gap-1">
                                    <Sparkles className="w-2.5 h-2.5" />
                                    Auto-Lunas AI
                                  </span>
                                )}
                            </div>
                            <div className="text-xs text-muted">
                              {new Date(proof.submittedAt).toLocaleString('id-ID')} •{' '}
                              {Math.round(proof.sizeBytes / 1024)} KB • Tagihan:{' '}
                              <span className="font-semibold text-ink-soft">
                                {formatCurrency(expectedAmount, session.currency)}
                              </span>
                              {proof.senderNote ? ` • "${proof.senderNote}"` : ''}
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={busyAction === `img_${proof.proofId}`}
                            onClick={() => handleViewProofImage(proof)}
                            className="px-3 py-1.5 bg-raised hover:bg-raised-2 text-ink text-xs font-bold rounded-xl flex items-center gap-1.5 shrink-0"
                          >
                            {busyAction === `img_${proof.proofId}` ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Eye className="w-3.5 h-3.5" />
                            )}
                            <span>Lihat Foto</span>
                          </button>
                        </div>

                        {/* Live Auto-Analysis Progress Indicator */}
                        {lifecycle.isAnalyzing && proof.aiJobState === 'retrying_auto' ? (
                          <div className="p-2.5 rounded-xl bg-warn-soft border border-warn-line text-warn text-xs flex items-center gap-2">
                            <Loader2 className="w-4 h-4 animate-spin text-warn shrink-0" />
                            <span className="font-semibold">
                              Layanan AI sedang sibuk, mencoba kembali otomatis...
                              {proof.aiRetryCount ? ` (Percobaan ${proof.aiRetryCount}/3)` : ''}
                            </span>
                          </div>
                        ) : isAnalyzingThis || lifecycle.isAnalyzing ? (
                          <div className="p-2.5 rounded-xl bg-brand-soft border border-brand-line text-brand-ink text-xs flex items-center gap-2">
                            <Loader2 className="w-4 h-4 animate-spin text-brand-ink shrink-0" />
                            <span className="font-semibold">
                              Menganalisis bukti pembayaran...
                            </span>
                          </div>
                        ) : null}

                        {/* Error banner with explicit retry button */}
                        {(hasAiFailure ||
                          (!report &&
                            (proof.aiJobState === 'pending_reanalysis' ||
                              lifecycle.needsManualReview))) &&
                        !(lifecycle.isAnalyzing && proof.aiJobState === 'retrying_auto') &&
                        !isAnalyzingThis && (
                          <div className="p-2.5 rounded-xl bg-warn-soft border border-warn-line text-warn text-xs flex items-center justify-between gap-2 flex-wrap">
                            <div className="flex items-start gap-2 min-w-0">
                              <Clock className="w-4 h-4 text-warn shrink-0 mt-0.5" />
                              <div>
                                <span className="font-bold">Menunggu analisis ulang: </span>
                                <span className="break-words">
                                  {proof.aiLastError ||
                                    'Layanan analisis sedang sibuk atau koneksi terputus. Silakan coba lagi.'}
                                </span>
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={isAnalyzingThis}
                              onClick={() => handleRunAiVerification(proof, expectedAmount, 'manual_retry')}
                              className="px-2.5 py-1 bg-brand hover:bg-card text-white text-xs font-bold rounded-lg flex items-center gap-1 shrink-0 cursor-pointer"
                            >
                              <RefreshCw className="w-3 h-3" />
                              <span>Coba Lagi Analisis</span>
                            </button>
                          </div>
                        )}

                        {/* Instant client-side SHA-256 duplicate alert */}
                        {duplicateHashSiblings.length > 0 && (
                          <div className="p-2.5 rounded-xl bg-danger-soft border border-danger-line text-danger text-xs flex items-start gap-2">
                            <ShieldAlert className="w-4 h-4 text-danger shrink-0 mt-0.5" />
                            <div>
                              <span className="font-extrabold">Peringatan Duplikat Gambar (SHA-256):</span>{' '}
                              <span>
                                File gambar identik juga diunggah pada {duplicateHashSiblings.length} bukti lain (
                                {duplicateHashSiblings.map((d) => d.memberName).join(', ')}).
                              </span>
                            </div>
                          </div>
                        )}

                        {/* Full Structured AI Verification Report */}
                        {report ? (
                          <div
                            className={`p-3 rounded-xl border space-y-2.5 text-xs ${
                              riskLevel === 'high'
                                ? 'bg-danger-soft border-danger-line'
                                : riskLevel === 'medium'
                                  ? 'bg-warn-soft border-warn-line'
                                  : 'bg-success-soft border-success-line'
                            }`}
                          >
                            {/* Decision Tier Header + Re-analyze */}
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <div className="flex items-center gap-2 flex-wrap">
                                {riskLevel === 'high' ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-danger-strong text-white font-extrabold text-xs">
                                    <ShieldAlert className="w-3.5 h-3.5" />
                                    Risiko Tinggi • Review Ketat Pemilik
                                  </span>
                                ) : riskLevel === 'medium' ? (
                                  isAutoLunas ? (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-success-strong text-white font-extrabold text-xs">
                                      <ShieldCheck className="w-3.5 h-3.5" />
                                      Risiko Sedang • Otomatis Lunas
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-warn-strong text-white font-extrabold text-xs">
                                      <AlertTriangle className="w-3.5 h-3.5" />
                                      Risiko Sedang • Menunggu Verifikasi
                                    </span>
                                  )
                                ) : (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-success-strong text-white font-extrabold text-xs">
                                    <ShieldCheck className="w-3.5 h-3.5" />
                                    {isAutoLunas ? 'Risiko Rendah • Otomatis Lunas' : 'Risiko Rendah • Kemungkinan Sesuai'}
                                  </span>
                                )}
                                <span className="text-xs font-bold text-ink-soft">
                                  Risiko: {report.riskScore}% • OCR: {report.confidenceScore}%
                                </span>
                              </div>

                              <button
                                type="button"
                                disabled={isAnalyzingThis}
                                onClick={() => handleRunAiVerification(proof, expectedAmount, 'manual_retry')}
                                className="text-xs font-bold text-brand-ink hover:underline flex items-center gap-1"
                              >
                                <RefreshCw className={`w-3 h-3 ${isAnalyzingThis ? 'animate-spin' : ''}`} />
                                <span>Analisa Ulang</span>
                              </button>
                            </div>

                            {/* Explainable Decision Rationale */}
                            {report.decisionReason && (
                              <div className="bg-base/90 rounded-lg px-2.5 py-2 border border-line text-xs text-ink leading-relaxed">
                                <span className="font-extrabold text-ink">Keputusan AI: </span>
                                {report.decisionReason}
                              </div>
                            )}

                            {/* Separate Risk & OCR Confidence Score Bars */}
                            <div className="grid grid-cols-2 gap-2">
                              <div className="bg-base/90 rounded-lg p-2 border border-line">
                                <div className="flex justify-between text-xs font-bold text-ink-soft mb-1">
                                  <span>
                                    Skor Risiko ({riskLevel === 'high' ? 'Tinggi' : riskLevel === 'medium' ? 'Sedang' : 'Rendah'})
                                  </span>
                                  <span>{report.riskScore}/100</span>
                                </div>
                                <div className="w-full bg-raised-2 h-1.5 rounded-full overflow-hidden">
                                  <div
                                    className={`h-full ${
                                      riskLevel === 'high'
                                        ? 'bg-danger-strong'
                                        : riskLevel === 'medium'
                                          ? 'bg-warn-strong'
                                          : 'bg-success-strong'
                                    }`}
                                    style={{ width: `${report.riskScore}%` }}
                                  />
                                </div>
                              </div>
                              <div className="bg-base/90 rounded-lg p-2 border border-line">
                                <div className="flex justify-between text-xs font-bold text-ink-soft mb-1">
                                  <span>Keyakinan Baca OCR</span>
                                  <span>{report.confidenceScore}/100</span>
                                </div>
                                <div className="w-full bg-raised-2 h-1.5 rounded-full overflow-hidden">
                                  <div
                                    className="h-full bg-brand"
                                    style={{ width: `${report.confidenceScore}%` }}
                                  />
                                </div>
                              </div>
                            </div>

                            {/* Complete Multi-Field Extracted Transaction Grid */}
                            <div className="bg-base/90 rounded-lg p-2.5 border border-line space-y-2">
                              <div className="text-xs font-extrabold text-muted">
                                Detail Ekstraksi Bukti (Tanpa Fabrikasi)
                              </div>
                              <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-2 text-xs">
                                <div>
                                  <div className="text-muted font-semibold">Nominal Pokok</div>
                                  <div className="font-extrabold text-ink">
                                    {(report.extracted.transactionAmount ?? report.extracted.detectedAmount) != null
                                      ? formatCurrency(
                                          (report.extracted.transactionAmount ?? report.extracted.detectedAmount)!,
                                          report.extracted.currency || session.currency
                                        )
                                      : 'Tidak terbaca'}
                                  </div>
                                </div>
                                <div>
                                  <div className="text-muted font-semibold">Biaya Admin / Total</div>
                                  <div className="font-semibold text-ink">
                                    {report.extracted.adminFee != null
                                      ? `+${formatCurrency(
                                          report.extracted.adminFee,
                                          report.extracted.currency || session.currency
                                        )}`
                                      : '—'}
                                    {report.extracted.totalAmount != null
                                      ? ` • Total ${formatCurrency(
                                          report.extracted.totalAmount,
                                          report.extracted.currency || session.currency
                                        )}`
                                      : ''}
                                  </div>
                                </div>
                                <div>
                                  <div className="text-muted font-semibold">Metode / Kanal</div>
                                  <div className="font-bold text-ink truncate">
                                    {report.extracted.paymentMethod || 'Tidak tersedia'}
                                  </div>
                                </div>
                                <div>
                                  <div className="text-muted font-semibold">Pembayar (Lengkap / Singkat)</div>
                                  <div className="font-semibold text-ink break-words">
                                    {report.extracted.payerFullName ||
                                      report.extracted.senderName ||
                                      'Tidak tercantum'}
                                    {report.extracted.payerShortName &&
                                    report.extracted.payerShortName !== report.extracted.payerFullName
                                      ? ` (${report.extracted.payerShortName})`
                                      : ''}
                                  </div>
                                </div>
                                <div>
                                  <div className="text-muted font-semibold">PAN / Masked PAN</div>
                                  <div className=" text-xs text-ink-soft break-words">
                                    {report.extracted.panOrMaskedPan || 'Tidak tersedia'}
                                  </div>
                                </div>
                                <div>
                                  <div className="text-muted font-semibold">Merchant QRIS / Penerima</div>
                                  <div className="font-semibold text-ink break-words">
                                    {report.extracted.qrisMerchantName ||
                                      report.extracted.recipientName ||
                                      'Tidak tersedia'}
                                    {report.extracted.destinationAccount
                                      ? ` (${report.extracted.destinationAccount})`
                                      : ''}
                                  </div>
                                </div>
                                {report.extracted.merchantDetail && (
                                  <div className="col-span-2 sm:col-span-3">
                                    <div className="text-muted font-semibold">Detail / Lokasi Merchant</div>
                                    <div className="text-ink-soft">{report.extracted.merchantDetail}</div>
                                  </div>
                                )}
                                <div>
                                  <div className="text-muted font-semibold">Status di Gambar</div>
                                  <div className="font-bold text-ink">
                                    {report.extracted.transactionStatus || 'Tidak tersedia'}
                                  </div>
                                </div>
                                <div>
                                  <div className="text-muted font-semibold">Tanggal &amp; Waktu</div>
                                  <div className=" text-xs text-ink-soft">
                                    {report.extracted.transactionTimestamp ||
                                      [report.extracted.transactionDate, report.extracted.transactionTime]
                                        .filter(Boolean)
                                        .join(' ') ||
                                      'Tidak tersedia'}
                                  </div>
                                </div>
                                <div>
                                  <div className="text-muted font-semibold">No. Referensi / Trx ID</div>
                                  <div className=" text-xs text-ink-soft break-all">
                                    {[
                                      report.extracted.referenceNumber,
                                      report.extracted.transactionId,
                                      report.extracted.transactionCode,
                                    ]
                                      .filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx)
                                      .join(' • ') ||
                                      report.extracted.transactionReference ||
                                      'Tidak tersedia'}
                                  </div>
                                </div>
                                {report.extracted.transactionNote && (
                                  <div className="col-span-2 sm:col-span-3">
                                    <div className="text-muted font-semibold">Catatan Transaksi</div>
                                    <div className="text-ink-soft italic">&ldquo;{report.extracted.transactionNote}&rdquo;</div>
                                  </div>
                                )}
                              </div>

                              {report.extracted.additionalMetadata &&
                                Object.keys(report.extracted.additionalMetadata).length > 0 && (
                                  <div className="pt-1.5 border-t border-line flex flex-wrap gap-1.5 text-xs">
                                    {Object.entries(report.extracted.additionalMetadata).map(([k, v]) => (
                                      <span
                                        key={k}
                                        className="px-2 py-0.5 rounded bg-raised text-ink-soft"
                                      >
                                        <span className="font-bold">{k}:</span> {v}
                                      </span>
                                    ))}
                                  </div>
                                )}
                            </div>

                            {/* Bill Comparison Summary */}
                            {report.billComparisonSummary && (
                              <div className="bg-base/90 rounded-lg px-2.5 py-2 border border-line text-xs space-y-0.5">
                                <div className="text-xs font-extrabold text-muted">
                                  Data Pembanding Bill
                                </div>
                                <div className="text-ink-soft flex flex-wrap gap-x-3 gap-y-0.5">
                                  <span>
                                    Anggota: <strong>{report.billComparisonSummary.memberName || proof.memberName}</strong>
                                  </span>
                                  <span>
                                    Tagihan:{' '}
                                    <strong>
                                      {formatCurrency(
                                        report.billComparisonSummary.expectedAmount,
                                        report.billComparisonSummary.currency || session.currency
                                      )}
                                    </strong>
                                  </span>
                                  {report.billComparisonSummary.billCreatedDate && (
                                    <span>
                                      Tgl Dibuat Bill:{' '}
                                      <strong>{report.billComparisonSummary.billCreatedDate}</strong>
                                    </span>
                                  )}
                                  {report.billComparisonSummary.receiptDates &&
                                  report.billComparisonSummary.receiptDates.length > 0 && (
                                    <span>
                                      Tgl Struk:{' '}
                                      <strong>{report.billComparisonSummary.receiptDates.join(', ')}</strong>
                                    </span>
                                  )}
                                  {report.billComparisonSummary.billDates &&
                                  report.billComparisonSummary.billDates.length > 0 && (
                                    <span>
                                      Tgl Bill:{' '}
                                      <strong>{report.billComparisonSummary.billDates.join(', ')}</strong>
                                    </span>
                                  )}
                                  {report.billComparisonSummary.dueDate && (
                                    <span>
                                      Jatuh Tempo:{' '}
                                      <strong>{report.billComparisonSummary.dueDate}</strong>
                                    </span>
                                  )}
                                  {report.billComparisonSummary.merchantOrRecipientExpected &&
                                    report.billComparisonSummary.merchantOrRecipientExpected.length > 0 && (
                                      <span className="w-full text-xs text-ink-soft">
                                        Tujuan Sesi: {report.billComparisonSummary.merchantOrRecipientExpected.join(' • ')}
                                      </span>
                                    )}
                                </div>
                              </div>
                            )}

                            {/* Per-field Evaluations: MATCH vs MISMATCH vs NOT AVAILABLE */}
                            {fieldEvaluations.length > 0 && (
                              <div className="space-y-1">
                                <div className="text-xs font-extrabold text-ink-soft">
                                  Evaluasi Kecocokan Per Field
                                </div>
                                <div className="space-y-1">
                                  {fieldEvaluations.map((ev, idx) => {
                                    const state: FieldMatchState = ev.state || 'NOT AVAILABLE';
                                    const badge = MATCH_STATE_BADGE[state];
                                    return (
                                      <div
                                        key={`${ev.field}_${idx}`}
                                        className="bg-base/90 rounded-lg px-2.5 py-1.5 border border-line text-xs flex items-start justify-between gap-2"
                                      >
                                        <div className="min-w-0 space-y-0.5">
                                          <div className="font-bold text-ink">
                                            {ev.label}
                                            {ev.matchConfidence === 'contextual_partial' && (
                                              <span className="ml-1.5 text-xs font-bold px-1.5 py-0.2 rounded bg-raised text-ink-soft">
                                                Parsial / Kontekstual
                                              </span>
                                            )}
                                          </div>
                                          <div className="text-ink-soft">{ev.detail}</div>
                                          {(ev.expected || ev.observed) && (
                                            <div className="text-xs text-muted">
                                              {ev.expected ? `Bill: ${ev.expected} • ` : ''}
                                              Terbaca: {ev.observed}
                                            </div>
                                          )}
                                        </div>
                                        <span
                                          className={`text-xs font-extrabold px-1.5 py-0.5 rounded shrink-0 ${badge.className}`}
                                        >
                                          {badge.label}
                                        </span>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            )}

                            {/* Suspicious Indicators */}
                            {report.suspiciousIndicators.length > 0 && (
                              <div className="space-y-1.5">
                                <div className="text-xs font-extrabold text-danger">
                                  Indikator Risiko / Anomali ({report.suspiciousIndicators.length})
                                </div>
                                <div className="space-y-1">
                                  {report.suspiciousIndicators.map((ind, idx) => (
                                    <div
                                      key={idx}
                                      className="bg-surface rounded-lg p-2 border border-danger-line text-xs space-y-0.5"
                                    >
                                      <div className="flex items-center gap-1.5 flex-wrap">
                                        <span
                                          className={`text-xs font-extrabold px-1.5 py-0.2 rounded ${
                                            ind.severity === 'high'
                                              ? 'bg-danger-soft text-danger'
                                              : ind.severity === 'medium'
                                                ? 'bg-warn-soft text-warn'
                                                : 'bg-raised text-ink-soft'
                                          }`}
                                        >
                                          {INDICATOR_CATEGORY_LABELS[ind.category]}
                                        </span>
                                        <span className="font-bold text-ink">{ind.title}</span>
                                      </div>
                                      <div className="text-ink-soft">{ind.explanation}</div>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}

                            {/* Verbatim OCR Text Toggle & Analysis History */}
                            <div className="flex flex-wrap gap-2">
                              {report.extracted.rawExtractedText && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedOcrProofIds((prev) => ({
                                      ...prev,
                                      [proof.proofId]: !prev[proof.proofId],
                                    }))
                                  }
                                  className="px-2.5 py-1 bg-surface hover:bg-raised rounded-lg text-xs font-bold text-ink-soft inline-flex items-center gap-1"
                                >
                                  <FileText className="w-3 h-3 text-muted" />
                                  <span>{ocrExpanded ? 'Sembunyikan Teks Asli OCR' : 'Lihat Teks Asli OCR'}</span>
                                  {ocrExpanded ? (
                                    <ChevronUp className="w-3 h-3" />
                                  ) : (
                                    <ChevronDown className="w-3 h-3" />
                                  )}
                                </button>
                              )}

                              {report.analysisHistory && report.analysisHistory.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedHistoryProofIds((prev) => ({
                                      ...prev,
                                      [proof.proofId]: !prev[proof.proofId],
                                    }))
                                  }
                                  className="px-2.5 py-1 bg-surface hover:bg-raised rounded-lg text-xs font-bold text-ink-soft inline-flex items-center gap-1"
                                >
                                  <History className="w-3 h-3 text-muted" />
                                  <span>Riwayat Analisis ({report.analysisHistory.length})</span>
                                  {historyExpanded ? (
                                    <ChevronUp className="w-3 h-3" />
                                  ) : (
                                    <ChevronDown className="w-3 h-3" />
                                  )}
                                </button>
                              )}
                            </div>

                            {ocrExpanded && report.extracted.rawExtractedText && (
                              <pre className="bg-raised-2 text-ink rounded-lg p-2.5 text-xs whitespace-pre-wrap break-words max-h-40 overflow-y-auto">
                                {report.extracted.rawExtractedText}
                              </pre>
                            )}

                            {historyExpanded && report.analysisHistory && (
                              <div className="bg-base/90 rounded-lg p-2 border border-line space-y-1 text-xs">
                                {report.analysisHistory.map((h, i) => (
                                  <div
                                    key={i}
                                    className="flex items-center justify-between gap-2 border-b last:border-b-0 border-line pb-1 last:pb-0"
                                  >
                                    <span className="text-ink-soft">
                                      {new Date(h.analyzedAt).toLocaleString('id-ID')} • {h.trigger}
                                    </span>
                                    <span className="font-bold text-ink">
                                      {h.riskLevel.toUpperCase()} ({h.riskScore}%) →{' '}
                                      {h.autoApprovedLunas ? 'Auto-Lunas' : 'Manual Review'}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}

                            {/* Recommended Action & Honest Limitation Disclaimer */}
                            <div className="bg-raised-2 text-ink rounded-lg p-2.5 space-y-1 text-xs">
                              <div>
                                <strong className="text-ink-soft">Saran Tindakan:</strong>{' '}
                                {report.recommendedAction}
                              </div>
                              <div className="text-xs text-muted border-t border-line pt-1">
                                {report.advisoryDisclaimer}
                              </div>
                            </div>
                          </div>
                        ) : proof.aiHintStatus === 'available' && proof.aiHint ? (
                          <div className="p-2.5 rounded-xl bg-brand-soft border border-brand-line text-xs text-brand-ink flex items-start justify-between gap-2 flex-wrap">
                            <div className="flex items-start gap-2 min-w-0">
                              <Sparkles className="w-3.5 h-3.5 text-brand-ink shrink-0 mt-0.5" />
                              <div className="space-y-0.5">
                                <div className="font-bold text-xs">
                                  Ringkasan AI (Tersinkron):{' '}
                                  {proof.aiHint.detectedAmount != null
                                    ? formatCurrency(proof.aiHint.detectedAmount, session.currency)
                                    : 'Nominal tidak terbaca'}{' '}
                                  {proof.aiHint.detectedBankOrWallet
                                    ? `(${proof.aiHint.detectedBankOrWallet})`
                                    : ''}
                                </div>
                                {proof.aiHint.notes && (
                                  <div className="text-xs text-ink-soft">{proof.aiHint.notes}</div>
                                )}
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={isAnalyzingThis}
                              onClick={() => handleRunAiVerification(proof, expectedAmount, 'manual_retry')}
                              className="px-2.5 py-1 bg-surface hover:bg-brand-soft text-brand-ink border border-brand-line text-xs font-bold rounded-lg flex items-center gap-1 shrink-0"
                            >
                              {isAnalyzingThis ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Sparkles className="w-3 h-3" />
                              )}
                              <span>Laporan Lengkap</span>
                            </button>
                          </div>
                        ) : !isAnalyzingThis && !hasAiFailure ? (
                          <div className="flex items-center justify-between gap-2 bg-raised rounded-xl px-3 py-2 flex-wrap">
                            <span className="text-xs text-ink-soft">
                              Menunggu antrean analisis AI otomatis untuk bukti ini.
                            </span>
                            <button
                              type="button"
                              disabled={isAnalyzingThis}
                              onClick={() => handleRunAiVerification(proof, expectedAmount, 'manual_retry')}
                              className="px-2.5 py-1 bg-surface hover:bg-brand-soft text-brand-ink border border-brand-line text-xs font-bold rounded-lg flex items-center gap-1 shrink-0"
                            >
                              <Sparkles className="w-3 h-3" />
                              <span>Jalankan Sekarang</span>
                            </button>
                          </div>
                        ) : null}

                        {proofActionFeedback[proof.proofId] && (
                          <div
                            className={`p-2 rounded-lg text-xs font-medium flex items-start gap-1.5 border ${
                              proofActionFeedback[proof.proofId].type === 'error'
                                ? 'bg-danger-soft border-danger-line text-danger'
                                : 'bg-success-soft border-success-line text-success'
                            }`}
                          >
                            {proofActionFeedback[proof.proofId].type === 'error' ? (
                              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            ) : (
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            )}
                            <span className="break-words">{proofActionFeedback[proof.proofId].message}</span>
                          </div>
                        )}

                        <div className="flex items-center justify-between gap-2 flex-wrap pt-1 border-t border-line">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <button
                              type="button"
                              disabled={
                                busyAction === `rev_${proof.proofId}_approved` ||
                                busyAction === `rev_${proof.proofId}_rejected`
                              }
                              onClick={() => handleReviewProof(proof, 'approved')}
                              className={`px-2.5 py-1.5 text-xs font-bold rounded-lg flex items-center gap-1 border transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                                proof.status === 'approved'
                                  ? 'bg-success-soft text-success border-success-line'
                                  : 'bg-brand-soft hover:bg-brand-soft text-brand-ink border-brand-line'
                              }`}
                            >
                              {busyAction === `rev_${proof.proofId}_approved` ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <CheckCircle2 className="w-3 h-3" />
                              )}
                              <span>
                                {busyAction === `rev_${proof.proofId}_approved`
                                  ? 'Menyimpan...'
                                  : proof.status === 'approved'
                                    ? 'Bukti Valid ✓'
                                    : 'Tandai Bukti Valid'}
                              </span>
                            </button>
                            <button
                              type="button"
                              disabled={
                                busyAction === `rev_${proof.proofId}_approved` ||
                                busyAction === `rev_${proof.proofId}_rejected`
                              }
                              onClick={() => handleReviewProof(proof, 'rejected')}
                              className={`px-2.5 py-1.5 text-xs font-bold rounded-lg flex items-center gap-1 border transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                                proof.status === 'rejected'
                                  ? 'bg-danger-strong text-white border-danger-line'
                                  : 'bg-danger-soft hover:bg-danger-soft text-danger border-danger-line'
                              }`}
                            >
                              {busyAction === `rev_${proof.proofId}_rejected` ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <XCircle className="w-3 h-3" />
                              )}
                              <span>
                                {busyAction === `rev_${proof.proofId}_rejected`
                                  ? 'Menyimpan...'
                                  : proof.status === 'rejected'
                                    ? 'Ditolak'
                                    : 'Tolak'}
                              </span>
                            </button>
                          </div>

                          {!memberRow?.isPayer && !memberPaid && (
                            <button
                              type="button"
                              disabled={busyAction === `pay_${proof.memberId}`}
                              onClick={() =>
                                handleExplicitOwnerConfirmPayment(
                                  proof.memberId,
                                  'manually_paid',
                                  proof.proofId
                                )
                              }
                              className="px-3 py-1.5 bg-success-strong hover:bg-success-strong text-white text-xs font-bold rounded-full flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              {busyAction === `pay_${proof.memberId}` ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Check className="w-3 h-3" />
                              )}
                              <span>
                                {busyAction === `pay_${proof.memberId}`
                                  ? 'Menyimpan...'
                                  : 'Konfirmasi Lunas'}
                              </span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                  {proofs.length > visibleProofCount && (
                    <button
                      type="button"
                      onClick={() => setVisibleProofCount((c) => c + 15)}
                      className="w-full py-2.5 bg-raised hover:bg-raised-2 rounded-xl text-xs font-bold text-brand-ink transition-colors"
                    >
                      Tampilkan lebih banyak ({proofs.length - visibleProofCount} bukti lagi)
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Direct Member Payment Confirmation Table */}
            <div className="space-y-2.5 pt-2 border-t border-line">
              <h4 className="text-xs font-extrabold text-ink-soft">
                Konfirmasi Lunas Manual per Anggota
              </h4>
              <div className="divide-y divide-line border border-line rounded-2xl overflow-hidden">
                {memberBills.map((m) => {
                  const isPaid = m.paymentStatus === 'manually_paid' || m.isPayer;
                  return (
                    <div
                      key={m.memberId}
                      className="px-3.5 py-2.5 bg-surface flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: m.color }}
                        />
                        <span className="font-bold text-ink truncate">{m.memberName}</span>
                        <span className="text-muted">
                          {formatCurrency(m.finalTotal, session.currency)}
                        </span>
                      </div>

                      {m.isPayer ? (
                        <span className="text-xs font-extrabold text-warn bg-warn-soft px-2 py-0.5 rounded inline-flex items-center gap-1">
                          <Crown className="w-2.5 h-2.5" />
                          Payer (Lunas)
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={busyAction === `pay_${m.memberId}`}
                          onClick={() =>
                            handleExplicitOwnerConfirmPayment(
                              m.memberId,
                              isPaid ? 'unpaid' : 'manually_paid'
                            )
                          }
                          className={`px-2.5 py-1.5 rounded-lg text-xs font-bold transition-colors inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                            isPaid
                              ? 'bg-success-soft text-success hover:bg-success-soft'
                              : 'bg-raised text-ink-soft hover:bg-brand-soft hover:text-brand-ink'
                          }`}
                        >
                          {busyAction === `pay_${m.memberId}` && (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          )}
                          <span>
                            {busyAction === `pay_${m.memberId}`
                              ? 'Menyimpan...'
                              : isPaid
                                ? '✓ Lunas (Batalkan)'
                                : 'Konfirmasi Lunas'}
                          </span>
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </div>

      {/* Private Proof Image Preview & Contrast Inspection Overlay */}
      {proofImagePreviewUrl && previewProofMeta && (
        <div className="dialog-scrim fixed inset-0 z-[60] bg-black/70 flex items-center justify-center p-4">
          <div className="bg-surface rounded-2xl max-w-lg w-full p-4 space-y-3 shadow-2xl max-h-[92vh] flex flex-col">
            <div className="flex items-center justify-between border-b border-line pb-2">
              <div className="text-sm font-bold text-ink">
                Bukti Transfer • {previewProofMeta.memberName}
              </div>
              <button
                type="button"
                onClick={() => {
                  setProofImagePreviewUrl(null);
                  setProofInspectionUrl(null);
                  setPreviewProofMeta(null);
                }}
                className="p-1.5 text-muted hover:text-ink-soft rounded-lg hover:bg-raised-2"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-1 bg-raised p-1.5 rounded-xl">
              <button
                type="button"
                onClick={() => handleSwitchProofViewMode('original')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors flex items-center gap-1.5 ${
                  proofViewMode === 'original'
                    ? 'bg-raised-2 text-white'
                    : 'text-ink-soft hover:text-ink'
                }`}
              >
                <ImageIcon className="w-3.5 h-3.5" />
                <span>Foto Bukti Asli</span>
              </button>
              <button
                type="button"
                onClick={() => handleSwitchProofViewMode('contrast')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors flex items-center gap-1.5 ${
                  proofViewMode === 'contrast'
                    ? 'bg-raised-2 text-white'
                    : 'text-ink-soft hover:text-ink'
                }`}
              >
                <ScanLine className="w-3.5 h-3.5" />
                <span>Inspeksi Kontras</span>
              </button>
            </div>

            {proofViewMode === 'contrast' && (
              <div className="text-xs text-ink-soft bg-raised rounded-lg px-2.5 py-1.5">
                Mode kontras &amp; ketajaman tepi membantu memeriksa teks buram, blok tempelan, atau angka yang tampak tidak rata.
              </div>
            )}

            {loadingInspection && proofViewMode === 'contrast' ? (
              <div className="py-12 text-center space-y-2">
                <Loader2 className="w-6 h-6 text-ink-soft animate-spin mx-auto" />
                <p className="text-xs text-muted">Menyiapkan tampilan inspeksi kontras...</p>
              </div>
            ) : (
              <div className="max-h-[62vh] overflow-auto bg-raised rounded-xl flex items-center justify-center p-2">
                <img
                  src={
                    proofViewMode === 'contrast' && proofInspectionUrl
                      ? proofInspectionUrl
                      : proofImagePreviewUrl
                  }
                  alt="Bukti transfer"
                  className="max-w-full h-auto object-contain rounded-lg"
                />
              </div>
            )}
          </div>
        </div>
      )}
      {viewingReceiptInHubModal && (
        <Suspense fallback={null}>
          <ReceiptPhotoModal
            receipt={viewingReceiptInHubModal.receipt}
            isOpen={Boolean(viewingReceiptInHubModal)}
            sessionId={session.id}
            ownerUid={currentUser && !currentUser.isAnonymous ? currentUser.uid : session.userId}
            shareToken={shareToken || undefined}
            receiptIndex={viewingReceiptInHubModal.index}
            onClose={() => {
              setViewingReceiptInHubModal(null);
              setThumbRefreshNonce((n) => n + 1);
              void loadReceiptSyncInspection();
            }}
            onUpdateReceipt={(updatedRec) => {
              setViewingReceiptInHubModal((prev) =>
                prev ? { ...prev, receipt: updatedRec } : null
              );
              const nextSession: BillSession = {
                ...session,
                receipts: session.receipts.map((r) => (r.id === updatedRec.id ? updatedRec : r)),
                updatedAt: Date.now(),
              };
              onUpdateSession(nextSession);
              setThumbRefreshNonce((n) => n + 1);
              void loadReceiptSyncInspection();
            }}
          />
        </Suspense>
      )}
    </div>
  );
};
