import { useEffect, useRef, useSyncExternalStore } from 'react';
import { afterMotion } from './afterMotion';
import { createStudio, renderSound, type SoundName, type Studio } from './soundDesign';

const VOLUME = 0.5;
const KEY = 'nansplit_sound';

let ctx: AudioContext | null = null;
let studio: Studio | null = null;
const listeners = new Set<() => void>();
let enabled = (() => {
  try {
    return localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
})();

const getContext = (): AudioContext | null => {
  if (ctx || typeof window === 'undefined') return ctx;
  const Ctor = window.AudioContext || (window as any).webkitAudioContext;
  if (!Ctor) return null;
  // Ikut tombol senyap iPhone dan tidak menghentikan musik yang sedang diputar
  const session = (navigator as any).audioSession;
  if (session) {
    try {
      session.type = 'ambient';
    } catch {}
  }
  ctx = new Ctor();
  studio = createStudio(ctx, VOLUME);
  return ctx;
};

export function playSound(name: SoundName): void {
  if (!enabled) return;
  try {
    const audio = getContext();
    if (!audio) return;
    const start = () => {
      if (studio) renderSound(studio, name, audio.currentTime + 0.01);
    };
    if (audio.state === 'running') {
      start();
      return;
    }
    // Belum diizinkan browser: lewatkan kalau izinnya telat, jangan bunyi belakangan
    const asked = Date.now();
    audio.resume().then(() => Date.now() - asked < 700 && start()).catch(() => {});
  } catch {}
}

const TAPS = new Set<string>(['pick', 'step', 'tap']);

/** Bunyi ketukan: tombol dengan data-sound, dan semua saklar. */
const playTap = (target: EventTarget | null) => {
  if (!enabled || !(target instanceof Element)) return;
  const button = target.closest('[data-sound], [role="switch"]');
  if (!button) return;
  const name = button.getAttribute('data-sound');
  if (name === 'none') return;
  const sound = name && TAPS.has(name) ? (name as SoundName) : button.getAttribute('aria-checked') === 'true' ? 'off' : 'on';
  if (ctx) playSound(sound);
  // Audio belum siap: siapkan setelah layar menanggapi ketukan, supaya tombolnya tidak tertahan
  else requestAnimationFrame(() => setTimeout(() => playSound(sound), 0));
};

/**
 * Menyiapkan audio menahan layar sebentar, jadi dikerjakan saat app diam, bukan saat ditekan.
 * Browser baru mengizinkan suara setelah ada ketukan; ketukan hanya perlu membuka izinnya.
 */
export function armSound(): void {
  // Safari selalu menolak suara sebelum ada ketukan, jadi tidak perlu dicoba di sana
  const page = window as Window & { __hubCurtainSound?: () => void };
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (enabled && !still && document.querySelector('#hub-curtain:not([hidden])') && !/Apple/.test(navigator.vendor)) {
    // Disiapkan selagi logo masih diam, supaya layarnya terbelah tanpa tersendat
    getContext();
    page.__hubCurtainSound = () => playSound('open');
  }
  afterMotion(() => {
    if (enabled) getContext();
  }, 900);
  const unlock = () => {
    if (enabled && ctx && ctx.state !== 'running') void ctx.resume().catch(() => {});
  };
  // touchend datang sebelum click, jadi di iPhone suaranya sudah siap saat tombolnya bekerja
  document.addEventListener('touchend', unlock, { capture: true, passive: true });
  document.addEventListener(
    'click',
    (event) => {
      unlock();
      playTap(event.target);
    },
    true
  );
  window.addEventListener('offline', () => {
    if (ctx && document.visibilityState === 'visible') playSound('error');
  });
}

export function setSoundEnabled(next: boolean): void {
  enabled = next;
  try {
    localStorage.setItem(KEY, next ? 'on' : 'off');
  } catch {}
  listeners.forEach((notify) => notify());
  if (next) playSound('ready');
}

export function useSoundEnabled(): boolean {
  return useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    () => enabled,
    () => true
  );
}

/** Bunyi sekali tiap pesan gagal muncul. Pesan yang sudah ada saat layar dibuka tidak dibunyikan. */
export function useErrorSound(message: string | null | undefined): void {
  const previous = useRef(message);
  useEffect(() => {
    if (message && message !== previous.current) playSound('error');
    previous.current = message;
  }, [message]);
}

/** Bunyi saat ada bukti baru. Daftar pertama yang dimuat hanya jadi patokan. */
export function createProofChime(): (proofs: Array<{ proofId: string; submittedAt?: number }>) => void {
  const openedAt = Date.now();
  let known: Set<string> | null = null;
  return (proofs) => {
    const before = known;
    known = new Set([...(before || []), ...proofs.map((p) => p.proofId)]);
    if (before && proofs.some((p) => !before.has(p.proofId) && (p.submittedAt || 0) > openedAt - 60_000)) {
      playSound('proof');
    }
  };
}
