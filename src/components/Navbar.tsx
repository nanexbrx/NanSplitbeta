import React, { useState } from 'react';
import {
  QrCode,
  History,
  Receipt as ReceiptIcon,
  ArrowLeft,
  Cloud,
  LogOut,
  User as UserIcon,
  CheckCircle2,
  ChevronDown,
} from 'lucide-react';
import { BillSession } from '../types';
import type { User as FirebaseUser } from 'firebase/auth';

const GoogleIcon: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 24 24">
    <path
      fill="#4285F4"
      d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
    />
    <path
      fill="#34A853"
      d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
    />
    <path
      fill="#FBBC05"
      d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
    />
    <path
      fill="#EA4335"
      d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
    />
  </svg>
);

interface NavbarProps {
  activeSession: BillSession | null;
  currentView: string;
  cloudSyncStatus?: 'synced' | 'syncing' | 'offline';
  currentUser: FirebaseUser | null;
  onLoginGoogle: () => void;
  onLogout: () => void;
  onNavigateHome: () => void;
  onOpenHistory: () => void;
  onOpenQrisSettings: () => void;
  onNewSplit: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  activeSession,
  currentView,
  cloudSyncStatus = 'synced',
  currentUser,
  onLoginGoogle,
  onLogout,
  onNavigateHome,
  onOpenHistory,
  onOpenQrisSettings,
  onNewSplit,
}) => {
  const [showUserMenu, setShowUserMenu] = useState(false);

  return (
    <header className="sticky top-0 z-30 bg-base/90 backdrop-blur-xl">
      <div className="max-w-4xl mx-auto px-4 h-16 flex items-center justify-between gap-3">
        {/* Left: Logo & Back */}
        <div className="flex items-center gap-3">
          {currentView !== 'home' ? (
            <button
              id="nav-back-button"
              onClick={onNavigateHome}
              className="p-2 -ml-1 justify-center text-muted hover:text-ink hover:bg-raised-2 rounded-lg transition-colors flex items-center gap-1.5 text-xs sm:text-sm font-medium"
              title="Kembali ke beranda" aria-label="Kembali ke beranda"
            >
              <ArrowLeft className="w-5 h-5" />
              <span className="hidden sm:inline">Beranda</span>
            </button>
          ) : null}

          <div
            onClick={onNavigateHome}
            className="flex items-center gap-2.5 cursor-pointer select-none"
          >
            <div className="w-8 h-8 bg-brand rounded-lg flex items-center justify-center text-white font-bold text-xs">
              <ReceiptIcon className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-semibold text-lg tracking-tight text-ink">
                  NanSplit
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Center: Session breadcrumb if active */}
        {activeSession && currentView !== 'home' ? (
          <div className="hidden md:flex items-center gap-1.5 text-xs text-muted font-medium truncate max-w-[220px]">
            <span>Tagihan</span>
            <span className="opacity-40">/</span>
            <span className="text-ink font-semibold truncate">
              {activeSession.name || 'Tanpa nama'}
            </span>
          </div>
        ) : null}

        {/* Right: Actions */}
        <div className="flex items-center gap-2">
          {/* Cloud Sync Badge */}
          <div
            className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-raised text-xs text-ink-soft"
            title={
              currentUser
                ? `Tersinkronisasi ke Google Cloud (${currentUser.email})`
                : 'Google Cloud Auto-Sync'
            }
          >
            <Cloud
              className={`w-3.5 h-3.5 ${
                cloudSyncStatus === 'syncing'
                  ? 'text-warn'
                  : 'text-success'
              }`}
            />
            <span className="text-xs font-semibold text-ink-soft">
              {cloudSyncStatus === 'syncing' ? 'Menyimpan...' : currentUser ? 'Tersimpan' : 'Di perangkat ini'}
            </span>
          </div>

          <button
            id="nav-qris-settings-btn"
            type="button"
            aria-label="Rekening dan QRIS"
            onClick={onOpenQrisSettings}
            className="p-2 justify-center text-ink-soft hover:text-ink hover:bg-raised-2 rounded-lg transition-colors flex items-center gap-1.5 text-xs sm:text-sm font-medium"
            title="Pengaturan Pembayaran & QRIS Host"
          >
            <QrCode className="w-5 h-5" />
            <span className="hidden sm:inline">Pembayaran</span>
          </button>

          <button
            id="nav-history-btn"
            type="button"
            aria-label="Riwayat tagihan"
            onClick={onOpenHistory}
            className="p-2 justify-center text-ink-soft hover:text-ink hover:bg-raised-2 rounded-lg transition-colors flex items-center gap-1.5 text-xs sm:text-sm font-medium"
            title="Riwayat Split Bill"
          >
            <History className="w-5 h-5" />
            <span className="hidden sm:inline">Riwayat</span>
          </button>

          {/* Google Auth Button / User Profile */}
          {currentUser ? (
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowUserMenu(!showUserMenu)}
                className="flex items-center gap-1.5 p-1 pl-1.5 pr-2 rounded-xl bg-raised hover:bg-raised-2 transition-all text-xs font-semibold text-ink-soft"
              >
                {currentUser.photoURL ? (
                  <img
                    src={currentUser.photoURL}
                    alt={currentUser.displayName || 'User'}
                    className="w-6 h-6 rounded-full object-cover border border-brand-line"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <div className="w-6 h-6 rounded-full bg-brand text-white flex items-center justify-center font-bold text-xs">
                    {(currentUser.displayName || currentUser.email || 'U').charAt(0).toUpperCase()}
                  </div>
                )}
                <span className="hidden sm:inline truncate max-w-[100px]">
                  {currentUser.displayName?.split(' ')[0] || 'Akun'}
                </span>
                <ChevronDown className="w-3 h-3 text-muted" />
              </button>

              {/* User Dropdown */}
              {showUserMenu && (
                <div className="absolute right-0 mt-2 w-64 bg-surface rounded-2xl p-3 shadow-xl space-y-2 z-50">
                  <div className="flex items-center gap-2.5 pb-2 border-b border-line">
                    {currentUser.photoURL ? (
                      <img
                        src={currentUser.photoURL}
                        alt="Profile"
                        className="w-8 h-8 rounded-full"
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      <div className="w-8 h-8 rounded-full bg-brand text-white flex items-center justify-center font-bold text-xs">
                        {(currentUser.displayName || currentUser.email || 'U').charAt(0).toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="font-bold text-ink text-xs truncate">
                        {currentUser.displayName || 'Pengguna Google'}
                      </div>
                      <div className="text-xs text-muted truncate">{currentUser.email}</div>
                    </div>
                  </div>

                  <div className="text-xs text-success bg-success-soft px-2.5 py-1.5 rounded-lg flex items-center gap-1.5 font-medium">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span>Data tersimpan di Google Cloud</span>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setShowUserMenu(false);
                      onLogout();
                    }}
                    className="w-full py-2 px-3 text-danger hover:bg-danger-soft text-xs font-semibold rounded-xl flex items-center gap-2 transition-colors"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Keluar dari Akun</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <button
              id="nav-google-login-btn"
              aria-label="Login Google"
              type="button"
              onClick={onLoginGoogle}
              className="flex items-center gap-2 py-1.5 px-3 bg-surface hover:bg-raised active:bg-raised-2 rounded-xl text-xs font-bold text-ink-soft transition-all"
              title="Simpan data Anda dengan Login Google"
            >
              <GoogleIcon />
              <span className="hidden sm:inline">Login Google</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
};
