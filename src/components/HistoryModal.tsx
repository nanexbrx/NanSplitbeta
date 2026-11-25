import React, { useState } from 'react';
import { X, Calendar, Users, ArrowRight, Trash2, Receipt, AlertTriangle } from 'lucide-react';
import { BillSession } from '../types';
import { formatCurrency } from '../utils/currency';
import { calculateSessionBill } from '../services/calculationEngine';

interface HistoryModalProps {
  sessions: BillSession[];
  onSelectSession: (session: BillSession) => void;
  onDeleteSession: (sessionId: string) => void;
  onClose: () => void;
}

export const HistoryModal: React.FC<HistoryModalProps> = ({
  sessions,
  onSelectSession,
  onDeleteSession,
  onClose,
}) => {
  const [sessionToDelete, setSessionToDelete] = useState<BillSession | null>(null);
  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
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
              const calc = calculateSessionBill(session);

              return (
                <div
                  key={session.id}
                  onClick={() => {
                    onSelectSession(session);
                    onClose();
                  }}
                  className="bg-white hover:bg-indigo-50/30 border border-slate-200 hover:border-indigo-300 rounded-lg p-3 transition-all flex items-center justify-between gap-3 cursor-pointer group shadow-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-bold text-slate-900 text-sm truncate group-hover:text-indigo-600 transition-colors">
                      {session.name || 'Untitled Split'}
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
                      {formatCurrency(calc.grandTotal, session.currency)}
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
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
          <div className="absolute inset-0 z-20 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4 rounded-2xl">
            <div className="bg-white rounded-xl max-w-xs w-full p-4 shadow-xl border border-slate-200 space-y-3">
              <div className="w-8 h-8 rounded-lg bg-rose-50 text-rose-600 flex items-center justify-center">
                <AlertTriangle className="w-4 h-4" />
              </div>
              <div>
                <h4 className="font-bold text-slate-900 text-sm">Hapus Sesi?</h4>
                <p className="text-xs text-slate-500 mt-0.5">
                  "{sessionToDelete.name || 'Untitled Split'}" akan dihapus permanen.
                </p>
              </div>
              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setSessionToDelete(null)}
                  className="flex-1 py-1.5 px-3 border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const id = sessionToDelete.id;
                    setSessionToDelete(null);
                    onDeleteSession(id);
                  }}
                  className="flex-1 py-1.5 px-3 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-semibold"
                >
                  Hapus
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
