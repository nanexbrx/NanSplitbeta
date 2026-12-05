import React, { useEffect, useState } from 'react';
import {
  Camera,
  Image as ImageIcon,
  Loader2,
  Receipt as ReceiptIcon,
  RefreshCw,
  ZoomIn,
} from 'lucide-react';
import { PublicHubReceiptMeta } from '../types';
import { PaymentHubService } from '../services/paymentHubService';
import { formatCurrency } from '../utils/currency';

interface HubReceiptThumbnailCardProps {
  ownerUid: string;
  shareToken: string;
  hubUpdatedAt?: number;
  currency: string;
  receipt: PublicHubReceiptMeta;
  index: number;
  totalCount: number;
  onOpenReceiptPhoto: (receiptId: string) => void;
}

const HubReceiptThumbnailCard: React.FC<HubReceiptThumbnailCardProps> = ({
  ownerUid,
  shareToken,
  hubUpdatedAt,
  currency,
  receipt,
  index,
  totalCount,
  onOpenReceiptPhoto,
}) => {
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(Boolean(receipt.hasImage));
  const [loadFailed, setLoadFailed] = useState<boolean>(false);
  const [retryNonce, setRetryNonce] = useState<number>(0);

  useEffect(() => {
    if (!ownerUid || !shareToken || !receipt.receiptId) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(Boolean(receipt.hasImage || retryNonce > 0));
    setLoadFailed(false);

    PaymentHubService.fetchPublicReceiptImageDataUrl(
      ownerUid,
      shareToken,
      receipt.receiptId,
      hubUpdatedAt,
      'primary'
    )
      .then((url) => {
        if (!cancelled) {
          setThumbUrl(url);
          setLoading(false);
          setLoadFailed(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setThumbUrl(null);
          setLoading(false);
          // Only display error/retry UI if metadata expects an image or user explicitly retried
          setLoadFailed(Boolean(receipt.hasImage || retryNonce > 0));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [ownerUid, shareToken, receipt.receiptId, receipt.hasImage, hubUpdatedAt, retryNonce]);

  const title = receipt.merchantName || receipt.name || `Struk ${index + 1}`;
  const canOpen = Boolean(thumbUrl || receipt.hasImage);

  return (
    <div className="bg-slate-50 border border-slate-200 rounded-xl overflow-hidden flex flex-col justify-between">
      <button
        type="button"
        disabled={!canOpen && !loadFailed}
        onClick={() => {
          if (loadFailed && !thumbUrl) {
            setRetryNonce((n) => n + 1);
          } else if (canOpen) {
            onOpenReceiptPhoto(receipt.receiptId);
          }
        }}
        className={`relative w-full h-36 bg-slate-100 border-b border-slate-200 overflow-hidden flex items-center justify-center group ${
          canOpen || loadFailed ? 'cursor-pointer' : 'cursor-default'
        }`}
        title={canOpen ? `Buka & perbesar struk ${title}` : 'Foto struk tidak tersedia'}
      >
        {thumbUrl ? (
          <>
            <img
              src={thumbUrl}
              alt={`Struk asli ${title}`}
              className="w-full h-full object-cover object-top transition-transform duration-200 group-hover:scale-105"
            />
            <span className="absolute bottom-2 right-2 px-2 py-1 rounded-lg bg-slate-950/75 text-white text-[10px] font-bold inline-flex items-center gap-1 shadow-xs">
              <ZoomIn className="w-3 h-3" />
              <span>Perbesar</span>
            </span>
          </>
        ) : loading ? (
          <div className="flex flex-col items-center gap-1.5 text-slate-500 text-[11px]">
            <Loader2 className="w-5 h-5 text-indigo-600 animate-spin" />
            <span>Memuat pratinjau struk...</span>
          </div>
        ) : loadFailed ? (
          <div className="flex flex-col items-center gap-1.5 text-amber-800 text-[11px] px-3 text-center">
            <RefreshCw className="w-4 h-4 text-amber-600" />
            <span className="font-semibold">Gagal memuat pratinjau · Ketuk untuk coba lagi</span>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-1 text-slate-400 text-[11px] px-3 text-center">
            <ImageIcon className="w-5 h-5" />
            <span>Tidak ada lampiran foto struk</span>
          </div>
        )}

        {totalCount > 1 && (
          <span className="absolute top-2 left-2 px-2 py-0.5 rounded-md bg-white/90 border border-slate-200 text-slate-800 text-[10px] font-extrabold shadow-2xs">
            {`Struk ${index + 1}/${totalCount}`}
          </span>
        )}
      </button>

      <div className="p-2.5 flex items-center justify-between gap-2 bg-white">
        <div className="min-w-0">
          <div className="text-xs font-extrabold text-slate-900 truncate">{title}</div>
          <div className="text-[11px] text-slate-500 font-mono tabular-nums truncate">
            {receipt.date ? `${receipt.date} · ` : ''}
            {formatCurrency(receipt.grandTotal ?? 0, currency)}
          </div>
        </div>
        {canOpen && (
          <button
            type="button"
            onClick={() => onOpenReceiptPhoto(receipt.receiptId)}
            className="min-h-[34px] px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-700 text-[11px] font-extrabold rounded-lg inline-flex items-center gap-1 shrink-0 whitespace-nowrap cursor-pointer"
          >
            <Camera className="w-3.5 h-3.5" />
            <span>Buka</span>
          </button>
        )}
      </div>
    </div>
  );
};

interface HubReceiptGalleryProps {
  ownerUid: string;
  shareToken: string;
  hubUpdatedAt?: number;
  currency: string;
  receiptsMeta: PublicHubReceiptMeta[];
  onOpenReceiptPhoto: (receiptId: string) => void;
  title?: string;
  subtitle?: string;
}

export const HubReceiptGallery: React.FC<HubReceiptGalleryProps> = ({
  ownerUid,
  shareToken,
  hubUpdatedAt,
  currency,
  receiptsMeta,
  onOpenReceiptPhoto,
  title,
  subtitle,
}) => {
  if (!Array.isArray(receiptsMeta) || receiptsMeta.length === 0) {
    return null;
  }

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <div className="text-xs font-extrabold text-slate-800 flex items-center gap-1.5">
            <ReceiptIcon className="w-4 h-4 text-indigo-600 shrink-0" />
            <span>
              {title || `Struk Tagihan Asli (${receiptsMeta.length})`}
            </span>
          </div>
          {subtitle && (
            <p className="text-[11px] text-slate-500 mt-0.5">{subtitle}</p>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {receiptsMeta.map((rec, idx) => (
          <HubReceiptThumbnailCard
            key={rec.receiptId}
            ownerUid={ownerUid}
            shareToken={shareToken}
            hubUpdatedAt={hubUpdatedAt}
            currency={currency}
            receipt={rec}
            index={idx}
            totalCount={receiptsMeta.length}
            onOpenReceiptPhoto={onOpenReceiptPhoto}
          />
        ))}
      </div>
    </div>
  );
};
