import React, { useRef, useState } from 'react';
import { Crown, MoreHorizontal, Trash2 } from 'lucide-react';
import { avatarColor } from '../utils/avatarColor';
import { playSound } from '../utils/sound';

/** Jarak geser untuk memicu aksi */
const COMMIT = 92;
/** Lebih dari batas ini, geseran jadi berat supaya tidak lepas terlalu jauh */
const MAX = 150;

/**
 * Baris anggota yang bisa digeser: ke kanan untuk menjadikannya penalang (Nalangin),
 * ke kiri untuk menghapus. Ketukan biasa membuka menu edit.
 */
export const SwipeMemberRow: React.FC<{
  name: string;
  color?: string;
  isPayer: boolean;
  itemCount: number;
  onOpen: () => void;
  onDelete: () => void;
  onSetPayer: () => void;
}> = ({ name, color, isPayer, itemCount, onOpen, onDelete, onSetPayer }) => {
  const [dx, setDx] = useState(0);
  const [snapping, setSnapping] = useState(false);
  const [removing, setRemoving] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; lock: null | 'h' | 'v'; moved: boolean; buzzed: boolean }>({
    x: 0,
    y: 0,
    lock: null,
    moved: false,
    buzzed: false,
  });

  // Geseran ke kanan (dx > 0) hanya untuk anggota yang belum menalangi
  const canPay = !isPayer;

  const resist = (raw: number): number => {
    const clampedDir = raw > 0 && !canPay ? Math.min(raw, COMMIT * 0.5) : raw;
    const sign = Math.sign(clampedDir);
    const abs = Math.abs(clampedDir);
    if (abs <= MAX) return clampedDir;
    return sign * (MAX + (abs - MAX) * 0.2);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (removing) return;
    drag.current = { x: e.clientX, y: e.clientY, lock: null, moved: false, buzzed: false };
    setSnapping(false);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (d.lock === 'v') return;
    const rawX = e.clientX - d.x;
    const rawY = e.clientY - d.y;
    if (d.lock === null) {
      if (Math.abs(rawX) < 6 && Math.abs(rawY) < 6) return;
      d.lock = Math.abs(rawX) > Math.abs(rawY) ? 'h' : 'v';
      if (d.lock === 'h') {
        try {
          (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
        } catch {}
      } else {
        return;
      }
    }
    d.moved = true;
    const next = resist(rawX);
    setDx(next);
    const past = Math.abs(next) >= COMMIT && (next < 0 || canPay);
    if (past && !d.buzzed) {
      d.buzzed = true;
      playSound('tap');
    } else if (!past && d.buzzed) {
      d.buzzed = false;
    }
  };

  const settle = (committed: 'delete' | 'pay' | null) => {
    setSnapping(true);
    if (committed === 'delete') {
      playSound('delete');
      setRemoving(true);
      setDx(-(rowRef.current?.offsetWidth || MAX * 3));
      window.setTimeout(onDelete, 190);
    } else if (committed === 'pay') {
      playSound('on');
      onSetPayer();
      setDx(0);
    } else {
      if (Math.abs(dx) > 4) playSound('back');
      setDx(0);
    }
  };

  const onPointerUp = () => {
    const d = drag.current;
    if (d.lock !== 'h') {
      drag.current.lock = null;
      return;
    }
    if (dx <= -COMMIT) settle('delete');
    else if (dx >= COMMIT && canPay) settle('pay');
    else settle(null);
    drag.current.lock = null;
  };

  const showLeft = dx > 0; // reveals Nalangin (left side)
  const showRight = dx < 0; // reveals Hapus (right side)
  const intensity = Math.min(1, Math.abs(dx) / COMMIT);

  return (
    <div
      ref={rowRef}
      className="relative overflow-hidden"
      style={{
        touchAction: 'pan-y',
        height: removing ? 0 : undefined,
        transition: removing ? 'height 190ms var(--ease-out)' : undefined,
      }}
    >
      {/* Aksi di belakang baris */}
      <div className="absolute inset-0 flex items-center justify-between" aria-hidden="true">
        <span
          className="h-full px-5 flex items-center gap-2 text-sm font-semibold text-warn bg-warn-soft"
          style={{ opacity: showLeft ? 1 : 0 }}
        >
          <Crown className="w-5 h-5 shrink-0" style={{ transform: `scale(${0.85 + intensity * 0.3})` }} />
          <span>Nalangin</span>
        </span>
        <span
          className="h-full px-5 flex items-center gap-2 text-sm font-semibold text-white bg-danger-strong ml-auto"
          style={{ opacity: showRight ? 1 : 0 }}
        >
          <span>Hapus</span>
          <Trash2 className="w-5 h-5 shrink-0" style={{ transform: `scale(${0.85 + intensity * 0.3})` }} />
        </span>
      </div>

      {/* Baris yang digeser */}
      <button
        type="button"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onClick={() => {
          if (!drag.current.moved) onOpen();
        }}
        className="relative w-full h-14 px-4 bg-surface text-left flex items-center gap-3 cursor-pointer select-none"
        style={{
          transform: `translateX(${dx}px)`,
          transition: snapping ? 'transform 220ms var(--ease-out)' : 'none',
          willChange: 'transform',
        }}
      >
        <span
          className="w-8 h-8 text-sm rounded-full flex items-center justify-center text-white font-semibold shrink-0"
          style={{ backgroundColor: avatarColor(color) }}
          aria-hidden="true"
        >
          {name.charAt(0).toUpperCase()}
        </span>
        <span className="flex-1 min-w-0 text-base font-medium text-ink truncate">{name}</span>
        <span className="text-sm text-muted whitespace-nowrap">
          {isPayer ? (
            <span className="text-warn font-medium">Nalangin</span>
          ) : itemCount > 0 ? (
            `${itemCount} menu`
          ) : null}
        </span>
        <MoreHorizontal className="w-5 h-5 text-muted shrink-0" aria-hidden="true" />
      </button>
    </div>
  );
};
