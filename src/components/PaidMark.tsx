import React, { useEffect, useRef } from 'react';

const loadGsap = () => import('gsap').then((mod) => mod.gsap);

interface PaidMarkProps {
  paid: boolean;
  /** Bukti sedang dicek, jadi animasinya disiapkan lebih dulu */
  prepare?: boolean;
}

/** Tanda lunas. Digambar sekali, hanya saat status berubah jadi lunas ketika halaman sedang terbuka. */
export const PaidMark: React.FC<PaidMarkProps> = ({ paid, prepare = false }) => {
  const markRef = useRef<SVGSVGElement>(null);
  const wasPaid = useRef(paid);

  useEffect(() => {
    if (prepare && !paid) void loadGsap().catch(() => {});
  }, [prepare, paid]);

  useEffect(() => {
    const justPaid = paid && !wasPaid.current;
    wasPaid.current = paid;
    if (!justPaid) return;

    let cancelled = false;
    let revert: (() => void) | undefined;
    loadGsap()
      .then((gsap) => {
        if (cancelled || !markRef.current) return;
        const mm = gsap.matchMedia(markRef.current);
        mm.add('(prefers-reduced-motion: no-preference)', () => {
          gsap
            .timeline({ defaults: { ease: 'power3.out' } })
            .fromTo(
              markRef.current,
              { scale: 0.7, transformOrigin: '50% 50%' },
              { scale: 1, duration: 0.5, ease: 'back.out(1.8)' }
            )
            .fromTo(
              '[data-ring]',
              { strokeDashoffset: 1 },
              { strokeDashoffset: 0, duration: 0.45, ease: 'power2.inOut' },
              0
            )
            .fromTo('[data-check]', { strokeDashoffset: 1 }, { strokeDashoffset: 0, duration: 0.3 }, 0.32)
            .fromTo(
              '[data-wave]',
              { scale: 1, opacity: 0.6, transformOrigin: '50% 50%' },
              { scale: 2.6, opacity: 0, duration: 0.7 },
              0.38
            );
        });
        revert = () => mm.revert();
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      revert?.();
    };
  }, [paid]);

  if (!paid) return null;

  return (
    <svg
      ref={markRef}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="w-6 h-6 text-white shrink-0 overflow-visible"
      aria-hidden="true"
    >
      <circle data-wave cx="12" cy="12" r="10" strokeWidth="1.5" opacity="0" />
      <circle data-ring cx="12" cy="12" r="10" pathLength="1" strokeDasharray="1" transform="rotate(-90 12 12)" />
      <path data-check d="m8 12.4 2.8 2.8L16.2 9.6" pathLength="1" strokeDasharray="1" />
    </svg>
  );
};
