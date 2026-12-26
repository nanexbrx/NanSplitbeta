import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  X,
  QrCode,
  Download,
  Share2,
  Loader2,
  CheckCircle2,
  ShieldCheck,
  AlertCircle,
  Copy,
  Check,
  Maximize2,
  Minimize2,
} from 'lucide-react';
import { MemberConsolidatedBill } from '../types';
import { formatCurrency } from '../utils/currency';
import { parseTLV, findTag } from '../services/qrisEngine';
import { QRIS_LOGO_DATA_URI } from '../assets/qrisLogoDataUri';
import {
  buildPureImageShareData,
  buildQrisShareFileName,
  createValidPngFile,
  isLikelyIosDevice,
  triggerPngBlobDownload,
  type QrisShareFileResult,
} from '../utils/qrisShare';

interface QrisModalProps {
  member: MemberConsolidatedBill;
  merchantName: string;
  currency: string;
  onClose: () => void;
  onMarkPaid: (memberId: string) => void;
}

export const QrisModal: React.FC<QrisModalProps> = ({
  member,
  merchantName,
  currency,
  onClose,
  onMarkPaid,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [copied, setCopied] = useState(false);
  const [isFullScreen, setIsFullScreen] = useState(false);
  const [verificationError, setVerificationError] = useState<string | null>(null);
  const [encodedAmountVerified, setEncodedAmountVerified] = useState(false);
  const [sharingQris, setSharingQris] = useState(false);
  const [shareNotice, setShareNotice] = useState<string | null>(null);
  const assetCacheRef = useRef<(QrisShareFileResult & { cacheKey: string }) | null>(null);
  const assetPromiseRef = useRef<{
    cacheKey: string;
    promise: Promise<QrisShareFileResult>;
  } | null>(null);

  const payload = member.qrisPayload;
  const finalAmount = Math.round(member.finalTotal);

  useEffect(() => {
    if (!payload) return;

    try {
      // 1. Validate displayed amount === encoded amount
      const nodes = parseTLV(payload);
      const tag54 = findTag(nodes, '54');
      const tag54Val = tag54 ? parseInt(tag54.value, 10) : 0;

      if (tag54Val !== finalAmount) {
        setVerificationError(
          `Payload verification failed: Encoded amount (${tag54Val}) does not match member total (${finalAmount}).`
        );
        setEncodedAmountVerified(false);
        return;
      }

      setEncodedAmountVerified(true);
      setVerificationError(null);

      // 2. Render crisp QR code onto canvas
      if (canvasRef.current) {
        QRCode.toCanvas(canvasRef.current, payload, {
          width: isFullScreen ? 340 : 260,
          margin: 2,
          errorCorrectionLevel: 'M',
          color: {
            dark: '#0f172a',
            light: '#ffffff',
          },
        });
      }
    } catch (err: any) {
      console.error('QR rendering error:', err);
      setVerificationError('Could not parse or render QR payload.');
    }
  }, [payload, finalAmount, isFullScreen]);

  useEffect(() => {
    setShareNotice(null);
    if (!payload || finalAmount <= 0 || verificationError) return;
    const cacheKey = `${payload}|${finalAmount}|${member.memberName}|${currency}|${merchantName}`;
    if (assetCacheRef.current?.cacheKey === cacheKey || assetPromiseRef.current?.cacheKey === cacheKey) {
      return;
    }

    let cancelled = false;
    const fileName = buildQrisShareFileName(member.memberName, finalAmount);
    const promise = import('../utils/qrisCardGenerator')
      .then(({ createFramedQrisPngBlob }) =>
        createFramedQrisPngBlob({
          payload,
          memberName: member.memberName,
          amount: finalAmount,
          currency,
          fallbackMerchantName: merchantName,
        })
      )
      .then((blob) => {
        const asset = createValidPngFile(blob, fileName);
        if (!cancelled) {
          assetCacheRef.current = { ...asset, cacheKey };
        }
        return asset;
      })
      .finally(() => {
        if (assetPromiseRef.current?.cacheKey === cacheKey) {
          assetPromiseRef.current = null;
        }
      });

    assetPromiseRef.current = { cacheKey, promise };
    promise.catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [payload, finalAmount, member.memberName, currency, merchantName, verificationError]);

  const getOrBuildFramedAsset = async (): Promise<QrisShareFileResult | null> => {
    if (!payload) return null;
    const cacheKey = `${payload}|${finalAmount}|${member.memberName}|${currency}|${merchantName}`;
    if (assetCacheRef.current?.cacheKey === cacheKey) {
      return assetCacheRef.current;
    }
    if (assetPromiseRef.current?.cacheKey === cacheKey) {
      return assetPromiseRef.current.promise.catch(() => null);
    }
    try {
      const { createFramedQrisPngBlob } = await import('../utils/qrisCardGenerator');
      const blob = await createFramedQrisPngBlob({
        payload,
        memberName: member.memberName,
        amount: finalAmount,
        currency,
        fallbackMerchantName: merchantName,
      });
      const asset = createValidPngFile(blob, buildQrisShareFileName(member.memberName, finalAmount));
      assetCacheRef.current = { ...asset, cacheKey };
      return asset;
    } catch {
      return null;
    }
  };

  const handleShareQris = async () => {
    if (!payload || sharingQris) return;
    setShareNotice(null);
    const cacheKey = `${payload}|${finalAmount}|${member.memberName}|${currency}|${merchantName}`;

    const attemptShare = async (asset: QrisShareFileResult, fromAsyncPrep: boolean) => {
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
        triggerPngBlobDownload(asset.blob, asset.fileName);
        setShareNotice(
          isLikelyIosDevice()
            ? 'File QRIS PNG disimpan. Buka Photos / File lalu pilih Share ke app bank atau e-wallet.'
            : 'Browser tidak mendukung Share file langsung. File QRIS PNG berhasil diunduh.'
        );
        return;
      }

      try {
        await navigator.share(shareData);
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
        if (err?.name === 'NotAllowedError') {
          setShareNotice(
            fromAsyncPrep
              ? 'Gambar QRIS siap! Ketuk Share QRIS sekali lagi untuk membuka menu Share.'
              : 'Menu Share memerlukan ketukan langsung. Ketuk Share QRIS sekali lagi.'
          );
          return;
        }
        triggerPngBlobDownload(asset.blob, asset.fileName);
        setShareNotice('Gagal membuka Share langsung. File QRIS PNG berhasil diunduh.');
      }
    };

    const cached = assetCacheRef.current?.cacheKey === cacheKey ? assetCacheRef.current : null;
    if (cached) {
      setSharingQris(true);
      try {
        await attemptShare(cached, false);
      } finally {
        setSharingQris(false);
      }
      return;
    }

    setSharingQris(true);
    try {
      const asset = await getOrBuildFramedAsset();
      if (!asset) {
        setShareNotice('Gagal menyiapkan gambar QRIS untuk dibagikan.');
        return;
      }
      await attemptShare(asset, true);
    } finally {
      setSharingQris(false);
    }
  };

  const handleDownloadPng = async () => {
    const fileName = buildQrisShareFileName(member.memberName, finalAmount);
    const asset = await getOrBuildFramedAsset();
    if (asset) {
      triggerPngBlobDownload(asset.blob, asset.fileName);
      return;
    }
    if (!canvasRef.current) return;
    canvasRef.current.toBlob((blob) => {
      if (blob && blob.size > 0) {
        triggerPngBlobDownload(blob, fileName);
      }
    }, 'image/png');
  };

  const handleCopyPayload = () => {
    if (!payload) return;
    navigator.clipboard.writeText(payload).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="dialog-scrim fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div
        className={`bg-surface rounded-2xl w-full p-5 sm:p-6 shadow-xl transition-all ${
          isFullScreen ? 'max-w-md' : 'max-w-sm'
        } space-y-4`}
      >
        {/* Modal Header */}
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-2.5">
            <div
              className="w-10 h-10 rounded-lg flex items-center justify-center text-white text-sm font-bold shrink-0"
              style={{ backgroundColor: member.color || '#8A5A5E' }}
            >
              {member.memberName.charAt(0).toUpperCase()}
            </div>
            <div>
              <div className="text-xs font-bold text-muted">
                Payment Destination
              </div>
              <h3 className="font-bold text-ink text-lg leading-tight">
                {member.memberName}'s QRIS
              </h3>
            </div>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setIsFullScreen(!isFullScreen)}
              className="p-1.5 text-muted hover:text-ink-soft rounded-lg hover:bg-raised-2 transition-colors"
              title={isFullScreen ? 'Exit full screen' : 'Expand full screen'}
            >
              {isFullScreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-muted hover:text-ink-soft rounded-lg hover:bg-raised-2 transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Amount Banner */}
        <div className="bg-raised-2 text-white rounded-xl p-4 text-center space-y-1">
          <span className="text-xs font-bold text-muted">
            Exact Amount to Pay
          </span>
          <div className="text-2xl sm:text-3xl font-black text-brand-ink">
            {formatCurrency(finalAmount, currency)}
          </div>
          <div className="text-xs text-muted font-medium truncate max-w-[260px] mx-auto">
            Pay to: <strong className="text-white font-semibold">{merchantName}</strong>
          </div>
        </div>

        {/* QR Code Container */}
        {verificationError ? (
          <div className="bg-danger-soft border border-danger-line rounded-xl p-4 text-center space-y-2">
            <AlertCircle className="w-8 h-8 text-danger mx-auto" />
            <p className="text-xs text-danger font-medium leading-relaxed">
              {verificationError}
            </p>
          </div>
        ) : (
          <div className="bg-white rounded-xl p-4 flex flex-col items-center justify-center space-y-2">
            <div className="flex items-center justify-center mb-1">
              <img
                src={QRIS_LOGO_DATA_URI}
                alt="QRIS"
                className="h-5 w-auto object-contain"
              />
            </div>
            <canvas
              ref={canvasRef}
              className="rounded-lg bg-surface p-2"
            />
            <div className="font-extrabold text-ink text-sm tracking-tight text-center mt-1">
              {formatCurrency(finalAmount, currency)}
            </div>
            <div className="text-xs font-semibold text-muted text-center">
              Scan QRIS di sini
            </div>

            {encodedAmountVerified && (
              <div className="inline-flex items-center gap-1 text-xs font-bold text-success bg-success-soft border border-success-line px-2 py-0.5 rounded-md mt-1">
                <ShieldCheck className="w-3.5 h-3.5 text-success" />
                <span>Verified: Encoded amount matches {formatCurrency(finalAmount, currency)}</span>
              </div>
            )}

            <p className="text-xs text-muted text-center max-w-[260px] pt-1">
              Scan with mobile banking (BCA, Mandiri, BRI, BNI) or e-wallets (GoPay, OVO, Dana, ShopeePay).
            </p>
          </div>
        )}

        {/* Action buttons */}
        {!verificationError && payload && (
          <div className="space-y-2">
            <button
              type="button"
              onClick={handleShareQris}
              disabled={sharingQris}
              className="w-full py-2.5 px-3 bg-brand hover:bg-card active:bg-card disabled:opacity-60 text-white text-xs font-bold rounded-full transition-colors flex items-center justify-center gap-1.5"
            >
              {sharingQris ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Share2 className="w-3.5 h-3.5" />
              )}
              <span>Share QRIS (App Bank / E-Wallet)</span>
            </button>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={handleDownloadPng}
                className="py-2 px-3 bg-surface hover:bg-raised active:bg-raised-2 text-ink-soft text-xs font-medium rounded-lg transition-colors flex items-center justify-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Save QR Image</span>
              </button>

              <button
                type="button"
                onClick={handleCopyPayload}
                className="py-2 px-3 bg-surface hover:bg-raised active:bg-raised-2 text-ink-soft text-xs font-medium rounded-lg transition-colors flex items-center justify-center gap-1.5"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-success" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? 'Copied Payload!' : 'Copy String'}</span>
              </button>
            </div>

            {shareNotice && (
              <p
                role="status"
                className="text-xs text-ink-soft bg-raised rounded-lg px-2.5 py-2 leading-relaxed"
              >
                {shareNotice}
              </p>
            )}
          </div>
        )}

        {/* Payment confirmation section */}
        <div className="pt-2 border-t border-line space-y-2">
          <button
            type="button"
            onClick={() => {
              onMarkPaid(member.memberId);
              onClose();
            }}
            className="w-full py-2.5 bg-brand hover:bg-card active:bg-card text-white text-xs font-medium rounded-lg transition-colors flex items-center justify-center gap-1.5"
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>Mark as Paid</span>
          </button>

          <p className="text-xs text-muted text-center leading-tight">
            * This confirmation is manual and has not been automatically verified by a payment gateway.
          </p>
        </div>
      </div>
    </div>
  );
};
