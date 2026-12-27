import { useErrorSound } from '../utils/sound';
import React, { useEffect, useState } from 'react';
import { Link2, AlertCircle, ArrowRight } from 'lucide-react';
import { Logo } from './Logo';
import { openHubCurtain } from '../utils/hubCurtain';
import { extractHubRouteParamsFromInput } from '../utils/hubRoute';

interface PublicHubPortalProps {
  onOpenToken: (token: string, payerKey?: string | null, memberId?: string | null) => void;
}

export const PublicHubPortal: React.FC<PublicHubPortalProps> = ({ onOpenToken }) => {
  const [rawInput, setRawInput] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  useErrorSound(errorMsg);

  useEffect(openHubCurtain, []);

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
    <div className="min-h-dvh bg-base text-ink flex flex-col">
      <header className="max-w-xl w-full mx-auto px-4 h-14 flex items-center gap-2.5">
        <Logo />
        <span className="font-semibold text-base tracking-tight text-ink">NanSplit</span>
      </header>

      <main className="hub-main flex-1 flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-surface border border-line rounded-3xl p-6 space-y-5">
          <div className="space-y-1.5">
            <div className="w-11 h-11 rounded-2xl bg-brand-soft border border-brand-line flex items-center justify-center text-brand-ink">
              <Link2 className="w-5 h-5" />
            </div>
            <h1 className="text-2xl font-semibold text-ink pt-1">
              Buka tagihanmu
            </h1>
            <p className="text-base text-muted">
              Tempel link dari temanmu untuk melihat tagihan dan membayar.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-3">
            <div className="space-y-1.5">
              <label htmlFor="hub-token-input" className="block text-sm text-ink-soft">
                Link tagihan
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
                className="w-full h-13 px-5 text-base bg-surface border border-line rounded-full focus:outline-none focus:ring-2 focus:ring-brand focus:border-brand text-ink"
              />
            </div>

            {errorMsg && (
              <div className="p-3 rounded-xl bg-danger-soft border border-danger-line text-danger text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            <button
              type="submit"
              className="w-full min-h-13 px-4 bg-brand hover:bg-card text-white text-base font-semibold rounded-full transition-colors flex items-center justify-center gap-2"
            >
              <span>Buka tagihan</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>

          <div className="pt-3 border-t border-line text-sm text-muted">
            Belum punya link? Minta ke teman yang membuat tagihannya.
          </div>
        </div>
      </main>
    </div>
  );
};
