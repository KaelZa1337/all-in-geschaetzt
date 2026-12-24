// Alle Klänge entstehen live per Web Audio, es gibt keine Audiodateien.
let ctx, master, noiseBuf;
let muted = localStorage.getItem('aig-mute') === '1';

export const isMuted = () => muted;
export function setMuted(on) {
  muted = on;
  localStorage.setItem('aig-mute', on ? '1' : '0');
  if (master) master.gain.setTargetAtTime(on ? 0 : 0.5, ctx.currentTime, 0.02);
}

/** Muss einmal durch eine Berührung ausgelöst werden (Vorgabe der Browser). */
export function unlock() {
  try {
    if (!ctx) {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      master = ctx.createGain();
      master.gain.value = muted ? 0 : 0.5;
      master.connect(ctx.destination);
      noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (ctx.state !== 'running') ctx.resume();
  } catch { /* kein Ton verfügbar */ }
}

function tone(freq, at, dur, { type = 'sine', vol = 0.3, to } = {}) {
  const t = ctx.currentTime + at;
  const o = ctx.createOscillator(); const g = ctx.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t);
  if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(master); o.start(t); o.stop(t + dur + 0.02);
}

function noise(at, dur, { freq = 2000, q = 1, vol = 0.2, type = 'bandpass', to } = {}) {
  const t = ctx.currentTime + at;
  const s = ctx.createBufferSource(); const f = ctx.createBiquadFilter(); const g = ctx.createGain();
  s.buffer = noiseBuf; s.loop = true;
  f.type = type; f.Q.value = q; f.frequency.setValueAtTime(freq, t);
  if (to) f.frequency.exponentialRampToValueAtTime(to, t + dur);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(f).connect(g).connect(master); s.start(t, Math.random() * 0.5); s.stop(t + dur + 0.02);
}

const SOUNDS = {
  tap: () => tone(700, 0, 0.05, { vol: 0.08 }),
  chip: () => { for (let i = 0; i < 4; i++) { const f = 3200 + Math.random() * 1800; tone(f, i * 0.055, 0.07, { type: 'triangle', vol: 0.14 }); noise(i * 0.055, 0.03, { freq: 5000, vol: 0.12 }); } },
  check: () => { noise(0, 0.06, { freq: 300, vol: 0.5 }); noise(0.13, 0.06, { freq: 300, vol: 0.5 }); },
  fold: () => noise(0, 0.25, { freq: 1800, to: 400, vol: 0.16 }),
  flip: () => { noise(0, 0.22, { freq: 700, to: 4200, vol: 0.2 }); tone(520, 0.2, 0.25, { vol: 0.12 }); },
  turn: () => { tone(660, 0, 0.16, { vol: 0.22 }); tone(990, 0.13, 0.3, { vol: 0.22 }); },
  tick: () => tone(1200, 0, 0.04, { type: 'square', vol: 0.05 }),
  alarm: () => { tone(880, 0, 0.12, { type: 'square', vol: 0.12 }); tone(660, 0.14, 0.12, { type: 'square', vol: 0.12 }); },
  allin: () => { tone(110, 0, 0.7, { type: 'sawtooth', vol: 0.16, to: 440 }); tone(220, 0.35, 0.6, { type: 'sawtooth', vol: 0.1, to: 660 }); SOUNDS.chip(); },
  pop: (i = 0) => tone(380 * 1.09 ** i, 0, 0.16, { type: 'triangle', vol: 0.24 }),
  drum: (ms = 2800) => {
    const n = Math.floor(ms / 42);
    for (let i = 0; i < n; i++) noise((i * 42) / 1000, 0.07, { freq: 210, q: 0.7, vol: 0.1 + 0.32 * (i / n) ** 1.5 });
    noise(ms / 1000, 0.9, { freq: 6500, q: 0.4, vol: 0.28 });
  },
  answer: () => [523, 659, 784].forEach((f) => tone(f, 0, 0.7, { type: 'triangle', vol: 0.14 })),
  win: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.11, 0.42, { type: 'triangle', vol: 0.24 })),
  lose: () => { tone(330, 0, 0.3, { type: 'triangle', vol: 0.15 }); tone(247, 0.2, 0.5, { type: 'triangle', vol: 0.15 }); },
  final: () => [392, 523, 659, 784, 659, 784, 1047].forEach((f, i) => { tone(f, i * 0.15, 0.6, { type: 'triangle', vol: 0.22 }); tone(f / 2, i * 0.15, 0.6, { vol: 0.14 }); }),
};

export function play(name, arg) {
  if (muted || !ctx || ctx.state !== 'running' || document.hidden) return;
  try { SOUNDS[name](arg); } catch { /* egal */ }
}

export const vibrate = (p) => { try { if (!muted && navigator.userActivation?.hasBeenActive) navigator.vibrate?.(p); } catch { /* egal */ } };
