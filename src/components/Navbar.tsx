import React from 'react';
import { X } from 'lucide-react';
import type { User as FirebaseUser } from 'firebase/auth';
import { Logo } from './Logo';
import { AccountAvatar } from './AccountScreen';

interface NavbarProps {
  /** Judul langkah saat membuat tagihan. Kosong berarti layar utama. */
  step?: { title: string; progress: number } | null;
  currentUser: FirebaseUser | null;
  onNavigateHome: () => void;
  onOpenAccount: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({ step, currentUser, onNavigateHome, onOpenAccount }) => (
  <header className="sticky top-0 z-30 bg-base">
    <div className="max-w-xl lg:max-w-5xl mx-auto px-4 h-14 flex items-center gap-3">
      {step ? (
        <>
          <button
            id="nav-back-button"
            type="button"
            onClick={onNavigateHome}
            aria-label="Tutup, kembali ke beranda"
            className="w-11 h-11 -ml-2.5 rounded-full hover:bg-raised text-ink flex items-center justify-center cursor-pointer"
          >
            <X className="w-6 h-6" />
          </button>
          <span className="flex-1 text-base font-semibold text-ink truncate">{step.title}</span>
        </>
      ) : (
        <>
          <span className="flex-1 flex items-center gap-2.5">
            <Logo />
            <span className="font-semibold text-lg tracking-tight text-ink">NanSplit</span>
          </span>
          {currentUser && (
            <button
              type="button"
              onClick={onOpenAccount}
              aria-label="Akun"
              className="w-11 h-11 -mr-1 rounded-full flex items-center justify-center cursor-pointer"
            >
              <AccountAvatar user={currentUser} />
            </button>
          )}
        </>
      )}
    </div>
    {step && (
      <div className="h-1 bg-raised-2" role="progressbar" aria-label="Kemajuan" aria-valuenow={Math.round(step.progress * 100)} aria-valuemin={0} aria-valuemax={100}>
        <div className="step-progress" style={{ transform: `scaleX(${step.progress})` }} />
      </div>
    )}
  </header>
);
