import React, { useEffect, useState } from 'react';
import {
  X,
  Link2,
  Copy,
  Check,
  RefreshCw,
  Power,
  CheckCircle2,
  XCircle,
  Eye,
  Loader2,
  AlertCircle,
  ShieldCheck,
  Sparkles,
  LogIn,
  MessageCircle,
  ExternalLink,
  Crown,
} from 'lucide-react';
import { BillSession, MemberConsolidatedBill, PaymentStatus, TransferProofSubmission } from '../types';
import { PaymentHubService, PublicOriginStatus, buildPublicHubUrl } from '../services/paymentHubService';
import { FirebaseService } from '../services/firebase';
import { formatCurrency } from '../utils/currency';

interface PaymentHubManageModalProps {
  session: BillSession;
  memberBills: MemberConsolidatedBill[];
  isOpen: boolean;
  onClose: () => void;
  onUpdateSession: (updated: BillSession) => void;
  onRequestGoogleLogin: () => void;
  onPreviewPublicHub: (shareToken: string) => void;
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
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);

  const [proofs, setProofs] = useState<TransferProofSubmission[]>([]);
  const [loadingProofs, setLoadingProofs] = useState(false);
  const [proofsError, setProofsError] = useState<string | null>(null);
  const [proofImagePreviewUrl, setProofImagePreviewUrl] = useState<string | null>(null);
  const [previewProofMeta, setPreviewProofMeta] = useState<TransferProofSubmission | null>(null);
  const [originStatus, setOriginStatus] = useState<PublicOriginStatus | null>(null);
  const actionLockRef = React.useRef<boolean>(false);

  useEffect(() => {
    const unsub = FirebaseService.subscribeAuth((u) => setCurrentUser(u));
    return () => unsub();
  }, []);

  const shareToken = session.paymentHub?.shareToken || '';
  const isActive = session.paymentHub?.isActive ?? false;

  const loadProofs = async (token: string) => {
    const owner = FirebaseService.getCurrentUser();
    if (!token || !owner) return;
    setLoadingProofs(true);
    setProofsError(null);
    try {
      const list = await PaymentHubService.fetchOwnerProofs(owner.uid, token);
      setProofs(list);
    } catch (err: any) {
      setProofsError(err?.message || 'Gagal memuat daftar bukti transfer.');
    } finally {
      setLoadingProofs(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    PaymentHubService.checkPublicOriginStatus()
      .then((status) => setOriginStatus(status))
      .catch(() => {});
  }, [isOpen]);

  useEffect(() => {
    if (isOpen && shareToken && currentUser) {
      loadProofs(shareToken);
    }
  }, [isOpen, shareToken, currentUser]);

  if (!isOpen) return null;

  const preferredOrigin =
    originStatus?.isSuggestedPublicOriginLive && originStatus.suggestedPublicOrigin
      ? originStatus.suggestedPublicOrigin
      : undefined;
  const publicUrl = shareToken ? buildPublicHubUrl(shareToken, preferredOrigin) : '';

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
      showFeedback('Link Payment Hub berhasil dibuat & disinkronkan!');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Gagal mempublikasikan Payment Hub.');
    } finally {
      actionLockRef.current = false;
      setBusyAction(null);
      setPublishStage(null);
    }
  };

  const handleToggleActive = async () => {
    if (!shareToken || actionLockRef.current) return;
    actionLockRef.current = true;
    setBusyAction('toggle');
    setErrorMsg(null);
    const nextActive = !isActive;
    try {
      const updated = await PaymentHubService.toggleHubActive(session, nextActive);
      onUpdateSession(updated);
      showFeedback(
        nextActive
          ? 'Link Payment Hub kembali diaktifkan.'
          : 'Link Payment Hub dinonaktifkan. Pengunjung tidak dapat membukanya.'
      );
    } catch (err: any) {
      setErrorMsg(err?.message || 'Gagal mengubah status aktif Payment Hub.');
    } finally {
      actionLockRef.current = false;
      setBusyAction(null);
    }
  };

  const handleRegenerate = async () => {
    if (!shareToken || actionLockRef.current) return;
    actionLockRef.current = true;
    setBusyAction('regenerate');
    setErrorMsg(null);
    setWarningMsg(null);
    setConfirmRegenerate(false);
    try {
      const updated = await PaymentHubService.regenerateHubLink(shareToken, session);
      onUpdateSession(updated);
      setProofs([]);
      showFeedback('Link baru berhasil dibuat dan link lama langsung dicabut!');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Gagal membuat ulang link Payment Hub.');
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
    setPreviewProofMeta(proof);
  };

  const handleReviewProof = async (
    proof: TransferProofSubmission,
    decision: 'approved' | 'rejected'
  ) => {
    if (!shareToken || !currentUser) return;
    setBusyAction(`rev_${proof.proofId}`);
    setErrorMsg(null);
    try {
      const updated = await PaymentHubService.reviewProof(
        currentUser.uid,
        shareToken,
        proof,
        decision
      );
      setProofs((prev) => prev.map((p) => (p.proofId === proof.proofId ? updated : p)));
      if (previewProofMeta?.proofId === proof.proofId) {
        setPreviewProofMeta(updated);
      }
      showFeedback(
        decision === 'approved'
          ? 'Bukti ditandai valid. Silakan klik Konfirmasi Lunas jika dana sudah masuk.'
          : 'Bukti ditolak.'
      );
    } catch (err: any) {
      setErrorMsg(err?.message || 'Gagal menyimpan review bukti.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunOptionalAiHint = async (proof: TransferProofSubmission, expectedAmount: number) => {
    if (!shareToken || !currentUser) return;
    setBusyAction(`ai_${proof.proofId}`);
    setErrorMsg(null);
    try {
      const updated = await PaymentHubService.requestOptionalAiHintForProof({
        ownerUid: currentUser.uid,
        shareToken,
        proof,
        currency: session.currency || 'IDR',
        expectedAmount,
      });
      setProofs((prev) => prev.map((p) => (p.proofId === proof.proofId ? updated : p)));
      if (previewProofMeta?.proofId === proof.proofId) {
        setPreviewProofMeta(updated);
      }
      showFeedback('Analisa AI selesai (opsional). Konfirmasi lunas tetap manual oleh Anda.');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Gagal menjalankan analisa AI opsional.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleExplicitOwnerConfirmPayment = async (memberId: string, nextStatus: PaymentStatus) => {
    if (!shareToken) return;
    setBusyAction(`pay_${memberId}`);
    setErrorMsg(null);
    try {
      const updatedSession = await PaymentHubService.confirmMemberPaymentStatus(
        session,
        memberId,
        nextStatus
      );
      onUpdateSession(updatedSession);
      showFeedback(
        nextStatus === 'manually_paid'
          ? 'Pembayaran anggota dikonfirmasi Lunas!'
          : 'Status pembayaran dikembalikan ke Belum Bayar.'
      );
    } catch (err: any) {
      setErrorMsg(err?.message || 'Gagal mengonfirmasi status pembayaran.');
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

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-3xl max-w-2xl w-full p-5 sm:p-6 shadow-2xl border border-slate-200 space-y-5 my-auto max-h-[92vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-2xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-700 shrink-0">
              <Link2 className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-extrabold text-slate-900 text-base">
                Payment Hub (Satu Link Tagihan)
              </h3>
              <p className="text-xs text-slate-500">
                Bagikan satu link publik untuk cek rincian, QRIS personal, rekening, dan upload bukti transfer.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-xl hover:bg-slate-100 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {errorMsg && (
          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="break-words">{errorMsg}</span>
          </div>
        )}

        {warningMsg && (
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-medium flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
            <span className="break-words">{warningMsg}</span>
          </div>
        )}

        {successMsg && (
          <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}

        {!currentUser ? (
          <div className="bg-slate-50 border border-slate-200 rounded-2xl p-6 text-center space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-indigo-100 text-indigo-700 flex items-center justify-center mx-auto">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <h4 className="font-extrabold text-slate-900 text-sm">
              Login Google Diperlukan untuk Pemilik
            </h4>
            <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
              Pengunjung link Payment Hub tidak perlu login, tetapi Anda sebagai pemilik perlu login Google agar hanya Anda yang dapat mengelola link, membaca bukti transfer, dan mengonfirmasi status Lunas.
            </p>
            <button
              type="button"
              onClick={() => {
                onClose();
                onRequestGoogleLogin();
              }}
              className="px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl inline-flex items-center gap-2 shadow-xs"
            >
              <LogIn className="w-4 h-4" />
              <span>Masuk dengan Google</span>
            </button>
          </div>
        ) : !shareToken ? (
          <div className="bg-indigo-50/60 border border-indigo-200 rounded-2xl p-5 space-y-4 text-center">
            <div className="space-y-1">
              <h4 className="font-extrabold text-slate-900 text-base">
                Siapkan Link Payment Hub untuk Sesi Ini
              </h4>
              <p className="text-xs text-slate-600 max-w-md mx-auto">
                Semua anggota ({memberBills.length} orang), rincian item, foto struk, QRIS, dan rekening tujuan sesi ini akan tersedia dalam satu link publik yang aman.
              </p>
            </div>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={handlePublishOrSync}
              className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold rounded-xl shadow-xs inline-flex items-center gap-2"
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
        ) : (
          <>
            {/* Link Controls */}
            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <span
                    className={`text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-md ${
                      isActive
                        ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                        : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {isActive ? 'Link Aktif' : 'Link Nonaktif'}
                  </span>
                  <span className="text-[11px] text-slate-500">
                    Token unik acak {shareToken.length} karakter
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busyAction === 'toggle'}
                    onClick={handleToggleActive}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors flex items-center gap-1 ${
                      isActive
                        ? 'bg-white border-amber-300 text-amber-800 hover:bg-amber-50'
                        : 'bg-emerald-600 border-emerald-600 text-white hover:bg-emerald-700'
                    }`}
                  >
                    <Power className="w-3.5 h-3.5" />
                    <span>{isActive ? 'Nonaktifkan' : 'Aktifkan'}</span>
                  </button>

                  <button
                    type="button"
                    disabled={busyAction === 'publish'}
                    onClick={handlePublishOrSync}
                    className="px-2.5 py-1 bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-bold rounded-lg flex items-center gap-1"
                    title="Sinkronkan ulang perubahan sesi ke Payment Hub"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${busyAction === 'publish' ? 'animate-spin' : ''}`} />
                    <span>Sync</span>
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={publicUrl}
                  className="flex-1 bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-mono text-slate-700 select-all"
                />
                <button
                  type="button"
                  onClick={handleCopyUrl}
                  className="px-3 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl flex items-center gap-1 shrink-0"
                >
                  {copiedLink ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedLink ? 'Tersalin' : 'Salin'}</span>
                </button>
              </div>

              {originStatus?.isDevPreviewHost && originStatus.isSuggestedPublicOriginLive && (
                <div className="p-2.5 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-950 text-[11px] leading-relaxed">
                  <strong>Tautan Publik Independen:</strong> Link di atas langsung membuka halaman Payment Hub publik (<span className="font-mono">{originStatus.suggestedPublicOrigin}</span>) tanpa login Google bagi teman Anda, sementara Anda tetap mengelola &amp; mengonfirmasi pembayaran dari Google AI Studio.
                </div>
              )}

              {originStatus?.isDevPreviewHost && !originStatus.isSuggestedPublicOriginLive && (
                <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-[11px] leading-relaxed">
                  <strong>Info Preview Privat (`ais-dev`):</strong> URL preview editor AI Studio meminta login Google jika dibuka teman Anda. Gunakan origin Payment Hub publik di Vercel untuk akses tanpa login.
                </div>
              )}

              <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
                <div className="flex items-center gap-2">
                  <a
                    href={`https://wa.me/?text=${encodeURIComponent(
                      `Halo! Berikut link Payment Hub untuk patungan *${session.name || 'Split Bill'}*:\n${publicUrl}\n\nPilih nama kamu di halaman tersebut untuk melihat rincian, QRIS personal, rekening, & upload bukti transfer.`
                    )}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl flex items-center gap-1.5"
                  >
                    <MessageCircle className="w-3.5 h-3.5" />
                    <span>Bagikan WhatsApp</span>
                  </a>

                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onPreviewPublicHub(shareToken);
                    }}
                    className="px-3 py-1.5 bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-semibold rounded-xl flex items-center gap-1"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Buka Tampilan Publik</span>
                  </button>
                </div>

                {!confirmRegenerate ? (
                  <button
                    type="button"
                    onClick={() => setConfirmRegenerate(true)}
                    className="text-xs font-bold text-rose-600 hover:underline"
                  >
                    Buat Link Baru (Regenerasi)
                  </button>
                ) : (
                  <div className="flex items-center gap-1.5 bg-rose-50 border border-rose-200 px-2.5 py-1 rounded-xl">
                    <span className="text-[11px] font-bold text-rose-800">Link lama akan mati!</span>
                    <button
                      type="button"
                      disabled={busyAction === 'regenerate'}
                      onClick={handleRegenerate}
                      className="px-2 py-0.5 bg-rose-600 text-white text-[11px] font-bold rounded-lg"
                    >
                      Ya, Ganti
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmRegenerate(false)}
                      className="px-2 py-0.5 bg-white text-slate-700 text-[11px] font-semibold rounded-lg border border-slate-200"
                    >
                      Batal
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Incoming Proofs Review Section */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
                    Bukti Transfer Masuk ({proofs.length})
                  </h4>
                  <p className="text-[11px] text-slate-500">
                    Validasi foto bukti terpisah dari konfirmasi lunas. Status Lunas tetap wajib dikonfirmasi Anda.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => loadProofs(shareToken)}
                  disabled={loadingProofs}
                  className="text-xs font-bold text-indigo-600 hover:underline flex items-center gap-1"
                >
                  <RefreshCw className={`w-3 h-3 ${loadingProofs ? 'animate-spin' : ''}`} />
                  <span>Muat Ulang</span>
                </button>
              </div>

              {proofsError && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                  <span className="break-words">{proofsError}</span>
                </div>
              )}

              {loadingProofs ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  <Loader2 className="w-5 h-5 animate-spin mx-auto mb-1 text-indigo-600" />
                  Memuat bukti transfer...
                </div>
              ) : proofs.length === 0 ? (
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 text-xs text-slate-500 text-center">
                  Belum ada bukti transfer yang diunggah pengunjung melalui Payment Hub.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {proofs.map((proof) => {
                    const memberRow = memberBills.find((m) => m.memberId === proof.memberId);
                    const memberPaid = memberRow?.paymentStatus === 'manually_paid' || memberRow?.isPayer;

                    return (
                      <div
                        key={proof.proofId}
                        className="p-3.5 rounded-2xl border border-slate-200 bg-white space-y-2.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-bold text-sm text-slate-900">
                                {proof.memberName}
                              </span>
                              <span
                                className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded ${
                                  proof.status === 'approved'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : proof.status === 'rejected'
                                    ? 'bg-rose-100 text-rose-800'
                                    : 'bg-amber-100 text-amber-900'
                                }`}
                              >
                                {proof.status === 'approved'
                                  ? 'Bukti Valid'
                                  : proof.status === 'rejected'
                                  ? 'Bukti Ditolak'
                                  : 'Menunggu Review'}
                              </span>
                              <span
                                className={`text-[10px] font-bold px-2 py-0.5 rounded ${
                                  memberPaid
                                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                    : 'bg-slate-100 text-slate-600'
                                }`}
                              >
                                Status Tagihan: {memberPaid ? 'Lunas' : 'Belum Lunas'}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-400">
                              {new Date(proof.submittedAt).toLocaleString('id-ID')} •{' '}
                              {Math.round(proof.sizeBytes / 1024)} KB
                              {proof.senderNote ? ` • "${proof.senderNote}"` : ''}
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={busyAction === `img_${proof.proofId}`}
                            onClick={() => handleViewProofImage(proof)}
                            className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl flex items-center gap-1 shrink-0"
                          >
                            {busyAction === `img_${proof.proofId}` ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Eye className="w-3.5 h-3.5" />
                            )}
                            <span>Lihat Foto</span>
                          </button>
                        </div>

                        {proof.aiHintStatus === 'available' && proof.aiHint ? (
                          <div className="p-2.5 rounded-xl bg-indigo-50/70 border border-indigo-100 text-xs text-indigo-950 flex items-start gap-2">
                            <Sparkles className="w-3.5 h-3.5 text-indigo-600 shrink-0 mt-0.5" />
                            <div className="space-y-0.5">
                              <div className="font-bold text-[11px]">
                                Catatan AI (Bantu Catat):{' '}
                                {proof.aiHint.detectedAmount != null
                                  ? formatCurrency(proof.aiHint.detectedAmount, session.currency)
                                  : 'Nominal tidak terbaca'}{' '}
                                {proof.aiHint.detectedBankOrWallet
                                  ? `(${proof.aiHint.detectedBankOrWallet})`
                                  : ''}
                              </div>
                              {proof.aiHint.notes && (
                                <div className="text-[11px] text-slate-600">{proof.aiHint.notes}</div>
                              )}
                            </div>
                          </div>
                        ) : (
                          <div className="flex items-center justify-between gap-2 bg-slate-50 border border-slate-200/80 rounded-xl px-3 py-2">
                            <span className="text-[11px] text-slate-500">
                              Analisa AI opsional (gambar hanya dikirim ke AI jika Anda klik tombol di samping).
                            </span>
                            <button
                              type="button"
                              disabled={busyAction === `ai_${proof.proofId}`}
                              onClick={() =>
                                handleRunOptionalAiHint(proof, memberRow?.finalTotal || 0)
                              }
                              className="px-2.5 py-1 bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 text-[11px] font-bold rounded-lg flex items-center gap-1 shrink-0"
                            >
                              {busyAction === `ai_${proof.proofId}` ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Sparkles className="w-3 h-3" />
                              )}
                              <span>Analisa AI (Opsional)</span>
                            </button>
                          </div>
                        )}

                        <div className="flex items-center justify-between gap-2 flex-wrap pt-1 border-t border-slate-100">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={busyAction === `rev_${proof.proofId}`}
                              onClick={() => handleReviewProof(proof, 'approved')}
                              className="px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-[11px] font-bold rounded-lg flex items-center gap-1"
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              <span>Tandai Bukti Valid</span>
                            </button>
                            <button
                              type="button"
                              disabled={busyAction === `rev_${proof.proofId}`}
                              onClick={() => handleReviewProof(proof, 'rejected')}
                              className="px-2.5 py-1 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[11px] font-bold rounded-lg flex items-center gap-1"
                            >
                              <XCircle className="w-3 h-3" />
                              <span>Tolak</span>
                            </button>
                          </div>

                          {!memberRow?.isPayer && !memberPaid && (
                            <button
                              type="button"
                              disabled={busyAction === `pay_${proof.memberId}`}
                              onClick={() =>
                                handleExplicitOwnerConfirmPayment(proof.memberId, 'manually_paid')
                              }
                              className="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold rounded-lg flex items-center gap-1 shadow-2xs"
                            >
                              <Check className="w-3 h-3" />
                              <span>Konfirmasi Lunas</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Direct Member Payment Confirmation Table */}
            <div className="space-y-2.5 pt-2 border-t border-slate-100">
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
                Konfirmasi Lunas Manual per Anggota
              </h4>
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-2xl overflow-hidden">
                {memberBills.map((m) => {
                  const isPaid = m.paymentStatus === 'manually_paid' || m.isPayer;
                  return (
                    <div
                      key={m.memberId}
                      className="px-3.5 py-2.5 bg-white flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: m.color }}
                        />
                        <span className="font-bold text-slate-900 truncate">{m.memberName}</span>
                        <span className="text-slate-500 font-mono">
                          {formatCurrency(m.finalTotal, session.currency)}
                        </span>
                      </div>

                      {m.isPayer ? (
                        <span className="text-[10px] font-extrabold text-amber-800 bg-amber-100 px-2 py-0.5 rounded inline-flex items-center gap-1">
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
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors ${
                            isPaid
                              ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200'
                              : 'bg-slate-100 text-slate-700 hover:bg-indigo-50 hover:text-indigo-700'
                          }`}
                        >
                          {isPaid ? '✓ Lunas (Batalkan)' : 'Konfirmasi Lunas'}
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

      {/* Private Proof Image Preview Overlay */}
      {proofImagePreviewUrl && previewProofMeta && (
        <div className="fixed inset-0 z-[60] bg-slate-950/80 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-4 space-y-3 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <div className="text-sm font-bold text-slate-900">
                Bukti Transfer • {previewProofMeta.memberName}
              </div>
              <button
                type="button"
                onClick={() => {
                  setProofImagePreviewUrl(null);
                  setPreviewProofMeta(null);
                }}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="max-h-[65vh] overflow-auto bg-slate-100 rounded-xl flex items-center justify-center">
              <img
                src={proofImagePreviewUrl}
                alt="Bukti transfer"
                className="max-w-full h-auto object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
