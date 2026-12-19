import React, { useState, useMemo } from 'react';
import {
  Plus,
  Receipt,
  Users,
  QrCode,
  ArrowRight,
  Trash2,
  Calendar,
  Sparkles,
  AlertTriangle,
  X,
  Cloud,
  CheckCircle2,
  Lock,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import { BillSession } from '../types';
import { formatCurrency } from '../utils/currency';
import { calculateSessionBill } from '../services/calculationEngine';
import type { User as FirebaseUser } from 'firebase/auth';
import { PerfProfiler } from '../utils/perfInstrumentation';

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

interface HomeScreenProps {
  sessions: BillSession[];
  activeSession: BillSession | null;
  currentUser?: FirebaseUser | null;
  cloudSyncStatus?: 'synced' | 'syncing' | 'offline';
  cloudSyncError?: string | null;
  authNeedsRelogin?: boolean;
  onRetryCloudSync?: () => void;
  onLoginGoogle?: () => void;
  onNewSplit: () => void;
  onResumeSession: (session: BillSession) => void;
  onDeleteSession: (sessionId: string) => Promise<void> | void;
  onOpenQrisSettings: () => void;
}

const sessionBillCalcCache = new WeakMap<
  BillSession,
  { sig: string; grandTotal: number }
>();

function getCachedSessionGrandTotal(s: BillSession): number {
  const sig = `${s.updatedAt || 0}:${s.receipts?.length || 0}:${s.members?.length || 0}`;
  const cached = sessionBillCalcCache.get(s);
  if (cached && cached.sig === sig) {
    return cached.grandTotal;
  }
  const calc = calculateSessionBill(s, { skipQris: true });
  sessionBillCalcCache.set(s, { sig, grandTotal: calc.grandTotal });
  return calc.grandTotal;
}

export const HomeScreen: React.FC<HomeScreenProps> = React.memo(({
  sessions,
  activeSession,
  currentUser,
  cloudSyncStatus,
  cloudSyncError,
  authNeedsRelogin,
  onRetryCloudSync,
  onLoginGoogle,
  onNewSplit,
  onResumeSession,
  onDeleteSession,
  onOpenQrisSettings,
}) => {
  PerfProfiler.recordRender('HomeScreen');
  const [sessionToDelete, setSessionToDelete] = useState<BillSession | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const { sessionTotals, totalVolume } = useMemo(() => {
    const t0 = performance.now();
    const totals = new Map<string, number>();
    let volume = 0;
    for (const s of sessions) {
      const grandTotal = getCachedSessionGrandTotal(s);
      totals.set(s.id, grandTotal);
      volume += grandTotal;
    }
    PerfProfiler.recordTiming('home_calc_all_sessions', performance.now() - t0, { count: sessions.length });
    return { sessionTotals: totals, totalVolume: volume };
  }, [sessions]);

  return (
    <div className="max-w-3xl mx-auto px-4 py-6 sm:py-8 space-y-6">
      {/* Hero Welcome / Primary Action Banner */}
      <div className="bg-indigo-600 text-white rounded-xl p-6 sm:p-7 shadow-md relative overflow-hidden">
        {/* Subtle decorative geometric circle */}
        <div className="absolute -right-6 -bottom-6 w-36 h-36 bg-white/10 rounded-full pointer-events-none" />
        <div className="absolute right-24 -top-12 w-24 h-24 bg-white/5 rounded-full pointer-events-none" />

        <div className="relative z-10 space-y-3.5">
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-white/15 text-white text-[10px] font-bold uppercase tracking-wider border border-white/20">
            <Sparkles className="w-3.5 h-3.5" />
            <span>Fair & Mathematical Split</span>
          </div>

          <div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
              Split bills fairly, zero headaches.
            </h1>
            <p className="text-indigo-100 text-xs sm:text-sm mt-1.5 leading-relaxed max-w-lg">
              Scan receipts with Gemini AI, allocate custom dish portions, distribute Indonesian PB1 tax & service fees proportionally, and generate exact dynamic QRIS payments.
            </p>
          </div>

          <div className="pt-1 flex flex-wrap items-center gap-3">
            <button
              id="home-primary-new-split"
              onClick={onNewSplit}
              className="px-5 py-2.5 bg-white text-indigo-700 hover:bg-indigo-50 active:bg-slate-100 font-bold rounded-lg shadow-sm transition-all flex items-center gap-2 text-xs sm:text-sm"
            >
              <Plus className="w-4 h-4 text-indigo-600" />
              <span>Start New Split</span>
            </button>

            <button
              id="home-qris-status-btn"
              onClick={onOpenQrisSettings}
              className="px-4 py-2.5 bg-indigo-700/60 hover:bg-indigo-700 text-white text-xs sm:text-sm font-medium rounded-lg border border-indigo-400/40 transition-colors flex items-center gap-2"
            >
              <QrCode className="w-4 h-4 text-indigo-200" />
              <span>Pengaturan Pembayaran & QRIS</span>
            </button>
          </div>
        </div>
      </div>

      {/* Cloud Sync Error / Token Refresh Notice (never wipes local bill data) */}
      {(authNeedsRelogin || cloudSyncError) && (
        <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <h3 className="font-extrabold text-amber-950 text-xs sm:text-sm">
                {authNeedsRelogin
                  ? 'Sesi Google Perlu Diperbarui (Data Bill Lokal Tetap Aman)'
                  : 'Sinkronisasi Cloud Sedang Tertunda (Data Bill Lokal Tetap Aman)'}
              </h3>
              <p className="text-[11px] sm:text-xs text-amber-900 mt-0.5 leading-relaxed">
                {cloudSyncError ||
                  'Koneksi ke Firestore sedang terganggu. Seluruh data Bill terakhir Anda tetap dipertahankan tanpa direset.'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onRetryCloudSync && (
              <button
                type="button"
                onClick={onRetryCloudSync}
                disabled={cloudSyncStatus === 'syncing'}
                className="px-3.5 py-2 bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white font-bold rounded-xl text-xs transition-colors shadow-2xs"
              >
                {cloudSyncStatus === 'syncing' ? 'Menyinkronkan...' : 'Sinkronkan Ulang'}
              </button>
            )}
            {authNeedsRelogin && onLoginGoogle && (
              <button
                type="button"
                onClick={onLoginGoogle}
                className="px-3.5 py-2 bg-white hover:bg-amber-100 text-amber-900 border border-amber-300 font-bold rounded-xl text-xs transition-colors shadow-2xs"
              >
                Masuk Ulang Google
              </button>
            )}
          </div>
        </div>
      )}

      {/* Google Cloud Account Persistence Banner */}
      <div className="bg-white rounded-2xl p-4 sm:p-5 border border-slate-200 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0 shadow-2xs">
            <Cloud className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="font-extrabold text-slate-900 text-sm">
                {currentUser
                  ? `Akun Google Terhubung: ${currentUser.displayName || currentUser.email}`
                  : 'Sinkronisasi Otomatis dengan Akun Google'}
              </h3>
              {currentUser && !authNeedsRelogin && (
                <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200">
                  <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                  Aktif
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
              {currentUser
                ? 'Semua sesi split bill, kontak teman, nomor rekening bank, dan kode QRIS Anda tersimpan otomatis di Google Cloud.'
                : 'Masuk dengan Google agar tiap awal buka aplikasi, seluruh data riwayat patungan dan pengaturan rekening Anda langsung tersedia.'}
            </p>
          </div>
        </div>

        {!currentUser && onLoginGoogle && (
          <button
            type="button"
            onClick={onLoginGoogle}
            className="px-4 py-2.5 bg-white hover:bg-slate-50 active:bg-slate-100 text-slate-700 border border-slate-300 font-bold rounded-xl text-xs flex items-center justify-center gap-2 shadow-2xs hover:border-slate-400 transition-all shrink-0"
          >
            <GoogleIcon />
            <span>Login dengan Google</span>
          </button>
        )}
      </div>

      {/* Metric / Stat summary cards in Professional Polish theme */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
        <div className="bg-white p-4 sm:p-5 rounded-xl border border-slate-200 shadow-xs">
          <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
            Saved Sessions
          </span>
          <div className="text-2xl font-bold text-slate-900 mt-1">
            {sessions.length}
          </div>
          <div className="text-xs text-slate-500 mt-1">
            {sessions.length === 1 ? '1 active or past split' : `${sessions.length} splits logged`}
          </div>
        </div>

        <div className="bg-white p-4 sm:p-5 rounded-xl border border-slate-200 shadow-xs">
          <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
            Reconciliation Engine
          </span>
          <div className="text-2xl font-bold text-slate-900 mt-1 flex items-center gap-1.5">
            <span>100%</span>
            <span className="text-xs font-semibold text-emerald-600 bg-emerald-50 px-1.5 py-0.5 rounded">Exact</span>
          </div>
          <div className="text-xs text-slate-500 mt-1">
            Hamilton-Hare Rp 0 diff
          </div>
        </div>

        <div className="bg-white p-4 sm:p-5 rounded-xl border border-slate-200 shadow-xs">
          <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
            Processed Volume
          </span>
          <div className="text-2xl font-bold text-slate-900 mt-1">
            {formatCurrency(totalVolume, 'IDR')}
          </div>
          <div className="text-xs text-slate-500 mt-1">
            Indonesian Rupiah
          </div>
        </div>
      </div>

      {/* Active Unfinished Session Alert if exists */}
      {activeSession && (
        <div className="bg-white border border-indigo-200 rounded-xl p-4 sm:p-5 flex items-center justify-between gap-3 shadow-xs">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-indigo-600" />
              <span className="text-[10px] font-bold text-indigo-700 uppercase tracking-wider">
                Active Session in Progress
              </span>
            </div>
            <p className="font-bold text-slate-900 text-sm sm:text-base truncate mt-0.5">
              {activeSession.name || 'Untitled Split'}
            </p>
            <p className="text-xs text-slate-500">
              {activeSession.members.length} members • {activeSession.receipts.length} receipt
              {activeSession.receipts.length !== 1 ? 's' : ''}
            </p>
          </div>
          <button
            id="home-resume-active-btn"
            onClick={() => onResumeSession(activeSession)}
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white font-medium text-xs rounded-lg transition-colors flex items-center gap-1.5 shrink-0 shadow-xs"
          >
            <span>Resume</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Recent Bills Section */}
      <div className="space-y-3 pt-1">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
            <Receipt className="w-3.5 h-3.5 text-slate-400" />
            <span>Recent Sessions</span>
          </h2>
          <span className="text-xs text-slate-400 font-medium">
            {sessions.length} record{sessions.length !== 1 ? 's' : ''}
          </span>
        </div>

        {sessions.length === 0 ? (
          cloudSyncStatus === 'syncing' && currentUser ? (
            <div className="text-center py-12 px-4 border border-dashed border-indigo-200 rounded-xl bg-white">
              <div className="w-10 h-10 rounded-lg bg-indigo-50 flex items-center justify-center mx-auto text-indigo-600 mb-3">
                <Loader2 className="w-5 h-5 animate-spin" />
              </div>
              <p className="font-bold text-slate-800 text-sm">Memuat daftar Split Bill dari Google Cloud...</p>
              <p className="text-xs text-slate-500 mt-1 max-w-xs mx-auto">
                Mengambil seluruh riwayat sesi untuk akun Google Anda. Mohon tunggu sebentar.
              </p>
            </div>
          ) : (
            <div className="text-center py-12 px-4 border border-dashed border-slate-200 rounded-xl bg-white">
              <div className="w-10 h-10 rounded-lg bg-indigo-50 flex items-center justify-center mx-auto text-indigo-600 mb-3">
                <Receipt className="w-5 h-5" />
              </div>
              <p className="font-bold text-slate-800 text-sm">No split bills yet</p>
              <p className="text-xs text-slate-500 mt-1 max-w-xs mx-auto">
                Start by tapping "Start New Split" above to scan receipts and compute exact shares.
              </p>
            </div>
          )
        ) : (
          <div className="space-y-2.5">
            {sessions.map((session) => {
              const sessionTotal = sessionTotals.get(session.id) ?? 0;
              const isToday =
                new Date(session.updatedAt).toDateString() === new Date().toDateString();

              return (
                <div
                  key={session.id}
                  className="bg-white hover:bg-slate-50/80 border border-slate-200 rounded-xl p-4 transition-colors flex items-center justify-between gap-3 group shadow-xs cursor-pointer"
                  onClick={() => onResumeSession(session)}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-slate-900 text-sm sm:text-base truncate">
                        {session.name || 'Untitled Split'}
                      </span>
                      {session.paymentHub?.isClosed ? (
                        <span className="inline-flex items-center gap-1 text-[10px] uppercase font-bold px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 border border-amber-200">
                          <Lock className="w-2.5 h-2.5" />
                          Ditutup
                        </span>
                      ) : isToday ? (
                        <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 border border-indigo-100">
                          Today
                        </span>
                      ) : (
                        <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-700">
                          Finalized
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                      <span className="flex items-center gap-1">
                        <Calendar className="w-3.5 h-3.5 text-slate-400" />
                        {session.date || new Date(session.createdAt).toLocaleDateString()}
                      </span>
                      <span>•</span>
                      <span className="flex items-center gap-1">
                        <Users className="w-3.5 h-3.5 text-slate-400" />
                        {session.members.length} members
                      </span>
                      <span>•</span>
                      <span>
                        {session.receipts.length} receipt{session.receipts.length !== 1 ? 's' : ''}
                      </span>
                    </div>

                    {/* Member pill preview */}
                    <div className="flex items-center gap-1 pt-0.5 overflow-hidden">
                      {session.members.slice(0, 4).map((m) => (
                        <span
                          key={m.id}
                          className="inline-flex items-center gap-1 text-[10px] font-medium px-2 py-0.5 rounded-md bg-slate-100 text-slate-700"
                        >
                          <span
                            className="w-1.5 h-1.5 rounded-full"
                            style={{ backgroundColor: m.color || '#4F46E5' }}
                          />
                          <span className="truncate max-w-[60px]">{m.name}</span>
                        </span>
                      ))}
                      {session.members.length > 4 && (
                        <span className="text-[10px] text-slate-400 font-medium">
                          +{session.members.length - 4} more
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="text-right shrink-0 flex flex-col items-end gap-1.5">
                    <div className="text-base sm:text-lg font-bold text-slate-900">
                      {formatCurrency(sessionTotal, session.currency)}
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleteError(null);
                          setSessionToDelete(session);
                        }}
                        className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors"
                        title="Delete bill"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>

                      <div className="p-1.5 text-slate-400 group-hover:text-indigo-600 transition-colors">
                        <ArrowRight className="w-4 h-4" />
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Delete Confirmation Modal (100% Reliable without window.confirm) */}
      {sessionToDelete && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full p-5 sm:p-6 shadow-xl border border-slate-200 space-y-4 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-start justify-between">
              <div className="w-10 h-10 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => {
                  setSessionToDelete(null);
                  setDeleteError(null);
                }}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 transition-colors disabled:opacity-50"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-1.5">
              <h3 className="text-base font-bold text-slate-900">Hapus Sesi Patungan?</h3>
              <p className="text-xs text-slate-500 leading-relaxed">
                Sesi <strong className="text-slate-800">"{sessionToDelete.name || 'Untitled Split'}"</strong> akan dihapus permanen dari riwayat perangkat dan cloud.
              </p>
              {sessionToDelete.paymentHub?.shareToken && (
                <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5 leading-relaxed">
                  Link Payment Hub yang terhubung juga akan dinonaktifkan permanen sehingga pengunjung tidak bisa mengakses tagihan ini lagi.
                </p>
              )}
              {deleteError && (
                <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-lg text-[11px] text-rose-800 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{deleteError}</span>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2 pt-2">
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => {
                  setSessionToDelete(null);
                  setDeleteError(null);
                }}
                className="flex-1 py-2.5 px-4 rounded-xl border border-slate-200 text-slate-700 text-xs font-semibold hover:bg-slate-50 transition-colors disabled:opacity-50"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={async () => {
                  const idToDelete = sessionToDelete.id;
                  setIsDeleting(true);
                  setDeleteError(null);
                  try {
                    await onDeleteSession(idToDelete);
                    setSessionToDelete(null);
                  } catch (err: any) {
                    setDeleteError(
                      err?.message || 'Gagal menonaktifkan Payment Hub atau menghapus tagihan.'
                    );
                  } finally {
                    setIsDeleting(false);
                  }
                }}
                className="flex-1 py-2.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 active:bg-rose-800 text-white text-xs font-semibold transition-colors shadow-sm inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
              >
                {isDeleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{isDeleting ? 'Menghapus...' : 'Ya, Hapus'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
