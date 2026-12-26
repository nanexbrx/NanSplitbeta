import React, { useState } from 'react';
import { X, Cloud, LogIn, LogOut, CheckCircle2, AlertCircle, Loader2, ShieldCheck, RefreshCw, ExternalLink } from 'lucide-react';
import { FirebaseService } from '../services/firebase';
import { StorageService } from '../services/storage';

interface GoogleAuthModalProps {
  currentUser: any;
  isOpen: boolean;
  onClose: () => void;
  onLoginSuccess: (user: any) => void;
  onLogoutSuccess: () => void;
}

export const GoogleAuthModal: React.FC<GoogleAuthModalProps> = ({
  currentUser,
  isOpen,
  onClose,
  onLoginSuccess,
  onLogoutSuccess,
}) => {
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [syncFeedback, setSyncFeedback] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleGoogleLogin = async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const user = await FirebaseService.loginWithGoogle();
      const profile = {
        uid: user.uid,
        displayName: user.displayName,
        email: user.email,
        photoURL: user.photoURL,
      };
      // Safely migrate ONLY local device guest sessions without claiming/overwriting other accounts
      await StorageService.migrateGuestDataToGoogleUser(profile);
      onLoginSuccess(profile);
      setSyncFeedback('Data dari Google Cloud berhasil dimuat!');
      setTimeout(() => {
        setSyncFeedback(null);
        onClose();
      }, 1200);
    } catch (err: any) {
      console.error('Google Sign In error:', err);
      if (err?.code === 'auth/popup-closed-by-user') {
        setErrorMsg('Jendela login ditutup sebelum selesai.');
      } else if (err?.code === 'auth/popup-blocked') {
        setErrorMsg('Popup diblokir oleh browser. Silakan izinkan pop-up atau buka aplikasi di tab baru.');
      } else if (err?.code === 'auth/unauthorized-domain') {
        setErrorMsg('Domain belum terdaftar di Firebase Console Authorized Domains.');
      } else {
        setErrorMsg(err?.message || 'Gagal masuk dengan Google. Silakan coba lagi.');
      }
    } finally {
      setIsLoading(false);
    }
  };

  const handleGoogleLogout = async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      await FirebaseService.logout().catch(() => {});
      StorageService.onUserLogout();
      onLogoutSuccess();
      onClose();
    } catch {
      StorageService.onUserLogout();
      onLogoutSuccess();
      onClose();
    } finally {
      setIsLoading(false);
    }
  };

  const handleManualSyncNow = async () => {
    setIsLoading(true);
    setErrorMsg(null);
    setSyncFeedback(null);
    try {
      const pushRes = await StorageService.syncUserSettingsToCloud({ immediate: true });
      const syncRes = await StorageService.syncFromCloudWithResult();
      if (syncRes.error) {
        setErrorMsg(`Sebagian sesi gagal disinkronkan: ${syncRes.error}`);
      } else if (!pushRes.synced && pushRes.reason === 'error') {
        setErrorMsg(pushRes.error || 'Sebagian pengaturan gagal disinkronkan ke Google Cloud.');
      } else if (!pushRes.synced && pushRes.reason === 'not_logged_in') {
        setErrorMsg('Sesi login Google belum aktif untuk sinkronisasi.');
      } else {
        setSyncFeedback('Semua data & katalog QRIS berhasil disinkronkan dengan Google Cloud!');
        setTimeout(() => setSyncFeedback(null), 2500);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Gagal sinkronisasi dengan Google Cloud.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-surface rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-5 my-auto animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-line pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-2xl bg-brand-soft border border-brand-line flex items-center justify-center text-brand-ink">
              <Cloud className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-extrabold text-ink text-base leading-snug">
                Akun Google & Cloud Sync
              </h3>
              <p className="text-xs text-muted">
                Penyimpanan data cloud otomatis NanSplit
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-muted hover:text-ink-soft rounded-xl hover:bg-raised-2 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Feedback / Alerts */}
        {syncFeedback && (
          <div className="p-3 rounded-2xl bg-success-soft border border-success-line text-success text-xs font-semibold flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-success shrink-0" />
            <span>{syncFeedback}</span>
          </div>
        )}

        {errorMsg && (
          <div className="p-3 rounded-2xl bg-danger-soft border border-danger-line text-danger text-xs font-medium flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-danger shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* User Content */}
        {currentUser ? (
          <div className="space-y-4">
            {/* User Profile Card */}
            <div className="p-4 rounded-2xl bg-raised flex items-center gap-3">
              {currentUser.photoURL ? (
                <img
                  src={currentUser.photoURL}
                  alt={currentUser.displayName || 'Google User'}
                  referrerPolicy="no-referrer"
                  className="w-12 h-12 rounded-full border-2 border-white"
                />
              ) : (
                <div className="w-12 h-12 rounded-full bg-brand text-white flex items-center justify-center font-bold text-lg">
                  {(currentUser.displayName || currentUser.email || 'U').charAt(0).toUpperCase()}
                </div>
              )}

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="font-extrabold text-ink text-sm truncate">
                    {currentUser.displayName || 'Pengguna Google'}
                  </span>
                  <span className="text-xs font-bold text-success bg-success-soft px-1.5 py-0.5 rounded">
                    TERHUBUNG
                  </span>
                </div>
                <div className="text-xs text-muted truncate">{currentUser.email}</div>
                <div className="text-xs text-brand-ink font-medium mt-0.5 flex items-center gap-1">
                  <ShieldCheck className="w-3 h-3" />
                  Google Firestore Database
                </div>
              </div>
            </div>

            {/* Cloud Status Breakdown */}
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="p-3 rounded-xl bg-raised space-y-1">
                <span className="text-xs font-bold text-muted block">
                  Riwayat Patungan
                </span>
                <span className="font-extrabold text-ink block text-sm">
                  {StorageService.getSessions().length} Sesi Aktif
                </span>
                <span className="text-xs text-success font-medium">✓ Tersimpan di Cloud</span>
              </div>

              <div className="p-3 rounded-xl bg-raised space-y-1">
                <span className="text-xs font-bold text-muted block">
                  Rekening & QRIS
                </span>
                <span className="font-extrabold text-ink block text-sm">
                  {StorageService.getBankAccounts().length + StorageService.getEWallets().length} Akun
                </span>
                <span className="text-xs text-success font-medium">✓ Siap Dibagikan</span>
              </div>
            </div>

            {/* Actions */}
            <div className="space-y-2 pt-1">
              <button
                type="button"
                onClick={handleManualSyncNow}
                disabled={isLoading}
                className="w-full py-2.5 px-4 rounded-xl bg-brand-soft hover:bg-brand-soft active:bg-brand-soft text-brand-ink font-bold text-xs flex items-center justify-center gap-2 border border-brand-line transition-colors"
              >
                {isLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
                <span>Sinkronkan Sekarang dengan Cloud</span>
              </button>

              <button
                type="button"
                onClick={handleGoogleLogout}
                disabled={isLoading}
                className="w-full py-2.5 px-4 rounded-xl bg-surface hover:bg-raised active:bg-raised-2 text-danger font-bold text-xs flex items-center justify-center gap-2 transition-colors"
              >
                <LogOut className="w-4 h-4" />
                <span>Keluar dari Akun Google</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4 text-center">
            {/* Google Prompt */}
            <div className="py-1 space-y-2">
              <div className="w-12 h-12 mx-auto rounded-2xl bg-brand-soft text-brand-ink flex items-center justify-center border border-brand-line">
                <svg className="w-6 h-6" viewBox="0 0 24 24">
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
              </div>

              <h4 className="font-extrabold text-ink text-lg">
                Masuk dengan Akun Google
              </h4>

              <p className="text-xs text-ink-soft leading-relaxed px-2">
                Simpan riwayat patungan, nomor rekening bank, QRIS, dan data kontak langsung aman di Google Firestore.
              </p>
            </div>

            <div className="space-y-3 pt-2">
              <button
                type="button"
                onClick={handleGoogleLogin}
                disabled={isLoading}
                className="w-full py-3 px-4 rounded-full bg-brand hover:bg-card active:bg-card text-white font-bold text-sm hover:shadow-lg transition-all flex items-center justify-center gap-2.5"
              >
                {isLoading ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <LogIn className="w-5 h-5" />
                )}
                <span>Masuk dengan Google</span>
              </button>

              <div className="flex items-center justify-between px-1 text-xs pt-2">
                <a
                  href={window.location.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-muted hover:text-brand-ink font-medium flex items-center gap-1"
                >
                  <ExternalLink className="w-3 h-3" />
                  Buka di Tab Baru
                </a>
                <button
                  type="button"
                  onClick={onClose}
                  className="text-muted hover:text-ink-soft font-medium"
                >
                  Tutup
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
