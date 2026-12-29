import React from 'react';

/** Bar kaca di bawah layar, tempat tombol utama. Halaman pemakainya perlu padding bawah sekitar pb-28. */
export const BottomBar: React.FC<{
  children: React.ReactNode;
  /** Naik dari bawah, untuk bar yang muncul di tengah pemakaian */
  slideIn?: boolean;
}> = ({ children, slideIn = false }) => (
  <div
    className={`${slideIn ? 'bar-enter ' : ''}fixed inset-x-0 bottom-0 z-20 !m-0 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pointer-events-none`}
  >
    <div className="glass-bar max-w-xl mx-auto p-2 pointer-events-auto">{children}</div>
  </div>
);

export const barPrimaryClass =
  'press-squish flex-1 min-h-13 px-4 bg-brand hover:bg-card disabled:opacity-60 text-white text-base font-semibold rounded-full transition-colors flex items-center justify-center gap-2 cursor-pointer';

export const barSecondaryClass =
  'press-squish flex-1 min-h-13 px-4 bg-raised hover:bg-raised-2 disabled:opacity-60 text-ink text-base font-medium rounded-full transition-colors flex items-center justify-center gap-2 cursor-pointer';
