import { playSound, useErrorSound } from '../utils/sound';
import React, { useState } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import type { BillSession } from '../types';
import { Sheet } from './Sheet';

export const DeleteBillSheet: React.FC<{
  session: BillSession;
  onDelete: (sessionId: string) => Promise<void> | void;
  onClose: () => void;
}> = ({ session, onDelete, onClose }) => {
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useErrorSound(error);

  const confirm = async () => {
    setIsDeleting(true);
    setError(null);
    try {
      await onDelete(session.id);
      playSound('delete');
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Tagihan belum terhapus. Coba lagi.');
      setIsDeleting(false);
    }
  };

  return (
    <Sheet label="Hapus tagihan" role="alertdialog" width="max-w-sm" onClose={() => !isDeleting && onClose()}>
      <div className="space-y-3">
        <h2 className="text-xl font-semibold text-ink">Hapus tagihan ini?</h2>
        <p className="text-base text-ink-soft break-words">
          Tagihan <strong className="text-ink">"{session.name || 'Tanpa nama'}"</strong> akan dihapus permanen di semua
          perangkatmu.
        </p>
        {session.paymentHub?.shareToken && (
          <p className="text-sm text-warn bg-warn-soft rounded-2xl p-4">
            Link tagihannya juga mati, jadi temanmu tidak bisa membukanya lagi.
          </p>
        )}
        {error && (
          <div role="alert" className="p-4 bg-danger-soft rounded-2xl text-sm text-danger flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}
      </div>
      <div className="flex gap-2">
        <button
          type="button"
          disabled={isDeleting}
          onClick={onClose}
          className="flex-1 min-h-13 px-4 rounded-full bg-raised hover:bg-raised-2 text-ink text-base font-medium disabled:opacity-50"
        >
          Batal
        </button>
        <button
          type="button"
          disabled={isDeleting}
          onClick={confirm}
          className="flex-1 min-h-13 px-4 rounded-full bg-danger-strong hover:bg-danger text-white text-base font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-60"
        >
          {isDeleting && <Loader2 className="w-5 h-5 animate-spin" />}
          <span>{isDeleting ? 'Menghapus...' : 'Hapus'}</span>
        </button>
      </div>
    </Sheet>
  );
};
