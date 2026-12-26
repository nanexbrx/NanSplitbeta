import React from 'react';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { BottomBar, barPrimaryClass } from './BottomBar';

/** Bar bawah untuk langkah-langkah membuat tagihan: tombol kembali dan satu tombol lanjut. */
export const StepBar: React.FC<{
  onBack: () => void;
  backLabel?: string;
  nextLabel: string;
  nextId?: string;
  onNext?: () => void;
  /** Id form kalau tombol lanjutnya mengirim form */
  form?: string;
  disabled?: boolean;
  extra?: React.ReactNode;
}> = ({ onBack, backLabel = 'Kembali', nextLabel, nextId, onNext, form, disabled, extra }) => (
  <BottomBar>
    <div className="flex items-center gap-2">
      <button
        type="button"
        onClick={onBack}
        aria-label={backLabel}
        className="w-13 h-13 shrink-0 rounded-full bg-raised hover:bg-raised-2 text-ink flex items-center justify-center cursor-pointer"
      >
        <ArrowLeft className="w-5 h-5" />
      </button>
      {extra}
      <button
        id={nextId}
        type={form ? 'submit' : 'button'}
        form={form}
        onClick={onNext}
        disabled={disabled}
        className={barPrimaryClass}
      >
        <span>{nextLabel}</span>
        <ArrowRight className="w-5 h-5" />
      </button>
    </div>
  </BottomBar>
);
