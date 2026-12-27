/**
 * Bunyi khas NanSplit, dibuat langsung oleh browser tanpa berkas audio.
 * Bahannya sama di semua suara: kertas (robek, gesek) dan dua nada khas, D lalu A.
 */
export type SoundName =
  | 'open' | 'copy' | 'paid' | 'allPaid' | 'undo' | 'sent' | 'ready' | 'done' | 'link'
  | 'proof' | 'rejected' | 'error' | 'delete'
  | 'press' | 'nav' | 'back' | 'tap' | 'pick' | 'step' | 'on' | 'off'
  | 'slide' | 'swipe' | 'swipeBack' | 'sheetOpen' | 'sheetClose';

const D4 = 293.66, A4 = 440, D5 = 587.33, FS5 = 739.99, A5 = 880, D6 = 1174.66, FS6 = 1479.98, A6 = 1760;

export interface Studio {
  audio: BaseAudioContext;
  dry: AudioNode;
  room: AudioNode;
  paper: AudioBuffer;
}

/** Kertas robek: serat putus satu per satu, makin rapat, di atas desis halus. */
const makePaper = (audio: BaseAudioContext): AudioBuffer => {
  const rate = audio.sampleRate;
  const length = Math.floor(rate * 0.9);
  const buffer = audio.createBuffer(2, length, rate);
  for (let side = 0; side < 2; side++) {
    const data = buffer.getChannelData(side);
    let fibre = 0;
    let fade = 0.99;
    let pull = 0.5;
    for (let i = 0; i < length; i++) {
      const progress = i / length;
      if (Math.random() < (90 + 420 * progress) / rate) {
        fibre = 0.35 + Math.random() * 0.65;
        fade = Math.exp(-1 / (rate * (0.0015 + Math.random() * 0.006)));
      }
      // Tarikan tangan tidak rata
      if (i % 900 === 0) pull = 0.55 + Math.random() * 0.45;
      fibre *= fade;
      data[i] = (Math.random() * 2 - 1) * (fibre + 0.16) * pull;
    }
  }
  return buffer;
};

/** Gema ruangan kecil yang hangat */
const makeRoom = (audio: BaseAudioContext): AudioBuffer => {
  const rate = audio.sampleRate;
  const length = Math.floor(rate * 1.5);
  const buffer = audio.createBuffer(2, length, rate);
  for (let side = 0; side < 2; side++) {
    const data = buffer.getChannelData(side);
    let soft = 0;
    for (let i = 0; i < length; i++) {
      const progress = i / length;
      const damp = 0.55 - 0.45 * progress;
      soft += damp * (Math.random() * 2 - 1 - soft);
      data[i] = soft * Math.pow(1 - progress, 3.2);
    }
  }
  return buffer;
};

export function createStudio(audio: BaseAudioContext, volume: number): Studio {
  const out = audio.createGain();
  out.gain.value = volume;
  const limiter = audio.createDynamicsCompressor();
  limiter.threshold.value = -10;
  limiter.ratio.value = 6;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.18;
  out.connect(limiter).connect(audio.destination);
  const reverb = audio.createConvolver();
  reverb.buffer = makeRoom(audio);
  const wet = audio.createGain();
  wet.gain.value = 0.9;
  reverb.connect(wet).connect(out);
  return { audio, dry: out, room: reverb, paper: makePaper(audio) };
}

const send = (s: Studio, node: AudioNode, wet: number, pan = 0) => {
  let last = node;
  if (pan && typeof s.audio.createStereoPanner === 'function') {
    const panner = s.audio.createStereoPanner();
    panner.pan.value = pan;
    last = node.connect(panner);
  }
  last.connect(s.dry);
  if (wet > 0) {
    const amount = s.audio.createGain();
    amount.gain.value = wet;
    last.connect(amount).connect(s.room);
  }
};

const oscillator = (s: Studio, type: OscillatorType, freq: number, from: number, length: number, gain: number, attack: number) => {
  const osc = s.audio.createOscillator();
  const amp = s.audio.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  amp.gain.setValueAtTime(0.0001, from);
  amp.gain.exponentialRampToValueAtTime(gain, from + attack);
  amp.gain.exponentialRampToValueAtTime(0.0001, from + length);
  osc.connect(amp);
  osc.start(from);
  osc.stop(from + length + 0.02);
  return { osc, amp };
};

/** Lonceng kaca yang empuk: nada dasar plus dua nada atas yang cepat hilang */
const bell = (s: Studio, freq: number, from: number, length: number, gain: number, wet = 0.3, pan = 0) => {
  send(s, oscillator(s, 'sine', freq, from, length, gain, 0.005).amp, wet, pan);
  send(s, oscillator(s, 'sine', freq * 2.003, from, length * 0.5, gain * 0.28, 0.003).amp, wet, pan);
  send(s, oscillator(s, 'sine', freq * 4.02, from, Math.min(0.09, length * 0.3), gain * 0.16, 0.002).amp, wet, pan);
};

/** Dentum dalam; nada atasnya membuatnya tetap terdengar di speaker HP */
const thump = (s: Studio, from: number, high: number, low: number, length: number, gain: number, wet = 0.15) => {
  for (const [ratio, level] of [[1, 1], [2, 0.42], [3, 0.16]]) {
    const { osc, amp } = oscillator(s, 'sine', high * ratio, from, length / Math.sqrt(ratio), gain * level, 0.004);
    osc.frequency.setValueAtTime(high * ratio, from);
    osc.frequency.exponentialRampToValueAtTime(low * ratio, from + length * 0.35);
    send(s, amp, wet);
  }
};

/** Gesekan atau robekan kertas; warnanya bergerak dari redup ke terang */
const paper = (
  s: Studio, from: number, length: number, gain: number,
  { low = 900, start = 2400, end = 6500, speed = 1, offset = 0, wet = 0.12, panTo = 0, attack = 0.01 } = {}
) => {
  const source = s.audio.createBufferSource();
  source.buffer = s.paper;
  source.playbackRate.value = speed;
  const cut = s.audio.createBiquadFilter();
  cut.type = 'highpass';
  cut.frequency.value = low;
  const tone = s.audio.createBiquadFilter();
  tone.type = 'lowpass';
  tone.Q.value = 0.9;
  tone.frequency.setValueAtTime(start, from);
  tone.frequency.exponentialRampToValueAtTime(end, from + length * 0.7);
  const amp = s.audio.createGain();
  amp.gain.setValueAtTime(0.0001, from);
  if (attack > 0.05) amp.gain.linearRampToValueAtTime(gain, from + attack);
  else amp.gain.exponentialRampToValueAtTime(gain, from + attack);
  amp.gain.setValueAtTime(gain, from + Math.max(attack, length * 0.62));
  amp.gain.exponentialRampToValueAtTime(0.0001, from + length);
  let last: AudioNode = source.connect(cut).connect(tone).connect(amp);
  if (panTo && typeof s.audio.createStereoPanner === 'function') {
    const panner = s.audio.createStereoPanner();
    panner.pan.setValueAtTime(0, from);
    panner.pan.linearRampToValueAtTime(panTo, from + length);
    last = last.connect(panner);
  }
  send(s, last, wet);
  source.start(from, offset);
  source.stop(from + length + 0.02);
};

/** Bantalan akord yang mekar di belakang nada khas */
const bloom = (s: Studio, notes: number[], from: number, length: number, gain: number) => {
  const warm = s.audio.createBiquadFilter();
  warm.type = 'lowpass';
  warm.frequency.setValueAtTime(300, from);
  warm.frequency.exponentialRampToValueAtTime(2600, from + length * 0.3);
  warm.frequency.exponentialRampToValueAtTime(500, from + length);
  for (const note of notes) {
    for (const detune of [-5, 5]) {
      const { osc, amp } = oscillator(s, 'sawtooth', note, from, length, gain / notes.length, length * 0.22);
      osc.detune.value = detune;
      amp.connect(warm);
    }
  }
  send(s, warm, 0.45);
};

const SOUNDS: Record<SoundName, (s: Studio, t: number) => void> = {
  // Mengikuti gerak layar terbelah (720 ms): robekan menguat sampai 0,33 detik, D-A jatuh saat terbuka penuh
  open: (s, t) => {
    thump(s, t, 140, 62, 0.5, 0.5, 0.2);
    paper(s, t, 0.72, 1.3, { panTo: -0.85, attack: 0.3, start: 1500, end: 7500 });
    paper(s, t + 0.012, 0.74, 1.3, { panTo: 0.85, speed: 0.92, offset: 0.08, attack: 0.3, start: 1500, end: 7500 });
    bloom(s, [D4 / 2, A4 / 2, D4, A4], t + 0.34, 1.9, 0.6);
    bell(s, D5, t + 0.52, 0.9, 0.5, 0.5, -0.2);
    bell(s, A5, t + 0.7, 1.6, 0.6, 0.6, 0.2);
    thump(s, t + 0.7, 150, 73, 0.8, 0.95, 0.3);
  },
  copy: (s, t) => {
    paper(s, t, 0.045, 0.4, { start: 3500, end: 5000, offset: 0.5, attack: 0.003, wet: 0.05 });
    bell(s, A5, t + 0.012, 0.22, 0.32, 0.15);
  },
  paid: (s, t) => {
    thump(s, t, 160, 90, 0.2, 0.4);
    bell(s, D5, t, 0.4, 0.45);
    bell(s, A5, t + 0.1, 0.55, 0.5, 0.35);
    bell(s, D6, t + 0.2, 0.9, 0.4, 0.45);
  },
  allPaid: (s, t) => {
    thump(s, t, 150, 73, 0.45, 0.65);
    bloom(s, [D4, A4, D5], t, 1.5, 0.42);
    [D5, FS5, A5, D6].forEach((note, i) => bell(s, note, t + i * 0.09, 0.6, 0.42, 0.4, (i - 1.5) * 0.2));
    bell(s, FS6, t + 0.42, 1.1, 0.26, 0.6, 0.3);
    bell(s, A6, t + 0.52, 1.3, 0.2, 0.7, -0.3);
  },
  undo: (s, t) => {
    bell(s, A4, t, 0.2, 0.42, 0.15);
    bell(s, D4, t + 0.1, 0.32, 0.5, 0.15);
  },
  // Kertas meluncur pergi, lalu sampai
  sent: (s, t) => {
    paper(s, t, 0.3, 0.6, { start: 1200, end: 7000, low: 700, panTo: 0.7, attack: 0.09 });
    bell(s, D5, t + 0.16, 0.35, 0.4);
    bell(s, A5, t + 0.27, 0.75, 0.46, 0.45);
  },
  ready: (s, t) => {
    bell(s, A5, t, 0.3, 0.4);
    bell(s, D6, t + 0.11, 0.7, 0.4, 0.4);
  },
  done: (s, t) => {
    bell(s, FS5, t + 0.05, 0.25, 0.36);
    bell(s, A5, t + 0.14, 0.5, 0.42, 0.35);
  },
  link: (s, t) => {
    bell(s, D5, t, 0.25, 0.4, 0.3, -0.4);
    bell(s, A5, t + 0.09, 0.3, 0.42, 0.35);
    bell(s, D6, t + 0.18, 0.75, 0.38, 0.5, 0.4);
  },
  proof: (s, t) => {
    paper(s, t, 0.09, 0.4, { start: 2500, end: 5500, offset: 0.3, attack: 0.01 });
    bell(s, D6, t + 0.05, 0.9, 0.42, 0.5);
  },
  rejected: (s, t) => thump(s, t, 230, 165, 0.32, 0.7),
  error: (s, t) => {
    thump(s, t, 250, 220, 0.16, 0.6);
    thump(s, t + 0.13, 200, 165, 0.32, 0.65);
  },
  // Sobekan kecil
  delete: (s, t) => {
    paper(s, t, 0.17, 0.85, { start: 2200, end: 5200, offset: 0.55, attack: 0.006 });
    thump(s, t + 0.13, 180, 95, 0.16, 0.5, 0.05);
  },
  // Ketukan dan geseran: pendek dan ringan karena terdengar terus
  press: (s, t) => {
    paper(s, t, 0.024, 0.6, { start: 3200, end: 4600, offset: 0.6, attack: 0.002, wet: 0 });
    thump(s, t, 330, 240, 0.055, 0.3, 0);
  },
  nav: (s, t) => {
    paper(s, t, 0.03, 0.5, { start: 2600, end: 4800, offset: 0.35, attack: 0.003, wet: 0 });
    bell(s, A4, t, 0.09, 0.3, 0.04);
  },
  back: (s, t) => {
    paper(s, t, 0.03, 0.5, { start: 2600, end: 1800, offset: 0.3, attack: 0.003, wet: 0 });
    thump(s, t, 260, 160, 0.075, 0.32, 0);
  },
  tap: (s, t) => {
    paper(s, t, 0.035, 0.7, { start: 2800, end: 4600, offset: 0.2, attack: 0.002, wet: 0 });
    bell(s, D5, t, 0.14, 0.34, 0.08);
  },
  pick: (s, t) => {
    paper(s, t, 0.022, 0.5, { start: 4000, end: 5000, offset: 0.6, attack: 0.002, wet: 0 });
    bell(s, D5, t, 0.08, 0.26, 0.03);
  },
  step: (s, t) => {
    paper(s, t, 0.02, 0.45, { start: 3000, end: 4000, offset: 0.4, attack: 0.002, wet: 0 });
    bell(s, A4, t, 0.07, 0.28, 0);
  },
  on: (s, t) => {
    bell(s, D5, t, 0.06, 0.26, 0.05);
    bell(s, A5, t + 0.05, 0.12, 0.28, 0.08);
  },
  off: (s, t) => {
    bell(s, A5, t, 0.06, 0.24, 0.05);
    bell(s, D5, t + 0.05, 0.12, 0.28, 0.08);
  },
  // Kartu bergeser satu langkah
  slide: (s, t) => {
    paper(s, t, 0.09, 0.5, { low: 700, start: 1600, end: 4200, offset: 0.15, attack: 0.03, wet: 0.05 });
    thump(s, t + 0.055, 300, 220, 0.05, 0.2, 0);
  },
  // Baris ditarik untuk membuka tombol hapus, seperti kertas mulai robek
  swipe: (s, t) => paper(s, t, 0.17, 0.75, { start: 1400, end: 5600, offset: 0.45, attack: 0.05, panTo: -0.5 }),
  swipeBack: (s, t) => paper(s, t, 0.13, 0.5, { start: 4200, end: 1300, offset: 0.25, attack: 0.03, panTo: 0.4 }),
  // Lembar naik dan turun
  sheetOpen: (s, t) => {
    paper(s, t, 0.26, 0.42, { low: 450, start: 700, end: 3800, speed: 0.8, attack: 0.1, wet: 0.2 });
    bell(s, A4, t + 0.13, 0.2, 0.12, 0.3);
  },
  sheetClose: (s, t) => {
    paper(s, t, 0.2, 0.38, { low: 400, start: 3200, end: 600, speed: 0.8, offset: 0.3, attack: 0.03, wet: 0.15 });
    thump(s, t + 0.12, 180, 120, 0.09, 0.22, 0.05);
  },
};

export const renderSound = (studio: Studio, name: SoundName, at: number) => SOUNDS[name](studio, at);
