import React, { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { animate } from 'motion/mini';
import { spring } from 'motion';
import { playSound } from '../utils/sound';

interface SheetProps {
  /** Nama dialog untuk pembaca layar */
  label: string;
  onClose: () => void;
  children: React.ReactNode;
  /** Kelas untuk isi. Isinya bergulir sendiri kecuali diganti di sini. */
  className?: string;
  /** Lebar maksimal di layar besar */
  width?: string;
  role?: 'dialog' | 'alertdialog';
}

const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Sheet yang sedang terbuka, yang paling atas di akhir */
const openSheets: HTMLElement[] = [];

/** Hanya sheet teratas yang bisa disentuh. Halaman di belakangnya dikunci. */
function refreshInert() {
  const page = document.getElementById('root');
  if (page) page.inert = openSheets.length > 0;
  openSheets.forEach((el, i) => {
    el.inert = i < openSheets.length - 1;
  });
}

/** Animasi menutup memakai salinan, jadi pemanggil cukup berhenti merender sheet-nya. */
function playExit(root: HTMLElement, scrolls: [number, number][]) {
  const ghost = root.cloneNode(true) as HTMLElement;
  ghost.removeAttribute('data-sheet');
  ghost.setAttribute('data-closing', '');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.inert = true;
  ghost.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
  ghost.querySelectorAll('[role]').forEach((el) => el.removeAttribute('role'));
  const sources = root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLCanvasElement>('input, textarea, canvas');
  ghost.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLCanvasElement>('input, textarea, canvas').forEach((el, i) => {
    const source = sources[i];
    if (el instanceof HTMLCanvasElement) {
      if (source instanceof HTMLCanvasElement && source.width > 0) el.getContext('2d')?.drawImage(source, 0, 0);
    } else if (el.type !== 'file' && !(source instanceof HTMLCanvasElement)) {
      el.value = source.value;
    }
  });
  document.body.appendChild(ghost);
  const nodes = ghost.querySelectorAll('*');
  scrolls.forEach(([index, top]) => {
    if (nodes[index]) nodes[index].scrollTop = top;
  });
  window.setTimeout(() => ghost.remove(), 300);
}

/**
 * Lembar dari bawah layar. Bisa ditarik turun untuk menutup.
 * Di layar lebar tampil sebagai dialog di tengah.
 */
export const Sheet: React.FC<SheetProps> = ({
  label,
  onClose,
  children,
  className = 'p-5 pt-2 sm:p-6 space-y-5 overflow-y-auto',
  width = 'max-w-lg',
  role = 'dialog',
}) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useLayoutEffect(() => {
    const root = rootRef.current;
    const panel = panelRef.current;
    if (!root || !panel) return;

    const opener = document.activeElement as HTMLElement | null;
    openSheets.push(root);
    refreshInert();
    playSound('sheetOpen');
    if (!root.contains(document.activeElement)) panel.focus({ preventScroll: true });

    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && openSheets[openSheets.length - 1] === root) onCloseRef.current();
    };
    window.addEventListener('keydown', handleKey);

    // Keyboard iPhone menutupi bagian bawah layar tanpa mengubah ukuran halaman
    const view = window.visualViewport;
    const fitKeyboard = () => {
      if (!view) return;
      const hidden = Math.max(0, window.innerHeight - view.height - view.offsetTop);
      root.style.setProperty('--keyboard', `${hidden > 80 ? Math.round(hidden) : 0}px`);
    };
    view?.addEventListener('resize', fitKeyboard);

    // ---- Tarik turun untuk menutup ----
    let start: { x: number; y: number } | null = null;
    let dragging = false;
    let offset = 0;
    let last = { y: 0, t: 0, v: 0 };
    let settle: { stop: () => void } | null = null;

    const setOffset = (y: number) => {
      offset = y;
      panel.style.transform = y ? `translateY(${y}px)` : '';
      root.style.setProperty('--open', String(Math.max(0, 1 - Math.max(0, y) / panel.offsetHeight)));
    };
    const springBack = (velocity: number) => {
      const from = offset;
      if (from > 24) playSound('slide');
      setOffset(0);
      if (from && !calm()) {
        settle = animate(
          panel,
          { transform: [`translateY(${from}px)`, 'translateY(0px)'] },
          { type: spring, duration: 0.4, bounce: 0.12, velocity: velocity * 1000 }
        );
      }
    };
    const handleStart = (e: TouchEvent) => {
      const target = e.target as HTMLElement;
      if (e.touches.length !== 1 || target.closest('[data-no-drag], input[type="range"]')) {
        start = null;
        return;
      }
      for (let el: HTMLElement | null = target; el && el !== panel; el = el.parentElement) {
        if (el.scrollTop > 0) {
          start = null;
          return;
        }
      }
      settle?.stop();
      const touch = e.touches[0];
      start = { x: touch.clientX, y: touch.clientY };
      last = { y: touch.clientY, t: e.timeStamp, v: 0 };
      dragging = false;
    };
    const handleMove = (e: TouchEvent) => {
      if (!start) return;
      const touch = e.touches[0];
      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;
      if (!dragging) {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
        if (dy <= 0 || Math.abs(dx) > dy) {
          start = null;
          return;
        }
        dragging = true;
        start.y = touch.clientY;
        panel.style.animation = 'none';
      }
      if (e.cancelable) e.preventDefault();
      const dt = Math.max(1, e.timeStamp - last.t);
      last = { y: touch.clientY, t: e.timeStamp, v: 0.6 * ((touch.clientY - last.y) / dt) + 0.4 * last.v };
      const y = touch.clientY - start.y;
      setOffset(y > 0 ? y : y / 6);
    };
    const handleEnd = (e: TouchEvent) => {
      if (!dragging) {
        start = null;
        return;
      }
      start = null;
      dragging = false;
      const velocity = e.timeStamp - last.t > 80 ? 0 : last.v;
      if (e.type === 'touchend' && (velocity > 0.5 || (offset > panel.offsetHeight * 0.35 && velocity > -0.2))) {
        onCloseRef.current();
        // Masih terbuka berarti pemanggil menolak menutup, misalnya karena sedang menyimpan
        window.setTimeout(() => {
          if (root.isConnected) springBack(0);
        }, 60);
      } else {
        springBack(velocity);
      }
    };
    panel.addEventListener('touchstart', handleStart, { passive: true });
    panel.addEventListener('touchmove', handleMove, { passive: false });
    panel.addEventListener('touchend', handleEnd);
    panel.addEventListener('touchcancel', handleEnd);

    return () => {
      window.removeEventListener('keydown', handleKey);
      view?.removeEventListener('resize', fitKeyboard);
      panel.removeEventListener('touchstart', handleStart);
      panel.removeEventListener('touchmove', handleMove);
      panel.removeEventListener('touchend', handleEnd);
      panel.removeEventListener('touchcancel', handleEnd);
      const index = openSheets.indexOf(root);
      if (index >= 0) openSheets.splice(index, 1);
      refreshInert();
      const scrolls: [number, number][] = [];
      root.querySelectorAll('*').forEach((el, i) => {
        if (el.scrollTop > 0) scrolls.push([i, el.scrollTop]);
      });
      queueMicrotask(() => {
        // StrictMode memasang ulang elemen yang sama, itu bukan menutup
        if (root.isConnected) return;
        playExit(root, scrolls);
        playSound('sheetClose');
        if (opener?.isConnected) opener.focus({ preventScroll: true });
      });
    };
  }, []);

  const sheet = (
    <div ref={rootRef} data-sheet="" className="sheet">
      <div className="sheet-scrim" onClick={onClose} />
      <div
        ref={panelRef}
        role={role}
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className={`sheet-panel ${width}`}
      >
        <div className="sheet-handle" aria-hidden="true" />
        <div className={`min-h-0 flex-1 overscroll-contain ${className}`}>{children}</div>
      </div>
    </div>
  );

  return typeof document === 'undefined' ? sheet : createPortal(sheet, document.body);
};
