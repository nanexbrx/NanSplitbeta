import React, { useState } from 'react';
import { Receipt } from 'lucide-react';
import type { BillSession } from '../types';
import { getBillSummary } from '../utils/billSummary';
import { BillRow } from './BillRow';
import { DeleteBillSheet } from './DeleteBillSheet';
import { NoResults, SearchField } from './SearchList';
import { SEARCH_FROM, billMatchHint, billSearchText, useSearch } from '../utils/search';

const monthOf = (s: BillSession) => {
  const date = new Date(`${s.date}T00:00:00`);
  const valid = Number.isNaN(date.getTime()) ? new Date(s.createdAt) : date;
  return valid.toLocaleDateString('id-ID', { month: 'long', year: 'numeric' });
};

export const HistoryScreen: React.FC<{
  sessions: BillSession[];
  onOpen: (session: BillSession) => void;
  onDelete: (sessionId: string) => Promise<void> | void;
}> = ({ sessions, onOpen, onDelete }) => {
  const [toDelete, setToDelete] = useState<BillSession | null>(null);
  const [filter, setFilter] = useState<'all' | 'open' | 'done'>('all');

  const isDone = (s: BillSession) => {
    const x = getBillSummary(s);
    return Boolean(s.paymentHub?.isClosed) || (x.memberCount > 0 && x.paidCount >= x.memberCount);
  };
  const { query, setQuery, searching, shown: found } = useSearch(sessions, (s) => s.id, billSearchText);
  const shown = found.filter((s) => filter === 'all' || isDone(s) === (filter === 'done'));
  const months = new Map<string, BillSession[]>();
  for (const s of shown) months.set(monthOf(s), [...(months.get(monthOf(s)) ?? []), s]);

  return (
    <div className="max-w-xl mx-auto px-4 pt-3 pb-nav space-y-6">
      <h1 className="text-2xl font-semibold tracking-tight text-ink">Riwayat</h1>
      {sessions.length >= SEARCH_FROM && (
        <SearchField value={query} onChange={setQuery} label="Cari tagihan, orang, atau menu" count={shown.length} />
      )}
      <div role="group" aria-label="Saring tagihan" className="flex gap-2">
        {([['all', 'Semua'], ['open', 'Belum lunas'], ['done', 'Selesai']] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
            className={`px-4 rounded-full text-sm font-medium cursor-pointer ${
              filter === key ? 'bg-ink text-white' : 'bg-raised hover:bg-raised-2 text-ink-soft'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {searching && shown.length === 0 ? (
        <NoResults />
      ) : shown.length === 0 ? (
        <div className="py-16 text-center space-y-3">
          <Receipt className="w-10 h-10 mx-auto text-muted" strokeWidth={1.5} aria-hidden="true" />
          <p className="text-base text-muted">{sessions.length === 0 ? 'Belum ada tagihan.' : 'Tidak ada tagihan di sini.'}</p>
        </div>
      ) : (
        <div key={filter} className="rise-in space-y-6">
          {[...months].map(([month, list]) => (
            <section key={month} className="space-y-2">
              <h2 className="text-sm font-medium text-muted">{month}</h2>
              <div className="bg-surface border border-line rounded-3xl divide-y divide-line overflow-hidden">
                {list.map((s) => (
                  <BillRow key={s.id} session={s} summary={getBillSummary(s)} onOpen={() => onOpen(s)} onDelete={() => setToDelete(s)} hint={searching ? billMatchHint(s, query) : undefined} />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
      {toDelete && <DeleteBillSheet session={toDelete} onDelete={onDelete} onClose={() => setToDelete(null)} />}
    </div>
  );
};
