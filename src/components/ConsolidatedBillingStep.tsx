import React, { useState, useMemo, Suspense, lazy } from 'react';
import {
  QrCode,
  Share2,
  CheckCircle2,
  Circle,
  ChevronDown,
  ChevronUp,
  Users,
  ArrowLeft,
  Plus,
  Sparkles,
  ShieldCheck,
  Edit3,
  Image as ImageIcon,
  Download,
  Crown,
  SlidersHorizontal,
  Building,
  Wallet,
  CreditCard,
  Tag,
  Link2,
  FileText,
  Lock,
  Unlock,
  Loader2,
  AlertCircle,
  Calendar,
  Check,
  X,
} from 'lucide-react';
import { BillSession, MemberConsolidatedBill, Receipt, TransferProofSubmission } from '../types';
import {
  calculateSessionBill,
  formatMemberQuantity,
  getReceiptEffectiveCharges,
} from '../services/calculationEngine';
import { formatCurrency } from '../utils/currency';
import { StorageService } from '../services/storage';
import {
  PaymentHubService,
  ProofAutoVerificationQueue,
  VISITOR_AI_GRACE_WINDOW_MS,
  defaultAutoVerificationQueue,
  resolveProofVerificationLifecycle,
} from '../services/paymentHubService';
import { FirebaseService } from '../services/firebase';

const QrisModal = lazy(() => import('./QrisModal').then((m) => ({ default: m.QrisModal })));
const ShareBillModal = lazy(() => import('./ShareBillModal').then((m) => ({ default: m.ShareBillModal })));
const TotalSummaryModal = lazy(() => import('./TotalSummaryModal').then((m) => ({ default: m.TotalSummaryModal })));
const SessionPaymentMethodsModal = lazy(() =>
  import('./SessionPaymentMethodsModal').then((m) => ({ default: m.SessionPaymentMethodsModal }))
);
const MemberDiscountModal = lazy(() =>
  import('./MemberDiscountModal').then((m) => ({ default: m.MemberDiscountModal }))
);
const PaymentHubManageModal = lazy(() =>
  import('./PaymentHubManageModal').then((m) => ({ default: m.PaymentHubManageModal }))
);
const ReceiptPhotoModal = lazy(() =>
  import('./ReceiptPhotoModal').then((m) => ({ default: m.ReceiptPhotoModal }))
);

interface ConsolidatedBillingStepProps {
  session: BillSession;
  onUpdateSession: (updatedSession: BillSession) => void;
  onEditMembers: () => void;
  onEditReceipts: () => void;
  onNewSplit: () => void;
  onOpenQrisSettings: () => void;
  onRequestGoogleLogin?: () => void;
  onPreviewPublicHub?: (shareToken: string, payerKey?: string | null) => void;
}

export const ConsolidatedBillingStep: React.FC<ConsolidatedBillingStepProps> = ({
  session,
  onUpdateSession,
  onEditMembers,
  onEditReceipts,
  onNewSplit,
  onOpenQrisSettings,
  onRequestGoogleLogin,
  onPreviewPublicHub,
}) => {
  const [selectedMemberForQris, setSelectedMemberForQris] = useState<MemberConsolidatedBill | null>(null);
  const [selectedMemberForShare, setSelectedMemberForShare] = useState<MemberConsolidatedBill | null>(null);
  const [showTotalSummaryModal, setShowTotalSummaryModal] = useState(false);
  const [showPaymentMethodsModal, setShowPaymentMethodsModal] = useState(false);
  const [showDiscountModal, setShowDiscountModal] = useState(false);
  const [showPaymentHubModal, setShowPaymentHubModal] = useState(false);
  const [selectedMemberForDiscount, setSelectedMemberForDiscount] = useState<string | undefined>(undefined);
  const [expandedMembers, setExpandedMembers] = useState<Record<string, boolean>>({});
  const [viewingReceiptPhoto, setViewingReceiptPhoto] = useState<Receipt | null>(null);
  const [togglingClosed, setTogglingClosed] = useState(false);
  const [lifecycleError, setLifecycleError] = useState<string | null>(null);
  const [isEditingSessionDate, setIsEditingSessionDate] = useState(false);
  const [draftSessionDate, setDraftSessionDate] = useState(session.date || '');
  const [ownerAuthUid, setOwnerAuthUid] = useState<string | null>(() => {
    const u = FirebaseService.getCurrentUser();
    return u && !u.isAnonymous ? u.uid : null;
  });
  const [hubProofs, setHubProofs] = useState<TransferProofSubmission[]>([]);
  const [queueVersion, setQueueVersion] = useState(0);
  const [visibleMemberCount, setVisibleMemberCount] = useState(20);
  const latestSessionRef = React.useRef<BillSession>(session);
  const latestOnUpdateSessionRef = React.useRef(onUpdateSession);
  latestSessionRef.current = session;
  latestOnUpdateSessionRef.current = onUpdateSession;

  const isClosed = Boolean(session.paymentHub?.isClosed);
  const activeShareToken = session.paymentHub?.shareToken || '';

  React.useEffect(() => {
    const unsub = FirebaseService.subscribeAuth((u) => {
      setOwnerAuthUid(u && !u.isAnonymous ? u.uid : null);
    });
    return () => unsub();
  }, []);

  React.useEffect(() => {
    return defaultAutoVerificationQueue.subscribe(() => {
      setQueueVersion((v) => v + 1);
    });
  }, []);

  React.useEffect(() => {
    if (!activeShareToken || !ownerAuthUid) {
      setHubProofs([]);
      return;
    }

    let active = true;
    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    let latestProofsSnapshot: TransferProofSubmission[] = [];

    const runQueueForProofs = (proofList: TransferProofSubmission[]) => {
      if (!active) return;
      const billsSnap = calculateSessionBill(latestSessionRef.current).members;

      const handleProofUpdated = (updatedProof: TransferProofSubmission) => {
        if (!active) return;
        setHubProofs((prev) =>
          prev.map((p) => (p.proofId === updatedProof.proofId ? updatedProof : p))
        );
      };
      const handleSessionUpdated = (updatedSession: BillSession) => {
        if (!active) return;
        latestSessionRef.current = updatedSession;
        latestOnUpdateSessionRef.current(updatedSession);
      };

      for (const proof of proofList) {
        if (
          proof.verificationReport &&
          proof.status === 'pending_review' &&
          !proof.verificationReport.autoApprovedApplied &&
          defaultAutoVerificationQueue.isAnalyzing(ownerAuthUid, activeShareToken, proof.proofId)
        ) {
          void defaultAutoVerificationQueue
            .settleFromExternalReport({
              proof,
              allProofs: proofList,
              getLatestSession: () => latestSessionRef.current,
              onProofUpdated: handleProofUpdated,
              onSessionUpdated: handleSessionUpdated,
            })
            .catch(() => {});
        }
      }

      const now = Date.now();
      const pendingAi = proofList.filter((p) =>
        ProofAutoVerificationQueue.shouldProcessProof(p, latestSessionRef.current, {
          respectGraceWindow: true,
          now,
        })
      );

      for (const proof of pendingAi) {
        if (defaultAutoVerificationQueue.isAnalyzing(ownerAuthUid, activeShareToken, proof.proofId)) {
          continue;
        }
        const memberBill = billsSnap.find((m) => m.memberId === proof.memberId);
        defaultAutoVerificationQueue
          .processSingleProof({
            proof,
            expectedAmount: memberBill?.finalTotal || 0,
            allProofs: proofList,
            getLatestSession: () => latestSessionRef.current,
            trigger: 'auto',
            onProofUpdated: handleProofUpdated,
            onSessionUpdated: handleSessionUpdated,
          })
          .catch(() => {});
      }

      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }

      let earliestRemainingMs = Infinity;
      for (const p of proofList) {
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
        graceTimer = setTimeout(() => {
          if (active) {
            setQueueVersion((v) => v + 1);
            runQueueForProofs(latestProofsSnapshot);
          }
        }, Math.max(250, Math.min(earliestRemainingMs + 150, VISITOR_AI_GRACE_WINDOW_MS + 500)));
      }
    };

    const unsub = PaymentHubService.subscribeOwnerProofs(
      ownerAuthUid,
      activeShareToken,
      (proofList) => {
        if (!active) return;
        latestProofsSnapshot = proofList;
        setHubProofs(proofList);
        runQueueForProofs(proofList);
      }
    );

    return () => {
      active = false;
      if (graceTimer) clearTimeout(graceTimer);
      unsub();
    };
  }, [activeShareToken, ownerAuthUid]);

  React.useEffect(() => {
    if (!activeShareToken || !ownerAuthUid || !session.paymentHub?.isActive) {
      return;
    }
    const unsubReconcile = PaymentHubService.subscribeOwnerHubReconciliation({
      getLatestSession: () => latestSessionRef.current,
      onReconciledUpdate: (reconciledSession) => {
        latestSessionRef.current = reconciledSession;
        latestOnUpdateSessionRef.current(reconciledSession);
      },
    });
    return () => unsubReconcile();
  }, [activeShareToken, ownerAuthUid, session.paymentHub?.isActive]);

  const handleToggleClosed = async () => {
    setTogglingClosed(true);
    setLifecycleError(null);
    try {
      const updated = await PaymentHubService.setSessionClosedState(session, !isClosed);
      onUpdateSession(updated);
    } catch (err: any) {
      setLifecycleError(err?.message || 'Gagal mengubah status tutup tagihan.');
    } finally {
      setTogglingClosed(false);
    }
  };

  // Run calculation engine with Hamilton-Hare deterministic rounding (memoized per session)
  const sessionCalculation = useMemo(() => calculateSessionBill(session), [session]);
  const {
    members: memberBills,
    grandTotal,
    preGlobalGrandTotal,
    itemDiscountTotal,
    receiptDiscountTotal,
    globalDiscount,
    totalDiscount,
    discrepancy,
    isReconciled,
  } = sessionCalculation;

  const { totalDiscountInSession, payerMember, paidCount, totalMembers, paidTotal } = useMemo(() => {
    let paidCnt = 0;
    let paidSum = 0;
    let foundPayer: MemberConsolidatedBill | undefined;
    for (const m of memberBills) {
      if (m.memberId === session.payerMemberId) {
        foundPayer = m;
      }
      if (m.paymentStatus === 'manually_paid') {
        paidCnt += 1;
        paidSum += m.finalTotal;
      }
    }
    return {
      totalDiscountInSession: totalDiscount,
      payerMember: foundPayer,
      paidCount: paidCnt,
      totalMembers: memberBills.length,
      paidTotal: paidSum,
    };
  }, [memberBills, session.payerMemberId, totalDiscount]);

  const [discountModalInitialScope, setDiscountModalInitialScope] = useState<'all_bills' | 'per_receipt'>('all_bills');

  const handleOpenDiscountModal = (memberId?: string, scope: 'all_bills' | 'per_receipt' = 'all_bills') => {
    setSelectedMemberForDiscount(memberId);
    setDiscountModalInitialScope(scope);
    setShowDiscountModal(true);
  };

  const applyMemberDiscountsToReceipt = (
    r: Receipt,
    rawDiscounts: Record<string, number>
  ): Receipt => {
    const cleanedDiscounts: Record<string, number> = {};
    for (const [mId, val] of Object.entries(rawDiscounts || {})) {
      const num = Math.max(0, Number(val) || 0);
      if (num > 0) cleanedDiscounts[mId] = num;
    }

    const totalPersonalDisc = Object.values(cleanedDiscounts).reduce(
      (sum, v) => sum + (Number(v) || 0),
      0
    );

    const baseSubtotal =
      (Number(r.subtotal) || 0) > 0
        ? Number(r.subtotal)
        : (r.items || []).reduce((sum, item) => sum + (Number(item.totalPrice) || 0), 0);

    const effectiveCharges = getReceiptEffectiveCharges(r);
    const netAddedCharges = effectiveCharges
      .filter((c) => !c.isInclusive && c.type === 'charge')
      .reduce((sum, c) => sum + (Number(c.amount) || 0), 0);
    const totalReceiptDiscounts = effectiveCharges
      .filter((c) => c.type === 'discount' || c.category === 'discount')
      .reduce((sum, c) => sum + (Number(c.amount) || 0), 0);

    const newGrandTotal = Math.max(
      0,
      baseSubtotal + netAddedCharges - totalReceiptDiscounts - totalPersonalDisc
    );

    return {
      ...r,
      memberDiscounts: cleanedDiscounts,
      grandTotal: newGrandTotal,
    };
  };

  const handleSaveMemberGlobalDiscounts = (updatedMemberDiscounts: Record<string, number>) => {
    const cleaned: Record<string, number> = {};
    for (const [mId, val] of Object.entries(updatedMemberDiscounts)) {
      const num = Math.max(0, Number(val) || 0);
      if (num > 0) cleaned[mId] = num;
    }
    onUpdateSession({
      ...session,
      memberGlobalDiscounts: cleaned,
      globalDiscount: 0,
      updatedAt: Date.now(),
    });
  };

  const handleSaveMemberDiscounts = (receiptId: string, updatedDiscounts: Record<string, number>) => {
    const updatedReceipts = session.receipts.map((r) =>
      r.id === receiptId ? applyMemberDiscountsToReceipt(r, updatedDiscounts) : r
    );

    onUpdateSession({
      ...session,
      receipts: updatedReceipts,
      updatedAt: Date.now(),
    });
  };

  const discountMapsEqual = (a?: Record<string, number>, b?: Record<string, number>): boolean => {
    const cleanA: Record<string, number> = {};
    for (const [k, v] of Object.entries(a || {})) {
      const n = Math.max(0, Number(v) || 0);
      if (n > 0) cleanA[k] = n;
    }
    const cleanB: Record<string, number> = {};
    for (const [k, v] of Object.entries(b || {})) {
      const n = Math.max(0, Number(v) || 0);
      if (n > 0) cleanB[k] = n;
    }
    const keysA = Object.keys(cleanA);
    const keysB = Object.keys(cleanB);
    if (keysA.length !== keysB.length) return false;
    return keysA.every((k) => cleanA[k] === cleanB[k]);
  };

  const handleSaveAllDiscounts = ({
    memberGlobalDiscounts,
    receiptMemberDiscounts,
  }: {
    memberGlobalDiscounts: Record<string, number>;
    receiptMemberDiscounts: Record<string, Record<string, number>>;
  }) => {
    const cleanedGlobal: Record<string, number> = {};
    for (const [mId, val] of Object.entries(memberGlobalDiscounts || {})) {
      const num = Math.max(0, Number(val) || 0);
      if (num > 0) cleanedGlobal[mId] = num;
    }

    const updatedReceipts = session.receipts.map((r) => {
      const nextMap = receiptMemberDiscounts[r.id];
      if (nextMap === undefined || discountMapsEqual(r.memberDiscounts, nextMap)) {
        return r;
      }
      return applyMemberDiscountsToReceipt(r, nextMap);
    });

    onUpdateSession({
      ...session,
      memberGlobalDiscounts: cleanedGlobal,
      globalDiscount: 0,
      receipts: updatedReceipts,
      updatedAt: Date.now(),
    });
  };

  const sessionPaymentMethods = useMemo(
    () => StorageService.resolveSessionPaymentMethods(session),
    [session]
  );

  const receiptPhotosToInspect = useMemo(
    () => session.receipts.filter((r) => Boolean(r.hasReceiptImage || r.imageUrl)),
    [session.receipts]
  );

  const proofStats = useMemo(() => {
    if (!activeShareToken || hubProofs.length === 0) return null;
    let analyzingCount = 0;
    let autoApprovedCount = 0;
    let pendingReviewCount = 0;
    let failedAiCount = 0;

    for (const p of hubProofs) {
      const isQueueAnalyzing = ownerAuthUid
        ? defaultAutoVerificationQueue.isAnalyzing(ownerAuthUid, activeShareToken, p.proofId)
        : false;
      const lifecycle = resolveProofVerificationLifecycle({
        proof: p,
        memberPaymentStatus: session.paymentStatuses?.[p.memberId] || 'unpaid',
        isPayer: session.payerMemberId === p.memberId,
        isQueueAnalyzing,
      });
      if (lifecycle.status === 'ANALYZING') {
        analyzingCount += 1;
      } else if (lifecycle.status === 'AUTO_PAID' && p.verificationReport) {
        autoApprovedCount += 1;
      } else if (lifecycle.status === 'PENDING_OWNER_REVIEW' && p.status !== 'rejected') {
        pendingReviewCount += 1;
      } else if (lifecycle.status === 'FAILED') {
        failedAiCount += 1;
      }
    }
    return { analyzingCount, autoApprovedCount, pendingReviewCount, failedAiCount };
  }, [activeShareToken, hubProofs, ownerAuthUid, session.paymentStatuses, session.payerMemberId, queueVersion]);

  const visibleMemberBills = useMemo(
    () => (memberBills.length > visibleMemberCount ? memberBills.slice(0, visibleMemberCount) : memberBills),
    [memberBills, visibleMemberCount]
  );

  const handleSavePaymentMethods = (
    selectedBankAccountIds: string[],
    selectedEWalletIds: string[],
    includeQris?: boolean,
    selectedQrisId?: string,
    selectedQrisIds?: string[]
  ) => {
    const allBanks = StorageService.getBankAccounts();
    const allWallets = StorageService.getEWallets();
    const allQris = StorageService.getQrisAccounts();
    const activeBanks = allBanks.filter((b) => selectedBankAccountIds.includes(b.id));
    const activeWallets = allWallets.filter((w) => selectedEWalletIds.includes(w.id));
    const formattedInfo = StorageService.formatPaymentSummary(activeBanks, activeWallets);

    const normalizedQrisIds = Array.isArray(selectedQrisIds)
      ? selectedQrisIds
      : selectedQrisId
        ? [selectedQrisId]
        : session.selectedQrisIds;

    const chosenQris =
      (selectedQrisId ? allQris.find((q) => q.id === selectedQrisId) : null) ||
      (normalizedQrisIds && normalizedQrisIds.length > 0
        ? allQris.find((q) => normalizedQrisIds.includes(q.id))
        : null);

    onUpdateSession({
      ...session,
      selectedBankAccountIds,
      selectedEWalletIds,
      bankAccounts: activeBanks,
      eWallets: activeWallets,
      bankPaymentInfo: formattedInfo,
      selectedQrisId: chosenQris?.id || (selectedQrisId !== undefined ? selectedQrisId : session.selectedQrisId),
      selectedQrisIds: normalizedQrisIds,
      merchantQrisPayload: chosenQris ? chosenQris.payload : (session.merchantQrisPayload || StorageService.getDefaultQris()),
      merchantQrisName: chosenQris ? chosenQris.name : session.merchantQrisName,
      includeQris: includeQris !== undefined ? includeQris : session.includeQris,
      updatedAt: Date.now(),
    });
  };

  const toggleExpand = (memberId: string) => {
    setExpandedMembers((prev) => ({
      ...prev,
      [memberId]: !prev[memberId],
    }));
  };

  const handleTogglePaidStatus = (memberId: string) => {
    // If member is the designated payer, they are permanently auto-lunas
    if (session.payerMemberId === memberId) {
      return;
    }

    const currentStatus = session.paymentStatuses?.[memberId] || 'unpaid';
    const nextStatus = currentStatus === 'manually_paid' ? 'unpaid' : 'manually_paid';

    const updatedStatuses = {
      ...(session.paymentStatuses || {}),
      [memberId]: nextStatus,
    };

    onUpdateSession({
      ...session,
      paymentStatuses: updatedStatuses,
      updatedAt: Date.now(),
    });
  };

  const handleSetPayer = (memberId: string) => {
    const nextPayer = session.payerMemberId === memberId ? undefined : memberId;
    onUpdateSession({
      ...session,
      payerMemberId: nextPayer,
      updatedAt: Date.now(),
    });
  };

  return (
    <div className="max-w-2xl mx-auto px-4 py-6 sm:py-8 space-y-6 pb-28">
      {/* Session Title & Overview */}
      <div className="space-y-2">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="text-[10px] uppercase font-bold tracking-wider text-indigo-600">
            Langkah 4 • Hasil Akhir Split Bill
          </div>
          {isClosed && (
            <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 border border-amber-300">
              <Lock className="w-2.5 h-2.5" />
              Tagihan Ditutup (Final)
            </span>
          )}
        </div>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
              {session.name || 'Ringkasan Patungan'}
            </h1>
            <div className="text-xs text-slate-500 mt-1 flex items-center gap-1.5 flex-wrap">
              {isEditingSessionDate ? (
                <span className="inline-flex items-center gap-1 bg-white border border-indigo-200 rounded-lg px-2 py-0.5 shadow-2xs">
                  <Calendar className="w-3 h-3 text-indigo-600" />
                  <input
                    type="date"
                    value={draftSessionDate}
                    onChange={(e) => setDraftSessionDate(e.target.value)}
                    className="text-xs font-semibold text-slate-800 bg-transparent focus:outline-none"
                    aria-label="Edit tanggal Bill"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const nextDate = draftSessionDate.trim();
                      if (nextDate) {
                        onUpdateSession({
                          ...session,
                          date: nextDate,
                          updatedAt: Date.now(),
                        });
                      }
                      setIsEditingSessionDate(false);
                    }}
                    className="p-0.5 text-emerald-700 hover:bg-emerald-50 rounded"
                    title="Simpan tanggal Bill"
                  >
                    <Check className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDraftSessionDate(session.date || '');
                      setIsEditingSessionDate(false);
                    }}
                    className="p-0.5 text-slate-500 hover:bg-slate-100 rounded"
                    title="Batal"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setDraftSessionDate(session.date || '');
                    setIsEditingSessionDate(true);
                  }}
                  className="inline-flex items-center gap-1 hover:text-indigo-700 transition-colors cursor-pointer"
                  title="Ubah tanggal Bill/acara (digunakan untuk validasi kronologi bukti)"
                >
                  <Calendar className="w-3 h-3 text-slate-400" />
                  <span className="underline decoration-dotted underline-offset-2">
                    {session.date}
                  </span>
                </button>
              )}
              {session.location ? `• ${session.location}` : ''} •{' '}
              {session.receipts.length} struk
            </div>
          </div>

          <div className="text-right">
            <span className="text-[10px] font-bold tracking-wider text-slate-400 block uppercase">
              Total Seluruhnya
            </span>
            {globalDiscount > 0 && preGlobalGrandTotal > grandTotal && (
              <span className="text-xs text-slate-400 line-through block">
                {formatCurrency(preGlobalGrandTotal, session.currency)}
              </span>
            )}
            <span className="text-2xl sm:text-3xl font-black text-slate-900">
              {formatCurrency(grandTotal, session.currency)}
            </span>
            {globalDiscount > 0 && (
              <span className="text-[11px] font-bold text-rose-600 block">
                Diskon Total Bill: -{formatCurrency(globalDiscount, session.currency)}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Payer Highlight Banner */}
      <div className="bg-linear-to-r from-amber-50 to-orange-50/80 border border-amber-200/90 rounded-2xl p-4 shadow-2xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3.5">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-amber-500 text-white flex items-center justify-center font-bold text-lg shadow-xs shrink-0">
            👑
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-amber-900 bg-amber-200/80 px-2 py-0.5 rounded-md flex items-center gap-1">
                <Crown className="w-2.5 h-2.5 fill-amber-600 text-amber-700" />
                Payer
              </span>
              <span className="text-[10px] font-bold text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded-md">
                Lunas
              </span>
            </div>
            <div className="text-sm font-extrabold text-slate-900 mt-1 truncate">
              {payerMember ? (
                <span>
                  {payerMember.memberName}{' '}
                  <span className="text-slate-500 font-medium text-xs">
                    • Total: {formatCurrency(grandTotal, session.currency)}
                  </span>
                </span>
              ) : (
                <span className="text-slate-500 font-medium text-xs">
                  Belum ditentukan
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto shrink-0">
          <label className="text-[11px] font-bold text-amber-900 uppercase tracking-wider hidden sm:inline">
            Payer:
          </label>
          <select
            value={session.payerMemberId || ''}
            onChange={(e) => handleSetPayer(e.target.value)}
            className="w-full sm:w-auto text-xs font-bold text-amber-950 bg-white border border-amber-300 rounded-xl px-3 py-2 shadow-xs focus:ring-2 focus:ring-amber-500 focus:outline-hidden cursor-pointer"
          >
            <option value="">-- Pilih Payer --</option>
            {session.members.map((m) => (
              <option key={m.id} value={m.id}>
                👑 {m.name} {session.payerMemberId === m.id ? '(Payer)' : ''}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Session Payment Methods Customization Card */}
      <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-2xs space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600 shrink-0">
              <CreditCard className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-extrabold uppercase tracking-wider text-slate-900">
                  Tujuan Transfer Sesi Ini
                </span>
                {sessionPaymentMethods.isCustomSelection ? (
                  <span className="text-[10px] font-extrabold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded-md">
                    Kustom ({sessionPaymentMethods.bankAccounts.length + sessionPaymentMethods.eWallets.length} Dipilih)
                  </span>
                ) : (
                  <span className="text-[10px] font-semibold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-md">
                    Semua Rekening & E-Wallet ({sessionPaymentMethods.bankAccounts.length + sessionPaymentMethods.eWallets.length})
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-0.5 truncate">
                Rekening & e-wallet tujuan yang dicantumkan pada teks WA dan struk gambar
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              type="button"
              onClick={() => handleOpenDiscountModal()}
              className="px-3 py-1.5 bg-rose-50 hover:bg-rose-100 active:bg-rose-200 text-rose-700 text-xs font-bold rounded-xl border border-rose-200 transition-colors flex items-center gap-1.5 shrink-0"
              title="Lihat atau atur diskon per orang"
            >
              <Tag className="w-3.5 h-3.5 text-rose-600" />
              <span>Diskon & Promo</span>
              {totalDiscountInSession > 0 && (
                <span className="bg-rose-200 text-rose-900 text-[10px] px-1.5 py-0.2 rounded-md font-black">
                  -{formatCurrency(totalDiscountInSession, session.currency)}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setShowPaymentMethodsModal(true)}
              className="px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 active:bg-indigo-200 text-indigo-700 text-xs font-bold rounded-xl border border-indigo-200 transition-colors flex items-center gap-1.5 shrink-0"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Pilih Rekening</span>
            </button>
          </div>
        </div>

        {/* Active Payment Badges preview */}
        <div className="flex items-center gap-2 flex-wrap pt-1 border-t border-slate-100">
          {/* QRIS Status Button / Quick Toggle */}
          {sessionPaymentMethods.hasQris ? (
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() =>
                  onUpdateSession({
                    ...session,
                    includeQris: !sessionPaymentMethods.includeQris,
                    updatedAt: Date.now(),
                  })
                }
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-bold transition-all border ${
                  sessionPaymentMethods.includeQris
                    ? 'bg-indigo-50 border-indigo-200 text-indigo-700 hover:bg-indigo-100'
                    : 'bg-slate-100 border-slate-200 text-slate-500 hover:bg-slate-200 opacity-75'
                }`}
                title={
                  sessionPaymentMethods.includeQris
                    ? 'QRIS disertakan di struk (klik untuk nonaktifkan)'
                    : 'QRIS tidak disertakan (klik untuk aktifkan)'
                }
              >
                <QrCode className="w-3.5 h-3.5" />
                <span>
                  QRIS:{' '}
                  {sessionPaymentMethods.includeQris
                    ? sessionPaymentMethods.activeQrisAccounts.length > 1
                      ? `${sessionPaymentMethods.activeQrisAccounts.length} QRIS Aktif`
                      : sessionPaymentMethods.qrisName || 'Aktif'
                    : 'Nonaktif'}
                </span>
              </button>

              {sessionPaymentMethods.allQrisAccounts.length > 1 && (
                <select
                  value={session.selectedQrisId || sessionPaymentMethods.qrisAccount?.id || ''}
                  onChange={(e) => {
                    const chosen = sessionPaymentMethods.allQrisAccounts.find((q) => q.id === e.target.value);
                    if (chosen) {
                      onUpdateSession({
                        ...session,
                        selectedQrisId: chosen.id,
                        merchantQrisPayload: chosen.payload,
                        merchantQrisName: chosen.name,
                        includeQris: true,
                        updatedAt: Date.now(),
                      });
                    }
                  }}
                  className="bg-white border border-indigo-200 text-indigo-900 rounded-lg px-2 py-1 text-xs font-semibold focus:ring-1 focus:ring-indigo-500 cursor-pointer shadow-2xs"
                  title="Ganti akun QRIS untuk sesi ini"
                >
                  {sessionPaymentMethods.allQrisAccounts.map((q) => (
                    <option key={q.id} value={q.id}>
                      {q.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          ) : (
            onOpenQrisSettings && (
              <button
                type="button"
                onClick={onOpenQrisSettings}
                className="inline-flex items-center gap-1.5 bg-amber-50 border border-amber-200 hover:bg-amber-100 text-amber-800 rounded-lg px-2.5 py-1 text-xs font-bold transition-colors"
                title="Masukkan / upload QRIS"
              >
                <QrCode className="w-3.5 h-3.5 text-amber-600" />
                <span>+ Masukkan QRIS</span>
              </button>
            )
          )}

          {sessionPaymentMethods.bankAccounts.map((b) => (
            <span
              key={b.id}
              className="inline-flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1 text-xs text-slate-800"
            >
              <Building className="w-3 h-3 text-indigo-600 shrink-0" />
              <span className="font-bold text-indigo-950">{b.bankName}</span>
              <span className="font-mono text-slate-600 text-[11px]">{b.accountNumber}</span>
              <span className="text-[10px] text-slate-400">({b.accountHolder})</span>
            </span>
          ))}
          {sessionPaymentMethods.eWallets.map((w) => (
            <span
              key={w.id}
              className="inline-flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1 text-xs text-slate-800"
            >
              <Wallet className="w-3 h-3 text-emerald-600 shrink-0" />
              <span className="font-bold text-emerald-950">{w.walletType}</span>
              <span className="font-mono text-slate-600 text-[11px]">{w.accountNumber}</span>
              <span className="text-[10px] text-slate-400">({w.accountHolder})</span>
            </span>
          ))}
          {sessionPaymentMethods.bankAccounts.length === 0 && sessionPaymentMethods.eWallets.length === 0 && (
            <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-2.5 w-full flex items-center justify-between gap-2">
              <span>Belum ada rekening/e-wallet yang dipilih untuk sesi ini.</span>
              <button
                type="button"
                onClick={() => setShowPaymentMethodsModal(true)}
                className="font-bold underline text-amber-900 shrink-0"
              >
                Pilih Sekarang
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Reconciliation Card & Total Summary Actions */}
      <div className="bg-slate-900 text-white rounded-2xl p-4 sm:p-5 shadow-sm space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-indigo-400" />
            <span className="text-xs font-bold text-slate-200">
              Verifikasi Matematika Presisi
            </span>
          </div>

          <span
            className={`text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-lg ${
              isReconciled
                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
            }`}
          >
            {isReconciled ? 'Exact Match (Rp 0 Selisih)' : `Selisih: Rp ${discrepancy}`}
          </span>
        </div>

        {(totalDiscount > 0 || globalDiscount > 0) && (
          <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-3 space-y-1 text-xs">
            {(itemDiscountTotal || 0) > 0 && (
              <div className="flex items-center justify-between text-slate-300">
                <span>Diskon Item</span>
                <span className="font-semibold text-emerald-300">
                  -{formatCurrency(itemDiscountTotal || 0, session.currency)}
                </span>
              </div>
            )}
            <div className="flex items-center justify-between text-slate-300">
              <span>Diskon Per Struk</span>
              <span className="font-semibold text-emerald-300">
                -{formatCurrency(receiptDiscountTotal, session.currency)}
              </span>
            </div>
            <div className="flex items-center justify-between text-slate-300">
              <span className="flex items-center gap-1.5">
                <span>Diskon Total Semua Bill (Per Orang)</span>
                <button
                  type="button"
                  onClick={() => handleOpenDiscountModal(undefined, 'all_bills')}
                  className="text-[10px] font-bold text-indigo-300 hover:text-indigo-200 underline"
                >
                  Ubah
                </button>
              </span>
              <span className="font-semibold text-rose-300">
                -{formatCurrency(globalDiscount, session.currency)}
              </span>
            </div>
            <div className="flex items-center justify-between pt-1 border-t border-slate-700 text-white font-bold">
              <span>Total Diskon Gabungan</span>
              <span className="text-emerald-300">
                -{formatCurrency(totalDiscount, session.currency)}
              </span>
            </div>
          </div>
        )}

        {/* Progress: Paid vs Remaining */}
        <div className="space-y-1.5 pt-1 border-t border-slate-800">
          <div className="flex items-center justify-between text-xs text-slate-300">
            <span>
              Terkumpul:{' '}
              <strong className="text-white">
                {paidCount} dari {totalMembers} lunas
              </strong>
            </span>
            <span className="text-indigo-400 font-bold">
              {formatCurrency(paidTotal, session.currency)}
            </span>
          </div>
          <div className="w-full bg-slate-800 h-2 rounded-full overflow-hidden">
            <div
              className="bg-indigo-500 h-full transition-all duration-300"
              style={{
                width: `${totalMembers > 0 ? (paidCount / totalMembers) * 100 : 0}%`,
              }}
            />
          </div>
        </div>

        {/* Primary Actions: PNG Summary + Public Payment Hub */}
        <div className="pt-2 border-t border-slate-800 grid grid-cols-1 sm:grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setShowTotalSummaryModal(true)}
            className="w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white text-xs font-bold rounded-xl transition-all flex items-center justify-center gap-2 shadow-xs"
          >
            <ImageIcon className="w-4 h-4 text-indigo-200" />
            <span>Bagikan / Unduh PNG Total</span>
          </button>

          <button
            type="button"
            onClick={() => setShowPaymentHubModal(true)}
            className="w-full py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white text-xs font-bold rounded-xl transition-all flex items-center justify-center gap-2 shadow-xs"
          >
            <Link2 className="w-4 h-4 text-emerald-100" />
            <span>
              {session.paymentHub?.shareToken
                ? session.paymentHub.isActive
                  ? isClosed
                    ? 'Kelola Hub (Ditutup)'
                    : 'Kelola Payment Hub (Aktif)'
                  : 'Kelola Payment Hub (Nonaktif)'
                : 'Buat Link Payment Hub'}
            </span>
          </button>
        </div>

        {/* Live AI Proof Verification Activity Banner */}
        {proofStats && (
          <div className="pt-2 border-t border-slate-800 flex items-center justify-between gap-2 flex-wrap text-[11px]">
            <div className="flex items-center gap-2 flex-wrap text-slate-300">
              {proofStats.analyzingCount > 0 ? (
                <span className="inline-flex items-center gap-1.5 text-sky-300 font-bold">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>AI memverifikasi {proofStats.analyzingCount} bukti baru secara otomatis...</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-slate-200 font-semibold">
                  <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                  <span>
                    {hubProofs.length} bukti masuk
                    {proofStats.autoApprovedCount > 0 ? ` • ${proofStats.autoApprovedCount} otomatis LUNAS` : ''}
                    {proofStats.pendingReviewCount > 0 ? ` • ${proofStats.pendingReviewCount} menunggu review` : ''}
                    {proofStats.failedAiCount > 0 ? ` • ${proofStats.failedAiCount} gagal analisa AI` : ''}
                  </span>
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setShowPaymentHubModal(true)}
              className="text-sky-300 hover:text-sky-200 font-bold underline shrink-0"
            >
              Lihat Hasil Analisis AI
            </button>
          </div>
        )}

        {/* Bill Lifecycle: Close / Reopen without deleting history */}
        <div className="pt-2 border-t border-slate-800 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <p className="text-[11px] text-slate-400">
              {isClosed
                ? 'Tagihan ditutup: riwayat tetap tersimpan & upload bukti baru di Payment Hub dinonaktifkan.'
                : 'Tandai tagihan selesai jika semua sudah final (upload bukti baru ditutup, riwayat tetap tersimpan).'}
            </p>
            <button
              type="button"
              disabled={togglingClosed}
              onClick={handleToggleClosed}
              className={`px-3 py-1.5 rounded-lg text-[11px] font-bold border transition-colors inline-flex items-center gap-1.5 shrink-0 disabled:opacity-60 ${
                isClosed
                  ? 'bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 border-emerald-500/40'
                  : 'bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border-amber-500/40'
              }`}
            >
              {togglingClosed ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : isClosed ? (
                <Unlock className="w-3.5 h-3.5" />
              ) : (
                <Lock className="w-3.5 h-3.5" />
              )}
              <span>{isClosed ? 'Buka Kembali Tagihan' : 'Tutup Tagihan'}</span>
            </button>
          </div>
          {lifecycleError && (
            <div className="p-2.5 bg-rose-950/70 border border-rose-500/40 rounded-lg text-[11px] text-rose-200 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{lifecycleError}</span>
            </div>
          )}
        </div>
      </div>

      {/* Quick navigation to adjust prior steps */}
      <div className="flex items-center justify-between text-xs text-slate-600 px-1">
        <span className="font-bold text-[11px] uppercase tracking-wider text-slate-400">
          Edit Data Sesi:
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onEditMembers}
            className="text-indigo-600 hover:text-indigo-700 font-semibold hover:underline flex items-center gap-1"
          >
            <Edit3 className="w-3 h-3" />
            <span>Edit Anggota</span>
          </button>
          <span className="text-slate-300">•</span>
          <button
            type="button"
            onClick={onEditReceipts}
            className="text-indigo-600 hover:text-indigo-700 font-semibold hover:underline flex items-center gap-1"
          >
            <Edit3 className="w-3 h-3" />
            <span>Edit Struk</span>
          </button>
          <span className="text-slate-300">•</span>
          <button
            type="button"
            onClick={() => handleOpenDiscountModal()}
            className="text-rose-600 hover:text-rose-700 font-semibold hover:underline flex items-center gap-1"
          >
            <Tag className="w-3 h-3" />
            <span>Atur Diskon</span>
          </button>
        </div>
      </div>

      {/* Prominent Receipt Inspection Strip (distinct from emerald approval & indigo billing actions) */}
      {receiptPhotosToInspect.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-2xl p-3.5 shadow-2xs space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5 text-sky-600" />
              <span>Arsip Foto &amp; Hasil Scan Struk</span>
            </span>
          </div>
          <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2">
            {receiptPhotosToInspect.map((rec) => (
              <div
                key={rec.id}
                className="flex items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 flex-1 min-w-[230px]"
              >
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-900 truncate">
                    {rec.merchantName || rec.name}
                  </div>
                  <div className="text-[11px] text-slate-500 font-mono">
                    {formatCurrency(rec.grandTotal, session.currency)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setViewingReceiptPhoto(rec)}
                  className="px-3.5 py-2 min-h-[38px] bg-sky-50 hover:bg-sky-100 active:bg-sky-200 text-sky-900 border-2 border-sky-300 text-xs font-bold rounded-xl shadow-2xs transition-colors flex items-center gap-1.5 shrink-0"
                >
                  <FileText className="w-4 h-4 text-sky-700 shrink-0" />
                  <span>Lihat Struk</span>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Members Consolidated Cards */}
      <div className="space-y-3">
        <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
          Rincian Tagihan Tiap Orang ({memberBills.length})
        </div>

        {visibleMemberBills.map((member) => {
          const isPayer = member.isPayer || session.payerMemberId === member.memberId;
          const isPaid = member.paymentStatus === 'manually_paid' || isPayer;
          const isExpanded = !!expandedMembers[member.memberId];

          return (
            <div
              key={member.memberId}
              className={`bg-white rounded-2xl border transition-colors p-4 space-y-3 shadow-xs ${
                isPayer
                  ? 'border-amber-300 bg-amber-50/25 ring-1 ring-amber-200'
                  : isPaid
                  ? 'border-emerald-200 bg-emerald-50/10'
                  : 'border-slate-200'
              }`}
            >
              {/* Member Header */}
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={() => handleTogglePaidStatus(member.memberId)}
                    disabled={isPayer}
                    className={`shrink-0 transition-colors ${
                      isPayer
                        ? 'cursor-default'
                        : 'text-slate-400 hover:text-indigo-600'
                    }`}
                    title={
                      isPayer
                        ? 'Status Payer'
                        : isPaid
                        ? 'Tandai belum bayar'
                        : 'Tandai sudah lunas'
                    }
                  >
                    {isPaid ? (
                      <CheckCircle2
                        className={`w-6 h-6 ${
                          isPayer
                            ? 'text-emerald-600 fill-emerald-100'
                            : 'text-emerald-600'
                        }`}
                      />
                    ) : (
                      <Circle className="w-6 h-6 text-slate-300 hover:text-indigo-500" />
                    )}
                  </button>

                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: member.color }}
                      />
                      <h3 className="font-bold text-slate-900 text-base truncate">
                        {member.memberName}
                      </h3>
                      {isPayer ? (
                        <span className="text-[10px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 border border-amber-300 flex items-center gap-1 shadow-2xs">
                          <Crown className="w-2.5 h-2.5 fill-amber-500 text-amber-600" />
                          Payer
                        </span>
                      ) : isPaid ? (
                        <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200">
                          Lunas
                        </span>
                      ) : (
                        <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200">
                          Belum Bayar
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 text-xs text-slate-500 mt-0.5 flex-wrap">
                      <span>{member.receiptBreakdowns.length} struk</span>
                      {member.totalDiscount > 0 ? (
                        <button
                          type="button"
                          onClick={() => handleOpenDiscountModal(member.memberId)}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-[10px] font-bold transition-colors cursor-pointer"
                          title={`Total diskon: -${formatCurrency(member.totalDiscount, session.currency)}${
                            (member.globalDiscountShare || 0) > 0
                              ? ` (termasuk diskon total semua bill -${formatCurrency(member.globalDiscountShare || 0, session.currency)})`
                              : ''
                          }`}
                        >
                          <Tag className="w-2.5 h-2.5 text-emerald-600" />
                          <span>Diskon: -{formatCurrency(member.totalDiscount, session.currency)}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleOpenDiscountModal(member.memberId)}
                          className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-400 hover:text-rose-600 transition-colors cursor-pointer"
                          title="Tambah diskon / voucher khusus untuk anggota ini"
                        >
                          <Tag className="w-2.5 h-2.5" />
                          <span>+ Diskon</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <div className="text-right shrink-0">
                  <div className="text-lg font-black text-slate-900">
                    {formatCurrency(member.finalTotal, session.currency)}
                  </div>
                  <button
                    type="button"
                    onClick={() => toggleExpand(member.memberId)}
                    className="text-[11px] font-medium text-slate-500 hover:text-slate-900 inline-flex items-center gap-0.5 mt-0.5"
                  >
                    <span>{isExpanded ? 'Tutup rincian' : 'Lihat rincian'}</span>
                    {isExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                  </button>
                </div>
              </div>

              {/* Action Buttons: Show QRIS & Share PNG/WA + Set Payer if not */}
              <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
                {!isPayer && (
                  <button
                    type="button"
                    onClick={() => handleSetPayer(member.memberId)}
                    className="py-2 px-2.5 bg-amber-50 hover:bg-amber-100 active:bg-amber-200 text-amber-900 text-xs font-bold rounded-xl border border-amber-200 transition-colors flex items-center justify-center gap-1 shrink-0"
                    title="Jadikan member ini sebagai Payer"
                  >
                    <Crown className="w-3.5 h-3.5 text-amber-600" />
                    <span className="hidden sm:inline">Set Payer</span>
                  </button>
                )}

                {sessionPaymentMethods.hasQris && (
                  <button
                    type="button"
                    onClick={() => {
                      if (!sessionPaymentMethods.includeQris) {
                        onUpdateSession({ ...session, includeQris: true, updatedAt: Date.now() });
                      }
                      setSelectedMemberForQris(member);
                    }}
                    className="py-2 px-3 bg-indigo-50 hover:bg-indigo-100 active:bg-indigo-200 text-indigo-700 text-xs font-bold rounded-xl border border-indigo-200 transition-colors flex items-center justify-center gap-1.5"
                    title="Lihat QRIS personal"
                  >
                    <QrCode className="w-4 h-4 text-indigo-600" />
                    <span>QRIS</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setSelectedMemberForShare(member)}
                  className="flex-1 py-2 px-3 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white text-xs font-bold rounded-xl shadow-xs transition-all flex items-center justify-center gap-1.5"
                >
                  <Share2 className="w-4 h-4" />
                  <span>Kirim Tagihan (PNG / WA)</span>
                </button>
              </div>

              {/* Expanded Breakdown per Receipt */}
              {isExpanded && (
                <div className="pt-3 border-t border-slate-200/80 space-y-3 bg-slate-50 -mx-4 -mb-4 p-4 rounded-b-2xl">
                  {member.receiptBreakdowns.map((b) => (
                    <div key={b.receiptId} className="space-y-1 text-xs">
                      <div className="font-bold text-slate-800 text-[11px] uppercase tracking-wider">
                        {b.receiptName || b.merchantName}
                      </div>

                      <div className="space-y-1 pl-2 border-l-2 border-slate-200">
                        {b.items.map((i) => {
                          const qtyText = formatMemberQuantity(
                            i.memberQuantity ?? ((i.portions / (i.totalPortions || 1)) * (i.quantity || 1))
                          );
                          const hasItemDiscounts = Boolean(i.discountEntries && i.discountEntries.length > 0);
                          if (!hasItemDiscounts) {
                            return (
                              <div key={i.itemId} className="flex justify-between text-slate-700">
                                <span>
                                  <span className="font-bold text-slate-900 mr-1.5">{qtyText}</span>
                                  {i.itemName}
                                </span>
                                <span className="font-semibold">
                                  {formatCurrency(i.amount, session.currency)}
                                </span>
                              </div>
                            );
                          }
                          const grossDisp = i.grossAmount ?? i.amount;
                          return (
                            <div key={i.itemId} className="space-y-0.5 py-0.5 text-slate-700">
                              <div className="flex justify-between">
                                <span>
                                  <span className="font-bold text-slate-900 mr-1.5">{qtyText}</span>
                                  {i.itemName}
                                </span>
                                <span className="font-medium text-slate-500">
                                  {formatCurrency(grossDisp, session.currency)}
                                </span>
                              </div>
                              <div className="pl-3 space-y-0.5 text-[11px]">
                                {i.discountEntries!.map((de, dIdx) => (
                                  <div key={`${i.itemId}_disc_${dIdx}`} className="flex justify-between text-emerald-700">
                                    <span>{de.name}</span>
                                    <span className="font-medium">−{formatCurrency(de.amount, session.currency)}</span>
                                  </div>
                                ))}
                                <div className="flex justify-between text-slate-900 font-semibold">
                                  <span>Harga setelah diskon</span>
                                  <span>{formatCurrency(i.amount, session.currency)}</span>
                                </div>
                              </div>
                            </div>
                          );
                        })}

                        {b.taxShare > 0 && (
                          <div className="flex justify-between text-slate-500">
                            <span>Pajak</span>
                            <span>{formatCurrency(b.taxShare, session.currency)}</span>
                          </div>
                        )}

                        {b.serviceShare > 0 && (
                          <div className="flex justify-between text-slate-500">
                            <span>Layanan</span>
                            <span>{formatCurrency(b.serviceShare, session.currency)}</span>
                          </div>
                        )}

                        {b.discountShare > 0 && (
                          <div className="flex justify-between items-center text-emerald-700 bg-emerald-50/70 px-2 py-0.5 rounded text-xs">
                            <span className="flex items-center gap-1">
                              <span>Porsi Diskon Struk</span>
                              <span className="text-[10px] text-emerald-600 font-semibold">(Proporsional)</span>
                            </span>
                            <span className="font-bold">-{formatCurrency(b.discountShare, session.currency)}</span>
                          </div>
                        )}

                        {b.personalDiscount && b.personalDiscount > 0 ? (
                          <div className="flex justify-between items-center text-rose-700 bg-rose-50/70 px-2 py-0.5 rounded text-xs font-medium">
                            <span>Diskon Pribadi ({member.memberName})</span>
                            <span className="font-bold">-{formatCurrency(b.personalDiscount, session.currency)}</span>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  ))}
                  {(member.globalDiscountShare || 0) > 0 && (
                    <div className="pt-2 border-t border-slate-200 space-y-1 text-xs">
                      {member.preGlobalTotal !== undefined && (
                        <div className="flex justify-between text-slate-500">
                          <span>Subtotal Sebelum Diskon Total</span>
                          <span className="font-semibold">
                            {formatCurrency(member.preGlobalTotal, session.currency)}
                          </span>
                        </div>
                      )}
                      <div className="flex justify-between items-center text-rose-700 bg-rose-50/80 border border-rose-200/70 px-2.5 py-1 rounded-lg">
                        <span className="font-semibold">
                          Diskon Total Semua Bill ({member.memberName})
                        </span>
                        <span className="font-bold">
                          -{formatCurrency(member.globalDiscountShare || 0, session.currency)}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      {memberBills.length > visibleMemberCount && (
        <button
          type="button"
          onClick={() => setVisibleMemberCount((c) => c + 20)}
          className="w-full py-2.5 bg-white hover:bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-indigo-600 transition-colors shadow-2xs"
        >
          Tampilkan lebih banyak ({memberBills.length - visibleMemberCount} anggota lagi)
        </button>
      )}
      </div>

      {/* Floating Modal for QRIS */}
      {selectedMemberForQris && (
        <Suspense fallback={null}>
          <QrisModal
            member={selectedMemberForQris}
            merchantName={sessionPaymentMethods.qrisName || session.merchantQrisName || session.name || 'NanSplit Host'}
            currency={session.currency}
            onClose={() => setSelectedMemberForQris(null)}
            onMarkPaid={(id) => handleTogglePaidStatus(id)}
          />
        </Suspense>
      )}

      {/* Floating Modal for Sharing Personal Bill (PNG / WA) */}
      {selectedMemberForShare && (
        <Suspense fallback={null}>
          <ShareBillModal
            member={selectedMemberForShare}
            session={session}
            currency={session.currency}
            onClose={() => setSelectedMemberForShare(null)}
          />
        </Suspense>
      )}

      {/* Floating Modal for Total Summary PNG */}
      {showTotalSummaryModal && (
        <Suspense fallback={null}>
          <TotalSummaryModal
            session={session}
            grandTotal={grandTotal}
            preGlobalGrandTotal={preGlobalGrandTotal}
            receiptDiscountTotal={receiptDiscountTotal}
            globalDiscount={globalDiscount}
            totalDiscount={totalDiscount}
            memberBills={memberBills}
            currency={session.currency}
            onClose={() => setShowTotalSummaryModal(false)}
          />
        </Suspense>
      )}

      {/* Modal for selecting active payment methods for this session */}
      {showPaymentMethodsModal && (
        <Suspense fallback={null}>
          <SessionPaymentMethodsModal
            isOpen={showPaymentMethodsModal}
            session={session}
            onClose={() => setShowPaymentMethodsModal(false)}
            onSave={handleSavePaymentMethods}
            onOpenPaymentSettings={onOpenQrisSettings}
          />
        </Suspense>
      )}

      {/* Modal for setting per-person discount (per-receipt & total all bills) */}
      {showDiscountModal && (
        <Suspense fallback={null}>
          <MemberDiscountModal
            isOpen={showDiscountModal}
            session={session}
            initialMemberId={selectedMemberForDiscount}
            initialScope={discountModalInitialScope}
            onClose={() => {
              setShowDiscountModal(false);
              setSelectedMemberForDiscount(undefined);
            }}
            onSaveDiscounts={handleSaveMemberDiscounts}
            onSaveMemberGlobalDiscounts={handleSaveMemberGlobalDiscounts}
            onSaveAllDiscounts={handleSaveAllDiscounts}
          />
        </Suspense>
      )}

      {/* Modal for Payment Hub Management */}
      {showPaymentHubModal && (
        <Suspense fallback={null}>
          <PaymentHubManageModal
            isOpen={showPaymentHubModal}
            session={session}
            memberBills={memberBills}
            onClose={() => setShowPaymentHubModal(false)}
            onUpdateSession={onUpdateSession}
            onRequestGoogleLogin={() => onRequestGoogleLogin?.()}
            onPreviewPublicHub={(token) => onPreviewPublicHub?.(token)}
          />
        </Suspense>
      )}

      {viewingReceiptPhoto && (
        <Suspense fallback={null}>
          <ReceiptPhotoModal
            receipt={viewingReceiptPhoto}
            isOpen={Boolean(viewingReceiptPhoto)}
            sessionId={session.id}
            ownerUid={ownerAuthUid || session.userId}
            shareToken={activeShareToken || undefined}
            receiptIndex={Math.max(
              0,
              session.receipts.findIndex((r) => r.id === viewingReceiptPhoto.id)
            )}
            onClose={() => setViewingReceiptPhoto(null)}
            onUpdateReceipt={(updatedRec) => {
              setViewingReceiptPhoto(updatedRec);
              onUpdateSession({
                ...session,
                receipts: session.receipts.map((r) => (r.id === updatedRec.id ? updatedRec : r)),
                updatedAt: Date.now(),
              });
            }}
          />
        </Suspense>
      )}

      {/* Sticky Bottom Actions */}
      <div className="fixed bottom-0 inset-x-0 bg-white border-t border-slate-200 py-3 px-4 z-20 shadow-lg">
        <div className="max-w-2xl mx-auto flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onEditReceipts}
            className="px-4 py-2 text-xs sm:text-sm font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition-colors flex items-center gap-1.5"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Kembali ke Struk</span>
          </button>

          <button
            id="billing-start-new-btn"
            type="button"
            onClick={onNewSplit}
            className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white font-medium text-xs sm:text-sm rounded-xl shadow-xs transition-colors flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4 text-white" />
            <span>Mulai Sesi Baru</span>
          </button>
        </div>
      </div>
    </div>
  );
};

