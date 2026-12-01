import React, { useEffect, useRef, useState } from 'react';
import { Eye } from 'lucide-react';
import type { PublicProofRef } from '../types';
import { PaymentHubService } from '../services/paymentHubService';

interface BlurredProofThumbnailButtonProps {
  ownerUid: string;
  shareToken: string;
  memberId: string;
  memberName: string;
  proofRef?: PublicProofRef;
  directImageDataUrl?: string | null;
  heightClassName?: string;
  label?: string;
  onOpenViewer: (
    memberId: string,
    memberName: string,
    proofRef?: PublicProofRef,
    resolvedImageDataUrl?: string | null
  ) => void;
}

export const BlurredProofThumbnailButton: React.FC<BlurredProofThumbnailButtonProps> = React.memo(
  ({
    ownerUid,
    shareToken,
    memberId,
    memberName,
    proofRef,
    directImageDataUrl = null,
    heightClassName = 'h-24 sm:h-28',
    label = 'Lihat Bukti Pembayaran',
    onOpenViewer,
  }) => {
    const buttonRef = useRef<HTMLButtonElement>(null);
    const hasImmediateDirect = Boolean(
      directImageDataUrl && directImageDataUrl.startsWith('data:image/')
    );
    const [isNearViewport, setIsNearViewport] = useState<boolean>(hasImmediateDirect);
    const [thumbnailSrc, setThumbnailSrc] = useState<string | null>(
      hasImmediateDirect ? directImageDataUrl : null
    );
    const [thumbFailed, setThumbFailed] = useState(false);

    // Immediately adopt same-browser uploaded proof data URL when available
    useEffect(() => {
      if (directImageDataUrl && directImageDataUrl.startsWith('data:image/')) {
        setThumbnailSrc(directImageDataUrl);
        setThumbFailed(false);
        setIsNearViewport(true);
      } else {
        setThumbnailSrc(null);
        setThumbFailed(false);
      }
    }, [directImageDataUrl, shareToken, memberId, proofRef?.proofId]);

    // Lazy-observe card before fetching RTDB thumbnail image so large lists don't strain mobile CPUs/networks
    useEffect(() => {
      if (isNearViewport || !proofRef) return;
      if (typeof IntersectionObserver === 'undefined') {
        setIsNearViewport(true);
        return;
      }
      const el = buttonRef.current;
      if (!el) {
        setIsNearViewport(true);
        return;
      }
      const observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              setIsNearViewport(true);
              observer.disconnect();
              break;
            }
          }
        },
        { rootMargin: '140px' }
      );
      observer.observe(el);
      return () => observer.disconnect();
    }, [isNearViewport, proofRef]);

    // Reuse existing cached leaf reader to populate thumbnail preview once near viewport
    useEffect(() => {
      if (!isNearViewport || thumbnailSrc || thumbFailed || !proofRef || !ownerUid || !shareToken) {
        return;
      }
      let cancelled = false;
      PaymentHubService.fetchPublicMemberProofImageDataUrl(ownerUid, shareToken, memberId, proofRef)
        .then((dataUrl) => {
          if (!cancelled) {
            setThumbnailSrc(dataUrl);
            setThumbFailed(false);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setThumbFailed(true);
          }
        });
      return () => {
        cancelled = true;
      };
    }, [isNearViewport, thumbnailSrc, thumbFailed, ownerUid, shareToken, memberId, proofRef]);

    if (!proofRef && !hasImmediateDirect) {
      return null;
    }

    const activeSrc = !thumbFailed ? thumbnailSrc : null;

    return (
      <button
        ref={buttonRef}
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onOpenViewer(memberId, memberName, proofRef, activeSrc || directImageDataUrl || null);
        }}
        aria-label={`${label} ${memberName}`}
        className={`group relative w-full ${heightClassName} rounded-xl overflow-hidden border border-slate-200/90 bg-slate-900 shadow-2xs active:scale-[0.99] transition-transform cursor-pointer block focus:outline-hidden focus:ring-2 focus:ring-indigo-500`}
      >
        {activeSrc ? (
          <img
            src={activeSrc}
            alt={`Pratinjau bukti pembayaran ${memberName}`}
            loading="lazy"
            decoding="async"
            onError={() => setThumbFailed(true)}
            className="w-full h-full object-cover blur-[4px] scale-[1.06] brightness-90 select-none pointer-events-none"
          />
        ) : (
          <div
            aria-hidden="true"
            className="w-full h-full bg-gradient-to-br from-slate-800 via-slate-900 to-indigo-950"
          />
        )}

        <div className="absolute inset-0 bg-slate-950/50 group-hover:bg-slate-950/60 group-active:bg-slate-950/70 transition-colors flex flex-col items-center justify-center gap-1.5 px-3">
          <span className="w-9 h-9 rounded-full bg-white/15 border border-white/30 text-white flex items-center justify-center shadow-xs group-hover:scale-105 transition-transform">
            <Eye className="w-4 h-4" />
          </span>
          <span className="text-xs font-extrabold text-white tracking-tight drop-shadow-xs">
            {label}
          </span>
        </div>
      </button>
    );
  }
);
