import { playSound } from '../utils/sound';
import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  X,
  Download,
  Share2,
  Loader2,
  CheckCircle2,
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
import { afterMotion } from '../utils/afterMotion';
import { Sheet } from './Sheet';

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
  const [qrReady, setQrReady] = useState(false);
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
          `Nominal di QRIS (${formatCurrency(tag54Val, currency)}) beda dengan tagihannya (${formatCurrency(finalAmount, currency)}). Jangan dipakai dulu.`
        );
        return;
      }

      setVerificationError(null);

    } catch (err: any) {
      console.error('QR rendering error:', err);
      setVerificationError('QRIS ini tidak bisa dibaca.');
      return;
    }

    // 2. Gambar kode setelah lembar selesai naik. Sekali saja, ukurannya diatur lewat CSS.
    setQrReady(false);
    return afterMotion(() => {
      if (!canvasRef.current) return;
      QRCode.toCanvas(
        canvasRef.current,
        payload,
        { width: 360, margin: 2, errorCorrectionLevel: 'M', color: { dark: '#0f172a', light: '#ffffff' } },
        (err) => {
          if (err) {
            console.error('QR rendering error:', err);
            setVerificationError('QRIS ini tidak bisa ditampilkan.');
            return;
          }
          canvasRef.current?.removeAttribute('style');
          setQrReady(true);
        }
      );
    }, 400);
  }, [payload, finalAmount, currency]);

  useEffect(() => {
    setShareNotice(null);
    // Menunggu kodenya tampil dulu, supaya tidak berebut dengan animasi
    if (!payload || finalAmount <= 0 || verificationError || !qrReady) return;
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
  }, [payload, finalAmount, member.memberName, currency, merchantName, verificationError, qrReady]);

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
            ? 'File QRIS PNG disimpan. Buka Photos / File lalu bagikan ke app bank atau e-wallet.'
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
              ? 'Gambar QRIS siap! Ketuk Kirim ke app bank sekali lagi untuk membuka menu Share.'
              : 'Menu Share memerlukan ketukan langsung. Ketuk Kirim ke app bank sekali lagi.'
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
    playSound('copy');
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <Sheet label="QRIS" width="max-w-md" className="px-5 pb-5 sm:p-6 space-y-4 overflow-y-auto" onClose={onClose}>
        <div className="flex items-center justify-between gap-3">
          <h3 className="min-w-0 truncate text-lg font-semibold text-ink">Tagihan {member.memberName}</h3>
          <div className="flex items-center -mr-2 shrink-0">
            <button
              type="button"
              onClick={() => setIsFullScreen(!isFullScreen)}
              aria-label={isFullScreen ? 'Perkecil kode' : 'Perbesar kode'}
              className="w-11 h-11 flex items-center justify-center text-muted rounded-full hover:bg-raised"
            >
              {isFullScreen ? <Minimize2 className="w-5 h-5" /> : <Maximize2 className="w-5 h-5" />}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Tutup"
              className="w-11 h-11 flex items-center justify-center text-muted rounded-full hover:bg-raised"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="bg-card rounded-2xl p-4 text-center">
          <div className="text-3xl font-semibold text-white">{formatCurrency(finalAmount, currency)}</div>
          <div className="mt-1 text-sm text-on-card truncate">ke {merchantName}</div>
        </div>

        {verificationError || !payload ? (
          <div role="alert" className="bg-danger-soft rounded-2xl p-4 text-center space-y-2">
            <AlertCircle className="w-8 h-8 text-danger mx-auto" />
            <p className="text-sm text-danger">
              {verificationError || 'QRIS belum tersedia untuk tagihan ini. Cek QRIS-nya di Rekening.'}
            </p>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3">
            <img src={QRIS_LOGO_DATA_URI} alt="QRIS" className="h-5 w-auto object-contain" />
            <div className={`relative w-full aspect-square ${isFullScreen ? 'max-w-[340px]' : 'max-w-[240px]'}`}>
              {!qrReady && <div className="skeleton absolute inset-0 rounded-2xl" aria-hidden="true" />}
              <canvas
                ref={canvasRef}
                role="img"
                aria-label={`Kode QRIS ${formatCurrency(finalAmount, currency)}`}
                className={`w-full h-full [image-rendering:pixelated] transition-opacity duration-200 ${qrReady ? '' : 'opacity-0'}`}
              />
            </div>
            <p className="text-sm text-muted text-center">Scan pakai m-banking atau e-wallet.</p>
          </div>
        )}

        {/* Action buttons */}
        {!verificationError && payload && (
          <div className="space-y-2">
            <button
              type="button"
              data-sound="tap"
              onClick={handleShareQris}
              disabled={sharingQris}
              className="w-full h-12 px-4 bg-brand hover:bg-card disabled:opacity-60 text-white text-sm font-semibold rounded-full flex items-center justify-center gap-2"
            >
              {sharingQris ? <Loader2 className="w-4 h-4 animate-spin" /> : <Share2 className="w-4 h-4" />}
              <span>Kirim ke app bank</span>
            </button>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={handleDownloadPng}
                className="h-11 px-3 bg-raised hover:bg-raised-2 text-ink text-sm font-medium rounded-full flex items-center justify-center gap-2"
              >
                <Download className="w-4 h-4" />
                <span>Simpan gambar</span>
              </button>

              <button
                type="button"
                onClick={handleCopyPayload}
                className="h-11 px-3 bg-raised hover:bg-raised-2 text-ink text-sm font-medium rounded-full flex items-center justify-center gap-2"
              >
                {copied ? <Check className="w-4 h-4 text-success" /> : <Copy className="w-4 h-4" />}
                <span>{copied ? 'Tersalin' : 'Salin kode'}</span>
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

        {!member.isPayer && <button
          type="button"
          onClick={() => {
            onMarkPaid(member.memberId);
            onClose();
          }}
          className="w-full h-11 text-brand-ink text-sm font-semibold rounded-full hover:bg-raised flex items-center justify-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4" />
          <span>{member.paymentStatus === 'manually_paid' ? 'Tandai belum bayar' : 'Tandai lunas'}</span>
        </button>}
    </Sheet>
  );
};
