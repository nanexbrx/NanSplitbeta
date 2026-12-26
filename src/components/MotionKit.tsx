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
