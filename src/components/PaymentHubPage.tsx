import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  CheckCircle2,
  Clock,
  Copy,
  Check,
  Crown,
  Download,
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
  Link2,
  ArrowRight,
  X,
  FileText,
  ScanLine,
  Lock,
  Camera,
  Eye,
  Sparkles,
} from 'lucide-react';
import {
  ProofVerificationReport,
  PublicMemberPaymentDetail,
  PublicPaymentHubSummary,
  TransferProofSubmission,
} from '../types';
import {
  PaymentHubService,
  buildPublicHubUrl,
} from '../services/paymentHubService';
import { formatCurrency } from '../utils/currency';
import { parseTLV, findTag } from '../services/qrisEngine';
import { QRIS_LOGO_DATA_URI } from '../assets/qrisLogoDataUri';
import { extractShareTokenFromInput } from '../utils/hubRoute';
import { PaymentMethodLogo } from './PaymentMethodLogo';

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
  const [isHubClosed, setIsHubClosed] = useState(false);
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(initialMemberId);
  const [memberDetail, setMemberDetail] = useState<PublicMemberPaymentDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [qrisVerified, setQrisVerified] = useState(false);
  const [qrisError, setQrisError] = useState<string | null>(null);
  const [sharingQris, setSharingQris] = useState(false);
  const qrisCanvasRef = useRef<HTMLCanvasElement>(null);

  // Receipt photo viewer modal (one-shot cached RTDB read; enhanced scan primary + original fallback)
  const [viewingReceiptId, setViewingReceiptId] = useState<string | null>(null);
  const [receiptImgDataUrl, setReceiptImgDataUrl] = useState<string | null>(null);
  const [receiptOrigDataUrl, setReceiptOrigDataUrl] = useState<string | null>(null);
  const [receiptImgMode, setReceiptImgMode] = useState<'primary' | 'original'>('primary');
  const [loadingReceiptImg, setLoadingReceiptImg] = useState(false);
  const [receiptImgError, setReceiptImgError] = useState<string | null>(null);

  // Proof upload + automatic AI verification state
  const proofInputRef = useRef<HTMLInputElement>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null);
  const [senderNote, setSenderNote] = useState('');
  const [uploadingProof, setUploadingProof] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [submittedProof, setSubmittedProof] = useState<TransferProofSubmission | null>(null);
  const [verifyingProofAi, setVerifyingProofAi] = useState(false);
  const [visitorAiReport, setVisitorAiReport] = useState<ProofVerificationReport | null>(null);
  const [visitorAiError, setVisitorAiError] = useState<string | null>(null);
  const [previewingSubmittedProof, setPreviewingSubmittedProof] = useState(false);

  // Subscribe to public Payment Hub summary document (no login required)
  useEffect(() => {
    if (!shareToken || !/^[A-Za-z0-9_-]{32,64}$/.test(shareToken)) {
      setHub(null);
      setIsHubClosed(false);
      setHubStatus('invalid');
      return;
    }

    setHubStatus('loading');
    const unsubscribe = PaymentHubService.subscribePublicHub(shareToken, (data, errCode) => {
      if (errCode === 'inactive_or_missing') {
        setHub(null);
        setIsHubClosed(false);
        setHubStatus('unavailable');
        return;
      }
      if (errCode === 'network') {
        setHubStatus((prev) => (prev === 'active' ? 'active' : 'error'));
        return;
      }
      if (data) {
        setHub(data);
        setHubStatus('active');
      }
    });
    return () => unsubscribe();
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

  // Reset upload/AI state ONLY when switching member or shareToken (not when hub.updatedAt ticks)
  useEffect(() => {
    setSubmittedProof(null);
    setVerifyingProofAi(false);
    setVisitorAiReport(null);
    setVisitorAiError(null);
    setPreviewingSubmittedProof(false);
    setUploadError(null);
    setSelectedFile(null);
    setPreviewDataUrl(null);
    setSenderNote('');
  }, [shareToken, selectedMemberId]);

  // Lazy load personal breakdown & QRIS only when a member is selected (re-fetches silently on hub.updatedAt)
  useEffect(() => {
    if (!hub || !selectedMemberId) {
      setMemberDetail(null);
      return;
    }

    let cancelled = false;
    setLoadingDetail((prev) => (memberDetail?.memberId === selectedMemberId ? prev : true));
    setDetailError(null);

    PaymentHubService.fetchMemberPaymentDetail(shareToken, selectedMemberId)
      .then((detail) => {
        if (cancelled) return;
        if (!detail) {
          setDetailError('Rincian pembayaran anggota tidak ditemukan.');
        } else {
          setMemberDetail(detail);
        }
      })
      .catch((err: any) => {
        if (!cancelled) {
          if (err?.code === 'permission-denied') {
            setHub(null);
            setHubStatus('unavailable');
          } else {
            setDetailError('Gagal memuat rincian tagihan anggota. Coba muat ulang.');
          }
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });

    return () => {
      cancelled = true;
    };
  }, [shareToken, selectedMemberId, hub?.updatedAt]);

  // Render high-resolution scannable dynamic QRIS canvas when selected member detail includes qrisPayload
  useEffect(() => {
    setQrisVerified(false);
    setQrisError(null);
    const payload = memberDetail?.qrisPayload;
    if (!payload || !memberDetail || memberDetail.finalTotal <= 0 || memberDetail.isPayer) return;

    const finalAmount = Math.round(memberDetail.finalTotal);
    try {
      const nodes = parseTLV(payload);
      const tag54 = findTag(nodes, '54');
      const tag54Val = tag54 ? parseInt(tag54.value, 10) : 0;
      if (tag54 && tag54Val !== finalAmount) {
        setQrisError(`Nominal QRIS (${tag54Val}) tidak cocok dengan total tagihan (${finalAmount}).`);
        return;
      }
      setQrisVerified(true);
      if (qrisCanvasRef.current) {
        QRCode.toCanvas(qrisCanvasRef.current, payload, {
          width: 640,
          margin: 3,
          errorCorrectionLevel: 'M',
          color: { dark: '#0F172A', light: '#FFFFFF' },
        });
      }
    } catch {
      setQrisError('Payload QRIS tidak dapat dirender.');
    }
  }, [memberDetail]);

  const handleCopy = (key: string, text: string) => {
    if (!text) return;
    navigator.clipboard.writeText(text).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  const handleDownloadQrisPng = async () => {
    if (!qrisCanvasRef.current || !memberDetail || sharingQris) return;
    const fileName = `qris-${memberDetail.memberName.toLowerCase().replace(/\s+/g, '-')}-${Math.round(
      memberDetail.finalTotal
    )}.png`;

    const triggerFallbackDownload = () => {
      if (!qrisCanvasRef.current) return;
      const url = qrisCanvasRef.current.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
    };

    setSharingQris(true);
    try {
      const blob = await new Promise<Blob | null>((resolve) =>
        qrisCanvasRef.current?.toBlob((b) => resolve(b), 'image/png')
      );
      if (!blob) {
        triggerFallbackDownload();
        return;
      }

      const qrisFile = new File([blob], fileName, { type: 'image/png' });
      let canShareFile = false;
      try {
        canShareFile =
          typeof navigator !== 'undefined' &&
          typeof navigator.canShare === 'function' &&
          typeof navigator.share === 'function' &&
          navigator.canShare({ files: [qrisFile] });
      } catch {
        canShareFile = false;
      }

      if (canShareFile) {
        try {
          await navigator.share({
            files: [qrisFile],
            title: `QRIS ${hub?.qrisMerchantName || hub?.sessionName || 'NanSplit'}`,
            text: `QRIS pembayaran ${memberDetail.memberName} sebesar ${formatCurrency(
              memberDetail.finalTotal,
              hub?.currency || 'IDR'
            )}`,
          });
          return;
        } catch (shareErr: any) {
          if (shareErr?.name === 'AbortError') {
            return;
          }
          // Non-abort error on Web Share falls through cleanly to file download
        }
      }

      triggerFallbackDownload();
    } finally {
      setSharingQris(false);
    }
  };

  const handleOpenReceiptPhoto = async (receiptId: string) => {
    if (!hub) return;
    setViewingReceiptId(receiptId);
    setReceiptImgDataUrl(null);
    setReceiptOrigDataUrl(null);
    setReceiptImgMode('primary');
    setReceiptImgError(null);
    setLoadingReceiptImg(true);
    try {
      const [primaryUrl, origUrl] = await Promise.all([
        PaymentHubService.fetchPublicReceiptImageDataUrl(
          hub.ownerUid,
          shareToken,
          receiptId,
          hub.updatedAt,
          'primary'
        ),
        PaymentHubService.fetchPublicReceiptImageDataUrl(
          hub.ownerUid,
          shareToken,
          receiptId,
          hub.updatedAt,
          'original'
        ).catch(() => null),
      ]);
      setReceiptImgDataUrl(primaryUrl);
      if (origUrl && origUrl !== primaryUrl) {
        setReceiptOrigDataUrl(origUrl);
      }
    } catch (err: any) {
      setReceiptImgError(
        err?.message || 'Foto struk tidak tersedia atau akses link telah dicabut.'
      );
    } finally {
      setLoadingReceiptImg(false);
    }
  };

  const handleProofFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSelectedFile(file);
    setUploadError(null);
    const reader = new FileReader();
    reader.onload = () => setPreviewDataUrl(String(reader.result || ''));
    reader.readAsDataURL(file);
  };

  const runAutomaticVisitorAiCheck = async (
    proof: TransferProofSubmission,
    activeHub: PublicPaymentHubSummary,
    activeMemberDetail: PublicMemberPaymentDetail
  ) => {
    setVerifyingProofAi(true);
    setVisitorAiError(null);
    try {
      const report = await PaymentHubService.verifyVisitorUploadedProof({
        shareToken,
        proof,
        hub: activeHub,
        memberDetail: activeMemberDetail,
      });
      setVisitorAiReport(report);
    } catch (err: any) {
      setVisitorAiError(
        err?.message ||
          'Pemeriksaan AI otomatis belum dapat diselesaikan. Bukti Anda tetap tersimpan untuk diperiksa pemilik.'
      );
    } finally {
      setVerifyingProofAi(false);
    }
  };

  const handleUploadProof = async () => {
    if (!hub || !selectedMemberId || !memberDetail) return;
    if (!selectedFile) {
      setUploadError('Pilih foto bukti transfer terlebih dahulu.');
      return;
    }

    setUploadingProof(true);
    setUploadError(null);
    setVisitorAiReport(null);
    setVisitorAiError(null);
    try {
      const proof = await PaymentHubService.submitProofToRtdb({
        shareToken,
        ownerUid: hub.ownerUid,
        sessionId: hub.sessionId,
        memberId: selectedMemberId,
        memberName: memberDetail.memberName,
        file: selectedFile,
        senderNote,
      });
      setSubmittedProof(proof);
      setSelectedFile(null);
      setPreviewDataUrl(null);
      setSenderNote('');
      // Immediately start automatic AI verification in background without requiring manual trigger
      void runAutomaticVisitorAiCheck(proof, hub, memberDetail);
    } catch (err: any) {
      setUploadError(err?.message || 'Gagal mengunggah bukti transfer.');
    } finally {
      setUploadingProof(false);
    }
  };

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
                  ? 'Koneksi internet atau layanan sedang terkendala. Silakan muat ulang halaman.'
                  : 'Tagihan ini sudah dihapus atau tidak lagi tersedia.'}
            </p>
          </div>
          <div className="flex items-center justify-center gap-2 pt-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl transition-colors flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Muat Ulang</span>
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

  const paidMembersCount = hub.membersSummary.filter((m) => m.paymentStatus === 'manually_paid' || m.isPayer).length;
  const totalMembersCount = hub.membersSummary.length;
  const paidAmount = hub.membersSummary
    .filter((m) => m.paymentStatus === 'manually_paid' || m.isPayer)
    .reduce((sum, m) => sum + m.finalTotal, 0);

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
            onClick={() => handleCopy('hubLink', buildPublicHubUrl(shareToken))}
            className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition-colors flex items-center gap-1.5 shrink-0"
          >
            {copiedKey === 'hubLink' ? (
              <Check className="w-3.5 h-3.5 text-emerald-600" />
            ) : (
              <Share2 className="w-3.5 h-3.5 text-indigo-600" />
            )}
            <span>{copiedKey === 'hubLink' ? 'Link Tersalin' : 'Salin Link'}</span>
          </button>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 py-6 space-y-5">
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
              <span className="text-2xl font-black text-indigo-300">
                {formatCurrency(hub.grandTotal, hub.currency)}
              </span>
            </div>
          </div>

          <div className="space-y-1.5 pt-3 border-t border-slate-800">
            <div className="flex items-center justify-between text-xs text-slate-300">
              <span>
                Status Pelunasan:{' '}
                <strong className="text-white">
                  {paidMembersCount} dari {totalMembersCount} anggota lunas
                </strong>
              </span>
              <span className="font-bold text-emerald-300">
                {formatCurrency(paidAmount, hub.currency)}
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
          {hub.receiptsMeta.length > 0 && (
            <div className="pt-3 border-t border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-200 flex items-center gap-1.5">
                  <Camera className="w-3.5 h-3.5 text-indigo-300" />
                  <span>Foto Struk Belanja ({hub.receiptsMeta.length})</span>
                </div>
                <span className="text-[10px] font-medium text-slate-400">
                  Ketuk untuk cek struk asli
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {hub.receiptsMeta.map((rec) => (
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
                          {rec.merchantName || rec.name}
                        </div>
                        <div className="text-slate-300 font-mono text-[11px]">
                          {formatCurrency(rec.grandTotal, hub.currency)}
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
            {hub.membersSummary.map((m) => {
              const isSelected = selectedMemberId === m.memberId;
              const isPaid = m.paymentStatus === 'manually_paid' || m.isPayer;

              return (
                <button
                  key={m.memberId}
                  type="button"
                  onClick={() => setSelectedMemberId(m.memberId)}
                  className={`text-left p-3.5 rounded-2xl border transition-all flex items-center justify-between gap-3 ${
                    isSelected
                      ? 'bg-indigo-50/70 border-indigo-500 ring-2 ring-indigo-500/20 shadow-xs'
                      : 'bg-white border-slate-200 hover:border-slate-300 shadow-2xs'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className="w-9 h-9 rounded-xl text-white font-bold text-sm flex items-center justify-center shrink-0"
                      style={{ backgroundColor: m.color || '#4F46E5' }}
                    >
                      {m.name.charAt(0).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 text-sm truncate flex items-center gap-1.5">
                        <span className="truncate">{m.name}</span>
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
                        {formatCurrency(m.finalTotal, hub.currency)}
                      </div>
                    </div>
                    <ChevronRight
                      className={`w-4 h-4 ${isSelected ? 'text-indigo-600' : 'text-slate-300'}`}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Step 2: Lazy-Loaded Selected Member Detail + Payment Methods + Proof Upload */}
        {selectedMemberId && (
          <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-xs space-y-5">
            {loadingDetail ? (
              <div className="py-10 text-center space-y-2">
                <Loader2 className="w-6 h-6 text-indigo-600 animate-spin mx-auto" />
                <p className="text-xs font-medium text-slate-500">Memuat rincian tagihan & QRIS...</p>
              </div>
            ) : detailError || !memberDetail ? (
              <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{detailError || 'Rincian tidak tersedia.'}</span>
              </div>
            ) : (
              <>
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
                      ) : memberDetail.paymentStatus === 'manually_paid' ? (
                        <span className="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 border border-emerald-200">
                          Lunas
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
                        {formatCurrency(memberDetail.finalTotal, hub.currency)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopy('nominal', String(Math.round(memberDetail.finalTotal)))}
                      className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors"
                      title="Salin angka nominal"
                    >
                      {copiedKey === 'nominal' ? (
                        <Check className="w-4 h-4 text-emerald-600" />
                      ) : (
                        <Copy className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                {/* Personal Receipt Breakdown */}
                <div className="space-y-3">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Rincian Pesanan Anda
                  </h3>
                  {memberDetail.receiptBreakdowns.length === 0 ? (
                    <p className="text-xs text-slate-500 italic">Tidak ada item pesanan untuk anggota ini.</p>
                  ) : (
                    <div className="space-y-3">
                      {memberDetail.receiptBreakdowns.map((b) => (
                        <div
                          key={b.receiptId}
                          className="bg-slate-50 border border-slate-200/80 rounded-xl p-3.5 space-y-2 text-xs"
                        >
                          <div className="flex items-center justify-between border-b border-slate-200 pb-1.5">
                            <span className="font-bold text-slate-800">
                              {b.receiptName || b.merchantName}
                            </span>
                            <span className="font-bold text-slate-900">
                              {formatCurrency(b.netTotal, hub.currency)}
                            </span>
                          </div>
                          <div className="space-y-1">
                            {b.items.map((it) => (
                              <div key={it.itemId} className="flex justify-between gap-2 text-slate-700">
                                <span>
                                  <strong className="text-slate-900 mr-1">
                                    {it.memberQuantity ?? it.quantity}x
                                  </strong>
                                  {it.itemName}
                                  {it.isShared ? (
                                    <span className="text-[10px] text-indigo-600 ml-1">(patungan)</span>
                                  ) : null}
                                </span>
                                <span className="font-semibold shrink-0">
                                  {formatCurrency(it.amount, hub.currency)}
                                </span>
                              </div>
                            ))}
                            {b.taxShare > 0 && (
                              <div className="flex justify-between text-slate-500">
                                <span>Pajak</span>
                                <span>{formatCurrency(b.taxShare, hub.currency)}</span>
                              </div>
                            )}
                            {b.serviceShare > 0 && (
                              <div className="flex justify-between text-slate-500">
                                <span>Layanan</span>
                                <span>{formatCurrency(b.serviceShare, hub.currency)}</span>
                              </div>
                            )}
                            {b.feeShare !== 0 && (
                              <div className="flex justify-between text-slate-500">
                                <span>Biaya Tambahan / Pembulatan</span>
                                <span>{formatCurrency(b.feeShare, hub.currency)}</span>
                              </div>
                            )}
                            {b.totalDiscount > 0 && (
                              <div className="flex justify-between text-emerald-700 font-semibold">
                                <span>Diskon</span>
                                <span>-{formatCurrency(b.totalDiscount, hub.currency)}</span>
                              </div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Payment Destinations (QRIS + Bank Accounts + E-Wallets) */}
                {!memberDetail.isPayer && memberDetail.finalTotal > 0 && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
                    {/* Personal Dynamic QRIS */}
                    {hub.hasQris && memberDetail.qrisPayload && (
                      <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 flex flex-col items-center space-y-3">
                        <div className="flex items-center justify-between w-full">
                          <span className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-700 flex items-center gap-1">
                            <QrCode className="w-3.5 h-3.5" />
                            <span>QRIS Personal</span>
                          </span>
                          <img src={QRIS_LOGO_DATA_URI} alt="QRIS" className="h-4 w-auto object-contain" />
                        </div>

                        {qrisError ? (
                          <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-3 text-center">
                            {qrisError}
                          </div>
                        ) : (
                          <>
                            <canvas
                              ref={qrisCanvasRef}
                              className="w-[216px] h-[216px] sm:w-[236px] sm:h-[236px] rounded-xl bg-white p-2 border border-slate-200 shadow-2xs"
                            />
                            <div className="text-center">
                              <div className="text-sm font-black text-slate-900">
                                {formatCurrency(memberDetail.finalTotal, hub.currency)}
                              </div>
                              {hub.qrisMerchantName && (
                                <div className="text-[11px] text-slate-500">{hub.qrisMerchantName}</div>
                              )}
                            </div>
                            {qrisVerified && (
                              <div className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">
                                <ShieldCheck className="w-3 h-3" />
                                <span>Nominal otomatis terisi di QR</span>
                              </div>
                            )}

                            {/* Integrated QRIS Direct Share Highlight + Single Download QRIS Action */}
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
                                className="w-full min-h-[44px] py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 active:scale-[0.98] disabled:opacity-60 text-white text-xs sm:text-sm font-extrabold rounded-xl shadow-xs transition-all flex items-center justify-center gap-2"
                              >
                                {sharingQris ? (
                                  <Loader2 className="w-4 h-4 animate-spin" />
                                ) : (
                                  <Download className="w-4 h-4" />
                                )}
                                <span>Download QRIS</span>
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    )}

                    {/* Bank Accounts & E-Wallets */}
                    <div className="space-y-3">
                      <div className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">
                        Transfer Rekening & E-Wallet
                      </div>

                      {hub.bankAccounts.length === 0 && hub.eWallets.length === 0 ? (
                        <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-500">
                          {hub.hasQris
                            ? 'Gunakan QRIS personal di samping untuk pembayaran.'
                            : 'Hubungi pemilik tagihan untuk informasi rekening tujuan.'}
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {hub.bankAccounts.map((b) => (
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
                              <button
                                type="button"
                                onClick={() => handleCopy(`bank_${b.id}`, b.accountNumber)}
                                className="px-2.5 py-2 min-h-[38px] bg-white border border-slate-200 hover:bg-slate-100 active:scale-[0.97] rounded-lg text-xs font-bold text-slate-700 flex items-center gap-1 shrink-0 transition-all"
                              >
                                {copiedKey === `bank_${b.id}` ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                                <span>{copiedKey === `bank_${b.id}` ? 'Tersalin' : 'Salin'}</span>
                              </button>
                            </div>
                          ))}

                          {hub.eWallets.map((w) => (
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
                              <button
                                type="button"
                                onClick={() => handleCopy(`wallet_${w.id}`, w.accountNumber)}
                                className="px-2.5 py-2 min-h-[38px] bg-white border border-slate-200 hover:bg-slate-100 active:scale-[0.97] rounded-lg text-xs font-bold text-slate-700 flex items-center gap-1 shrink-0 transition-all"
                              >
                                {copiedKey === `wallet_${w.id}` ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                                <span>{copiedKey === `wallet_${w.id}` ? 'Tersalin' : 'Salin'}</span>
                              </button>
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

                      <input
                        ref={proofInputRef}
                        type="file"
                        accept="image/*"
                        onChange={handleProofFileSelected}
                        className="hidden"
                      />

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
                                  {verifyingProofAi ? (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-100 text-sky-900 border border-sky-200 text-[10px] font-bold">
                                      <Loader2 className="w-3 h-3 animate-spin" />
                                      <span>Memeriksa AI...</span>
                                    </span>
                                  ) : visitorAiReport?.verdict === 'likely_valid' ? (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-900 border border-emerald-300 text-[10px] font-extrabold">
                                      <Sparkles className="w-3 h-3 text-emerald-700" />
                                      <span>Lolos Cek AI (Risiko Rendah)</span>
                                    </span>
                                  ) : visitorAiReport ? (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-extrabold">
                                      <Clock className="w-3 h-3 text-amber-700" />
                                      <span>Menunggu Verifikasi Pemilik</span>
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/90 text-emerald-900 border border-emerald-200 text-[10px] font-bold">
                                      <Clock className="w-3 h-3" />
                                      <span>Menunggu Verifikasi</span>
                                    </span>
                                  )}
                                </div>
                                <p className="text-xs text-emerald-900/85 leading-relaxed">
                                  Bukti Anda otomatis diperiksa oleh AI setelah unggahan berhasil. Jika seluruh data konsisten dan berisiko rendah, sistem akan memperbarui status menjadi <em>Lunas</em>; jika ada hal yang perlu ditinjau, status tetap <strong>Menunggu Verifikasi Pemilik</strong>.
                                </p>
                              </div>
                            </div>

                            {submittedProof.imageDataUrl && (
                              <button
                                type="button"
                                onClick={() => setPreviewingSubmittedProof(true)}
                                className="group relative w-14 h-16 rounded-xl overflow-hidden border border-emerald-300 bg-white shrink-0 shadow-2xs active:scale-95 transition-transform"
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

                          {/* Automatic AI Verification Feedback Box */}
                          {verifyingProofAi && (
                            <div className="p-3 rounded-xl bg-white/90 border border-sky-200 flex items-center gap-2.5 text-xs text-sky-900">
                              <Loader2 className="w-4 h-4 text-sky-600 animate-spin shrink-0" />
                              <span className="font-semibold">
                                AI sedang membaca dan mencocokkan detail bukti pembayaran Anda secara otomatis...
                              </span>
                            </div>
                          )}

                          {!verifyingProofAi && visitorAiReport && (
                            <div
                              className={`p-3 rounded-xl border text-xs space-y-1.5 ${
                                visitorAiReport.verdict === 'likely_valid'
                                  ? 'bg-white border-emerald-200 text-slate-800'
                                  : 'bg-amber-50 border-amber-200 text-amber-950'
                              }`}
                            >
                              <div className="font-extrabold flex items-center justify-between gap-2 flex-wrap">
                                <span>
                                  {visitorAiReport.verdict === 'likely_valid'
                                    ? 'Hasil Pemeriksaan AI: Data Cocok & Risiko Rendah'
                                    : 'Hasil Pemeriksaan AI: Ditahan untuk Verifikasi Pemilik'}
                                </span>
                                {visitorAiReport.extracted?.detectedAmount !== null &&
                                  visitorAiReport.extracted?.detectedAmount !== undefined && (
                                    <span className="font-mono text-indigo-700 font-bold">
                                      {formatCurrency(
                                        visitorAiReport.extracted.detectedAmount,
                                        hub.currency
                                      )}
                                    </span>
                                  )}
                              </div>

                              <div className="text-[11px] text-slate-600 flex flex-wrap gap-x-3 gap-y-0.5">
                                {visitorAiReport.extracted?.paymentMethod && (
                                  <span>Metode: <strong>{visitorAiReport.extracted.paymentMethod}</strong></span>
                                )}
                                {visitorAiReport.extracted?.transactionStatus && (
                                  <span>Status: <strong>{visitorAiReport.extracted.transactionStatus}</strong></span>
                                )}
                                {(visitorAiReport.extracted?.referenceNumber ||
                                  visitorAiReport.extracted?.transactionReference) && (
                                  <span>
                                    Ref:{' '}
                                    <strong className="font-mono">
                                      {visitorAiReport.extracted.referenceNumber ||
                                        visitorAiReport.extracted.transactionReference}
                                    </strong>
                                  </span>
                                )}
                              </div>

                              {(visitorAiReport.decisionReason || visitorAiReport.recommendedAction) && (
                                <p className="text-[11px] leading-relaxed text-slate-700">
                                  {visitorAiReport.decisionReason || visitorAiReport.recommendedAction}
                                </p>
                              )}
                            </div>
                          )}

                          {!verifyingProofAi && visitorAiError && (
                            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 text-xs flex items-center justify-between gap-2 flex-wrap">
                              <div className="space-y-0.5 min-w-0 flex-1">
                                <div className="font-bold">Pemeriksaan AI Otomatis Tertunda</div>
                                <p className="text-[11px] text-amber-900/90">{visitorAiError}</p>
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  hub &&
                                  memberDetail &&
                                  submittedProof &&
                                  void runAutomaticVisitorAiCheck(submittedProof, hub, memberDetail)
                                }
                                className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold rounded-lg transition-colors flex items-center gap-1 shrink-0"
                              >
                                <RefreshCw className="w-3 h-3" />
                                <span>Periksa Ulang AI</span>
                              </button>
                            </div>
                          )}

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
                                setVisitorAiReport(null);
                                setVisitorAiError(null);
                                setPreviewingSubmittedProof(false);
                              }}
                              className="text-xs font-bold text-emerald-800 underline"
                            >
                              Kirim bukti tambahan lainnya
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3">
                          {previewDataUrl ? (
                            <div className="flex items-center gap-3">
                              <img
                                src={previewDataUrl}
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
                              className="w-full min-h-[104px] py-5 px-4 border-2 border-dashed border-indigo-300 hover:border-indigo-500 hover:bg-white active:scale-[0.99] rounded-xl flex flex-col items-center justify-center gap-1.5 text-slate-600 transition-all"
                            >
                              <div className="w-9 h-9 rounded-xl bg-indigo-50 border border-indigo-100 text-indigo-600 flex items-center justify-center">
                                <Camera className="w-5 h-5" />
                              </div>
                              <span className="text-xs font-extrabold text-slate-900">
                                Pilih / Ambil Foto Bukti Transfer
                              </span>
                              <span className="text-[11px] text-slate-500">
                                Otomatis dikonversi ke JPEG &le; 200 KB &amp; dicek AI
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
                            className="w-full min-h-[44px] py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 active:scale-[0.98] disabled:opacity-50 text-white text-xs font-extrabold rounded-xl transition-all flex items-center justify-center gap-2 shadow-xs"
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
                      )}
                    </div>
                  ))}

                {memberDetail.paymentStatus === 'manually_paid' && !memberDetail.isPayer && (
                  <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center gap-2.5 text-emerald-900 text-xs font-bold">
                    <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                    <span>Pembayaran Anda telah dikonfirmasi lunas oleh pemilik tagihan.</span>
                  </div>
                )}
              </>
            )}
          </section>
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

      {/* Receipt Photo Modal (One-shot cached read from RTDB gated on hub_registry isActive == true) */}
      {viewingReceiptId && (() => {
        const meta = hub.receiptsMeta.find((r) => r.receiptId === viewingReceiptId);
        const activeSrc =
          receiptImgMode === 'original' && receiptOrigDataUrl
            ? receiptOrigDataUrl
            : receiptImgDataUrl;
        return (
          <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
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
                      {meta.date} • {formatCurrency(meta.grandTotal, hub.currency)}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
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
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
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
    </div>
  );
};

interface PublicHubPortalProps {
  onOpenToken: (token: string) => void;
}

export const PublicHubPortal: React.FC<PublicHubPortalProps> = ({ onOpenToken }) => {
  const [rawInput, setRawInput] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const token = extractShareTokenFromInput(rawInput);
    if (!token) {
      setErrorMsg('Tempel link Payment Hub atau kode token tagihan dari pemilik sesi.');
      return;
    }
    if (!/^[A-Za-z0-9_-]{32,64}$/.test(token)) {
      setErrorMsg('Format link atau token Payment Hub tidak valid. Pastikan seluruh link tersalin dengan benar.');
      return;
    }
    setErrorMsg(null);
    onOpenToken(token);
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-900 flex flex-col">
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-3xl mx-auto px-4 h-14 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 bg-indigo-600 rounded-lg flex items-center justify-center text-white">
              <ReceiptIcon className="w-4 h-4" />
            </div>
            <div className="flex items-center gap-1.5">
              <span className="font-bold text-sm tracking-tight text-slate-900">
                Nan<span className="text-indigo-600">Split</span>
              </span>
              <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-100">
                Payment Hub
              </span>
            </div>
          </div>
          <span className="text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-full">
            Tanpa Login Google
          </span>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-5">
          <div className="space-y-1.5">
            <div className="w-11 h-11 rounded-2xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600">
              <Link2 className="w-5 h-5" />
            </div>
            <h1 className="text-lg font-extrabold text-slate-900 pt-1">
              Buka Payment Hub Tagihan
            </h1>
            <p className="text-xs text-slate-600 leading-relaxed">
              Halaman ini khusus untuk melihat rincian tagihan, memilih nama Anda, menyalin rekening/QRIS, dan mengirim bukti transfer secara langsung tanpa perlu login Google.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-3">
            <div className="space-y-1.5">
              <label htmlFor="hub-token-input" className="block text-xs font-bold text-slate-700">
                Link Payment Hub atau Token Tagihan
              </label>
              <input
                id="hub-token-input"
                type="text"
                value={rawInput}
                onChange={(e) => {
                  setRawInput(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                placeholder="https://nansplitbeta.vercel.app/?hub=..."
                className="w-full px-3.5 py-2.5 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 text-slate-900"
              />
            </div>

            {errorMsg && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            <button
              type="submit"
              className="w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl transition-colors flex items-center justify-center gap-2"
            >
              <span>Buka Rincian Tagihan</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>

          <div className="pt-3 border-t border-slate-100 text-[11px] text-slate-500 leading-relaxed">
            Minta tautan <span className="font-mono text-slate-700">/?hub=...</span> dari pembuat SplitBill jika Anda belum memilikinya.
          </div>
        </div>
      </main>
    </div>
  );
};
