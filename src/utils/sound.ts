import { useSyncExternalStore } from 'react';
import { afterMotion } from './afterMotion';

export type SoundName = 'copy' | 'paid' | 'undo' | 'sent' | 'ready' | 'open';

/** [nada Hz, mulai (detik), panjang (detik), keras 0-1] */
const NOTES: Record<SoundName, Array<[number, number, number, number]>> = {
  copy: [[880, 0, 0.09, 0.5]],
  paid: [[659, 0, 0.22, 0.8], [880, 0.09, 0.26, 0.9], [1319, 0.18, 0.5, 0.8]],
  undo: [[587, 0, 0.14, 0.6], [440, 0.09, 0.2, 0.6]],
  sent: [[587, 0, 0.14, 0.7], [880, 0.1, 0.32, 0.8]],
  ready: [[784, 0, 0.18, 0.7], [1047, 0.11, 0.36, 0.7]],
  // Animasi pembuka Payment Hub: terbuka selama layarnya terbelah
  open: [[392, 0, 0.7, 0.55], [587, 0.07, 0.7, 0.5], [784, 0.15, 0.75, 0.5], [1175, 0.25, 0.9, 0.4]],
};
const VOLUME = 0.24;
const KEY = 'nansplit_sound';

let ctx: AudioContext | null = null;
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
  return ctx;
};

export function playSound(name: SoundName): void {
  if (!enabled) return;
  try {
    const audio = getContext();
    if (!audio) return;
    const start = () => {
      for (const [freq, at, length, gain] of NOTES[name]) {
        const from = audio.currentTime + 0.01 + at;
        const osc = audio.createOscillator();
        const amp = audio.createGain();
        osc.type = 'triangle';
        osc.frequency.value = freq;
        amp.gain.setValueAtTime(0.0001, from);
        amp.gain.exponentialRampToValueAtTime(gain * VOLUME, from + 0.008);
        amp.gain.exponentialRampToValueAtTime(0.0001, from + length);
        osc.connect(amp).connect(audio.destination);
        osc.start(from);
        osc.stop(from + length + 0.02);
      }
    };
    if (audio.state === 'running') {
      start();
      return;
    }
    // Belum diizinkan browser: lewatkan kalau izinnya telat, jangan bunyi belakangan
    const asked = Date.now();
    audio.resume().then(() => Date.now() - asked < 400 && start()).catch(() => {});
  } catch {}
}

/**
 * Menyiapkan audio menahan layar sebentar, jadi dikerjakan saat app diam, bukan saat ditekan.
 * Browser baru mengizinkan suara setelah ada ketukan; ketukan hanya perlu membuka izinnya.
 */
export function armSound(): void {
  // Safari selalu menolak suara sebelum ada ketukan, jadi tidak perlu dicoba di sana
  const page = window as Window & { __hubCurtainSound?: () => void };
  if (enabled && document.querySelector('#hub-curtain:not([hidden])') && !/Apple/.test(navigator.vendor)) {
    // Disiapkan selagi logo masih diam, supaya layarnya terbelah tanpa tersendat
    getContext();
    page.__hubCurtainSound = () => playSound('open');
  }
  afterMotion(() => {
    if (enabled) getContext();
  }, 2500);
  document.addEventListener(
    'click',
    () => {
      if (enabled && ctx && ctx.state !== 'running') void ctx.resume().catch(() => {});
    },
    true
  );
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
