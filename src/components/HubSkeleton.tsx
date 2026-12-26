import React from 'react';
import { Logo } from './Logo';

/** Bentuk halaman tagihan selagi datanya dimuat, supaya isinya tidak melompat saat datang. */
export const HubSkeleton: React.FC<{ label?: string }> = ({ label = 'Memuat Payment Hub...' }) => (
  <div className="min-h-dvh bg-base" role="status">
    <span className="sr-only">{label}</span>
    <div aria-hidden="true">
      <div className="max-w-xl mx-auto px-4 h-14 flex items-center gap-2.5">
        <Logo />
        <span className="font-semibold text-base text-ink">Payment Hub</span>
      </div>
      <div className="max-w-xl mx-auto px-4 pt-3 space-y-4">
        <div className="space-y-2.5">
          <div className="skeleton h-7 w-3/5 rounded-lg" />
          <div className="skeleton h-4 w-2/5 rounded-md" />
        </div>
        <div className="space-y-4">
          <div className="space-y-2.5">
            <div className="skeleton h-6 w-2/5 rounded-lg" />
            <div className="skeleton h-4 w-3/5 rounded-md" />
          </div>
          <div className="rounded-3xl bg-surface border border-line divide-y divide-line overflow-hidden">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-[70px] px-4 flex items-center justify-between gap-3">
                <div className="space-y-2">
                  <div className="skeleton h-4 w-24 rounded-md" />
                  <div className="skeleton h-3 w-16 rounded-md" />
                </div>
                <div className="skeleton h-4 w-20 rounded-md" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  </div>
);
