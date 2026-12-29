import React, { useRef, useState } from 'react';
import { Crown, MoreHorizontal, Trash2 } from 'lucide-react';
import { avatarColor } from '../utils/avatarColor';
import { playSound } from '../utils/sound';

/** Lebar panel aksi yang terbuka */
const PANEL = 116;
/** Geser sejauh ini untuk membuka panel */
const OPEN_AT = 46;
/** Lebih dari ini, geseran jadi berat */
const MAX = PANEL + 28;

/**
 * Baris anggota yang bisa digeser untuk MEMUNCULKAN tombol aksi, bukan langsung melakukannya.
 * Geser ke kanan membuka tombol "Nalangin" (jadikan penalang), geser ke kiri membuka tombol
 * "Hapus". Aksi baru berjalan setelah tombolnya ditap. Ketukan biasa membuka menu edit.
 */
export const SwipeMemberRow: React.FC<{
  name: string;
  color?: string;
  isPayer: boolean;
  itemCount: number;
  onOpen: () => void;
  onDelete: () => void;
  onSetPayer: () => void;
  index?: number;
}> = ({ name, color, isPayer, itemCount, onOpen, onDelete, onSetPayer, index = 0 }) => {
  const [dx, setDx] = useState(0);
  const [open, setOpen] = useState<'none' | 'left' | 'right'>('none');
  const [snapping, setSnapping] = useState(true);
  const [removing, setRemoving] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; start: number; lock: null | 'h' | 'v'; moved: boolean }>({
    x: 0, y: 0, start: 0, lock: null, moved: false,
  });

  // Hanya anggota yang belum menalangi bisa dibuka ke kanan (Nalangin)
  const canPay = !isPayer;

  const clamp = (v: number) => {
    const min = -MAX;
    const max = canPay ? MAX : 0;
    let c = Math.max(min, Math.min(max, v));
    // Lewat lebar panel, tahan supaya tidak lepas terlalu jauh
    if (c > PANEL) c = PANEL + (c - PANEL) * 0.25;
    if (c < -PANEL) c = -PANEL + (c + PANEL) * 0.25;
    return c;
  };

  const snapTo = (next: 'none' | 'left' | 'right') => {
    setSnapping(true);
    setOpen(next);
    setDx(next === 'left' ? PANEL : next === 'right' ? -PANEL : 0);
  };

  const close = (silent = false) => {
    if (open !== 'none' && !silent) playSound('swipeBack');
    snapTo('none');
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (removing) return;
    drag.current = { x: e.clientX, y: e.clientY, start: dx, lock: null, moved: false };
    setSnapping(false);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (d.lock === 'v' || removing) return;
    const rawX = e.clientX - d.x;
    const rawY = e.clientY - d.y;
    if (d.lock === null) {
      if (Math.abs(rawX) < 6 && Math.abs(rawY) < 6) return;
      d.lock = Math.abs(rawX) > Math.abs(rawY) ? 'h' : 'v';
      if (d.lock === 'h') {
        try { (e.target as HTMLElement).setPointerCapture?.(e.pointerId); } catch {}
      } else return;
    }
    d.moved = true;
    setDx(clamp(d.start + rawX));
  };

  const onPointerUp = () => {
    const d = drag.current;
    if (d.lock !== 'h') { d.lock = null; return; }
    d.lock = null;
    const wasOpen = open !== 'none';
    if (dx <= -OPEN_AT) {
      if (open !== 'right') playSound('swipe');
      snapTo('right');
    } else if (dx >= OPEN_AT && canPay) {
      if (open !== 'left') playSound('swipe');
      snapTo('left');
    } else {
      if (wasOpen) playSound('swipeBack');
      snapTo('none');
    }
  };

  const handleDelete = () => {
    playSound('delete');
    setRemoving(true);
    setSnapping(true);
    setDx(-(rowRef.current?.offsetWidth || 400));
    window.setTimeout(onDelete, 200);
  };

  const handlePay = () => {
    playSound('on');
    onSetPayer();
    snapTo('none');
  };

  const handleRowClick = () => {
    if (drag.current.moved) return;
    if (open !== 'none') { close(); return; }
    onOpen();
  };

  return (
    <div
      ref={rowRef}
      className="relative overflow-hidden"
      style={{
        touchAction: 'pan-y',
        height: removing ? 0 : undefined,
        transition: removing ? 'height 200ms var(--ease-out)' : undefined,
        ['--i' as string]: index,
      }}
    >
      {/* Tombol aksi di belakang baris; muncul saat baris digeser, dijalankan dengan tap */}
      <div className="absolute inset-0 flex items-stretch justify-between" aria-hidden={open === 'none'}>
        <button
          type="button"
          tabIndex={open === 'left' ? 0 : -1}
          onClick={handlePay}
          aria-label={`Jadikan ${name} penalang`}
          className="w-[116px] shrink-0 flex items-center justify-center gap-1.5 text-sm font-semibold text-warn bg-warn-soft cursor-pointer"
          style={{ opacity: dx > 2 ? 1 : 0, pointerEvents: open === 'left' ? 'auto' : 'none' }}
        >
          <Crown className="w-5 h-5 shrink-0" />
          <span>Nalangin</span>
        </button>
        <button
          type="button"
          tabIndex={open === 'right' ? 0 : -1}
          onClick={handleDelete}
          aria-label={`Hapus ${name}`}
          className="w-[116px] shrink-0 ml-auto flex items-center justify-center gap-1.5 text-sm font-semibold text-white bg-danger-strong cursor-pointer"
          style={{ opacity: dx < -2 ? 1 : 0, pointerEvents: open === 'right' ? 'auto' : 'none' }}
        >
          <Trash2 className="w-5 h-5 shrink-0" />
          <span>Hapus</span>
        </button>
      </div>

      {/* Baris yang digeser (di atas tombol aksi) */}
      <button
        type="button"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onClick={handleRowClick}
        className="relative z-10 w-full h-14 px-4 bg-surface text-left flex items-center gap-3 cursor-pointer select-none"
        style={{
          transform: `translateX(${dx}px)`,
          transition: snapping ? 'transform 240ms var(--ease-out)' : 'none',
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
