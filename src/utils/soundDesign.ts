/**
 * Bunyi khas NanSplit, dibuat langsung oleh browser tanpa berkas audio.
 * Ketukan: satu bahan (kayu empuk), di bawah 60 ms, hangat, pelan.
 * Momen penting: mallet kayu dengan dua nada khas, D lalu A.
 * Kertas robek hanya untuk animasi pembuka dan hapus.
 */
export type SoundName =
  | 'open' | 'copy' | 'paid' | 'allPaid' | 'undo' | 'sent' | 'ready' | 'done' | 'link'
  | 'proof' | 'rejected' | 'error' | 'delete'
  | 'press' | 'nav' | 'back' | 'tap' | 'pick' | 'step' | 'on' | 'off'
  | 'slide' | 'swipe' | 'swipeBack' | 'sheetOpen' | 'sheetClose';

const A3 = 220, D4 = 293.66, FS4 = 369.99, A4 = 440, B4 = 493.88, D5 = 587.33, FS5 = 739.99, A5 = 880, D6 = 1174.66;

export interface Studio {
  audio: BaseAudioContext;
  dry: AudioNode;
  room: AudioNode;
  paper: AudioBuffer;
  noise: AudioBuffer;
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

const makeNoise = (audio: BaseAudioContext): AudioBuffer => {
  const buffer = audio.createBuffer(1, Math.floor(audio.sampleRate * 0.6), audio.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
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
  return { audio, dry: out, room: reverb, paper: makePaper(audio), noise: makeNoise(audio) };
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

/** Sentuhan awal yang membuat bunyi terasa seperti benda, bukan nada komputer */
const contact = (s: Studio, from: number, freq: number, gain: number, decay = 0.006) => {
  const source = s.audio.createBufferSource();
  source.buffer = s.noise;
  const band = s.audio.createBiquadFilter();
  band.type = 'bandpass';
  band.frequency.value = freq;
  band.Q.value = 1.1;
  const amp = s.audio.createGain();
  amp.gain.setValueAtTime(gain, from);
  amp.gain.exponentialRampToValueAtTime(0.0001, from + decay * 2.5);
  source.connect(band).connect(amp).connect(s.dry);
  source.start(from, Math.random() * 0.4);
  source.stop(from + decay * 3);
};

/** Ketukan kayu empuk. Tinggi dan kerasnya sedikit berubah tiap kali supaya tidak terasa mesin. */
const tok = (s: Studio, freq: number, from: number, gain: number, decay = 0.045) => {
  const pitch = freq * (0.985 + Math.random() * 0.03);
  const level = gain * (0.9 + Math.random() * 0.2);
  const body = oscillator(s, 'sine', pitch, from, decay, level, 0.0015);
  body.osc.frequency.setValueAtTime(pitch * 1.5, from);
  body.osc.frequency.exponentialRampToValueAtTime(pitch, from + 0.009);
  body.amp.connect(s.dry);
  oscillator(s, 'sine', pitch * 2.71, from, decay * 0.45, level * 0.22, 0.001).amp.connect(s.dry);
  contact(s, from, 2600, level * 0.55, 0.004);
};

/** Mallet kayu seperti marimba: nada bulat yang cepat reda */
const mallet = (s: Studio, freq: number, from: number, length: number, gain: number, wet = 0.16, pan = 0) => {
  send(s, oscillator(s, 'sine', freq, from, length, gain, 0.003).amp, wet, pan);
  send(s, oscillator(s, 'sine', freq * 3.93, from, length * 0.22, gain * 0.16, 0.002).amp, wet * 0.5, pan);
  contact(s, from, 1900, gain * 0.3, 0.006);
};

/** Udara lembut untuk gerakan, tanpa serat dan tanpa desis tinggi */
const air = (s: Studio, from: number, length: number, gain: number, start: number, end: number) => {
  const source = s.audio.createBufferSource();
  source.buffer = s.noise;
  const band = s.audio.createBiquadFilter();
  band.type = 'bandpass';
  band.Q.value = 0.7;
  band.frequency.setValueAtTime(start, from);
  band.frequency.exponentialRampToValueAtTime(end, from + length);
  const amp = s.audio.createGain();
  amp.gain.setValueAtTime(0, from);
  amp.gain.linearRampToValueAtTime(gain, from + length * 0.4);
  amp.gain.linearRampToValueAtTime(0, from + length);
  source.connect(band).connect(amp);
  send(s, amp, 0.05);
  source.start(from, Math.random() * 0.2);
  source.stop(from + length + 0.02);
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
  // Animasi pembuka, waktunya sama dengan index.html:
  // 0,30 dtk dua bagian N bertemu, 0,34 mulai robek, 1,06 terbuka penuh
  open: (s, t) => {
    air(s, t, 0.32, 0.3, 300, 1500);
    thump(s, t + 0.3, 190, 82, 0.34, 0.95, 0.25);
    tok(s, A3 * 1.5, t + 0.3, 0.6, 0.09);
    const rip = t + 0.34;
    paper(s, rip, 0.72, 1.25, { panTo: -0.85, attack: 0.26, low: 500, start: 1500, end: 6200, speed: 0.85, wet: 0.16 });
    paper(s, rip + 0.012, 0.74, 1.25, { panTo: 0.85, attack: 0.26, low: 500, start: 1500, end: 6200, speed: 0.78, offset: 0.08, wet: 0.16 });
    bloom(s, [D4 / 2, A3, D4, A4], t + 0.66, 1.9, 0.6);
    thump(s, t + 1.04, 150, 73, 0.85, 1, 0.3);
    mallet(s, D5, t + 1.04, 0.9, 0.42, 0.5, -0.2);
    mallet(s, A5, t + 1.2, 1.5, 0.46, 0.6, 0.2);
  },
  copy: (s, t) => {
    tok(s, D5, t, 0.3, 0.05);
    mallet(s, A5, t + 0.055, 0.16, 0.26, 0.08);
  },
  paid: (s, t) => {
    mallet(s, D5, t, 0.28, 0.44);
    mallet(s, A5, t + 0.1, 0.6, 0.46, 0.25);
  },
  allPaid: (s, t) => {
    thump(s, t, 170, 98, 0.3, 0.35);
    [D4, A4, D5, FS5].forEach((note, i) => mallet(s, note, t + i * 0.085, 0.4, 0.4, 0.25, (i - 1.5) * 0.2));
    mallet(s, A5, t + 0.36, 1, 0.46, 0.4);
    bloom(s, [D4, A4, D5], t + 0.1, 1.3, 0.22);
  },
  undo: (s, t) => {
    mallet(s, A4, t, 0.16, 0.36, 0.08);
    mallet(s, D4, t + 0.09, 0.26, 0.42, 0.08);
  },
  sent: (s, t) => {
    air(s, t, 0.26, 0.34, 500, 2200);
    mallet(s, D5, t + 0.15, 0.25, 0.38);
    mallet(s, A5, t + 0.25, 0.6, 0.42, 0.3);
  },
  ready: (s, t) => {
    mallet(s, FS5, t, 0.22, 0.38);
    mallet(s, A5, t + 0.1, 0.5, 0.42, 0.22);
  },
  done: (s, t) => {
    mallet(s, D5, t + 0.04, 0.18, 0.34);
    mallet(s, FS5, t + 0.12, 0.36, 0.38, 0.2);
  },
  link: (s, t) => {
    mallet(s, D5, t, 0.2, 0.36, 0.16, -0.3);
    mallet(s, FS5, t + 0.08, 0.2, 0.36);
    mallet(s, A5, t + 0.16, 0.55, 0.42, 0.3, 0.3);
  },
  proof: (s, t) => {
    mallet(s, A5, t, 0.35, 0.36, 0.25);
    mallet(s, A5, t + 0.14, 0.6, 0.3, 0.35);
  },
  rejected: (s, t) => {
    mallet(s, FS4, t, 0.16, 0.42, 0.06);
    mallet(s, D4, t + 0.11, 0.26, 0.46, 0.06);
  },
  error: (s, t) => {
    mallet(s, D4, t, 0.13, 0.48, 0.04);
    mallet(s, D4, t + 0.12, 0.22, 0.48, 0.04);
  },
  // Sobekan kecil lalu jatuh
  delete: (s, t) => {
    paper(s, t, 0.13, 0.5, { low: 500, start: 1800, end: 3800, speed: 0.8, offset: 0.55, attack: 0.012, wet: 0.04 });
    tok(s, A3, t + 0.12, 0.6, 0.08);
  },
  press: (s, t) => tok(s, 430, t, 0.32),
  nav: (s, t) => tok(s, 520, t, 0.32),
  back: (s, t) => tok(s, 330, t, 0.36, 0.05),
  tap: (s, t) => {
    tok(s, A4, t, 0.36);
    tok(s, D5, t + 0.055, 0.32, 0.06);
  },
  pick: (s, t) => tok(s, 600, t, 0.26, 0.035),
  step: (s, t) => tok(s, B4, t, 0.24, 0.028),
  // Dua klik seperti saklar sungguhan: naik saat nyala, turun saat mati
  on: (s, t) => {
    tok(s, 400, t, 0.26, 0.03);
    tok(s, 560, t + 0.05, 0.32);
  },
  off: (s, t) => {
    tok(s, 520, t, 0.26, 0.03);
    tok(s, 360, t + 0.05, 0.34);
  },
  slide: (s, t) => {
    air(s, t, 0.1, 0.16, 700, 1300);
    tok(s, 480, t + 0.05, 0.2, 0.03);
  },
  swipe: (s, t) => {
    air(s, t, 0.15, 0.26, 600, 1700);
    tok(s, 380, t + 0.09, 0.24, 0.035);
  },
  swipeBack: (s, t) => {
    air(s, t, 0.13, 0.2, 1500, 600);
    tok(s, 320, t + 0.08, 0.22, 0.035);
  },
  sheetOpen: (s, t) => air(s, t, 0.24, 0.17, 380, 1200),
  sheetClose: (s, t) => air(s, t, 0.2, 0.15, 1100, 360),
};

export const renderSound = (studio: Studio, name: SoundName, at: number) => SOUNDS[name](studio, at);
