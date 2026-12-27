import { SoundSwitchRow } from './SoundToggle';
import React from 'react';
import { CloudOff, CloudUpload, CheckCircle2, LogOut, RefreshCw, Smartphone } from 'lucide-react';
import type { User as FirebaseUser } from 'firebase/auth';
import { GoogleIcon } from './GoogleIcon';

export const AccountAvatar: React.FC<{ user: FirebaseUser; className?: string }> = ({ user, className = 'w-9 h-9 text-sm' }) =>
  user.photoURL ? (
    <img src={user.photoURL} alt="" referrerPolicy="no-referrer" className={`${className} rounded-full object-cover bg-raised`} />
  ) : (
    <span className={`${className} rounded-full bg-brand text-white font-semibold flex items-center justify-center`} aria-hidden="true">
      {(user.displayName || user.email || 'U').charAt(0).toUpperCase()}
    </span>
  );

export const AccountScreen: React.FC<{
  currentUser: FirebaseUser | null;
  cloudSyncStatus: 'synced' | 'syncing' | 'offline';
  onLogin: () => void;
  onLogout: () => void;
  onRetrySync: () => void;
}> = ({ currentUser, cloudSyncStatus, onLogin, onLogout, onRetrySync }) => {
  const status = !currentUser
    ? { icon: Smartphone, text: 'Tersimpan di perangkat ini', tone: 'text-muted' }
    : cloudSyncStatus === 'synced'
      ? { icon: CheckCircle2, text: 'Semua tersimpan di akun Google', tone: 'text-success' }
      : cloudSyncStatus === 'syncing'
        ? { icon: CloudUpload, text: 'Menyimpan...', tone: 'text-muted' }
        : { icon: CloudOff, text: 'Belum tersinkron', tone: 'text-warn' };

  return (
    <div className="max-w-xl mx-auto px-4 pt-3 pb-nav space-y-6">
      <h1 className="text-2xl font-semibold tracking-tight text-ink">Akun</h1>

      {currentUser ? (
        <section className="bg-surface border border-line rounded-3xl p-5 flex items-center gap-4">
          <AccountAvatar user={currentUser} className="w-14 h-14 text-xl" />
          <div className="min-w-0">
            <div className="text-lg font-semibold text-ink truncate">{currentUser.displayName || 'Pengguna Google'}</div>
            <div className="text-sm text-muted truncate">{currentUser.email}</div>
          </div>
        </section>
      ) : (
        <section className="bg-surface border border-line rounded-3xl p-5 space-y-4">
          <div>
            <h2 className="text-lg font-semibold text-ink">Simpan ke akun Google</h2>
            <p className="text-base text-muted">Supaya tagihan dan rekeningmu bisa dibuka di perangkat lain.</p>
          </div>
          <button
            id="nav-google-login-btn"
            type="button"
            onClick={onLogin}
            className="w-full min-h-13 px-4 bg-raised hover:bg-raised-2 text-ink text-base font-semibold rounded-full flex items-center justify-center gap-2.5"
          >
            <GoogleIcon className="w-5 h-5" />
            <span>Login Google</span>
          </button>
        </section>
      )}

      <section className="bg-surface border border-line rounded-3xl divide-y divide-line overflow-hidden">
        <div className="min-h-14 px-5 flex items-center gap-3" role="status">
          <status.icon className={`w-5 h-5 shrink-0 ${status.tone}`} aria-hidden="true" />
          <span className="flex-1 text-base text-ink">{status.text}</span>
          {currentUser && cloudSyncStatus === 'offline' && (
            <button type="button" onClick={onRetrySync} aria-label="Sinkronkan lagi" className="rounded-full text-brand-ink flex items-center justify-center">
              <RefreshCw className="w-5 h-5" />
            </button>
          )}
        </div>
        <SoundSwitchRow />
        {currentUser && (
          <button type="button" onClick={onLogout} className="w-full min-h-14 px-5 text-left flex items-center gap-3 text-base text-danger cursor-pointer">
            <LogOut className="w-5 h-5 shrink-0" aria-hidden="true" />
            <span>Keluar</span>
          </button>
        )}
      </section>
    </div>
  );
};
