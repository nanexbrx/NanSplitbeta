import React, { useState, useMemo } from 'react';
import {
  Plus,
  Trash2,
  AlertTriangle,
  X,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import { BillSession } from '../types';
import { formatCurrency } from '../utils/currency';
import { calculateSessionBill } from '../services/calculationEngine';
import type { User as FirebaseUser } from 'firebase/auth';
import { BillCard } from './BillCard';
import { BottomBar, barPrimaryClass, barSecondaryClass } from './BottomBar';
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

interface SessionBillSummary {
  grandTotal: number;
  /** Jumlah tagihan anggota yang belum lunas */
  remaining: number;
  paidCount: number;
  memberCount: number;
}

const sessionBillCalcCache = new WeakMap<
  BillSession,
  { sig: string; summary: SessionBillSummary }
>();

function getCachedSessionSummary(s: BillSession): SessionBillSummary {
  const sig = `${s.updatedAt || 0}:${s.receipts?.length || 0}:${s.members?.length || 0}`;
  const cached = sessionBillCalcCache.get(s);
  if (cached && cached.sig === sig) {
    return cached.summary;
  }
  const calc = calculateSessionBill(s, { skipQris: true });
  const unpaid = calc.members.filter((m) => m.paymentStatus !== 'manually_paid');
  const summary = {
    grandTotal: calc.grandTotal,
    remaining: unpaid.reduce((sum, m) => sum + m.finalTotal, 0),
    paidCount: calc.members.length - unpaid.length,
    memberCount: calc.members.length,
  };
  sessionBillCalcCache.set(s, { sig, summary });
  return summary;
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

  const { summaries, totalVolume } = useMemo(() => {
    const t0 = performance.now();
    const map = new Map<string, SessionBillSummary>();
    let volume = 0;
    for (const s of sessions) {
      const summary = getCachedSessionSummary(s);
      map.set(s.id, summary);
      volume += summary.grandTotal;
    }
    PerfProfiler.recordTiming('home_calc_all_sessions', performance.now() - t0, { count: sessions.length });
    return { summaries: map, totalVolume: volume };
  }, [sessions]);

  // Kartu merah: tagihan yang sedang dibuka, kalau tidak ada yang belum lunas, kalau tidak ada yang terbaru
  const featured =
    activeSession ??
    sessions.find((s) => !s.paymentHub?.isClosed && (summaries.get(s.id)?.remaining ?? 0) > 0) ??
    sessions[0] ??
    null;
  const featuredSummary = featured
    ? summaries.get(featured.id) ?? getCachedSessionSummary(featured)
    : null;
  const otherSessions = sessions.filter((s) => s.id !== featured?.id);

  const openDelete = (e: React.MouseEvent, session: BillSession) => {
    e.stopPropagation();
    setDeleteError(null);
    setSessionToDelete(session);
  };

  return (
    <div className="max-w-xl mx-auto px-4 pt-5 pb-28 space-y-8">
      {/* Cloud Sync Error / Token Refresh Notice (never wipes local bill data) */}
      {(authNeedsRelogin || cloudSyncError) && (
        <div className="bg-warn-soft rounded-3xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-warn shrink-0 mt-0.5" />
            <div>
              <h3 className="font-extrabold text-warn text-base">
                {authNeedsRelogin
                  ? 'Login Google perlu diperbarui'
                  : 'Belum tersimpan ke cloud'}
              </h3>
              <p className="text-sm text-warn mt-0.5 leading-relaxed">
                {cloudSyncError ||
                  'Koneksi sedang terganggu. Tagihanmu tetap aman di perangkat ini.'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onRetryCloudSync && (
              <button
                type="button"
                onClick={onRetryCloudSync}
                disabled={cloudSyncStatus === 'syncing'}
                className="px-3.5 py-2 bg-warn-strong hover:bg-warn-strong disabled:opacity-60 text-white font-bold rounded-full text-xs transition-colors"
              >
                {cloudSyncStatus === 'syncing' ? 'Menyinkronkan...' : 'Sinkronkan Ulang'}
              </button>
            )}
            {authNeedsRelogin && onLoginGoogle && (
              <button
                type="button"
                onClick={onLoginGoogle}
                className="px-3.5 py-2 bg-surface hover:bg-warn-soft text-warn border border-warn-line font-bold rounded-xl text-xs transition-colors"
              >
                Masuk Ulang Google
              </button>
            )}
          </div>
        </div>
      )}

      {featured && featuredSummary ? (
        <BillCard
          title={featured.name || 'Tagihan baru'}
          paidCount={featuredSummary.paidCount}
          memberCount={featuredSummary.memberCount}
          remaining={featuredSummary.remaining}
          total={featuredSummary.grandTotal}
          currency={featured.currency}
          action={
            sessions.some((s) => s.id === featured.id) ? (
              <button
                type="button"
                onClick={(e) => openDelete(e, featured)}
                className="w-11 h-11 -mr-2 shrink-0 rounded-full hover:bg-white/15 text-on-card flex items-center justify-center transition-colors"
                aria-label={`Hapus ${featured.name || 'tagihan'}`}
              >
                <Trash2 className="w-5 h-5" />
              </button>
            ) : null
          }
        >
          <button
            id="home-resume-active-btn"
            type="button"
            onClick={() => onResumeSession(featured)}
            className="mt-5 w-full min-h-13 rounded-full bg-white hover:bg-on-card text-card-ink text-base font-semibold transition-colors"
          >
            Buka tagihan
          </button>
        </BillCard>
      ) : cloudSyncStatus === 'syncing' && currentUser ? (
        <div className="bg-surface rounded-3xl p-8 text-center" role="status">
          <Loader2 className="w-6 h-6 animate-spin mx-auto text-muted" />
          <p className="mt-3 text-base text-ink">Memuat tagihanmu...</p>
        </div>
      ) : (
        <section className="bg-card text-white rounded-3xl p-6">
          <h1 className="text-2xl font-semibold">Belum ada tagihan</h1>
          <p className="mt-2 text-base text-on-card">
            Foto struknya, pilih siapa pesan apa, lalu kirim tagihan ke teman-temanmu.
          </p>
        </section>
      )}

      {otherSessions.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="text-xl font-semibold text-ink">Tagihan lain</h2>
            <span className="text-sm text-muted">
              {sessions.length} tagihan, {formatCurrency(totalVolume, 'IDR')}
            </span>
          </div>
          <div className="bg-surface rounded-3xl overflow-hidden divide-y divide-line">
            {otherSessions.map((session) => {
              const summary = summaries.get(session.id)!;
              const paid = summary.memberCount > 0 && summary.paidCount >= summary.memberCount;
              return (
                <div key={session.id} className="flex items-center hover:bg-raised transition-colors">
                  <button
                    type="button"
                    onClick={() => onResumeSession(session)}
                    className="flex-1 min-w-0 min-h-18 pl-4 py-3 text-left flex items-center gap-3 cursor-pointer"
                  >
                    <span className="flex-1 min-w-0">
                      <span className="block text-base font-medium text-ink truncate">
                        {session.name || 'Tanpa nama'}
                      </span>
                      <span className="block text-sm text-muted truncate">
                        {session.paymentHub?.isClosed ? (
                          'Ditutup'
                        ) : paid ? (
                          <span className="text-success">Lunas</span>
                        ) : (
                          `${summary.paidCount} dari ${summary.memberCount} sudah bayar`
                        )}
                        {' · '}
                        {session.date || new Date(session.createdAt).toLocaleDateString('id-ID')}
                      </span>
                    </span>
                    <span className="text-base text-ink whitespace-nowrap">
                      {formatCurrency(summary.grandTotal, session.currency)}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => openDelete(e, session)}
                    className="w-11 h-11 mx-1 shrink-0 rounded-full text-muted hover:text-danger flex items-center justify-center transition-colors"
                    aria-label={`Hapus ${session.name || 'tagihan'}`}
                  >
                    <Trash2 className="w-5 h-5" />
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {!currentUser && onLoginGoogle && (
        <section className="bg-surface rounded-3xl p-5 space-y-4">
          <div>
            <h2 className="text-base font-semibold text-ink">Simpan ke akun Google</h2>
            <p className="text-sm text-muted">
              Supaya tagihan dan rekeningmu bisa dibuka di perangkat lain.
            </p>
          </div>
          <button
            type="button"
            onClick={onLoginGoogle}
            className="w-full px-4 bg-raised hover:bg-raised-2 text-ink text-base font-medium rounded-full flex items-center justify-center gap-2 transition-colors"
          >
            <GoogleIcon />
            <span>Login Google</span>
          </button>
        </section>
      )}

      <BottomBar>
        <div className="flex gap-2">
          <button id="home-primary-new-split" type="button" onClick={onNewSplit} className={barPrimaryClass}>
            <Plus className="w-5 h-5" />
            <span>Tagihan baru</span>
          </button>
          <button id="home-qris-status-btn" type="button" onClick={onOpenQrisSettings} className={barSecondaryClass}>
            <span>Rekening</span>
          </button>
        </div>
      </BottomBar>

      {/* Delete Confirmation Modal (100% Reliable without window.confirm) */}
      {sessionToDelete && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-surface rounded-2xl max-w-sm w-full p-5 sm:p-6 shadow-xl space-y-4 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-start justify-between">
              <div className="w-10 h-10 rounded-xl bg-danger-soft text-danger flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => {
                  setSessionToDelete(null);
                  setDeleteError(null);
                }}
                className="p-1.5 text-muted hover:text-ink-soft rounded-lg hover:bg-raised-2 transition-colors disabled:opacity-50"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-1.5">
              <h3 className="text-base font-bold text-ink">Hapus tagihan ini?</h3>
              <p className="text-xs text-muted leading-relaxed">
                Tagihan <strong className="text-ink">"{sessionToDelete.name || 'Tanpa nama'}"</strong> akan dihapus permanen dari perangkat ini dan cloud.
              </p>
              {sessionToDelete.paymentHub?.shareToken && (
                <p className="text-xs text-warn bg-warn-soft border border-warn-line rounded-lg p-2.5 leading-relaxed">
                  Link Payment Hub-nya juga mati, jadi temanmu tidak bisa membukanya lagi.
                </p>
              )}
              {deleteError && (
                <div className="p-2.5 bg-danger-soft border border-danger-line rounded-lg text-xs text-danger flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-danger shrink-0 mt-0.5" />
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
                className="flex-1 py-2.5 px-4 rounded-xl border border-line text-ink-soft text-xs font-semibold hover:bg-raised transition-colors disabled:opacity-50"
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
                className="flex-1 py-2.5 px-4 rounded-full bg-danger-strong hover:bg-danger-strong active:bg-danger-strong text-white text-xs font-semibold transition-colors inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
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
