import React, { useEffect, useState } from 'react';
import {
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
  const formattedTotal = formatCurrency(receipt.grandTotal ?? 0, currency);
  const canOpen = Boolean(thumbUrl || receipt.hasImage);
  const isRetryableError = Boolean(loadFailed && !thumbUrl);
  const indexLabel = totalCount > 1 ? `Struk ${index + 1}/${totalCount}` : 'Struk 1';

  const cardAriaLabel = isRetryableError
    ? `Gagal memuat pratinjau ${title}. Ketuk untuk mencoba lagi.`
    : canOpen
      ? `Buka foto penuh ${title}${receipt.date ? `, ${receipt.date}` : ''}, ${formattedTotal}`
      : `${title}, foto struk tidak tersedia`;

  return (
    <button
      type="button"
      disabled={!canOpen && !isRetryableError}
      onClick={() => {
        if (isRetryableError) {
          setRetryNonce((n) => n + 1);
        } else if (canOpen) {
          onOpenReceiptPhoto(receipt.receiptId);
        }
      }}
      aria-label={cardAriaLabel}
      title={canOpen ? `Ketuk untuk membuka & zoom ${title}` : undefined}
      className={`group w-full h-full text-left bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-1 ${
        canOpen || isRetryableError
          ? 'cursor-pointer hover:border-indigo-300 active:bg-slate-50/80'
          : 'cursor-default opacity-90'
      }`}
    >
      <div className="relative w-full h-36 sm:h-44 bg-slate-200 border-b border-slate-200/80 overflow-hidden flex items-center justify-center shrink-0">
        {thumbUrl ? (
          <>
            <img
              src={thumbUrl}
              alt={`Pratinjau blur struk ${title}`}
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover object-center scale-[1.28] group-hover:scale-[1.34] blur-[7px] brightness-[0.96] select-none pointer-events-none transition-transform duration-200"
            />
            <div
              aria-hidden="true"
              className="absolute inset-0 bg-slate-900/15 group-hover:bg-slate-900/20 transition-colors pointer-events-none"
            />
            <span
              aria-hidden="true"
              className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-10 w-9 h-9 rounded-full bg-slate-950/55 border border-white/30 text-white flex items-center justify-center shadow-xs pointer-events-none group-hover:bg-indigo-600 group-hover:scale-105 transition-all"
            >
              <ZoomIn className="w-4 h-4" />
            </span>
          </>
        ) : loading ? (
          <div
            role="status"
            className="flex flex-col items-center gap-1.5 text-slate-600 text-[11px] px-2 text-center"
          >
            <Loader2 className="w-5 h-5 text-indigo-600 animate-spin" aria-hidden="true" />
            <span>Memuat pratinjau...</span>
          </div>
        ) : isRetryableError ? (
          <div className="flex flex-col items-center gap-1.5 text-amber-800 text-[11px] px-2 text-center">
            <RefreshCw className="w-4 h-4 text-amber-600" aria-hidden="true" />
            <span className="font-semibold leading-snug">Gagal memuat · Ketuk coba lagi</span>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-1 text-slate-500 text-[11px] px-2 text-center">
            <ImageIcon className="w-5 h-5" aria-hidden="true" />
            <span>Tidak ada foto struk</span>
          </div>
        )}

        <span className="absolute top-1.5 left-1.5 z-10 px-1.5 py-0.5 rounded-md bg-slate-900/75 text-white text-[10px] font-bold leading-tight pointer-events-none tabular-nums">
          {indexLabel}
        </span>
      </div>

      <div className="p-2.5 flex-1 flex flex-col justify-between gap-1 bg-white w-full min-w-0">
        <div className="text-xs font-extrabold text-slate-900 truncate leading-snug">
          {title}
        </div>
        <div className="space-y-0.5 leading-tight">
          {receipt.date && (
            <div className="text-[10px] text-slate-500 tabular-nums truncate">
              {receipt.date}
            </div>
          )}
          <div className="text-xs font-bold text-slate-800 font-mono tabular-nums truncate">
            {formattedTotal}
          </div>
        </div>
      </div>
    </button>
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

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-3 items-stretch">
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
