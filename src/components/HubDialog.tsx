import React, { useEffect, useRef } from 'react';
import { LazyMotion, MotionConfig, domAnimation } from 'motion/react';
import * as m from 'motion/react-m';

interface HubDialogProps {
  label: string;
  onClose: () => void;
  children: React.ReactNode;
}

/** Dialog dengan animasi buka dan tutup. Bungkus pemakaiannya dengan AnimatePresence. */
export const HubDialog: React.FC<HubDialogProps> = ({ label, onClose, children }) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    panelRef.current?.focus({ preventScroll: true });
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('keydown', handleKey);
      opener?.focus?.({ preventScroll: true });
    };
  }, []);

  return (
    <LazyMotion features={domAnimation} strict>
      <MotionConfig reducedMotion="user">
        <m.div
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-3 sm:p-4 overscroll-contain"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1, transition: { duration: 0.2 } }}
          exit={{ opacity: 0, transition: { duration: 0.15 } }}
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          <m.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-label={label}
            tabIndex={-1}
            className="bg-surface rounded-3xl max-w-lg w-full p-4 sm:p-5 space-y-3 max-h-[92dvh] flex flex-col outline-none"
            initial={{ transform: 'translateY(16px) scale(0.97)' }}
            animate={{
              transform: 'translateY(0px) scale(1)',
              transition: { type: 'spring', duration: 0.35, bounce: 0.1 },
            }}
            exit={{
              transform: 'translateY(8px) scale(0.98)',
              transition: { duration: 0.15, ease: [0.23, 1, 0.32, 1] },
            }}
          >
            {children}
          </m.div>
        </m.div>
      </MotionConfig>
    </LazyMotion>
  );
};
