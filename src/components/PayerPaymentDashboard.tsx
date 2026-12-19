import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Banknote,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Crown,
  FileText,
  History,
  Image as ImageIcon,
  Landmark,
  Loader2,
  Lock,
  QrCode,
  RefreshCw,
  Share2,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Unlock,
  Users,
  Wallet,
  XCircle,
} from 'lucide-react';
import { formatMemberQuantity } from '../services/calculationEngine';
import {
  FieldMatchState,
  PayerAccessState,
  PayerHubMethodsConfig,
  PaymentStatus,
  ProofIndicatorCategory,
  ProofVerificationReport,
  PublicMemberPaymentDetail,
  PublicPaymentHubSummary,
  PublicProofRef,
  TransferProofSubmission,
} from '../types';
import {
  PaymentHubService,
  resolveProofVerificationLifecycle,
} from '../services/paymentHubService';
import { formatCurrency } from '../utils/currency';
import { extractQrisCardMetadata } from '../utils/qrisCardGenerator';
import {
  buildQrisShareFileName,
  createValidPngFile,
  isLikelyIosDevice,
  shareImageFileNatively,
  triggerPngBlobDownload,
  type QrisShareFileResult,
} from '../utils/qrisShare';
import { BlurredProofThumbnailButton } from './BlurredProofThumbnailButton';
import { HubReceiptGallery } from './HubReceiptGallery';
import { PaymentMethodLogo } from './PaymentMethodLogo';

export interface PayerSelectableQrisItem {
  id: string;
  name: string;
  merchantName: string;
  payload: string;
  nmid?: string;
  merchantCity?: string;
  isSessionActive: boolean;
  isDefault: boolean;
}

export function resolvePayerQrisSelectionCatalog(
  hub: PublicPaymentHubSummary,
  methodsConfig?: PayerHubMethodsConfig | null
): {
  items: PayerSelectableQrisItem[];
  defaultSelectedId: string | null;
} {
  const activeOptionIds = new Set(
    Array.isArray(hub.qrisOptions) ? hub.qrisOptions.map((q) => q.id).filter(Boolean) : []
  );
  const enabledIds = new Set(
    Array.isArray(methodsConfig?.enabledQrisIds)
      ? methodsConfig!.enabledQrisIds.filter(Boolean)
      : []
  );

  const rawEntries: Array<{
    id: string;
    name?: string;
    merchantName?: string;
    payload: string;
    isDefault?: boolean;
  }> = [];

  if (
    Array.isArray(methodsConfig?.availableQrisAccounts) &&
    methodsConfig.availableQrisAccounts.length > 0
  ) {
    rawEntries.push(...methodsConfig.availableQrisAccounts);
  } else if (
    typeof methodsConfig?.staticQrisPayload === 'string' &&
    methodsConfig.staticQrisPayload.trim()
  ) {
    rawEntries.push({
      id: hub.qrisOptions?.[0]?.id || 'qris_default',
      name: hub.qrisOptions?.[0]?.name || hub.qrisMerchantName || 'QRIS Sesi',
      merchantName: hub.qrisMerchantName || 'QRIS',
      payload: methodsConfig.staticQrisPayload.trim(),
      isDefault: true,
    });
  }

  const items: PayerSelectableQrisItem[] = [];
  const seenIds = new Set<string>();
  const seenPayloads = new Set<string>();

  for (let i = 0; i < rawEntries.length; i++) {
    const raw = rawEntries[i];
    if (!raw || typeof raw.payload !== 'string') continue;
    const payload = raw.payload.trim();
    const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `qris_${i + 1}`;
    if (!payload || seenIds.has(id) || seenPayloads.has(payload)) continue;
    seenIds.add(id);
    seenPayloads.add(payload);

    const parsedMeta = extractQrisCardMetadata(
      payload,
      raw.merchantName || raw.name || hub.qrisMerchantName
    );
    const label = (raw.name || '').trim() || parsedMeta.merchantName || `QRIS ${i + 1}`;
    const merchantName = (raw.merchantName || '').trim() || parsedMeta.merchantName || label;

    const isSessionActive = Boolean(
      hub.hasQris !== false &&
        (activeOptionIds.has(id) ||
          enabledIds.has(id) ||
          (activeOptionIds.size === 0 &&
            enabledIds.size === 0 &&
            typeof methodsConfig?.staticQrisPayload === 'string' &&
            payload === methodsConfig.staticQrisPayload.trim()))
    );

    items.push({
      id,
      name: label,
      merchantName,
      payload,
      ...(parsedMeta.nmid ? { nmid: parsedMeta.nmid } : {}),
      ...(parsedMeta.merchantCity ? { merchantCity: parsedMeta.merchantCity } : {}),
      isSessionActive,
      isDefault: Boolean(raw.isDefault),
    });
  }

  if (items.length === 0) {
    return { items: [], defaultSelectedId: null };
  }

  const hubFirstId = hub.qrisOptions?.[0]?.id;
  const staticPayload =
    typeof methodsConfig?.staticQrisPayload === 'string'
      ? methodsConfig.staticQrisPayload.trim()
      : '';

  let defaultSelectedId: string | null = null;
  if (hub.hasQris !== false && hubFirstId && items.some((q) => q.id === hubFirstId)) {
    defaultSelectedId = hubFirstId;
  } else if (hub.hasQris !== false) {
    defaultSelectedId =
      items.find((q) => enabledIds.has(q.id))?.id ||
      (staticPayload ? items.find((q) => q.payload === staticPayload)?.id : undefined) ||
      items.find((q) => q.isSessionActive)?.id ||
      null;
  }
  if (!defaultSelectedId) {
    defaultSelectedId =
      (staticPayload ? items.find((q) => q.payload === staticPayload)?.id : undefined) ||
      items.find((q) => q.isDefault)?.id ||
      items[0].id;
  }

  return { items, defaultSelectedId };
}

const MATCH_STATE_BADGE: Record<FieldMatchState, { label: string; className: string }> = {
  MATCH: {
    label: 'MATCH',
    className: 'bg-emerald-100 text-emerald-800 border border-emerald-200',
  },
  MISMATCH: {
    label: 'MISMATCH',
    className: 'bg-rose-100 text-rose-800 border border-rose-200',
  },
  'NOT AVAILABLE': {
    label: 'NOT AVAILABLE',
    className: 'bg-slate-100 text-slate-600 border border-slate-200',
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

type PayerWorkspaceTab = 'members' | 'proofs' | 'manage';
type MemberFilterTab = 'all' | 'paid' | 'pending' | 'unpaid';

interface PayerPaymentDashboardProps {
  hub: PublicPaymentHubSummary;
  methodsConfig?: PayerHubMethodsConfig | null;
  isHubClosed: boolean;
  payerKey: string;
  payerAccess: PayerAccessState;
  proofs: TransferProofSubmission[];
  publicProofRefs?: Record<string, PublicProofRef>;
  loadingProofs: boolean;
  proofsError: string | null;
  selectedMemberId: string | null;
  memberDetail: PublicMemberPaymentDetail | null;
  loadingDetail: boolean;
  detailError: string | null;
  onSelectMember: (memberId: string) => void;
  onRetryMemberDetail: () => void;
  onOpenReceiptPhoto: (receiptId: string) => void;
  onOpenMethodsModal: () => void;
  onHubUpdated: (nextHub: PublicPaymentHubSummary) => void;
  onClosedStateUpdated: (nextClosed: boolean) => void;
  onProofUpdated: (nextProof: TransferProofSubmission) => void;
  onOpenProofViewer: (
    memberId: string,
    memberName: string,
    proofRef?: PublicProofRef,
    directImageDataUrl?: string | null
  ) => void;
  onCopyMemberLink: () => void;
  copiedMemberLink: boolean;
}

function formatDateTimeShort(ts?: number | null): string {
  if (!ts || !Number.isFinite(ts) || ts <= 0) return '-';
  try {
    return new Date(ts).toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '-';
  }
}

export const PayerPaymentDashboard: React.FC<PayerPaymentDashboardProps> = ({
  hub,
  methodsConfig = null,
  isHubClosed,
  payerKey,
  payerAccess,
  proofs,
  publicProofRefs = {},
  loadingProofs,
  proofsError,
  selectedMemberId,
  memberDetail,
  loadingDetail,
  detailError,
  onSelectMember,
  onRetryMemberDetail,
  onOpenReceiptPhoto,
  onOpenMethodsModal,
  onHubUpdated,
  onClosedStateUpdated,
  onProofUpdated,
  onOpenProofViewer,
  onCopyMemberLink,
  copiedMemberLink,
}) => {
  const [activeTab, setActiveTab] = useState<PayerWorkspaceTab>('members');
  const [memberFilter, setMemberFilter] = useState<MemberFilterTab>('all');
  const [proofFilter, setProofFilter] = useState<'all' | 'pending_review' | 'approved' | 'rejected'>(
    'all'
  );
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [rejectNotes, setRejectNotes] = useState<Record<string, string>>({});
  const [expandedReportIds, setExpandedReportIds] = useState<Record<string, boolean>>({});
  const [expandedOcrIds, setExpandedOcrIds] = useState<Record<string, boolean>>({});
  const [expandedHistoryIds, setExpandedHistoryIds] = useState<Record<string, boolean>>({});

  // Ephemeral QRIS switcher state for Payer Link (strictly local UI state — never mutates Owner NanSplit settings)
  const [selectedPayerQrisId, setSelectedPayerQrisId] = useState<string | null>(null);
  const [qrisThumbUrls, setQrisThumbUrls] = useState<Record<string, string>>({});
  const [qrisCanvasError, setQrisCanvasError] = useState<string | null>(null);
  const [sharingPayerQris, setSharingPayerQris] = useState(false);
  const [payerQrisShareNotice, setPayerQrisShareNotice] = useState<{
    tone: 'info' | 'warning';
    message: string;
  } | null>(null);
  const payerQrisCanvasRef = useRef<HTMLCanvasElement>(null);
  const payerQrisAssetCacheRef = useRef<(QrisShareFileResult & { cacheKey: string }) | null>(null);
  const payerQrisAssetPromiseRef = useRef<{
    cacheKey: string;
    promise: Promise<QrisShareFileResult>;
  } | null>(null);

  const currency = hub.currency || 'IDR';

  const payerQrisCatalog = useMemo(
    () => resolvePayerQrisSelectionCatalog(hub, methodsConfig),
    [hub, methodsConfig]
  );

  const effectiveSelectedPayerQris = useMemo(() => {
    if (payerQrisCatalog.items.length === 0) return null;
    if (selectedPayerQrisId) {
      const explicitMatch = payerQrisCatalog.items.find((q) => q.id === selectedPayerQrisId);
      if (explicitMatch) return explicitMatch;
    }
    if (payerQrisCatalog.defaultSelectedId) {
      const defMatch = payerQrisCatalog.items.find(
        (q) => q.id === payerQrisCatalog.defaultSelectedId
      );
      if (defMatch) return defMatch;
    }
    return payerQrisCatalog.items[0];
  }, [payerQrisCatalog, selectedPayerQrisId]);

  useEffect(() => {
    if (
      selectedPayerQrisId &&
      !payerQrisCatalog.items.some((q) => q.id === selectedPayerQrisId)
    ) {
      setSelectedPayerQrisId(null);
    }
  }, [payerQrisCatalog.items, selectedPayerQrisId]);

  // Generate QR preview thumbnails for each saved Owner QRIS card
  useEffect(() => {
    if (payerQrisCatalog.items.length === 0) return;
    let cancelled = false;
    const missingItems = payerQrisCatalog.items.filter((q) => !qrisThumbUrls[q.payload]);
    if (missingItems.length === 0) return;

    import('qrcode')
      .then(async ({ default: QRCode }) => {
        const nextEntries: Array<[string, string]> = [];
        for (const q of missingItems) {
          if (cancelled) return;
          try {
            const url = await QRCode.toDataURL(q.payload, {
              width: 144,
              margin: 1,
              errorCorrectionLevel: 'M',
              color: { dark: '#0F172A', light: '#FFFFFF' },
            });
            if (url) nextEntries.push([q.payload, url]);
          } catch {}
        }
        if (!cancelled && nextEntries.length > 0) {
          setQrisThumbUrls((prev) => {
            const merged = { ...prev };
            for (const [k, v] of nextEntries) merged[k] = v;
            return merged;
          });
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [payerQrisCatalog.items, qrisThumbUrls]);

  // Render main QRIS canvas immediately when selected QRIS changes
  useEffect(() => {
    setQrisCanvasError(null);
    if (!effectiveSelectedPayerQris?.payload) return;
    let cancelled = false;
    const payload = effectiveSelectedPayerQris.payload;

    import('qrcode')
      .then(({ default: QRCode }) => {
        if (cancelled || !payerQrisCanvasRef.current) return;
        const canvas = payerQrisCanvasRef.current;
        QRCode.toCanvas(
          canvas,
          payload,
          {
            width: 440,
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
          setQrisCanvasError('Gagal merender kode QRIS.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [effectiveSelectedPayerQris?.id, effectiveSelectedPayerQris?.payload]);

  // Pre-build framed PNG File for the currently selected QRIS so Share works cleanly on tap
  useEffect(() => {
    setPayerQrisShareNotice(null);
    if (!effectiveSelectedPayerQris?.payload) {
      payerQrisAssetCacheRef.current = null;
      return;
    }

    const activeQris = effectiveSelectedPayerQris;
    const cacheKey = `${activeQris.id}|${activeQris.payload}|${activeQris.name}|${hub.sessionName}|${currency}`;
    if (
      payerQrisAssetCacheRef.current?.cacheKey === cacheKey ||
      payerQrisAssetPromiseRef.current?.cacheKey === cacheKey
    ) {
      return;
    }

    let cancelled = false;
    const fileName = buildQrisShareFileName(activeQris.name || activeQris.merchantName, 0);
    const promise = import('../utils/qrisCardGenerator')
      .then(({ createFramedQrisPngBlob }) =>
        createFramedQrisPngBlob({
          payload: activeQris.payload,
          memberName: activeQris.name,
          amount: 0,
          currency,
          fallbackMerchantName: activeQris.merchantName,
          footerTitle: hub.sessionName || 'NanSplit Payment Hub',
          footerSubtitle:
            activeQris.name !== activeQris.merchantName
              ? `${activeQris.name} · ${activeQris.merchantName}`
              : activeQris.name,
        })
      )
      .then((blob) => {
        const asset = createValidPngFile(blob, fileName);
        if (!cancelled) {
          payerQrisAssetCacheRef.current = { ...asset, cacheKey };
        }
        return asset;
      })
      .finally(() => {
        if (payerQrisAssetPromiseRef.current?.cacheKey === cacheKey) {
          payerQrisAssetPromiseRef.current = null;
        }
      });

    payerQrisAssetPromiseRef.current = { cacheKey, promise };
    promise.catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [effectiveSelectedPayerQris, hub.sessionName, currency]);

  const handleShareSelectedPayerQris = async () => {
    if (!effectiveSelectedPayerQris?.payload || sharingPayerQris) return;
    setPayerQrisShareNotice(null);

    const activeQris = effectiveSelectedPayerQris;
    const fileName = buildQrisShareFileName(activeQris.name || activeQris.merchantName, 0);
    const cacheKey = `${activeQris.id}|${activeQris.payload}|${activeQris.name}|${hub.sessionName}|${currency}`;

    const deliverFallbackDownload = (blob: Blob, targetFileName: string) => {
      triggerPngBlobDownload(blob, targetFileName);
      setPayerQrisShareNotice({
        tone: 'info',
        message: isLikelyIosDevice()
          ? `PNG QRIS "${activeQris.name}" diunduh. Buka Photos/File lalu Share ke aplikasi pembayaran.`
          : `PNG QRIS "${activeQris.name}" berhasil diunduh (${targetFileName}).`,
      });
    };

    const runShare = async (asset: QrisShareFileResult): Promise<void> => {
      const outcome = await shareImageFileNatively(asset.file);
      if (outcome.status === 'shared' || outcome.status === 'aborted') {
        if (outcome.status === 'shared') {
          setPayerQrisShareNotice({
            tone: 'info',
            message: `QRIS "${activeQris.name}" berhasil dibagikan.`,
          });
        }
        return;
      }
      if (outcome.status === 'activation_expired') {
        setPayerQrisShareNotice({
          tone: 'warning',
          message: outcome.reason,
        });
        return;
      }
      deliverFallbackDownload(asset.blob, asset.fileName);
    };

    const cachedAsset =
      payerQrisAssetCacheRef.current?.cacheKey === cacheKey
        ? payerQrisAssetCacheRef.current
        : null;
    if (cachedAsset) {
      setSharingPayerQris(true);
      try {
        await runShare(cachedAsset);
      } finally {
        setSharingPayerQris(false);
      }
      return;
    }

    setSharingPayerQris(true);
    try {
      let asset: QrisShareFileResult | null = null;
      try {
        if (payerQrisAssetPromiseRef.current?.cacheKey === cacheKey) {
          asset = await payerQrisAssetPromiseRef.current.promise;
        } else {
          const { createFramedQrisPngBlob } = await import('../utils/qrisCardGenerator');
          const blob = await createFramedQrisPngBlob({
            payload: activeQris.payload,
            memberName: activeQris.name,
            amount: 0,
            currency,
            fallbackMerchantName: activeQris.merchantName,
            footerTitle: hub.sessionName || 'NanSplit Payment Hub',
            footerSubtitle:
              activeQris.name !== activeQris.merchantName
                ? `${activeQris.name} · ${activeQris.merchantName}`
                : activeQris.name,
          });
          asset = createValidPngFile(blob, fileName);
          payerQrisAssetCacheRef.current = { ...asset, cacheKey };
        }
      } catch {
        asset = null;
      }

      if (!asset) {
        if (payerQrisCanvasRef.current) {
          const fallbackBlob = await new Promise<Blob | null>((resolve) => {
            try {
              payerQrisCanvasRef.current?.toBlob((b) => resolve(b), 'image/png');
            } catch {
              resolve(null);
            }
          });
          if (fallbackBlob && fallbackBlob.size > 0) {
            deliverFallbackDownload(fallbackBlob, fileName);
            return;
          }
        }
        setPayerQrisShareNotice({
          tone: 'warning',
          message: 'Gagal menyiapkan file PNG QRIS. Silakan coba lagi.',
        });
        return;
      }

      await runShare(asset);
    } finally {
      setSharingPayerQris(false);
    }
  };
  const membersSummary = useMemo(
    () => (Array.isArray(hub.membersSummary) ? hub.membersSummary : []),
    [hub.membersSummary]
  );
  const receiptsMeta = useMemo(
    () => (Array.isArray(hub.receiptsMeta) ? hub.receiptsMeta : []),
    [hub.receiptsMeta]
  );
  const bankAccounts = useMemo(
    () => (Array.isArray(hub.bankAccounts) ? hub.bankAccounts : []),
    [hub.bankAccounts]
  );
  const eWallets = useMemo(
    () => (Array.isArray(hub.eWallets) ? hub.eWallets : []),
    [hub.eWallets]
  );

  const proofsByMember = useMemo(() => {
    const map = new Map<string, TransferProofSubmission[]>();
    for (const p of proofs) {
      const list = map.get(p.memberId) || [];
      list.push(p);
      map.set(p.memberId, list);
    }
    return map;
  }, [proofs]);

  const metrics = useMemo(() => {
    let totalBill = 0;
    let paidSum = 0;
    let paidCount = 0;
    let awaitingVerificationCount = 0;
    let notYetPaidCount = 0;

    for (const m of membersSummary) {
      const amt = Number.isFinite(Number(m.finalTotal)) ? Number(m.finalTotal) : 0;
      totalBill += amt;
      const isPaid = m.paymentStatus === 'manually_paid' || Boolean(m.isPayer);
      if (isPaid) {
        paidSum += amt;
        paidCount += 1;
        continue;
      }
      const memberProofs = proofsByMember.get(m.memberId) || [];
      const latestStatus = memberProofs[0]?.status || publicProofRefs[m.memberId]?.status || null;
      if (latestStatus === 'pending_review' || latestStatus === 'approved') {
        awaitingVerificationCount += 1;
      } else {
        notYetPaidCount += 1;
      }
    }

    const effectiveGrandTotal =
      typeof hub.grandTotal === 'number' && Number.isFinite(hub.grandTotal) && hub.grandTotal > 0
        ? hub.grandTotal
        : totalBill;
    const unpaidSum = Math.max(0, effectiveGrandTotal - paidSum);
    const completionPct =
      effectiveGrandTotal > 0
        ? Math.min(100, Math.round((paidSum / effectiveGrandTotal) * 100))
        : 100;

    return {
      totalBill: effectiveGrandTotal,
      paidSum,
      unpaidSum,
      paidCount,
      awaitingVerificationCount,
      notYetPaidCount,
      totalCount: membersSummary.length,
      completionPct,
    };
  }, [hub.grandTotal, membersSummary, proofsByMember, publicProofRefs]);

  const proofCounts = useMemo(() => {
    let pending = 0;
    let approved = 0;
    let rejected = 0;
    for (const p of proofs) {
      if (p.status === 'approved') approved += 1;
      else if (p.status === 'rejected') rejected += 1;
      else pending += 1;
    }
    return { total: proofs.length, pending, approved, rejected };
  }, [proofs]);

  const filteredMembers = useMemo(() => {
    return membersSummary.filter((m) => {
      const isPaid = m.paymentStatus === 'manually_paid' || Boolean(m.isPayer);
      const memberProofs = proofsByMember.get(m.memberId) || [];
      const latestStatus = memberProofs[0]?.status || publicProofRefs[m.memberId]?.status || null;
      const isPendingVerification =
        !isPaid && (latestStatus === 'pending_review' || latestStatus === 'approved');

      if (memberFilter === 'paid') return isPaid;
      if (memberFilter === 'pending') return isPendingVerification;
      if (memberFilter === 'unpaid') return !isPaid && !isPendingVerification;
      return true;
    });
  }, [membersSummary, proofsByMember, publicProofRefs, memberFilter]);

  const filteredProofs = useMemo(() => {
    if (proofFilter === 'all') return proofs;
    return proofs.filter((p) => (p.status || 'pending_review') === proofFilter);
  }, [proofs, proofFilter]);

  const activityLog = useMemo(() => {
    const events: Array<{
      id: string;
      timestamp: number;
      title: string;
      detail: string;
      tone: 'neutral' | 'info' | 'success' | 'warning' | 'danger';
    }> = [];

    if (hub.createdAt) {
      events.push({
        id: 'hub_created',
        timestamp: hub.createdAt,
        title: 'Payment Hub Dibuat',
        detail: `${hub.sessionName} • ${membersSummary.length} anggota`,
        tone: 'neutral',
      });
    }

    for (const p of proofs) {
      events.push({
        id: `upload_${p.proofId}`,
        timestamp: p.submittedAt,
        title: `${p.memberName} mengunggah bukti pembayaran`,
        detail: `${Math.round((p.sizeBytes || 0) / 1024)} KB${p.senderNote ? ` • "${p.senderNote}"` : ''}`,
        tone: 'info',
      });

      if (p.verificationReport?.analyzedAt) {
        const detectedAmt =
          p.verificationReport.extracted.transactionAmount ??
          p.verificationReport.extracted.detectedAmount;
        events.push({
          id: `ai_${p.proofId}`,
          timestamp: p.verificationReport.analyzedAt,
          title: `Analisis AI untuk ${p.memberName}`,
          detail: `${detectedAmt != null ? `Terdeteksi ${formatCurrency(detectedAmt, p.verificationReport.extracted.currency || currency)} • ` : ''}Risiko ${p.verificationReport.riskScore}%`,
          tone:
            p.verificationReport.riskLevel === 'high'
              ? 'danger'
              : p.verificationReport.riskLevel === 'medium'
                ? 'warning'
                : 'success',
        });
      }

      if (p.reviewedAt) {
        events.push({
          id: `rev_${p.proofId}`,
          timestamp: p.reviewedAt,
          title:
            p.status === 'approved'
              ? `Bukti ${p.memberName} disetujui`
              : `Bukti ${p.memberName} ditolak`,
          detail: p.reviewNote ? `Catatan: ${p.reviewNote}` : 'Keputusan verifikasi Payer / Pemilik',
          tone: p.status === 'approved' ? 'success' : 'danger',
        });
      }
    }

    if (hub.updatedAt && hub.updatedAt > (hub.createdAt || 0)) {
      events.push({
        id: 'hub_updated',
        timestamp: hub.updatedAt,
        title: 'Sinkronisasi Status / Metode Terbaru',
        detail: isHubClosed ? 'Sesi pembayaran saat ini ditutup' : 'Status pembayaran & metode aktif tersinkron',
        tone: isHubClosed ? 'warning' : 'neutral',
      });
    }

    events.sort((a, b) => b.timestamp - a.timestamp);
    return events.slice(0, 30);
  }, [hub.createdAt, hub.updatedAt, hub.sessionName, membersSummary.length, proofs, currency, isHubClosed]);

  const showSuccess = (msg: string) => {
    setActionSuccess(msg);
    setTimeout(() => {
      setActionSuccess((curr) => (curr === msg ? null : curr));
    }, 3600);
  };

  const handleToggleClosed = async () => {
    setBusyKey('toggle_close');
    setActionError(null);
    const nextClosed = !isHubClosed;
    try {
      await PaymentHubService.setHubClosedStateAsPayer({
        ownerUid: hub.ownerUid,
        shareToken: hub.shareToken,
        isClosed: nextClosed,
        memberIds: membersSummary.map((m) => m.memberId),
      });
      onClosedStateUpdated(nextClosed);
      showSuccess(
        nextClosed
          ? 'Sesi pembayaran ditutup. Upload bukti transfer baru telah diblokir.'
          : 'Sesi pembayaran dibuka kembali. Anggota dapat mengunggah bukti transfer.'
      );
    } catch (err: any) {
      setActionError(err?.message || 'Gagal mengubah status tutup sesi pembayaran.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleMemberPaid = async (memberId: string, nextStatus: PaymentStatus) => {
    setBusyKey(`pay_${memberId}`);
    setActionError(null);
    try {
      const updatedHub = await PaymentHubService.confirmMemberPaymentStatusAsPayer({
        hub,
        memberId,
        status: nextStatus,
      });
      onHubUpdated(updatedHub);
      showSuccess(
        nextStatus === 'manually_paid'
          ? 'Status anggota diperbarui menjadi LUNAS.'
          : 'Status anggota dikembalikan ke Belum Bayar.'
      );
    } catch (err: any) {
      setActionError(err?.message || 'Gagal memperbarui status pembayaran anggota.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleReviewProof = async (
    proof: TransferProofSubmission,
    decision: 'approved' | 'rejected',
    alsoMarkPaid: boolean
  ) => {
    setBusyKey(`rev_${proof.proofId}_${decision}${alsoMarkPaid ? '_lunas' : ''}`);
    setActionError(null);
    try {
      const note = decision === 'rejected' ? rejectNotes[proof.proofId] : undefined;
      const updatedProof = await PaymentHubService.reviewProofAsPayer(
        hub.ownerUid,
        hub.shareToken,
        proof,
        decision,
        note
      );
      onProofUpdated(updatedProof);

      if (decision === 'approved' && alsoMarkPaid) {
        const updatedHub = await PaymentHubService.confirmMemberPaymentStatusAsPayer({
          hub,
          memberId: proof.memberId,
          status: 'manually_paid',
        });
        onHubUpdated(updatedHub);
        showSuccess(`Bukti ${proof.memberName} disetujui & status tagihan ditandai LUNAS.`);
      } else {
        showSuccess(
          decision === 'approved'
            ? `Bukti ${proof.memberName} ditandai valid.`
            : `Bukti ${proof.memberName} ditolak.`
        );
      }
    } catch (err: any) {
      setActionError(err?.message || 'Gagal menyimpan keputusan review bukti transfer.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleRunAiForProof = async (proof: TransferProofSubmission, expectedAmount: number) => {
    setBusyKey(`ai_${proof.proofId}`);
    setActionError(null);
    onProofUpdated({
      ...proof,
      aiInProgress: true,
      aiJobState: 'analyzing',
      aiLastError: null,
    });
    try {
      const updated = await PaymentHubService.requestAiVerificationAsPayer({
        ownerUid: hub.ownerUid,
        shareToken: hub.shareToken,
        payerKey,
        proof,
        currency,
        expectedAmount,
        trigger: proof.verificationReport ? 'manual_retry' : 'auto',
        onStatusChange: (partial) => {
          onProofUpdated({
            ...proof,
            ...partial,
          });
        },
        sessionContext: {
          sessionName: hub.sessionName,
          billDates: hub.date ? [hub.date] : [],
          billCreatedAt: hub.createdAt,
          receiptDates: receiptsMeta.map((r) => r.date).filter(Boolean),
          payerName: hub.payerName,
          qrisMerchantName: hub.qrisMerchantName || undefined,
          bankAccounts: bankAccounts.map((b) => ({
            bankName: b.bankName,
            accountNumber: b.accountNumber,
            accountHolder: b.accountHolder,
          })),
          eWallets: eWallets.map((w) => ({
            walletType: w.walletType,
            accountNumber: w.accountNumber,
            accountHolder: w.accountHolder,
          })),
        },
        otherProofs: proofs,
      });
      onProofUpdated(updated);
      showSuccess(`Analisis AI untuk bukti ${proof.memberName} selesai.`);
    } catch (err: any) {
      const msg = err?.message || 'Gagal menjalankan analisis AI bukti transfer.';
      onProofUpdated({
        ...proof,
        aiInProgress: false,
        aiJobState: 'pending_reanalysis',
        aiLastError: msg,
      });
      setActionError(msg);
    } finally {
      setBusyKey(null);
    }
  };

  const renderProofInspectionCard = (
    proof: TransferProofSubmission,
    expectedAmount: number,
    isMemberPaid: boolean,
    isMemberPayer: boolean
  ) => {
    const cachedDirectImage = PaymentHubService.getCachedProofImageDataUrl(proof);
    const report: ProofVerificationReport | null = proof.verificationReport || null;
    const isAiBusy = busyKey === `ai_${proof.proofId}`;
    const lifecycle = resolveProofVerificationLifecycle({
      proof,
      memberPaymentStatus: isMemberPaid ? 'manually_paid' : 'unpaid',
      isPayer: isMemberPayer,
      isQueueAnalyzing: isAiBusy,
    });
    const riskLevel =
      report?.riskLevel ||
      (report?.verdict === 'high_fraud_risk'
        ? 'high'
        : report?.verdict === 'likely_valid'
          ? 'low'
          : 'medium');
    const reportExpanded = Boolean(expandedReportIds[proof.proofId]);
    const ocrExpanded = Boolean(expandedOcrIds[proof.proofId]);
    const historyExpanded = Boolean(expandedHistoryIds[proof.proofId]);
    const duplicateHashSiblings = proofs.filter(
      (p) =>
        p.proofId !== proof.proofId &&
        p.payloadSha256 &&
        p.payloadSha256 === proof.payloadSha256
    );

    const fieldEvaluations =
      report?.fieldEvaluations && report.fieldEvaluations.length > 0
        ? report.fieldEvaluations
        : report
          ? [
              ...report.matchedFields.map((m) => ({
                ...m,
                state: m.state || ('MATCH' as FieldMatchState),
              })),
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

    const detectedNominal =
      report?.extracted.transactionAmount ??
      report?.extracted.detectedAmount ??
      proof.aiHint?.detectedAmount ??
      null;
    const detectedSender =
      report?.extracted.payerFullName ||
      report?.extracted.senderName ||
      report?.extracted.payerShortName ||
      proof.aiHint?.detectedSender ||
      null;
    const detectedDest = [
      report?.extracted.qrisMerchantName ||
        report?.extracted.recipientName ||
        proof.aiHint?.detectedBankOrWallet,
      report?.extracted.destinationAccount,
    ]
      .filter(Boolean)
      .join(' • ');
    const detectedRef =
      report?.extracted.referenceNumber ||
      report?.extracted.transactionId ||
      report?.extracted.transactionReference ||
      report?.extracted.transactionCode ||
      null;
    const detectedTxTime =
      report?.extracted.transactionTimestamp ||
      [report?.extracted.transactionDate, report?.extracted.transactionTime]
        .filter(Boolean)
        .join(' ') ||
      proof.aiHint?.detectedTimestamp ||
      null;

    return (
      <article
        key={proof.proofId}
        className="p-4 rounded-2xl border border-slate-200 bg-white space-y-3"
      >
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="font-extrabold text-sm text-slate-900">{proof.memberName}</span>
              <span
                className={`text-[10px] font-extrabold uppercase px-2 py-0.5 rounded ${
                  proof.status === 'approved'
                    ? 'bg-emerald-100 text-emerald-800'
                    : proof.status === 'rejected'
                      ? 'bg-rose-100 text-rose-800'
                      : 'bg-amber-100 text-amber-900'
                }`}
              >
                {proof.status === 'approved'
                  ? 'Bukti Disetujui'
                  : proof.status === 'rejected'
                    ? 'Bukti Ditolak'
                    : 'Menunggu Review'}
              </span>
              <span
                className={`text-[10px] font-bold px-2 py-0.5 rounded ${
                  isMemberPaid
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                    : 'bg-slate-50 text-slate-600 border border-slate-200'
                }`}
              >
                Tagihan: {isMemberPaid ? 'LUNAS' : 'Belum Bayar'}
              </span>
            </div>
            <div className="text-[11px] text-slate-500 flex items-center gap-1.5 flex-wrap tabular-nums">
              <span>Diunggah: {formatDateTimeShort(proof.submittedAt)}</span>
              <span aria-hidden="true">·</span>
              <span>{Math.round((proof.sizeBytes || 0) / 1024)} KB</span>
              <span aria-hidden="true">·</span>
              <span>
                Tagihan:{' '}
                <strong className="font-mono text-slate-800">
                  {formatCurrency(expectedAmount, currency)}
                </strong>
              </span>
            </div>
            {proof.senderNote && (
              <div className="text-[11px] text-slate-600">
                Catatan Pengirim: <span className="font-medium text-slate-800">"{proof.senderNote}"</span>
              </div>
            )}
            {proof.reviewNote && (
              <div className="text-[11px] text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5">
                <strong>Catatan Verifikasi:</strong> {proof.reviewNote}
              </div>
            )}
          </div>
        </div>

        {/* Original Proof Image Preview -> Zoomable Modal */}
        <BlurredProofThumbnailButton
          ownerUid={hub.ownerUid}
          shareToken={hub.shareToken}
          memberId={proof.memberId}
          memberName={proof.memberName}
          proofRef={{
            proofId: proof.proofId,
            visitorUid: proof.visitorUid,
            slotId: proof.slotId,
            status: proof.status,
            submittedAt: proof.submittedAt,
          }}
          directImageDataUrl={cachedDirectImage}
          heightClassName="h-32 sm:h-36"
          onOpenViewer={onOpenProofViewer}
        />

        {duplicateHashSiblings.length > 0 && (
          <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 text-xs flex items-start gap-2">
            <ShieldAlert className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <span>
              <strong>Duplikat Gambar (SHA-256):</strong> File identik juga ditemukan pada{' '}
              {duplicateHashSiblings.map((d) => d.memberName).join(', ')}.
            </span>
          </div>
        )}

        {/* Structured AI Analysis Output */}
        {report ? (
          <div
            className={`p-3.5 rounded-xl border space-y-2.5 text-xs ${
              riskLevel === 'high'
                ? 'bg-rose-50/70 border-rose-200'
                : riskLevel === 'medium'
                  ? 'bg-amber-50/70 border-amber-200'
                  : 'bg-emerald-50/70 border-emerald-200'
            }`}
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 flex-wrap">
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-white font-extrabold text-[11px] ${
                    riskLevel === 'high'
                      ? 'bg-rose-600'
                      : riskLevel === 'medium'
                        ? 'bg-amber-500'
                        : 'bg-emerald-600'
                  }`}
                >
                  {riskLevel === 'high' ? (
                    <ShieldAlert className="w-3.5 h-3.5" />
                  ) : (
                    <ShieldCheck className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {riskLevel === 'high'
                      ? 'Risiko Tinggi'
                      : riskLevel === 'medium'
                        ? 'Risiko Sedang'
                        : 'Risiko Rendah'}
                  </span>
                </span>
                <span className="text-[11px] font-bold text-slate-700 tabular-nums">
                  Skor Risiko: {report.riskScore}% · OCR: {report.confidenceScore}%
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isAiBusy}
                  onClick={() => handleRunAiForProof(proof, expectedAmount)}
                  className="min-h-[34px] px-2 text-[11px] font-bold text-indigo-700 hover:underline inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`w-3 h-3 ${isAiBusy ? 'animate-spin' : ''}`} />
                  <span>Analisa Ulang AI</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setExpandedReportIds((prev) => ({
                      ...prev,
                      [proof.proofId]: !prev[proof.proofId],
                    }))
                  }
                  className="min-h-[34px] px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-[11px] font-bold text-slate-700 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <span>{reportExpanded ? 'Ringkas' : 'Detail AI'}</span>
                  {reportExpanded ? (
                    <ChevronUp className="w-3 h-3" />
                  ) : (
                    <ChevronDown className="w-3 h-3" />
                  )}
                </button>
              </div>
            </div>

            {/* Extracted Transaction Fields Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 bg-white/95 border border-slate-200/90 rounded-xl p-2.5 text-[11px]">
              <div>
                <span className="text-slate-400 block">Nominal Terdeteksi</span>
                <strong className="font-mono text-slate-900 tabular-nums">
                  {detectedNominal != null
                    ? formatCurrency(detectedNominal, report.extracted.currency || currency)
                    : 'Tidak terbaca'}
                </strong>
              </div>
              <div>
                <span className="text-slate-400 block">Nama Pengirim</span>
                <strong className="text-slate-900 break-words">
                  {detectedSender || 'Tidak tercantum'}
                </strong>
              </div>
              <div>
                <span className="text-slate-400 block">Rekening / Merchant Tujuan</span>
                <strong className="text-slate-900 break-words">
                  {detectedDest || 'Tidak tercantum'}
                </strong>
              </div>
              <div>
                <span className="text-slate-400 block">Referensi Transaksi</span>
                <strong className="font-mono text-slate-900 break-all">
                  {detectedRef || 'Tidak tercantum'}
                </strong>
              </div>
              <div className="sm:col-span-2">
                <span className="text-slate-400 block">Waktu Transaksi Terdeteksi</span>
                <strong className="text-slate-900 tabular-nums">
                  {detectedTxTime || 'Tidak tercantum'}
                </strong>
              </div>
            </div>

            {report.decisionReason && (
              <div className="bg-white/90 rounded-lg px-2.5 py-1.5 border border-slate-200/80 text-[11px] text-slate-800">
                <strong>Ringkasan AI:</strong> {report.decisionReason}
              </div>
            )}

            {reportExpanded && (
              <div className="space-y-2 pt-1">
                {fieldEvaluations.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-600">
                      Indikator Kecocokan AI
                    </div>
                    {fieldEvaluations.map((ev, idx) => {
                      const badge = MATCH_STATE_BADGE[ev.state || 'NOT AVAILABLE'];
                      return (
                        <div
                          key={`${ev.field}_${idx}`}
                          className="bg-white rounded-lg px-2.5 py-1.5 border border-slate-200 flex items-start justify-between gap-2 text-[11px]"
                        >
                          <div className="min-w-0">
                            <div className="font-bold text-slate-900">{ev.label}</div>
                            <div className="text-slate-600">{ev.detail}</div>
                          </div>
                          <span
                            className={`text-[9px] font-extrabold px-1.5 py-0.5 rounded shrink-0 ${badge.className}`}
                          >
                            {badge.label}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}

                {report.suspiciousIndicators.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[10px] font-extrabold uppercase tracking-wider text-rose-800">
                      Indikator Risiko AI ({report.suspiciousIndicators.length})
                    </div>
                    {report.suspiciousIndicators.map((ind, idx) => (
                      <div
                        key={idx}
                        className="bg-white rounded-lg p-2 border border-rose-200 text-[11px]"
                      >
                        <span className="font-bold text-rose-800 mr-1.5">
                          [{INDICATOR_CATEGORY_LABELS[ind.category]}]
                        </span>
                        <span className="font-bold text-slate-900">{ind.title}:</span>{' '}
                        <span className="text-slate-600">{ind.explanation}</span>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  {report.extracted.rawExtractedText && (
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedOcrIds((prev) => ({
                          ...prev,
                          [proof.proofId]: !prev[proof.proofId],
                        }))
                      }
                      className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-[10px] font-bold text-slate-700 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <FileText className="w-3 h-3" />
                      <span>{ocrExpanded ? 'Sembunyikan Teks OCR' : 'Lihat Teks OCR'}</span>
                    </button>
                  )}
                  {report.analysisHistory && report.analysisHistory.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedHistoryIds((prev) => ({
                          ...prev,
                          [proof.proofId]: !prev[proof.proofId],
                        }))
                      }
                      className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-[10px] font-bold text-slate-700 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <History className="w-3 h-3" />
                      <span>Riwayat Analisis ({report.analysisHistory.length})</span>
                    </button>
                  )}
                </div>

                {ocrExpanded && report.extracted.rawExtractedText && (
                  <pre className="bg-slate-900 text-slate-100 rounded-lg p-2.5 text-[10px] font-mono whitespace-pre-wrap break-words max-h-36 overflow-y-auto">
                    {report.extracted.rawExtractedText}
                  </pre>
                )}

                {historyExpanded && report.analysisHistory && (
                  <div className="bg-white rounded-lg p-2 border border-slate-200 space-y-1 text-[10px]">
                    {report.analysisHistory.map((h, idx) => (
                      <div key={idx} className="flex items-center justify-between gap-2">
                        <span className="text-slate-600 tabular-nums">
                          {new Date(h.analyzedAt).toLocaleString('id-ID')} · {h.trigger}
                        </span>
                        <span className="font-bold text-slate-900 tabular-nums">
                          {h.riskLevel.toUpperCase()} ({h.riskScore}%)
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        ) : proof.aiHintStatus === 'available' && proof.aiHint ? (
          <div className="p-3 rounded-xl bg-indigo-50/70 border border-indigo-200 text-xs flex items-center justify-between gap-2 flex-wrap">
            <div className="text-indigo-950 space-y-0.5">
              <div>
                <strong>Ringkasan AI:</strong>{' '}
                {proof.aiHint.detectedAmount != null
                  ? formatCurrency(proof.aiHint.detectedAmount, currency)
                  : 'Nominal tidak terbaca'}{' '}
                {proof.aiHint.detectedBankOrWallet ? `(${proof.aiHint.detectedBankOrWallet})` : ''}
              </div>
              {proof.aiHint.detectedSender && (
                <div className="text-[11px] text-indigo-900">
                  Pengirim: {proof.aiHint.detectedSender}
                  {proof.aiHint.detectedTimestamp ? ` · Waktu: ${proof.aiHint.detectedTimestamp}` : ''}
                </div>
              )}
              {proof.aiHint.notes && <div className="text-[11px]">{proof.aiHint.notes}</div>}
            </div>
            <button
              type="button"
              disabled={isAiBusy}
              onClick={() => handleRunAiForProof(proof, expectedAmount)}
              className="min-h-[38px] px-3 py-1.5 bg-white border border-indigo-200 text-indigo-700 font-bold text-[11px] rounded-lg inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
            >
              {isAiBusy ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <Sparkles className="w-3 h-3" />
              )}
              <span>Analisa Lengkap</span>
            </button>
          </div>
        ) : (
          (() => {
            const isAnalyzingNow = isAiBusy || lifecycle.isAnalyzing;
            const isRetryingAuto = isAnalyzingNow && proof.aiJobState === 'retrying_auto';
            const isPendingReanalysis =
              !isAnalyzingNow &&
              (proof.aiJobState === 'pending_reanalysis' ||
                lifecycle.needsManualReview ||
                Boolean(proof.aiLastError));
            return (
              <div
                className={`p-3 rounded-xl border flex items-center justify-between gap-2 flex-wrap text-xs ${
                  isRetryingAuto
                    ? 'bg-amber-50/80 border-amber-200'
                    : isAnalyzingNow
                      ? 'bg-indigo-50/70 border-indigo-200'
                      : isPendingReanalysis
                        ? 'bg-amber-50/70 border-amber-200'
                        : 'bg-slate-50 border-slate-200'
                }`}
              >
                <span className="text-slate-700 flex items-center gap-1.5 min-w-0">
                  {isRetryingAuto ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-600 shrink-0" />
                      <span className="font-semibold text-amber-950">
                        Layanan AI sedang sibuk, mencoba kembali otomatis...
                        {proof.aiRetryCount ? ` (Percobaan ${proof.aiRetryCount}/3)` : ''}
                      </span>
                    </>
                  ) : isAnalyzingNow ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600 shrink-0" />
                      <span className="font-semibold text-indigo-950">
                        Menganalisis bukti pembayaran...
                      </span>
                    </>
                  ) : isPendingReanalysis ? (
                    <>
                      <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      <span className="break-words text-amber-950">
                        <strong>Menunggu analisis ulang</strong>
                        {proof.aiLastError ? ` — ${proof.aiLastError}` : ''}
                      </span>
                    </>
                  ) : (
                    <>
                      <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span>Analisis AI belum dijalankan untuk bukti ini.</span>
                    </>
                  )}
                </span>
                <button
                  type="button"
                  disabled={isAnalyzingNow || isRetryingAuto}
                  onClick={() => handleRunAiForProof(proof, expectedAmount)}
                  className="min-h-[38px] px-3 py-1.5 bg-white hover:bg-indigo-50 border border-indigo-200 text-indigo-700 font-bold text-[11px] rounded-lg inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>
                    {isPendingReanalysis ? 'Coba Lagi Analisis' : 'Jalankan Analisa AI'}
                  </span>
                </button>
              </div>
            );
          })()
        )}

        {/* Manual Payer Verification Decision */}
        <div className="space-y-2 pt-2 border-t border-slate-100">
          <input
            type="text"
            maxLength={300}
            value={rejectNotes[proof.proofId] || ''}
            onChange={(e) =>
              setRejectNotes((prev) => ({ ...prev, [proof.proofId]: e.target.value }))
            }
            placeholder="Tulis alasan penolakan atau catatan verifikasi (opsional)..."
            className="w-full min-h-[40px] bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
          />

          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                disabled={Boolean(busyKey)}
                onClick={() => handleReviewProof(proof, 'approved', false)}
                className={`min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-bold border inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0 ${
                  proof.status === 'approved'
                    ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
                    : 'bg-white hover:bg-emerald-50 text-emerald-800 border-emerald-200'
                }`}
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{proof.status === 'approved' ? 'Bukti Disetujui' : 'Setujui Bukti'}</span>
              </button>

              {!isMemberPayer && !isMemberPaid && (
                <button
                  type="button"
                  disabled={Boolean(busyKey)}
                  onClick={() => handleReviewProof(proof, 'approved', true)}
                  className="min-h-[40px] px-3.5 py-1.5 rounded-xl text-xs font-extrabold bg-emerald-600 hover:bg-emerald-700 text-white inline-flex items-center gap-1.5 shadow-2xs cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  {busyKey === `rev_${proof.proofId}_approved_lunas` ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Check className="w-3.5 h-3.5" />
                  )}
                  <span>Setujui &amp; Tandai LUNAS</span>
                </button>
              )}
            </div>

            <button
              type="button"
              disabled={Boolean(busyKey)}
              onClick={() => handleReviewProof(proof, 'rejected', false)}
              className={`min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-bold border inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0 ${
                proof.status === 'rejected'
                  ? 'bg-rose-600 text-white border-rose-600'
                  : 'bg-rose-50 hover:bg-rose-100 text-rose-800 border-rose-200'
              }`}
            >
              <XCircle className="w-3.5 h-3.5" />
              <span>{proof.status === 'rejected' ? 'Ditolak' : 'Tolak Bukti'}</span>
            </button>
          </div>
        </div>
      </article>
    );
  };

  return (
    <div className="space-y-5">
      {/* A. Operational Administrative Header Strip */}
      <section className="rounded-2xl bg-slate-900 text-white p-5 sm:p-6 shadow-xs space-y-4">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="space-y-1.5 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-amber-500 text-slate-950 text-[11px] font-black tracking-wide whitespace-nowrap shrink-0">
                <Crown className="w-3.5 h-3.5" />
                <span>MODE PAYER</span>
              </span>
              <span className="text-xs font-semibold text-slate-300">
                Payment Management
              </span>
              {isHubClosed ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-500/20 text-rose-200 border border-rose-400/30 text-[10px] font-bold">
                  <Lock className="w-3 h-3" />
                  <span>Sesi Ditutup</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-200 border border-emerald-400/30 text-[10px] font-bold">
                  <span>Sesi Aktif</span>
                </span>
              )}
            </div>

            <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-white break-words">
              {hub.sessionName}
            </h1>

            <div className="flex items-center gap-2 flex-wrap text-xs text-slate-300 tabular-nums">
              <span>{hub.date}</span>
              <span aria-hidden="true">·</span>
              <span>{metrics.totalCount} anggota</span>
              {hub.location && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{hub.location}</span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={onOpenMethodsModal}
              className="min-h-[44px] px-3.5 py-2 bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-extrabold rounded-xl inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Kelola QRIS &amp; Rekening</span>
            </button>

            <button
              type="button"
              onClick={onCopyMemberLink}
              className="min-h-[44px] px-3.5 py-2 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 text-xs font-bold rounded-xl inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
              title="Salin Member Link aman untuk anggota tanpa akses Payer"
            >
              {copiedMemberLink ? (
                <Check className="w-3.5 h-3.5 text-emerald-400" />
              ) : (
                <Share2 className="w-3.5 h-3.5 text-indigo-300" />
              )}
              <span>{copiedMemberLink ? 'Link Anggota Disalin' : 'Salin Link Anggota'}</span>
            </button>
          </div>
        </div>

        {/* Collection Progress + Read-Only Integrity Note */}
        <div className="pt-3 border-t border-slate-800 space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs text-slate-300 tabular-nums">
            <span>
              Progres Pelunasan:{' '}
              <strong className="text-white">
                {metrics.paidCount} dari {metrics.totalCount} anggota LUNAS ({metrics.completionPct}%)
              </strong>
            </span>
            <span className="font-mono font-bold text-emerald-300">
              {formatCurrency(metrics.paidSum, currency)} / {formatCurrency(metrics.totalBill, currency)}
            </span>
          </div>
          <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-emerald-400 transition-all duration-300"
              style={{ width: `${metrics.completionPct}%` }}
            />
          </div>
          <p className="text-[11px] text-slate-400 leading-relaxed">
            Perhitungan Bill, item struk, diskon, pajak, dan service charge dari NanSplit terkunci read-only untuk menjaga integritas nominal tagihan.
          </p>
        </div>
      </section>

      {/* B. Real-Time Payment Administration Metrics (6 Live Cards) */}
      <section aria-label="Ringkasan pembayaran real-time" className="space-y-2.5">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div className="bg-white border border-slate-200 rounded-2xl p-3.5">
            <div className="text-[11px] font-semibold text-slate-500">Total Tagihan</div>
            <div className="text-lg font-black font-mono tabular-nums text-slate-900 mt-0.5">
              {formatCurrency(metrics.totalBill, currency)}
            </div>
          </div>
          <div className="bg-emerald-50/70 border border-emerald-200 rounded-2xl p-3.5">
            <div className="text-[11px] font-semibold text-emerald-800">Sudah Diterima</div>
            <div className="text-lg font-black font-mono tabular-nums text-emerald-900 mt-0.5">
              {formatCurrency(metrics.paidSum, currency)}
            </div>
          </div>
          <div className="bg-rose-50/70 border border-rose-200 rounded-2xl p-3.5">
            <div className="text-[11px] font-semibold text-rose-800">Masih Tertunda</div>
            <div className="text-lg font-black font-mono tabular-nums text-rose-900 mt-0.5">
              {formatCurrency(metrics.unpaidSum, currency)}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2.5">
          <div className="bg-white border border-slate-200 rounded-xl p-3">
            <div className="text-[11px] font-semibold text-slate-500">Anggota LUNAS</div>
            <div className="text-base sm:text-lg font-black font-mono tabular-nums text-emerald-700 mt-0.5">
              {metrics.paidCount}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-3">
            <div className="text-[11px] font-semibold text-slate-500">Menunggu Verifikasi</div>
            <div className="text-base sm:text-lg font-black font-mono tabular-nums text-amber-600 mt-0.5">
              {metrics.awaitingVerificationCount}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-3">
            <div className="text-[11px] font-semibold text-slate-500">Belum Membayar</div>
            <div className="text-base sm:text-lg font-black font-mono tabular-nums text-rose-600 mt-0.5">
              {metrics.notYetPaidCount}
            </div>
          </div>
        </div>
      </section>

      {payerAccess.warning && (
        <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <span>{payerAccess.warning}</span>
        </div>
      )}

      {actionError && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium flex items-start justify-between gap-2">
          <div className="flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{actionError}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="text-rose-700 font-bold cursor-pointer shrink-0"
          >
            Tutup
          </button>
        </div>
      )}

      {actionSuccess && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{actionSuccess}</span>
        </div>
      )}

      {/* Workspace Navigation Tabs */}
      <nav
        aria-label="Navigasi Payment Management"
        className="grid grid-cols-3 gap-1.5 p-1 bg-slate-100 border border-slate-200 rounded-2xl"
      >
        <button
          type="button"
          onClick={() => setActiveTab('members')}
          className={`min-h-[44px] px-2.5 py-2 rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
            activeTab === 'members'
              ? 'bg-white text-slate-900 shadow-2xs border border-slate-200/80'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Users className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">Anggota ({metrics.totalCount})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('proofs')}
          className={`min-h-[44px] px-2.5 py-2 rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
            activeTab === 'proofs'
              ? 'bg-white text-slate-900 shadow-2xs border border-slate-200/80'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">
            Bukti ({proofCounts.pending > 0 ? `${proofCounts.pending} baru` : proofCounts.total})
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('manage')}
          className={`min-h-[44px] px-2.5 py-2 rounded-xl text-xs font-extrabold flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
            activeTab === 'manage'
              ? 'bg-white text-slate-900 shadow-2xs border border-slate-200/80'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">Kelola &amp; Rekap</span>
        </button>
      </nav>

      {/* TAB 1: C. Daftar Anggota + D. Detail Pembayaran Anggota */}
      {activeTab === 'members' && (
        <section className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-4">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div>
              <h2 className="text-sm sm:text-base font-extrabold text-slate-900">
                Daftar Anggota &amp; Status Pembayaran
              </h2>
              <p className="text-xs text-slate-500">
                Ketuk anggota untuk memeriksa bukti asli, analisis AI, rincian pesanan, atau ubah status pelunasan.
              </p>
            </div>

            <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl text-[11px] font-bold overflow-x-auto max-w-full">
              {(
                [
                  ['all', `Semua (${metrics.totalCount})`],
                  ['paid', `Lunas (${metrics.paidCount})`],
                  ['pending', `Menunggu (${metrics.awaitingVerificationCount})`],
                  ['unpaid', `Belum (${metrics.notYetPaidCount})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setMemberFilter(key)}
                  className={`min-h-[34px] px-2.5 py-1 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    memberFilter === key
                      ? 'bg-white text-indigo-700 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {filteredMembers.length === 0 ? (
            <div className="p-6 rounded-2xl bg-slate-50 border border-slate-200 text-xs text-slate-500 text-center">
              Tidak ada anggota pada kategori filter ini.
            </div>
          ) : (
            <div className="divide-y divide-slate-200 border border-slate-200 rounded-2xl overflow-hidden">
              {filteredMembers.map((m) => {
                const isPaid = m.paymentStatus === 'manually_paid' || Boolean(m.isPayer);
                const memberProofs = proofsByMember.get(m.memberId) || [];
                const latestProof = memberProofs[0] || null;
                const refPointer = publicProofRefs[m.memberId];
                const effectiveProofStatus = latestProof?.status || refPointer?.status || null;
                const proofTimestamp =
                  latestProof?.reviewedAt || latestProof?.submittedAt || refPointer?.submittedAt || null;
                const hasProofAvailable = Boolean(memberProofs.length > 0 || refPointer);
                const isExpanded = selectedMemberId === m.memberId;
                const isBusyMember = busyKey === `pay_${m.memberId}`;

                const statusLabel = m.isPayer
                  ? 'Payer · LUNAS'
                  : isPaid
                    ? 'LUNAS'
                    : effectiveProofStatus === 'approved'
                      ? 'Bukti Valid · Menunggu Lunas'
                      : effectiveProofStatus === 'rejected'
                        ? 'Bukti Ditolak'
                        : effectiveProofStatus === 'pending_review'
                          ? 'Menunggu Verifikasi'
                          : 'Belum Bayar';

                const statusBadgeClass = m.isPayer
                  ? 'bg-amber-100 text-amber-900'
                  : isPaid
                    ? 'bg-emerald-100 text-emerald-800'
                    : effectiveProofStatus === 'rejected'
                      ? 'bg-rose-100 text-rose-800'
                      : effectiveProofStatus === 'pending_review' || effectiveProofStatus === 'approved'
                        ? 'bg-amber-100 text-amber-900'
                        : 'bg-rose-50 text-rose-700 border border-rose-200';

                return (
                  <div key={m.memberId} className="bg-white">
                    <div
                      role="button"
                      tabIndex={0}
                      aria-expanded={isExpanded}
                      onClick={(e) => {
                        const targetEl = e.target as HTMLElement | null;
                        if (
                          targetEl &&
                          e.currentTarget !== targetEl &&
                          targetEl.closest('button, a, input, select, textarea')
                        ) {
                          return;
                        }
                        onSelectMember(m.memberId);
                      }}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onSelectMember(m.memberId);
                        }
                      }}
                      className={`p-3.5 sm:px-4 flex items-center justify-between gap-3 flex-wrap cursor-pointer transition-colors ${
                        isExpanded ? 'bg-indigo-50/50' : 'hover:bg-slate-50/80'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div
                          className="w-9 h-9 rounded-xl text-white font-bold text-xs flex items-center justify-center shrink-0"
                          style={{ backgroundColor: m.color || '#4F46E5' }}
                        >
                          {(m.name || 'A').charAt(0).toUpperCase()}
                        </div>
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-extrabold text-slate-900 text-sm truncate">
                              {m.name}
                            </span>
                            <span className={`text-[10px] font-extrabold px-2 py-0.5 rounded ${statusBadgeClass}`}>
                              {statusLabel}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 flex items-center gap-2 flex-wrap tabular-nums">
                            <span className="font-mono font-bold text-slate-800">
                              {formatCurrency(m.finalTotal ?? 0, currency)}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {m.isPayer
                                ? 'Penanggung jawab pembayaran'
                                : hasProofAvailable
                                  ? `Bukti tersedia (${Math.max(1, memberProofs.length)})`
                                  : 'Belum ada bukti'}
                            </span>
                            {proofTimestamp && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>Waktu: {formatDateTimeShort(proofTimestamp)}</span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {!m.isPayer && (
                          <button
                            type="button"
                            disabled={isBusyMember}
                            onClick={() =>
                              handleToggleMemberPaid(m.memberId, isPaid ? 'unpaid' : 'manually_paid')
                            }
                            className={`min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-extrabold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 ${
                              isPaid
                                ? 'bg-emerald-100 hover:bg-emerald-200 text-emerald-900'
                                : 'bg-indigo-600 hover:bg-indigo-700 text-white'
                            }`}
                          >
                            {isBusyMember ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Check className="w-3.5 h-3.5" />
                            )}
                            <span>{isPaid ? 'Batalkan Lunas' : 'Tandai LUNAS'}</span>
                          </button>
                        )}
                        <span
                          aria-hidden="true"
                          className="w-8 h-8 rounded-lg border border-slate-200 bg-white text-slate-500 flex items-center justify-center"
                        >
                          {isExpanded ? (
                            <ChevronUp className="w-4 h-4 text-indigo-600" />
                          ) : (
                            <ChevronDown className="w-4 h-4" />
                          )}
                        </span>
                      </div>
                    </div>

                    {/* D. Detail Pembayaran Anggota (Inline Expanded Drawer) */}
                    {isExpanded && (
                      <div className="p-4 sm:p-5 bg-slate-50 border-t border-slate-200 space-y-4">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="text-xs font-extrabold uppercase tracking-wider text-indigo-700">
                            Detail Pembayaran · {m.name}
                          </div>
                          {!m.isPayer && (
                            <button
                              type="button"
                              disabled={isBusyMember}
                              onClick={() =>
                                handleToggleMemberPaid(
                                  m.memberId,
                                  isPaid ? 'unpaid' : 'manually_paid'
                                )
                              }
                              className={`min-h-[36px] px-3 py-1 rounded-lg text-xs font-bold border inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
                                isPaid
                                  ? 'bg-white border-rose-200 text-rose-700 hover:bg-rose-50'
                                  : 'bg-emerald-600 border-emerald-600 text-white hover:bg-emerald-700'
                              }`}
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>{isPaid ? 'Ubah ke Belum LUNAS' : 'Konfirmasi LUNAS Manual'}</span>
                            </button>
                          )}
                        </div>

                        {/* Uploaded Proofs & AI Analysis for this Member */}
                        {!m.isPayer && (
                          <div className="space-y-2.5">
                            <div className="text-xs font-bold text-slate-700">
                              Bukti Pembayaran &amp; Analisis AI ({memberProofs.length})
                            </div>
                            {loadingProofs ? (
                              <div className="p-4 rounded-xl bg-white border border-slate-200 text-xs text-slate-500 flex items-center gap-2">
                                <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
                                <span>Memuat bukti transfer...</span>
                              </div>
                            ) : memberProofs.length > 0 ? (
                              <div className="space-y-3">
                                {memberProofs.map((proof) =>
                                  renderProofInspectionCard(
                                    proof,
                                    m.finalTotal ?? 0,
                                    isPaid,
                                    Boolean(m.isPayer)
                                  )
                                )}
                              </div>
                            ) : refPointer ? (
                              <div className="p-3.5 rounded-xl bg-white border border-slate-200 space-y-2.5">
                                <div className="text-xs text-slate-600">
                                  Bukti tersedia (diunggah {formatDateTimeShort(refPointer.submittedAt)}). Ketuk gambar untuk memperbesar atau periksa status di Tab Antrean Bukti.
                                </div>
                                <BlurredProofThumbnailButton
                                  ownerUid={hub.ownerUid}
                                  shareToken={hub.shareToken}
                                  memberId={m.memberId}
                                  memberName={m.name}
                                  proofRef={refPointer}
                                  heightClassName="h-32"
                                  onOpenViewer={onOpenProofViewer}
                                />
                              </div>
                            ) : (
                              <div className="p-3.5 rounded-xl bg-white border border-slate-200 text-xs text-slate-500">
                                Anggota ini belum mengunggah bukti pembayaran. Anda tetap dapat menandai LUNAS secara manual jika pembayaran diterima langsung.
                              </div>
                            )}
                          </div>
                        )}

                        {/* Read-Only Bill Breakdown for Member */}
                        <div className="space-y-2 pt-2 border-t border-slate-200/80">
                          <div className="flex items-center justify-between gap-2">
                            <div className="text-xs font-bold text-slate-700">
                              Rincian Item &amp; Perhitungan Tagihan (Read-Only)
                            </div>
                            {detailError && (
                              <button
                                type="button"
                                onClick={onRetryMemberDetail}
                                className="text-[11px] font-bold text-indigo-700 hover:underline inline-flex items-center gap-1 cursor-pointer"
                              >
                                <RefreshCw className="w-3 h-3" />
                                <span>Muat Ulang</span>
                              </button>
                            )}
                          </div>

                          {loadingDetail && (!memberDetail || memberDetail.memberId !== m.memberId) ? (
                            <div className="p-4 rounded-xl bg-white border border-slate-200 text-xs text-slate-500 flex items-center gap-2">
                              <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
                              <span>Memuat rincian pesanan...</span>
                            </div>
                          ) : memberDetail && memberDetail.memberId === m.memberId ? (
                            <div className="space-y-2">
                              {(memberDetail.receiptBreakdowns || []).map((b) => (
                                <div
                                  key={b.receiptId}
                                  className="bg-white border border-slate-200 rounded-xl p-3 space-y-1.5 text-xs"
                                >
                                  <div className="flex items-center justify-between border-b border-slate-100 pb-1">
                                    <span className="font-bold text-slate-800">
                                      {b.receiptName || b.merchantName || 'Struk'}
                                    </span>
                                    <span className="font-mono font-bold text-slate-900 tabular-nums">
                                      {formatCurrency(b.netTotal ?? 0, currency)}
                                    </span>
                                  </div>
                                  {(b.items || []).map((it) => {
                                    const hasItemDiscounts = Array.isArray(it.discountEntries) && it.discountEntries.length > 0;
                                    if (!hasItemDiscounts) {
                                      return (
                                        <div key={it.itemId} className="flex justify-between gap-2 text-slate-600">
                                          <span>
                                            <strong className="text-slate-800 mr-1">
                                              {formatMemberQuantity(it.memberQuantity ?? it.quantity ?? 1)}
                                            </strong>
                                            {it.itemName}
                                          </span>
                                          <span className="font-mono font-semibold tabular-nums shrink-0">
                                            {formatCurrency(it.amount ?? 0, currency)}
                                          </span>
                                        </div>
                                      );
                                    }
                                    return (
                                      <div key={it.itemId} className="space-y-0.5 py-0.5 text-slate-600">
                                        <div className="flex justify-between gap-2">
                                          <span>
                                            <strong className="text-slate-800 mr-1">
                                              {formatMemberQuantity(it.memberQuantity ?? it.quantity ?? 1)}
                                            </strong>
                                            {it.itemName}
                                          </span>
                                          <span className="font-mono tabular-nums text-slate-500 shrink-0">
                                            {formatCurrency(it.grossAmount ?? it.amount ?? 0, currency)}
                                          </span>
                                        </div>
                                        <div className="pl-3 space-y-0.5 text-[11px]">
                                          {it.discountEntries!.map((de, dIdx) => (
                                            <div key={`${it.itemId}_disc_${dIdx}`} className="flex justify-between gap-2 text-emerald-700">
                                              <span>{de.name}</span>
                                              <span className="font-mono tabular-nums shrink-0">
                                                −{formatCurrency(de.amount ?? 0, currency)}
                                              </span>
                                            </div>
                                          ))}
                                          <div className="flex justify-between gap-2 font-semibold text-slate-900">
                                            <span>Harga setelah diskon</span>
                                            <span className="font-mono tabular-nums shrink-0">
                                              {formatCurrency(it.amount ?? 0, currency)}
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
                                        {formatCurrency(b.taxShare, currency)}
                                      </span>
                                    </div>
                                  )}
                                  {(b.serviceShare ?? 0) > 0 && (
                                    <div className="flex justify-between text-slate-500">
                                      <span>Layanan</span>
                                      <span className="font-mono tabular-nums">
                                        {formatCurrency(b.serviceShare, currency)}
                                      </span>
                                    </div>
                                  )}
                                  {(b.totalDiscount ?? 0) > 0 && (
                                    <div className="flex justify-between text-emerald-700 font-semibold">
                                      <span>Diskon</span>
                                      <span className="font-mono tabular-nums">
                                        -{formatCurrency(b.totalDiscount, currency)}
                                      </span>
                                    </div>
                                  )}
                                </div>
                              ))}
                              {(memberDetail.globalDiscountShare || 0) > 0 && (
                                <div className="bg-rose-50/70 border border-rose-200 rounded-xl px-3 py-2 flex justify-between text-xs font-bold text-rose-800">
                                  <span>Diskon Total Bill ({memberDetail.memberName})</span>
                                  <span className="font-mono tabular-nums">
                                    -{formatCurrency(memberDetail.globalDiscountShare || 0, currency)}
                                  </span>
                                </div>
                              )}
                            </div>
                          ) : (
                            <div className="p-3 rounded-xl bg-white border border-slate-200 text-xs text-slate-500">
                              {detailError || 'Rincian pesanan belum tersedia.'}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* TAB 2: Antrean Verifikasi Bukti Pembayaran & Analisis AI */}
      {activeTab === 'proofs' && (
        <section className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-4">
          <div className="flex items-start justify-between gap-2 flex-wrap">
            <div>
              <h2 className="text-sm sm:text-base font-extrabold text-slate-900">
                Antrean Verifikasi Bukti &amp; AI ({proofCounts.total})
              </h2>
              <p className="text-xs text-slate-500">
                Periksa seluruh foto bukti pembayaran, nominal/pengirim/referensi hasil AI, lalu setujui atau tolak bukti.
              </p>
            </div>
            <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl text-[11px] font-bold overflow-x-auto max-w-full">
              {(
                [
                  ['all', `Semua (${proofCounts.total})`],
                  ['pending_review', `Menunggu (${proofCounts.pending})`],
                  ['approved', `Disetujui (${proofCounts.approved})`],
                  ['rejected', `Ditolak (${proofCounts.rejected})`],
                ] as const
              ).map(([tabKey, label]) => (
                <button
                  key={tabKey}
                  type="button"
                  onClick={() => setProofFilter(tabKey)}
                  className={`min-h-[34px] px-2.5 py-1 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    proofFilter === tabKey
                      ? 'bg-white text-indigo-700 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {proofsError && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
              <span>{proofsError}</span>
            </div>
          )}

          {loadingProofs ? (
            <div className="py-10 text-center text-xs text-slate-500 space-y-2">
              <Loader2 className="w-6 h-6 text-indigo-600 animate-spin mx-auto" />
              <div>Memuat seluruh bukti transfer dari anggota...</div>
            </div>
          ) : filteredProofs.length === 0 ? (
            <div className="p-6 rounded-2xl bg-slate-50 border border-slate-200 text-xs text-slate-500 text-center">
              {proofs.length === 0
                ? 'Belum ada anggota yang mengunggah bukti transfer pada Payment Hub ini.'
                : 'Tidak ada bukti transfer pada kategori filter ini.'}
            </div>
          ) : (
            <div className="space-y-3.5">
              {filteredProofs.map((proof) => {
                const memberRow = membersSummary.find((m) => m.memberId === proof.memberId);
                const expectedAmount = memberRow?.finalTotal ?? 0;
                const isMemberPaid = Boolean(
                  memberRow?.paymentStatus === 'manually_paid' || memberRow?.isPayer
                );
                return renderProofInspectionCard(
                  proof,
                  expectedAmount,
                  isMemberPaid,
                  Boolean(memberRow?.isPayer)
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* TAB 3: E. Pengelolaan Pembayaran (QRIS, Rekening, Rekap, Riwayat Aktivitas, Tutup Sesi) */}
      {activeTab === 'manage' && (
        <div className="space-y-4">
          {/* QRIS & Payment Methods Management */}
          <section className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-4">
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div>
                <h2 className="text-sm sm:text-base font-extrabold text-slate-900">
                  Pengelolaan QRIS &amp; Rekening Tujuan
                </h2>
                <p className="text-xs text-slate-500">
                  Perubahan QRIS atau rekening tujuan langsung memperbarui portal seluruh anggota secara real-time.
                </p>
              </div>
              <button
                type="button"
                onClick={onOpenMethodsModal}
                className="min-h-[42px] px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-extrabold rounded-xl inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Ubah Metode Pembayaran</span>
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {/* QRIS Status Card */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-slate-900 inline-flex items-center gap-1.5">
                    <QrCode className="w-4 h-4 text-indigo-600" />
                    <span>
                      QRIS Dinamis (
                      {Array.isArray(hub.qrisOptions)
                        ? hub.qrisOptions.length
                        : hub.hasQris
                          ? 1
                          : 0}
                      {methodsConfig?.availableQrisAccounts?.length
                        ? `/${methodsConfig.availableQrisAccounts.length}`
                        : ''}{' '}
                      Aktif)
                    </span>
                  </span>
                  <span
                    className={`text-[10px] font-extrabold px-2 py-0.5 rounded ${
                      hub.hasQris
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-slate-200 text-slate-600'
                    }`}
                  >
                    {hub.hasQris ? 'Aktif' : 'Nonaktif'}
                  </span>
                </div>
                {hub.hasQris ? (
                  Array.isArray(hub.qrisOptions) && hub.qrisOptions.length > 0 ? (
                    <div className="space-y-1 text-xs text-slate-700">
                      {hub.qrisOptions.map((q) => (
                        <div key={q.id} className="truncate font-semibold text-slate-800">
                          • {q.name}
                          {q.merchantName && q.merchantName !== q.name
                            ? ` (${q.merchantName})`
                            : ''}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-600">
                      Merchant: {hub.qrisMerchantName || hub.sessionName}. Nominal tagihan otomatis disematkan untuk setiap anggota.
                    </p>
                  )
                ) : (
                  <p className="text-xs text-slate-600">
                    QRIS belum diaktifkan pada Payment Hub ini.
                  </p>
                )}
              </div>

              {/* Bank Accounts Card */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-slate-900 inline-flex items-center gap-1.5">
                    <Landmark className="w-4 h-4 text-indigo-600" />
                    <span>
                      Rekening Bank ({bankAccounts.length}
                      {methodsConfig?.availableBankAccounts?.length
                        ? `/${methodsConfig.availableBankAccounts.length}`
                        : ''}{' '}
                      Aktif)
                    </span>
                  </span>
                </div>
                {bankAccounts.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    {methodsConfig?.availableBankAccounts?.length
                      ? 'Semua rekening bank dinonaktifkan untuk tagihan ini.'
                      : 'Belum ada rekening bank terdaftar.'}
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {bankAccounts.map((b) => (
                      <div key={b.id} className="flex items-center gap-2 text-xs text-slate-700">
                        <PaymentMethodLogo name={b.bankName} category="bank" size="sm" />
                        <div className="min-w-0">
                          <div className="font-bold text-slate-900 truncate">{b.bankName}</div>
                          <div className="font-mono text-[11px] text-slate-600 truncate">
                            {b.accountNumber} · {b.accountHolder}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* E-Wallets Card */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-slate-900 inline-flex items-center gap-1.5">
                    <Wallet className="w-4 h-4 text-emerald-600" />
                    <span>
                      E-Wallet ({eWallets.length}
                      {methodsConfig?.availableEWallets?.length
                        ? `/${methodsConfig.availableEWallets.length}`
                        : ''}{' '}
                      Aktif)
                    </span>
                  </span>
                </div>
                {eWallets.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    {methodsConfig?.availableEWallets?.length
                      ? 'Semua e-wallet dinonaktifkan untuk tagihan ini.'
                      : 'Belum ada e-wallet terdaftar.'}
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {eWallets.map((w) => (
                      <div key={w.id} className="flex items-center gap-2 text-xs text-slate-700">
                        <PaymentMethodLogo name={w.walletType} category="ewallet" size="sm" />
                        <div className="min-w-0">
                          <div className="font-bold text-slate-900 truncate">{w.walletType}</div>
                          <div className="font-mono text-[11px] text-slate-600 truncate">
                            {w.accountNumber} · {w.accountHolder}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* Session Close / Reopen Control */}
          <section className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 flex items-center justify-between gap-4 flex-wrap">
            <div className="space-y-1 min-w-0">
              <h2 className="text-sm font-extrabold text-slate-900 flex items-center gap-1.5">
                {isHubClosed ? (
                  <Lock className="w-4 h-4 text-rose-600" />
                ) : (
                  <Unlock className="w-4 h-4 text-emerald-600" />
                )}
                <span>Status Sesi Pembayaran</span>
              </h2>
              <p className="text-xs text-slate-500">
                {isHubClosed
                  ? 'Sesi ditutup: anggota tetap bisa melihat ringkasan akhir, namun upload bukti transfer baru diblokir.'
                  : 'Sesi terbuka: anggota dapat memilih nama dan mengunggah bukti pembayaran baru.'}
              </p>
            </div>
            <button
              type="button"
              disabled={busyKey === 'toggle_close'}
              onClick={handleToggleClosed}
              className={`min-h-[44px] px-4 py-2 text-xs font-extrabold rounded-xl border inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0 ${
                isHubClosed
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600'
                  : 'bg-rose-50 hover:bg-rose-100 text-rose-800 border-rose-200'
              }`}
            >
              {busyKey === 'toggle_close' ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : isHubClosed ? (
                <Unlock className="w-4 h-4" />
              ) : (
                <Lock className="w-4 h-4" />
              )}
              <span>{isHubClosed ? 'Buka Kembali Sesi Pembayaran' : 'Tutup Sesi Pembayaran'}</span>
            </button>
          </section>

          {/* Payment Recap Table + Original Receipts (Read-Only) */}
          <section className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h2 className="text-sm font-extrabold text-slate-900 flex items-center gap-1.5">
                <Banknote className="w-4 h-4 text-indigo-600" />
                <span>Rekap Pembayaran Sesi</span>
              </h2>
              <span className="text-xs font-mono font-bold text-slate-700 tabular-nums">
                {metrics.completionPct}% Terkumpul
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                <span className="text-slate-500 block text-[11px]">Subtotal Awal</span>
                <strong className="font-mono tabular-nums text-slate-900">
                  {formatCurrency(hub.preGlobalGrandTotal ?? metrics.totalBill, currency)}
                </strong>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                <span className="text-slate-500 block text-[11px]">Total Diskon</span>
                <strong className="font-mono tabular-nums text-emerald-700">
                  -{formatCurrency(hub.totalDiscount ?? 0, currency)}
                </strong>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                <span className="text-slate-500 block text-[11px]">Sudah Diterima</span>
                <strong className="font-mono tabular-nums text-emerald-800">
                  {formatCurrency(metrics.paidSum, currency)}
                </strong>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                <span className="text-slate-500 block text-[11px]">Sisa Tagihan</span>
                <strong className="font-mono tabular-nums text-rose-700">
                  {formatCurrency(metrics.unpaidSum, currency)}
                </strong>
              </div>
            </div>
          </section>

          {/* Activity History */}
          <section className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-3">
            <h2 className="text-sm font-extrabold text-slate-900 flex items-center gap-1.5">
              <History className="w-4 h-4 text-indigo-600" />
              <span>Riwayat Aktivitas Pembayaran</span>
            </h2>
            {activityLog.length === 0 ? (
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-500">
                Belum ada aktivitas pembayaran tercatat.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                {activityLog.map((ev) => (
                  <div
                    key={ev.id}
                    className="px-3.5 py-2.5 bg-white flex items-start justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900">{ev.title}</div>
                      <div className="text-[11px] text-slate-500 break-words">{ev.detail}</div>
                    </div>
                    <span className="text-[11px] font-mono text-slate-400 tabular-nums shrink-0">
                      {formatDateTimeShort(ev.timestamp)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Pilih QRIS Pembayaran (Dynamic saved Owner QRIS catalog; ephemeral Payer selection) */}
      <section
        aria-label="Pilih QRIS Pembayaran"
        data-testid="payer-qris-selector-section"
        className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-4"
      >
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h2 className="text-sm sm:text-base font-extrabold text-slate-900 flex items-center gap-2">
              <QrCode className="w-4 h-4 text-indigo-600 shrink-0" />
              <span>Pilih QRIS Pembayaran</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Pilih QRIS tersimpan milik pemilik tagihan untuk ditampilkan atau dibagikan sementara di Payer Link tanpa mengubah pengaturan NanSplit.
            </p>
          </div>
          {payerQrisCatalog.items.length > 0 && (
            <span className="text-[11px] font-bold text-slate-600 tabular-nums shrink-0">
              {payerQrisCatalog.items.length} QRIS tersimpan
            </span>
          )}
        </div>

        {payerQrisCatalog.items.length === 0 ? (
          <div
            data-testid="payer-qris-empty-state"
            className="p-4 sm:p-5 rounded-xl bg-slate-50 border border-slate-200 flex items-start gap-3 text-xs text-slate-600"
          >
            <QrCode className="w-5 h-5 text-slate-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-bold text-slate-800">
                Belum ada QRIS tersimpan milik pemilik untuk sesi ini.
              </div>
              <p className="text-slate-500 leading-relaxed">
                Tambahkan QRIS di Pengaturan NanSplit atau lewat menu Kelola QRIS &amp; Rekening jika ingin membagikan kode QRIS pembayaran.
              </p>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            {/* Main Active QRIS Preview + Share Button */}
            {effectiveSelectedPayerQris && (
              <div
                data-testid="payer-main-qris-card"
                data-selected-qris-id={effectiveSelectedPayerQris.id}
                data-selected-qris-payload={effectiveSelectedPayerQris.payload}
                className="lg:col-span-5 rounded-2xl bg-indigo-50/70 border border-indigo-200 p-4 flex flex-col items-center text-center space-y-3"
              >
                <div className="w-full flex items-center justify-between gap-2 text-left">
                  <div className="min-w-0">
                    <div className="text-[11px] font-bold text-indigo-700 uppercase tracking-wider">
                      QRIS Aktif Ditampilkan
                    </div>
                    <div
                      data-testid="payer-main-qris-name"
                      className="text-sm font-extrabold text-slate-900 truncate"
                    >
                      {effectiveSelectedPayerQris.name}
                    </div>
                    <div
                      data-testid="payer-main-qris-merchant"
                      className="text-xs font-semibold text-slate-600 truncate"
                    >
                      {effectiveSelectedPayerQris.merchantName}
                      {effectiveSelectedPayerQris.nmid ? ` · NMID ${effectiveSelectedPayerQris.nmid}` : ''}
                    </div>
                  </div>
                  {effectiveSelectedPayerQris.isSessionActive && (
                    <span className="text-[10px] font-extrabold px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 border border-emerald-200 shrink-0">
                      Aktif Sesi
                    </span>
                  )}
                </div>

                <div className="w-48 h-48 sm:w-52 sm:h-52 bg-white p-2.5 rounded-2xl border border-indigo-200/80 shadow-2xs flex items-center justify-center">
                  {qrisCanvasError ? (
                    <span className="text-xs text-rose-700 px-2">{qrisCanvasError}</span>
                  ) : (
                    <canvas
                      ref={payerQrisCanvasRef}
                      data-testid="payer-main-qris-canvas"
                      aria-label={`QRIS ${effectiveSelectedPayerQris.name}`}
                      className="w-full h-full block"
                    />
                  )}
                </div>

                <button
                  type="button"
                  data-testid="payer-share-qris-btn"
                  onClick={handleShareSelectedPayerQris}
                  disabled={sharingPayerQris || Boolean(qrisCanvasError)}
                  className="w-full min-h-[44px] px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs sm:text-sm font-extrabold rounded-xl inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
                >
                  {sharingPayerQris ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Share2 className="w-4 h-4" />
                  )}
                  <span>Bagikan QRIS</span>
                </button>

                {payerQrisShareNotice && (
                  <p
                    role="status"
                    data-testid="payer-qris-share-notice"
                    className={`w-full text-[11px] leading-relaxed rounded-lg px-2.5 py-2 border text-left ${
                      payerQrisShareNotice.tone === 'warning'
                        ? 'bg-amber-50 text-amber-900 border-amber-200'
                        : 'bg-white text-slate-700 border-indigo-200'
                    }`}
                  >
                    {payerQrisShareNotice.message}
                  </p>
                )}
              </div>
            )}

            {/* Dynamic List of All Owner Saved QRIS */}
            <div className="lg:col-span-7 space-y-2.5">
              <div className="text-xs font-bold text-slate-700">
                Daftar QRIS Tersimpan ({payerQrisCatalog.items.length})
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {payerQrisCatalog.items.map((qrisItem) => {
                  const isSelected = effectiveSelectedPayerQris?.id === qrisItem.id;
                  const thumbSrc = qrisThumbUrls[qrisItem.payload] || '';
                  const showDistinctLabel =
                    qrisItem.name &&
                    qrisItem.merchantName &&
                    qrisItem.name.toLowerCase() !== qrisItem.merchantName.toLowerCase();
                  return (
                    <button
                      key={qrisItem.id}
                      type="button"
                      data-testid={`payer-qris-option-${qrisItem.id}`}
                      aria-pressed={isSelected}
                      onClick={() => {
                        setSelectedPayerQrisId(qrisItem.id);
                        setPayerQrisShareNotice(null);
                      }}
                      className={`min-h-[76px] w-full text-left p-3 rounded-xl border transition-all flex items-center gap-3 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                        isSelected
                          ? 'bg-indigo-50 border-indigo-500 ring-2 ring-indigo-500/20'
                          : 'bg-slate-50/70 hover:bg-slate-100/80 border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      <div className="w-14 h-14 rounded-lg bg-white border border-slate-200 p-1 flex items-center justify-center shrink-0 overflow-hidden">
                        {thumbSrc ? (
                          <img
                            src={thumbSrc}
                            alt={`QR ${qrisItem.name}`}
                            className="w-full h-full object-contain"
                          />
                        ) : (
                          <QrCode className="w-6 h-6 text-slate-400" aria-hidden="true" />
                        )}
                      </div>

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="text-xs font-extrabold text-slate-900 truncate">
                            {qrisItem.name}
                          </span>
                          {isSelected && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-600 text-white text-[10px] font-bold shrink-0">
                              <Check className="w-3 h-3" />
                              <span>Dipilih</span>
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-semibold text-slate-600 truncate">
                          {showDistinctLabel
                            ? qrisItem.merchantName
                            : qrisItem.nmid
                              ? `NMID: ${qrisItem.nmid}`
                              : qrisItem.merchantName}
                        </div>
                        {qrisItem.isSessionActive && (
                          <div className="text-[10px] font-bold text-emerald-700">
                            Aktif di sesi ini
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Original Bill Receipts (Strictly Separated from Member Payment Proofs; Processed Scans Only) */}
      {receiptsMeta.length > 0 && (
        <section
          aria-label="Struk tagihan asli"
          className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5"
        >
          <HubReceiptGallery
            ownerUid={hub.ownerUid}
            shareToken={hub.shareToken}
            hubUpdatedAt={hub.updatedAt}
            currency={currency}
            receiptsMeta={receiptsMeta}
            onOpenReceiptPhoto={onOpenReceiptPhoto}
            title={`Struk Tagihan Asli (${receiptsMeta.length}) — Sumber Tagihan`}
            subtitle="Terpisah dari bukti transfer anggota. Ketuk hasil scan struk untuk membuka ukuran penuh & zoom."
          />
        </section>
      )}
    </div>
  );
};
