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

let last = { name: '', at: 0 };

export function playSound(name: SoundName): void {
  if (!enabled) return;
  // Suara gerakan tidak boleh menahan gerakannya sendiri
  if (!ctx && (name === 'slide' || name === 'sheetOpen' || name === 'sheetClose')) return;
  // Satu ketukan pada label bisa terkirim dua kali
  const now = Date.now();
  if (last.name === name && now - last.at < 50) return;
  last = { name, at: now };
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

const PRESSABLE =
  'button, a[href], select, summary, label, input[type="checkbox"], input[type="radio"], [role="button"], [role="tab"], [role="switch"]';

/** Bunyi yang cocok untuk tombol ini. data-sound dipakai kalau tombolnya minta bunyi khusus. */
const soundFor = (button: Element): SoundName | null => {
  const asked = button.closest('[data-sound]')?.getAttribute('data-sound');
  if (asked === 'none' || button.getAttribute('aria-disabled') === 'true') return null;
  if (asked === 'pick' || asked === 'step' || asked === 'tap') return asked;
  if (button.getAttribute('role') === 'switch') return button.getAttribute('aria-checked') === 'true' ? 'off' : 'on';
  if (button.getAttribute('role') === 'tab' || button.closest('.bottom-nav')) return 'nav';
  const name = (button.getAttribute('aria-label') || button.textContent || '').trim();
  return /^(Tutup|Kembali|Batal)\b/.test(name) ? 'back' : 'press';
};

const playPress = (target: EventTarget | null) => {
  if (!enabled || !(target instanceof Element)) return;
  const button = target.closest(PRESSABLE);
  const sound = button && soundFor(button);
  if (!sound) return;
  if (ctx) playSound(sound);
  // Audio belum siap: siapkan setelah layar menanggapi ketukan, supaya tombolnya tidak tertahan
  else requestAnimationFrame(() => setTimeout(() => playSound(sound), 0));
};

let touchedAt = 0;
const rowPosition = new WeakMap<Element, number>();

/** Bunyi saat kartu atau baris berpindah posisi karena digeser jari, bukan oleh app. */
const playSwipe = (target: EventTarget | null) => {
  if (!enabled || !ctx || !(target instanceof Element)) return;
  const isRow = target.classList.contains('swipe-row');
  if (!isRow && !target.classList.contains('snap-row')) return;
  const end = target.scrollWidth - target.clientWidth;
  if (end <= 0) return;
  const card = target.firstElementChild?.clientWidth || end;
  // Kartu terakhir berhenti di tepi, sering kali sebelum bergeser selebar satu kartu
  const position = isRow
    ? Math.round(target.scrollLeft / end)
    : target.scrollLeft >= end - 4
      ? target.childElementCount - 1
      : Math.round(target.scrollLeft / card);
  const before = rowPosition.get(target) || 0;
  if (position === before) return;
  rowPosition.set(target, position);
  if (Date.now() - touchedAt > 1500) return;
  playSound(!isRow ? 'slide' : position > before ? 'swipe' : 'swipeBack');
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
  const markTouch = () => {
    touchedAt = Date.now();
  };
  for (const type of ['touchstart', 'touchmove', 'touchend', 'wheel', 'mousedown']) {
    document.addEventListener(type, markTouch, { capture: true, passive: true });
  }
  document.addEventListener('scroll', (event) => playSwipe(event.target), { capture: true, passive: true });
  document.addEventListener(
    'click',
    (event) => {
      unlock();
      playPress(event.target);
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
