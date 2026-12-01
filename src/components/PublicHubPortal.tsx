import React, { useState } from 'react';
import { Receipt as ReceiptIcon, Link2, AlertCircle, ArrowRight } from 'lucide-react';
import { extractHubRouteParamsFromInput } from '../utils/hubRoute';

interface PublicHubPortalProps {
  onOpenToken: (token: string, payerKey?: string | null, memberId?: string | null) => void;
}

export const PublicHubPortal: React.FC<PublicHubPortalProps> = ({ onOpenToken }) => {
  const [rawInput, setRawInput] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const { shareToken, payerKey, memberId } = extractHubRouteParamsFromInput(rawInput);
    if (!shareToken) {
      setErrorMsg('Tempel link Payment Hub atau kode token tagihan dari pemilik sesi.');
      return;
    }
    if (!/^[A-Za-z0-9_-]{32,64}$/.test(shareToken)) {
      setErrorMsg('Format link atau token Payment Hub tidak valid. Pastikan seluruh link tersalin dengan benar.');
      return;
    }
    setErrorMsg(null);
    onOpenToken(shareToken, payerKey, memberId);
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-900 flex flex-col">
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-3xl mx-auto px-4 h-14 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 bg-indigo-600 rounded-lg flex items-center justify-center text-white">
              <ReceiptIcon className="w-4 h-4" />
            </div>
            <div className="flex items-center gap-1.5">
              <span className="font-bold text-sm tracking-tight text-slate-900">
                Nan<span className="text-indigo-600">Split</span>
              </span>
              <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-100">
                Payment Hub
              </span>
            </div>
          </div>
          <span className="text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-full">
            Tanpa Login Google
          </span>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-5">
          <div className="space-y-1.5">
            <div className="w-11 h-11 rounded-2xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600">
              <Link2 className="w-5 h-5" />
            </div>
            <h1 className="text-lg font-extrabold text-slate-900 pt-1">
              Buka Payment Hub Tagihan
            </h1>
            <p className="text-xs text-slate-600 leading-relaxed">
              Halaman ini khusus untuk melihat rincian tagihan, memilih nama Anda, menyalin rekening/QRIS, dan mengirim bukti transfer secara langsung tanpa perlu login Google.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-3">
            <div className="space-y-1.5">
              <label htmlFor="hub-token-input" className="block text-xs font-bold text-slate-700">
                Link Payment Hub atau Token Tagihan
              </label>
              <input
                id="hub-token-input"
                type="text"
                value={rawInput}
                onChange={(e) => {
                  setRawInput(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                placeholder="https://nansplitbeta.vercel.app/?hub=..."
                className="w-full px-3.5 py-2.5 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 text-slate-900"
              />
            </div>

            {errorMsg && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            <button
              type="submit"
              className="w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl transition-colors flex items-center justify-center gap-2"
            >
              <span>Buka Rincian Tagihan</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>

          <div className="pt-3 border-t border-slate-100 text-[11px] text-slate-500 leading-relaxed">
            Minta tautan <span className="font-mono text-slate-700">/?hub=...</span> dari pembuat SplitBill jika Anda belum memilikinya.
          </div>
        </div>
      </main>
    </div>
  );
};
