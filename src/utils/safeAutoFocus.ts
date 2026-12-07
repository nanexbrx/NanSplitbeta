import { useEffect, RefObject } from 'react';

export function isTouchOrIosDevice(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }
  const ua = navigator.userAgent || '';
  const isIosUa =
    /iPhone|iPad|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
  if (isIosUa) return true;
  if (typeof window.matchMedia === 'function') {
    try {
      if (window.matchMedia('(pointer: coarse)').matches) {
        return true;
      }
    } catch {}
  }
  return false;
}

/**
 * Safely focuses an input on desktop browsers after paint without triggering
 * WebKit iOS async focus/keyboard layout stalls or viewport resize freezes.
 */
export function useSafeAutoFocus(
  ref: RefObject<HTMLInputElement | HTMLTextAreaElement | null>,
  enabled = true
): void {
  useEffect(() => {
    if (!enabled || isTouchOrIosDevice()) return;
    let rafId = 0;
    rafId = requestAnimationFrame(() => {
      const el = ref.current;
      if (!el) return;
      try {
        el.focus({ preventScroll: true });
      } catch {
        try {
          el.focus();
        } catch {}
      }
    });
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [ref, enabled]);
}
