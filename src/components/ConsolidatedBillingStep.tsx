import { isBillSettled } from '../utils/billSummary';
import { createProofChime, playSound } from '../utils/sound';
import React, { useState, useMemo, Suspense } from 'react';
import {
  QrCode,
  Share2,
  CheckCircle2,
  Circle,
  ChevronDown,
  Link2,
  Lock,
  Loader2,
  AlertCircle,
  X,
  ChevronRight,
  Pencil,
} from 'lucide-react';
import { BillSession, MemberConsolidatedBill, Receipt, TransferProofSubmission } from '../types';
import {
  calculateSessionBill,
  formatMemberQuantity,
  getReceiptEffectiveCharges,
} from '../services/calculationEngine';
import { Collapsible } from './MotionKit';
import { BillCard } from './BillCard';
import { BottomBar, barPrimaryClass, barSecondaryClass } from './BottomBar';
import { formatDateId } from '../utils/date';
import { preloadInOrder } from '../utils/afterMotion';
import { lazyReady } from '../utils/lazyReady';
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
import { SearchList } from './SearchList';

const QrisModal = lazyReady(() => import('./QrisModal').then((m) => m.QrisModal));
const ShareBillModal = lazyReady(() => import('./ShareBillModal').then((m) => m.ShareBillModal));
const TotalSummaryModal = lazyReady(() => import('./TotalSummaryModal').then((m) => m.TotalSummaryModal));
const SessionPaymentMethodsModal = lazyReady(() => import('./SessionPaymentMethodsModal').then((m) => m.SessionPaymentMethodsModal));
const MemberDiscountModal = lazyReady(() => import('./MemberDiscountModal').then((m) => m.MemberDiscountModal));
const PaymentHubManageModal = lazyReady(() => import('./PaymentHubManageModal').then((m) => m.PaymentHubManageModal));
const ReceiptPhotoModal = lazyReady(() => import('./ReceiptPhotoModal').then((m) => m.ReceiptPhotoModal));

/** Isi lembar diunduh lebih dulu, supaya langsung terbuka saat tombolnya ditekan. */
const billSheets = [
  QrisModal.preload,
  ShareBillModal.preload,
  PaymentHubManageModal.preload,
  SessionPaymentMethodsModal.preload,
  MemberDiscountModal.preload,
  TotalSummaryModal.preload,
  ReceiptPhotoModal.preload,
  () => import('../utils/qrisCardGenerator'),
];

interface ConsolidatedBillingStepProps {
  session: BillSession;
  onUpdateSession: (updatedSession: BillSession) => void;
  onEditDetails: () => void;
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
  onEditDetails,
  onEditMembers,
  onEditReceipts,
  onNewSplit,
  onOpenQrisSettings,
  onRequestGoogleLogin,
  onPreviewPublicHub,
}) => {
  const [qrisMemberId, setQrisMemberId] = useState<string | null>(null);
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

  React.useEffect(() => preloadInOrder(billSheets), []);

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

    const chime = createProofChime();
    const unsub = PaymentHubService.subscribeOwnerProofs(
      ownerAuthUid,
      activeShareToken,
      (proofList) => {
        if (!active) return;
        latestProofsSnapshot = proofList;
        chime(proofList);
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
    allocatedGrandTotal,
    unallocatedItemsTotal,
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

  // Diambil dari hitungan terbaru, jadi kode QRIS ikut muncul setelah QRIS baru dinyalakan
  const selectedMemberForQris = qrisMemberId ? memberBills.find((m) => m.memberId === qrisMemberId) : undefined;

  /** Orang dicari dari namanya atau dari pesanannya */
  const memberSearchText = (m: (typeof memberBills)[number]) =>
    [m.memberName, ...m.receiptBreakdowns.flatMap((b) => b.items.map((i) => i.itemName))].join(' ');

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

    const updatedSession: BillSession = {
      ...session,
      paymentStatuses: updatedStatuses,
      updatedAt: Date.now(),
    };
    onUpdateSession(updatedSession);
    playSound(nextStatus !== 'manually_paid' ? 'undo' : isBillSettled(updatedSession) ? 'allPaid' : 'paid');
  };

  const handleSetPayer = (memberId: string) => {
    const nextPayer = session.payerMemberId === memberId ? undefined : memberId;
    onUpdateSession({
      ...session,
      payerMemberId: nextPayer,
      updatedAt: Date.now(),
    });
  };

  const memberActionClass =
    'px-4 bg-raised hover:bg-raised-2 text-ink text-sm font-medium rounded-full transition-colors cursor-pointer';
  const settingRowClass =
    'w-full min-h-14 px-4 py-2 text-left text-base text-ink hover:bg-raised transition-colors flex items-center justify-between gap-3 cursor-pointer';

  return (
    <div className="max-w-xl lg:max-w-5xl mx-auto px-4 pt-5 pb-28">
      <header className="mb-5">
        <h1 className="text-2xl font-semibold tracking-tight text-ink break-words">
          {session.name || 'Tagihan'}
        </h1>
        {isEditingSessionDate ? (
          <div className="mt-2 flex items-center gap-2 max-w-sm">
            <input
              type="date"
              value={draftSessionDate}
              onChange={(e) => setDraftSessionDate(e.target.value)}
              className="flex-1 min-w-0 px-4 rounded-full bg-raised text-base text-ink"
              aria-label="Tanggal tagihan"
              autoFocus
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
              className="px-4 rounded-full bg-brand hover:bg-card text-white text-sm font-semibold transition-colors cursor-pointer"
            >
              Simpan
            </button>
            <button
              type="button"
              onClick={() => {
                setDraftSessionDate(session.date || '');
                setIsEditingSessionDate(false);
              }}
              className="shrink-0 rounded-full hover:bg-raised text-muted flex items-center justify-center transition-colors cursor-pointer"
              aria-label="Batal ubah tanggal"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              setDraftSessionDate(session.date || '');
              setIsEditingSessionDate(true);
            }}
            className="flex items-center gap-2 text-left text-sm text-muted hover:text-ink transition-colors cursor-pointer"
            aria-label={`Ubah tanggal, sekarang ${formatDateId(session.date)}`}
          >
            <span>
              {[formatDateId(session.date), session.location, `${session.receipts.length} struk`]
              .filter(Boolean)
              .join(' · ')}
            </span>
            <Pencil className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          </button>
        )}
      </header>

      <div className="space-y-8 lg:space-y-0 lg:grid lg:grid-cols-2 lg:gap-8 lg:items-start">
        <div className="space-y-4">
          {isClosed && (
            <div className="p-4 rounded-2xl bg-warn-soft text-warn text-sm flex items-center gap-3">
              <Lock className="w-5 h-5 shrink-0" />
              <span>Tagihan ditutup. Teman tidak bisa mengirim bukti baru.</span>
            </div>
          )}

          <BillCard
            paidCount={paidCount}
            memberCount={totalMembers}
            remaining={Math.max(0, allocatedGrandTotal - paidTotal)}
            total={grandTotal}
            currency={session.currency}
          >
            <label className="mt-5 flex items-center justify-between gap-3 text-sm text-on-card">
              <span className="shrink-0">Ditalangi</span>
              <span className="relative min-w-0 max-w-[65%]">
              <select
                value={session.payerMemberId || ''}
                onChange={(e) => handleSetPayer(e.target.value)}
                className="appearance-none w-full truncate pl-4 pr-11 rounded-full bg-white/15 hover:bg-white/20 text-white text-base font-medium cursor-pointer [&>option]:bg-surface [&>option]:text-ink"
              >
                <option value="">Pilih orang</option>
                {session.members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
              <ChevronDown className="absolute right-4 top-3 w-5 h-5 text-white pointer-events-none" aria-hidden="true" />
              </span>
            </label>
          </BillCard>

          {!isReconciled && (
            <button
              type="button"
              onClick={onEditReceipts}
              className="w-full p-4 rounded-2xl bg-warn-soft text-warn text-sm text-left flex items-center gap-3 cursor-pointer"
            >
              <AlertCircle className="w-5 h-5 shrink-0" />
              <span className="flex-1">
                {formatCurrency(Math.abs(discrepancy) || unallocatedItemsTotal, session.currency)} belum dibagi
              </span>
              <span className="font-semibold">Bagi</span>
            </button>
          )}

          {proofStats && (
            <button
              type="button"
              onClick={() => setShowPaymentHubModal(true)}
              className="w-full p-4 rounded-2xl bg-surface hover:bg-raised text-sm text-left flex items-center gap-3 transition-colors cursor-pointer"
            >
              {proofStats.analyzingCount > 0 && (
                <Loader2 className="w-5 h-5 animate-spin text-muted shrink-0" />
              )}
              <span className="flex-1 min-w-0">
                <span className="block text-base text-ink">
                  {proofStats.analyzingCount > 0
                    ? `Mengecek ${proofStats.analyzingCount} bukti baru`
                    : proofStats.pendingReviewCount > 0
                      ? `${proofStats.pendingReviewCount} bukti perlu kamu cek`
                      : `${hubProofs.length} bukti masuk`}
                </span>
                {(proofStats.autoApprovedCount > 0 || proofStats.failedAiCount > 0) && (
                  <span className="block text-muted">
                    {[
                      proofStats.autoApprovedCount > 0 && `${proofStats.autoApprovedCount} otomatis lunas`,
                      proofStats.failedAiCount > 0 && `${proofStats.failedAiCount} gagal dicek`,
                    ]
                      .filter(Boolean)
                      .join(', ')}
                  </span>
                )}
              </span>
              <ChevronRight className="w-5 h-5 text-muted shrink-0" />
            </button>
          )}
        </div>

        <section className="space-y-3 lg:row-span-2">
          <h2 className="text-xl font-semibold text-ink">Tagihan tiap orang</h2>
          <SearchList<(typeof memberBills)[number]> items={memberBills} idOf={(m) => m.memberId} textOf={memberSearchText} label="Cari nama atau menu">
          {(shown, searching) => (
          <>
          <div className="bg-surface rounded-3xl overflow-hidden divide-y divide-line">
            {(searching ? shown : visibleMemberBills).map((member) => {
              const isPayer = member.isPayer || session.payerMemberId === member.memberId;
              const isPaid = member.paymentStatus === 'manually_paid' || isPayer;
              const isExpanded = !!expandedMembers[member.memberId];

              return (
                <div key={member.memberId}>
                  <div className="flex items-center pl-1.5 pr-2">
                    <button
                      type="button"
                      onClick={() => handleTogglePaidStatus(member.memberId)}
                      disabled={isPayer}
                      className="w-11 h-11 shrink-0 flex items-center justify-center cursor-pointer disabled:cursor-default"
                      aria-pressed={isPaid}
                      aria-label={
                        isPayer
                          ? `${member.memberName} yang menalangi`
                          : isPaid
                            ? `Tandai ${member.memberName} belum bayar`
                            : `Tandai ${member.memberName} sudah lunas`
                      }
                    >
                      {isPaid ? (
                        <CheckCircle2 className="w-6 h-6 text-success" />
                      ) : (
                        <Circle className="w-6 h-6 text-muted" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleExpand(member.memberId)}
                      aria-expanded={isExpanded}
                      className="flex-1 min-w-0 min-h-18 py-3 pl-1.5 pr-2 text-left flex items-center gap-3 cursor-pointer"
                    >
                      <span className="flex-1 min-w-0">
                        <span
                          className={`block text-base font-medium text-ink ${isExpanded ? 'break-words' : 'truncate'}`}
                        >
                          {member.memberName}
                        </span>
                        <span className={`block text-sm ${isPaid ? 'text-success' : 'text-muted'}`}>
                          {isPayer ? 'Talangan' : isPaid ? 'Lunas' : 'Belum bayar'}
                          {member.totalDiscount > 0 && (
                            <span className="text-muted">
                              {' '}
                              · diskon {formatCurrency(member.totalDiscount, session.currency)}
                            </span>
                          )}
                        </span>
                      </span>
                      <span className="text-base text-ink whitespace-nowrap">
                        {formatCurrency(member.finalTotal, session.currency)}
                      </span>
                      <ChevronDown
                        className={`w-5 h-5 text-muted shrink-0 transition-transform ${isExpanded ? 'rotate-180' : ''}`}
                      />
                    </button>
                  </div>

                  <Collapsible open={isExpanded}>
                    <div className="px-4 pb-4 space-y-4">
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => setSelectedMemberForShare(member)}
                          className={`px-4 text-sm rounded-full transition-colors flex items-center gap-2 cursor-pointer ${
                            isPaid
                              ? 'bg-raised hover:bg-raised-2 text-ink font-medium'
                              : 'bg-brand hover:bg-card text-white font-semibold'
                          }`}
                        >
                          <Share2 className="w-4 h-4" />
                          <span>Kirim tagihan</span>
                        </button>
                        {sessionPaymentMethods.hasQris && (
                          <button
                            type="button"
                            onClick={() => {
                              if (!sessionPaymentMethods.includeQris) {
                                onUpdateSession({ ...session, includeQris: true, updatedAt: Date.now() });
                              }
                              setQrisMemberId(member.memberId);
                            }}
                            className={memberActionClass}
                          >
                            QRIS
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleOpenDiscountModal(member.memberId)}
                          className={memberActionClass}
                        >
                          Diskon
                        </button>
                        {!isPayer && (
                          <button
                            type="button"
                            onClick={() => handleSetPayer(member.memberId)}
                            className={memberActionClass}
                          >
                            Jadikan penalang
                          </button>
                        )}
                      </div>
                  {member.receiptBreakdowns.map((b) => (
                    <div key={b.receiptId} className="space-y-1 text-sm">
                      <div className="font-bold text-ink text-sm">
                        {b.receiptName || b.merchantName}
                      </div>

                      <div className="space-y-1 ">
                        {b.items.map((i) => {
                          const qtyText = formatMemberQuantity(
                            i.memberQuantity ?? ((i.portions / (i.totalPortions || 1)) * (i.quantity || 1))
                          );
                          const hasItemDiscounts = Boolean(i.discountEntries && i.discountEntries.length > 0);
                          if (!hasItemDiscounts) {
                            return (
                              <div key={i.itemId} className="flex justify-between text-ink-soft">
                                <span>
                                  <span className="font-bold text-ink mr-1.5">{qtyText}</span>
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
                            <div key={i.itemId} className="space-y-0.5 py-0.5 text-ink-soft">
                              <div className="flex justify-between">
                                <span>
                                  <span className="font-bold text-ink mr-1.5">{qtyText}</span>
                                  {i.itemName}
                                </span>
                                <span className="font-medium text-muted">
                                  {formatCurrency(grossDisp, session.currency)}
                                </span>
                              </div>
                              <div className="pl-3 space-y-0.5 text-sm">
                                {i.discountEntries!.map((de, dIdx) => (
                                  <div key={`${i.itemId}_disc_${dIdx}`} className="flex justify-between text-success">
                                    <span>{de.name}</span>
                                    <span className="font-medium">−{formatCurrency(de.amount, session.currency)}</span>
                                  </div>
                                ))}
                                <div className="flex justify-between text-ink font-semibold">
                                  <span>Harga setelah diskon</span>
                                  <span>{formatCurrency(i.amount, session.currency)}</span>
                                </div>
                              </div>
                            </div>
                          );
                        })}

                        {b.taxShare > 0 && (
                          <div className="flex justify-between text-muted">
                            <span>Pajak</span>
                            <span>{formatCurrency(b.taxShare, session.currency)}</span>
                          </div>
                        )}

                        {b.serviceShare > 0 && (
                          <div className="flex justify-between text-muted">
                            <span>Layanan</span>
                            <span>{formatCurrency(b.serviceShare, session.currency)}</span>
                          </div>
                        )}

                        {b.discountShare > 0 && (
                          <div className="flex justify-between items-center text-success">
                            <span>Diskon struk</span>
                            <span className="font-bold">-{formatCurrency(b.discountShare, session.currency)}</span>
                          </div>
                        )}

                        {b.personalDiscount && b.personalDiscount > 0 ? (
                          <div className="flex justify-between items-center text-success">
                            <span>Diskon pribadi</span>
                            <span className="font-bold">-{formatCurrency(b.personalDiscount, session.currency)}</span>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  ))}
                  {(member.globalDiscountShare || 0) > 0 && (
                    <div className="pt-2 border-t border-line space-y-1 text-sm">
                      {member.preGlobalTotal !== undefined && (
                        <div className="flex justify-between text-muted">
                          <span>Sebelum diskon</span>
                          <span className="font-semibold">
                            {formatCurrency(member.preGlobalTotal, session.currency)}
                          </span>
                        </div>
                      )}
                      <div className="flex justify-between items-center text-success">
                        <span>Diskon seluruh tagihan</span>
                        <span className="font-bold">
                          -{formatCurrency(member.globalDiscountShare || 0, session.currency)}
                        </span>
                      </div>
                    </div>
                  )}
                    </div>
                  </Collapsible>
                </div>
              );
            })}
          </div>
          {!searching && memberBills.length > visibleMemberCount && (
            <button
              type="button"
              onClick={() => setVisibleMemberCount((c) => c + 20)}
              className="w-full bg-surface hover:bg-raised rounded-full text-sm font-medium text-ink transition-colors cursor-pointer"
            >
              Tampilkan {memberBills.length - visibleMemberCount} orang lagi
            </button>
          )}
          </>
          )}
          </SearchList>
        </section>

        <div className="space-y-8">
          <section className="space-y-3">
            <h2 className="text-xl font-semibold text-ink">Tujuan transfer</h2>
            <div className="bg-surface rounded-3xl p-4 flex items-center gap-2 flex-wrap">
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
                className={`inline-flex items-center gap-2 rounded-full px-4 text-sm font-medium transition-colors cursor-pointer ${
                  sessionPaymentMethods.includeQris
                    ? 'bg-brand-soft hover:bg-brand-line text-brand-ink'
                    : 'bg-raised hover:bg-raised-2 text-muted'
                }`}
                aria-pressed={sessionPaymentMethods.includeQris}
              >
                <QrCode className="w-4 h-4" />
                <span>
                  {sessionPaymentMethods.includeQris
                    ? sessionPaymentMethods.activeQrisAccounts.length > 1
                      ? `${sessionPaymentMethods.activeQrisAccounts.length} QRIS aktif`
                      : sessionPaymentMethods.qrisName || 'QRIS aktif'
                    : 'QRIS dimatikan'}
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
                  className="px-4 rounded-full bg-raised hover:bg-raised-2 text-ink text-sm font-medium cursor-pointer"
                  aria-label="Pilih QRIS untuk tagihan ini"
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
                className="inline-flex items-center gap-2 px-4 rounded-full bg-raised hover:bg-raised-2 text-ink text-sm font-medium transition-colors cursor-pointer"
              >
                <QrCode className="w-4 h-4" />
                <span>Tambah QRIS</span>
              </button>
            )
          )}

          {sessionPaymentMethods.bankAccounts.map((b) => (
            <span key={b.id} className="w-full px-1 py-1.5 text-sm flex flex-wrap justify-between gap-x-3">
              <span className="text-base text-ink">
                {b.bankName} {b.accountNumber}
              </span>
              <span className="text-muted">a.n. {b.accountHolder}</span>
            </span>
          ))}
          {sessionPaymentMethods.eWallets.map((w) => (
            <span key={w.id} className="w-full px-1 py-1.5 text-sm flex flex-wrap justify-between gap-x-3">
              <span className="text-base text-ink">
                {w.walletType} {w.accountNumber}
              </span>
              <span className="text-muted">a.n. {w.accountHolder}</span>
            </span>
          ))}
              {sessionPaymentMethods.bankAccounts.length === 0 &&
                sessionPaymentMethods.eWallets.length === 0 && (
                  <button
                    type="button"
                    onClick={() => setShowPaymentMethodsModal(true)}
                    className="px-4 rounded-full bg-raised hover:bg-raised-2 text-ink text-sm font-medium transition-colors cursor-pointer"
                  >
                    Pilih rekening
                  </button>
                )}
            </div>
          </section>

          <section className="space-y-3">
            <h2 className="text-xl font-semibold text-ink">Atur tagihan</h2>
            <div className="bg-surface rounded-3xl overflow-hidden divide-y divide-line">
              <button type="button" onClick={() => handleOpenDiscountModal()} className={settingRowClass}>
                <span>Diskon</span>
                <span className="text-sm text-muted">
                  {totalDiscountInSession > 0
                    ? `-${formatCurrency(totalDiscountInSession, session.currency)}`
                    : 'Belum ada'}
                </span>
              </button>
              {(totalDiscount > 0 || globalDiscount > 0) && (
                <div className="px-4 py-3 space-y-1 text-sm">
            {(itemDiscountTotal || 0) > 0 && (
              <div className="flex items-center justify-between text-muted">
                <span>Diskon menu</span>
                <span className="font-semibold text-success">
                  -{formatCurrency(itemDiscountTotal || 0, session.currency)}
                </span>
              </div>
            )}
            <div className="flex items-center justify-between text-muted">
              <span>Diskon struk</span>
              <span className="font-semibold text-success">
                -{formatCurrency(receiptDiscountTotal, session.currency)}
              </span>
            </div>
            <div className="flex items-center justify-between text-muted">
              <span className="flex items-center gap-1.5">
                <span>Diskon seluruh tagihan</span>
                <button
                  type="button"
                  onClick={() => handleOpenDiscountModal(undefined, 'all_bills')}
                  className="px-2 text-sm font-medium text-brand-ink underline underline-offset-4 cursor-pointer"
                >
                  Ubah
                </button>
              </span>
              <span className="font-semibold text-success">
                -{formatCurrency(globalDiscount, session.currency)}
              </span>
            </div>
            <div className="flex items-center justify-between pt-2 border-t border-line text-ink font-semibold">
              <span>Total diskon</span>
              <span className="text-success">
                -{formatCurrency(totalDiscount, session.currency)}
              </span>
            </div>
                </div>
              )}
              <button id="billing-edit-details-btn" type="button" onClick={onEditDetails} className={settingRowClass}>
                <span>Ubah detail tagihan</span>
                <span className="text-sm text-muted">{session.currency}</span>
              </button>
              <button type="button" onClick={onEditMembers} className={settingRowClass}>
                <span>Ubah anggota</span>
                <span className="text-sm text-muted">{totalMembers} orang</span>
              </button>
              <button type="button" onClick={onEditReceipts} className={settingRowClass}>
                <span>Ubah struk</span>
                <span className="text-sm text-muted">{session.receipts.length} struk</span>
              </button>
              <button type="button" onClick={() => setShowTotalSummaryModal(true)} className={settingRowClass}>
                <span>Bagikan gambar total</span>
                <ChevronRight className="w-5 h-5 text-muted" />
              </button>
              <button
                type="button"
                disabled={togglingClosed}
                onClick={handleToggleClosed}
                className={settingRowClass}
              >
                <span>{isClosed ? 'Buka lagi tagihan' : 'Tutup tagihan'}</span>
                {togglingClosed && <Loader2 className="w-5 h-5 animate-spin text-muted" />}
              </button>
              <button id="billing-start-new-btn" type="button" onClick={onNewSplit} className={settingRowClass}>
                <span>Buat tagihan baru</span>
                <ChevronRight className="w-5 h-5 text-muted" />
              </button>
            </div>
          {lifecycleError && (
            <div role="alert" className="p-4 bg-danger-soft rounded-2xl text-sm text-danger flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-danger shrink-0 mt-0.5" />
              <span>{lifecycleError}</span>
            </div>
          )}
          </section>

          {receiptPhotosToInspect.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-xl font-semibold text-ink">Foto struk</h2>
              <div className="bg-surface rounded-3xl overflow-hidden divide-y divide-line">
            {receiptPhotosToInspect.map((rec) => (
              <div
                key={rec.id}
                className="flex items-center justify-between gap-3 pl-4 pr-2 py-2"
              >
                <div className="min-w-0">
                  <div className="text-base text-ink truncate">
                    {rec.merchantName || rec.name}
                  </div>
                  <div className="text-sm text-muted">
                    {formatCurrency(rec.grandTotal, session.currency)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setViewingReceiptPhoto(rec)}
                  className="px-4 bg-raised hover:bg-raised-2 text-ink text-sm font-medium rounded-full shrink-0 transition-colors cursor-pointer"
                >
                  <span>Lihat</span>
                </button>
              </div>
            ))}
              </div>
            </section>
          )}
        </div>
      </div>

      {/* Floating Modal for QRIS */}
      {selectedMemberForQris && (
        <Suspense fallback={null}>
          <QrisModal
            member={selectedMemberForQris}
            merchantName={sessionPaymentMethods.qrisName || session.merchantQrisName || session.name || 'NanSplit Host'}
            currency={session.currency}
            onClose={() => setQrisMemberId(null)}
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

      <BottomBar>
        <div className="flex gap-2">
          <button type="button" onClick={() => setShowPaymentHubModal(true)} className={barPrimaryClass}>
            <Link2 className="w-5 h-5" />
            <span>{session.paymentHub?.shareToken ? 'Kelola link' : 'Buat link'}</span>
          </button>
          <button type="button" onClick={() => setShowPaymentMethodsModal(true)} className={barSecondaryClass}>
            Rekening
          </button>
        </div>
      </BottomBar>
    </div>
  );
};
