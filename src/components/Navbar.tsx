import React, { useState } from 'react';
import {
  QrCode,
  History,
  ArrowLeft,
  Cloud,
  LogOut,
  User as UserIcon,
  CheckCircle2,
  ChevronDown,
} from 'lucide-react';
import { Logo } from './Logo';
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
  currentView: string;
  cloudSyncStatus?: 'synced' | 'syncing' | 'offline';
  currentUser: FirebaseUser | null;
  onLoginGoogle: () => void;
  onLogout: () => void;
  onNavigateHome: () => void;
  onOpenHistory: () => void;
  onOpenQrisSettings: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  currentView,
  cloudSyncStatus = 'synced',
  currentUser,
  onLoginGoogle,
  onLogout,
  onNavigateHome,
  onOpenHistory,
  onOpenQrisSettings,
}) => {
  const [showUserMenu, setShowUserMenu] = useState(false);

  return (
    <header className="sticky top-0 z-30 bg-base/90 backdrop-blur-xl">
      <div className="max-w-5xl mx-auto px-4 h-16 flex items-center justify-between gap-3">
        {/* Left: Logo & Back */}
        <div className="flex items-center gap-3">
          {currentView !== 'home' ? (
            <button
              id="nav-back-button"
              onClick={onNavigateHome}
              className="p-2 -ml-1 justify-center text-muted hover:text-ink hover:bg-raised-2 rounded-lg transition-colors flex items-center gap-1.5 text-sm font-medium whitespace-nowrap"
              aria-label="Kembali ke beranda"
            >
              <ArrowLeft className="w-5 h-5" />
              <span className="hidden sm:inline">Beranda</span>
            </button>
          ) : null}

          <button
            type="button"
            onClick={onNavigateHome}
            aria-label="NanSplit, ke beranda"
            className="flex items-center gap-2.5 cursor-pointer select-none rounded-lg"
          >
            <Logo />
            <span className="font-semibold text-lg tracking-tight text-ink">NanSplit</span>
          </button>
        </div>

        {/* Right: Actions */}
        <div className="flex items-center gap-2">
          {/* Cloud Sync Badge */}
          <div
            className="hidden md:inline-flex items-center gap-1.5 mr-2 text-ink-soft whitespace-nowrap"
          >
            <Cloud
              className={`w-3.5 h-3.5 ${
                !currentUser
                  ? 'text-muted'
                  : cloudSyncStatus === 'synced'
                    ? 'text-success'
                    : 'text-warn'
              }`}
            />
            <span className="text-sm text-muted">
              {!currentUser
                ? 'Di perangkat ini'
                : cloudSyncStatus === 'syncing'
                  ? 'Menyimpan...'
                  : cloudSyncStatus === 'offline'
                    ? 'Belum tersinkron'
                    : 'Tersimpan'}
            </span>
          </div>

          <button
            id="nav-qris-settings-btn"
            type="button"
            aria-label="Rekening dan QRIS"
            onClick={onOpenQrisSettings}
            className="p-2 justify-center text-ink-soft hover:text-ink hover:bg-raised-2 rounded-lg transition-colors flex items-center gap-1.5 text-sm font-medium whitespace-nowrap"
          >
            <QrCode className="w-5 h-5" />
            <span className="hidden sm:inline">Rekening</span>
          </button>

          <button
            id="nav-history-btn"
            type="button"
            aria-label="Riwayat tagihan"
            onClick={onOpenHistory}
            className="p-2 justify-center text-ink-soft hover:text-ink hover:bg-raised-2 rounded-lg transition-colors flex items-center gap-1.5 text-sm font-medium whitespace-nowrap"
          >
            <History className="w-5 h-5" />
            <span className="hidden sm:inline">Riwayat</span>
          </button>

          {/* Google Auth Button / User Profile */}
          {currentUser ? (
            <div
              className="relative"
              onKeyDown={(e) => {
                if (e.key === 'Escape') setShowUserMenu(false);
              }}
            >
              <button
                type="button"
                onClick={() => setShowUserMenu(!showUserMenu)}
                aria-label="Menu akun"
                aria-expanded={showUserMenu}
                className="flex items-center gap-1.5 p-1 pl-1.5 pr-2 rounded-full bg-raised hover:bg-raised-2 transition-colors text-sm font-medium text-ink-soft"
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
                <div className="absolute right-0 mt-2 w-64 bg-raised rounded-3xl p-4 space-y-3 z-50">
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
                      <div className="font-medium text-ink text-base truncate">
                        {currentUser.displayName || 'Pengguna Google'}
                      </div>
                      <div className="text-sm text-muted truncate">{currentUser.email}</div>
                    </div>
                  </div>

                  {cloudSyncStatus === 'synced' && (
                    <div className="text-sm text-success flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>Tersimpan di akun Google</span>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setShowUserMenu(false);
                      onLogout();
                    }}
                    className="w-full px-4 bg-raised-2 hover:bg-danger-soft text-danger text-sm font-medium rounded-full flex items-center gap-2 transition-colors"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Keluar</span>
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
              className="flex items-center justify-center gap-2 p-2 sm:px-4 sm:bg-raised hover:bg-raised-2 rounded-full text-sm font-medium text-ink-soft whitespace-nowrap transition-colors"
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
