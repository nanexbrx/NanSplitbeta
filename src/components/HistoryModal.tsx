import React, { useState, useMemo } from 'react';
import { X, Calendar, Users, Trash2, Receipt, AlertTriangle, Lock, Loader2, AlertCircle } from 'lucide-react';
import { BillSession } from '../types';
import { formatCurrency } from '../utils/currency';
import { calculateSessionBill } from '../services/calculationEngine';

interface HistoryModalProps {
  sessions: BillSession[];
  onSelectSession: (session: BillSession) => void;
  onDeleteSession: (sessionId: string) => Promise<void> | void;
  onClose: () => void;
}

export const HistoryModal: React.FC<HistoryModalProps> = ({
  sessions,
  onSelectSession,
  onDeleteSession,
  onClose,
}) => {
  const [sessionToDelete, setSessionToDelete] = useState<BillSession | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const sessionTotals = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of sessions) {
      map.set(s.id, calculateSessionBill(s, { skipQris: true }).grandTotal);
    }
    return map;
  }, [sessions]);

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl max-w-lg w-full p-5 sm:p-6 shadow-xl border border-slate-200 space-y-4 max-h-[85vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between pb-3 border-b border-slate-100 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-indigo-50 text-indigo-700 flex items-center justify-center">
              <Receipt className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-bold text-slate-900 text-base">Bill Splitting History</h2>
              <p className="text-xs text-slate-500">{sessions.length} saved sessions</p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* List */}
        <div className="overflow-y-auto space-y-2 flex-1 pr-1">
          {sessions.length === 0 ? (
            <div className="p-8 text-center text-slate-400 text-xs">No saved split bills yet.</div>
          ) : (
            sessions.map((session) => {
              const sessionTotal = sessionTotals.get(session.id) ?? 0;

              return (
                <div
                  key={session.id}
                  onClick={() => {
                    onSelectSession(session);
                    onClose();
                  }}
                  className="bg-white hover:bg-indigo-50/30 border border-slate-200 hover:border-indigo-300 rounded-lg p-3 transition-colors flex items-center justify-between gap-3 cursor-pointer group shadow-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-slate-900 text-sm truncate group-hover:text-indigo-600 transition-colors">
                        {session.name || 'Untitled Split'}
                      </span>
                      {session.paymentHub?.isClosed && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-200">
                          <Lock className="w-2.5 h-2.5" />
                          Ditutup
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 text-[11px] text-slate-500 mt-0.5">
                      <span className="flex items-center gap-1">
                        <Calendar className="w-3 h-3 text-slate-400" />
                        {session.date || new Date(session.createdAt).toLocaleDateString()}
                      </span>
                      <span className="text-slate-300">•</span>
                      <span className="flex items-center gap-1">
                        <Users className="w-3 h-3 text-slate-400" />
                        {session.members.length} members
                      </span>
                      <span className="text-slate-300">•</span>
                      <span>{session.receipts.length} receipt(s)</span>
                    </div>
                  </div>

                  <div className="text-right shrink-0 flex items-center gap-2">
                    <div className="text-sm font-bold text-slate-900">
                      {formatCurrency(sessionTotal, session.currency)}
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setDeleteError(null);
                        setSessionToDelete(session);
                      }}
                      className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md transition-colors"
                      title="Delete session"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Delete Confirmation in HistoryModal */}
        {sessionToDelete && (
          <div className="absolute inset-0 z-20 bg-slate-950/75 flex items-center justify-center p-4 rounded-2xl">
            <div className="bg-white rounded-xl max-w-xs w-full p-4 shadow-xl border border-slate-200 space-y-3">
              <div className="w-8 h-8 rounded-lg bg-rose-50 text-rose-600 flex items-center justify-center">
                <AlertTriangle className="w-4 h-4" />
              </div>
              <div className="space-y-1.5">
                <h4 className="font-bold text-slate-900 text-sm">Hapus Sesi?</h4>
                <p className="text-xs text-slate-500 mt-0.5">
                  "{sessionToDelete.name || 'Untitled Split'}" akan dihapus permanen.
                </p>
                {sessionToDelete.paymentHub?.shareToken && (
                  <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2 leading-relaxed">
                    Link Payment Hub yang terhubung juga akan dinonaktifkan permanen.
                  </p>
                )}
                {deleteError && (
                  <div className="p-2 bg-rose-50 border border-rose-200 rounded-lg text-[11px] text-rose-800 flex items-start gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0 mt-0.5" />
                    <span>{deleteError}</span>
                  </div>
                )}
              </div>
              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={() => {
                    setSessionToDelete(null);
                    setDeleteError(null);
                  }}
                  className="flex-1 py-1.5 px-3 border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={async () => {
                    const id = sessionToDelete.id;
                    setIsDeleting(true);
                    setDeleteError(null);
                    try {
                      await onDeleteSession(id);
                      setSessionToDelete(null);
                    } catch (err: any) {
                      setDeleteError(err?.message || 'Gagal menghapus tagihan.');
                    } finally {
                      setIsDeleting(false);
                    }
                  }}
                  className="flex-1 py-1.5 px-3 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
                >
                  {isDeleting && <Loader2 className="w-3 h-3 animate-spin" />}
                  <span>{isDeleting ? 'Menghapus...' : 'Hapus'}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
