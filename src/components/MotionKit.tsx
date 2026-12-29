import React, { useRef, useState } from 'react';

// React di bawah 19.3 belum punya ViewTransition. Tanpa itu layar tetap jalan, hanya tidak dianimasikan.
const NativeViewTransition = React.ViewTransition as typeof React.ViewTransition | undefined;

/** Animasi antar tampilan yang dipicu startTransition. */
export const Morph: React.FC<React.ViewTransitionProps> = ({ children, ...props }) =>
  NativeViewTransition ? (
    <NativeViewTransition {...props}>{children}</NativeViewTransition>
  ) : (
    <>{children}</>
  );

/** Dua ikon di tempat yang sama, bertukar halus saat `on` berubah. */
export const IconSwap: React.FC<{ on: boolean; off: React.ReactNode; active: React.ReactNode }> = ({
  on,
  off,
  active,
}) => (
  <span className="icon-swap" data-on={on} aria-hidden="true">
    <span>{off}</span>
    <span>{active}</span>
  </span>
);

/** Isi yang bisa dibuka-tutup. Isinya dilepas dari halaman setelah selesai menutup. */
export const Collapsible: React.FC<{ open: boolean; children: React.ReactNode }> = ({
  open,
  children,
}) => {
  const [mounted, setMounted] = useState(open);
  // Yang sudah terbuka sejak awal tidak perlu animasi masuk
  const animateEnter = useRef(!open);
  if (open && !mounted) setMounted(true);
  if (!open && !mounted) return null;

  return (
    <div
      className={`collapsible ${animateEnter.current ? 'collapsible-enter' : ''}`}
      data-open={open}
      inert={!open}
      onTransitionEnd={(e) => {
        if (open || e.target !== e.currentTarget || e.propertyName !== 'grid-template-rows') return;
        animateEnter.current = true;
        setMounted(false);
      }}
    >
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
};

/** Angka berjalan (odometer): tiap digit bergeser ke nilai barunya saat berubah. */
export const Odometer: React.FC<{ text: string; className?: string }> = ({ text, className }) => {
  const prefersReduced =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (prefersReduced) return <span className={className}>{text}</span>;
  return (
    <span className={`odo ${className || ''}`} aria-label={text} role="text">
      {text.split('').map((ch, i) =>
        /[0-9]/.test(ch) ? (
          <span key={i} className="odo-col" aria-hidden="true">
            <span className="odo-strip" style={{ transform: `translateY(-${Number(ch)}em)` }}>
              {Array.from({ length: 10 }, (_, d) => (
                <span key={d}>{d}</span>
              ))}
            </span>
          </span>
        ) : (
          <span key={i} aria-hidden="true">
            {ch === ' ' ? '\u00A0' : ch}
          </span>
        )
      )}
    </span>
  );
};

/** Teks yang berganti dengan transisi blur naik. */
export const TextMorph: React.FC<{ children: React.ReactNode; morphKey: string | number; className?: string }> = ({
  children,
  morphKey,
  className,
}) => (
  <span key={morphKey} className={`text-morph ${className || ''}`}>
    {children}
  </span>
);

/** Lingkaran yang menjadi centang saat `checked`. */
export const RingCheck: React.FC<{ checked: boolean; className?: string; title?: string }> = ({
  checked,
  className,
  title,
}) => {
  const c = 2 * Math.PI * 10;
  return (
    <svg
      viewBox="0 0 24 24"
      className={`ringcheck ${className || ''}`}
      data-checked={checked}
      role="img"
      aria-label={title}
      fill="none"
    >
      <circle
        cx="12"
        cy="12"
        r="10"
        strokeWidth="2.5"
        className={checked ? 'stroke-success-strong' : 'stroke-line'}
        fill={checked ? 'var(--color-success-strong)' : 'transparent'}
        strokeDasharray={c}
        strokeDashoffset={checked ? 0 : c * 0.0001}
      />
      <path
        d="M7.5 12.5l3 3 6-6.5"
        stroke="#fff"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
};
