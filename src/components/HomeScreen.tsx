import React, { useMemo, useState } from 'react';
import { AlertTriangle, ChevronRight, ReceiptText } from 'lucide-react';
import { BillSession } from '../types';
import { getBillSummary, type BillSummary } from '../utils/billSummary';
import type { User as FirebaseUser } from 'firebase/auth';
import { BillCard } from './BillCard';
import { BillRow } from './BillRow';
import { DeleteBillSheet } from './DeleteBillSheet';
import { GoogleIcon } from './GoogleIcon';
import { SnapRow } from './SnapRow';
import { PerfProfiler } from '../utils/perfInstrumentation';
import { NoResults, SearchField } from './SearchList';
import { SEARCH_FROM, billMatchHint, billSearchText, useSearch } from '../utils/search';

interface HomeScreenProps {
  sessions: BillSession[];
  activeSession: BillSession | null;
  currentUser?: FirebaseUser | null;
  cloudSyncStatus?: 'synced' | 'syncing' | 'offline';
  cloudSyncError?: string | null;
  authNeedsRelogin?: boolean;
  onRetryCloudSync?: () => void;
  onLoginGoogle?: () => void;
  onResumeSession: (session: BillSession) => void;
  onDeleteSession: (sessionId: string) => Promise<void> | void;
  onOpenHistory: () => void;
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
  onResumeSession,
  onDeleteSession,
  onOpenHistory,
}) => {
  PerfProfiler.recordRender('HomeScreen');
  const [sessionToDelete, setSessionToDelete] = useState<BillSession | null>(null);

  const summaries = useMemo(() => {
    const t0 = performance.now();
    const map = new Map<string, BillSummary>();
    for (const s of sessions) {
      map.set(s.id, getBillSummary(s));
    }
    PerfProfiler.recordTiming('home_calc_all_sessions', performance.now() - t0, { count: sessions.length });
    return map;
  }, [sessions]);

  // Yang belum lunas tampil sebagai kartu, tagihan yang sedang dibuka paling depan
  const openBills = useMemo(() => {
    const unfinished = sessions.filter((s) => {
      const x = summaries.get(s.id)!;
      return !s.paymentHub?.isClosed && (x.memberCount === 0 || x.remaining > 0 || s.receipts.length === 0);
    });
    const draft = activeSession && !sessions.some((s) => s.id === activeSession.id) ? [activeSession] : [];
    const isActive = (s: BillSession) => Number(s.id === activeSession?.id);
    return [...draft, ...unfinished].sort((a, b) => isActive(b) - isActive(a)).slice(0, 8);
  }, [sessions, summaries, activeSession]);
  const recent = sessions.filter((s) => !openBills.some((o) => o.id === s.id)).slice(0, 5);
  const { query, setQuery, searching, shown: found } = useSearch(sessions, (s) => s.id, billSearchText);
  const isFirstLoad = sessions.length === 0 && cloudSyncStatus === 'syncing' && Boolean(currentUser);

  return (
    <div className="max-w-xl mx-auto px-4 pt-3 pb-nav space-y-8">
      {/* Akun yang sedang login, supaya langsung ketahuan kalau perangkat ini salah akun */}
      {currentUser?.email && !searching && (
        <p className="-mt-1 text-xs text-muted truncate">
          Masuk sebagai <span className="font-medium text-ink">{currentUser.email}</span>
        </p>
      )}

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

      {sessions.length >= SEARCH_FROM && (
        <SearchField value={query} onChange={setQuery} label="Cari tagihan, orang, atau menu" count={found.length} />
      )}

      {searching ? (
        found.length === 0 ? (
          <NoResults />
        ) : (
          <div className="bg-surface border border-line rounded-3xl divide-y divide-line overflow-hidden">
            {found.map((s) => (
              <BillRow
                key={s.id}
                session={s}
                summary={summaries.get(s.id)!}
                onOpen={() => onResumeSession(s)}
                onDelete={() => setSessionToDelete(s)}
                hint={billMatchHint(s, query)}
              />
            ))}
          </div>
        )
      ) : isFirstLoad ? (
        <div className="space-y-6" role="status">
          <span className="sr-only">Memuat tagihanmu...</span>
          <div className="skeleton h-56 rounded-3xl" />
          <div className="space-y-3">
            <div className="skeleton h-6 w-1/3 rounded-lg" />
            <div className="skeleton h-18 rounded-3xl" />
            <div className="skeleton h-18 rounded-3xl" />
          </div>
        </div>
      ) : openBills.length > 0 ? (
        <section className="space-y-3">
          <h1 className="text-2xl font-semibold tracking-tight text-ink">Belum lunas</h1>
          <SnapRow label="Tagihan yang belum lunas">
            {openBills.map((s) => {
              const summary = getBillSummary(s);
              return (
                <BillCard
                  key={s.id}
                  title={s.name || 'Tagihan baru'}
                  members={s.members}
                  paidCount={summary.paidCount}
                  memberCount={summary.memberCount}
                  remaining={summary.remaining}
                  total={summary.grandTotal}
                  currency={s.currency}
                  onOpen={() => onResumeSession(s)}
                />
              );
            })}
          </SnapRow>
        </section>
      ) : sessions.length === 0 ? (
        <section className="bg-card text-white rounded-3xl p-6 pb-7 space-y-10">
          <ReceiptText className="w-10 h-10" strokeWidth={1.5} aria-hidden="true" />
          <div>
            <h1 className="text-2xl font-semibold">Belum ada tagihan</h1>
            <p className="mt-2 text-base text-on-card">
              Foto struknya, pilih siapa pesan apa, lalu kirim tagihannya ke teman.
            </p>
          </div>
        </section>
      ) : (
        <section className="bg-card text-white rounded-3xl p-6">
          <h1 className="text-2xl font-semibold">Semua sudah lunas</h1>
          <p className="mt-1 text-base text-on-card">Tidak ada yang perlu ditagih.</p>
        </section>
      )}

      {!searching && recent.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-semibold text-ink">Terakhir</h2>
            <button
              type="button"
              onClick={onOpenHistory}
              className="px-3 -mr-3 rounded-full text-sm font-semibold text-brand-ink hover:bg-brand-soft flex items-center gap-0.5"
            >
              Semua
              <ChevronRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
          <div className="bg-surface border border-line rounded-3xl divide-y divide-line overflow-hidden">
            {recent.map((s) => (
              <BillRow
                key={s.id}
                session={s}
                summary={summaries.get(s.id)!}
                onOpen={() => onResumeSession(s)}
                onDelete={() => setSessionToDelete(s)}
              />
            ))}
          </div>
        </section>
      )}

      {!searching && !currentUser && onLoginGoogle && (
        <section className="bg-surface border border-line rounded-3xl p-5 space-y-4">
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

      {sessionToDelete && (
        <DeleteBillSheet session={sessionToDelete} onDelete={onDeleteSession} onClose={() => setSessionToDelete(null)} />
      )}
    </div>
  );
});
