/**
 * Procedural sound effects with WebAudio — no audio files to ship or license.
 * Everything is synthesized from noise bursts, filtered sweeps and oscillators, then placed in the
 * alpine valley: a synthesized-impulse reverb plus a slap echo off the cliffs.
 */
let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let muted = false;
let noiseBuf: AudioBuffer | null = null;
let crackleBuf: AudioBuffer | null = null;
/** Sends into the valley: a long reverb and a filtered echo off the cliff walls. */
let reverbIn: GainNode | null = null;
let echoIn: GainNode | null = null;
let drive: Float32Array<ArrayBuffer> | null = null;

const MASTER_GAIN = 0.55;

/** Decaying stereo noise, darker as it fades: sounds like a wide open valley. */
function valleyImpulse(c: AudioContext, seconds: number) {
  const len = Math.floor(c.sampleRate * seconds);
  const ir = c.createBuffer(2, len, c.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    let y = 0;
    for (let i = 0; i < len; i++) {
      const t = i / c.sampleRate;
      // one-pole lowpass whose cutoff falls over time; a short pre-delay before the first reflections
      const a = 0.55 * Math.exp(-t * 1.6) + 0.04;
      y += a * (Math.random() * 2 - 1 - y);
      d[i] = t < 0.025 ? 0 : y * Math.exp(-t / 0.62) * 1.8;
    }
  }
  return ir;
}

/** Sparse random clicks: the crackle of a solid rocket motor. */
function crackleBuffer(c: AudioContext) {
  const len = c.sampleRate;
  const b = c.createBuffer(1, len, c.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < len; i++) {
    if (Math.random() < 0.0035) {
      const amp = (0.35 + Math.random() * 0.65) * (Math.random() < 0.5 ? -1 : 1);
      for (let k = 0; k < 24 && i + k < len; k++) d[i + k] += amp * Math.exp(-k / 5);
    }
  }
  return b;
}

function ac(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!ctx) {
    const C = window.AudioContext || (window as any).webkitAudioContext;
    if (!C) return null;
    ctx = new C();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : MASTER_GAIN;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -12;
    comp.knee.value = 8;
    comp.ratio.value = 8;
    comp.attack.value = 0.002;
    comp.release.value = 0.25;
    // soft clip after the compressor so a big blast's first transient can't click
    const pre = ctx.createGain();
    pre.gain.value = 0.5;
    const clip = ctx.createWaveShaper();
    const k = new Float32Array(1024);
    for (let i = 0; i < k.length; i++) {
      const u = (i / (k.length - 1)) * 2 - 1;
      k[i] = Math.tanh(2 * u) / Math.tanh(2);
    }
    clip.curve = k;
    master.connect(comp).connect(pre).connect(clip).connect(ctx.destination);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    crackleBuf = crackleBuffer(ctx);

    // valley reverb
    const conv = ctx.createConvolver();
    conv.buffer = valleyImpulse(ctx, 3.6);
    reverbIn = ctx.createGain();
    const wet = ctx.createGain();
    wet.gain.value = 0.9;
    reverbIn.connect(conv).connect(wet).connect(master);

    // cliff echo: two slaps, darker each time
    echoIn = ctx.createGain();
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 1100;
    const d1 = ctx.createDelay(2);
    d1.delayTime.value = 0.42;
    const fb = ctx.createGain();
    fb.gain.value = 0.32;
    const d2 = ctx.createDelay(2);
    d2.delayTime.value = 0.93;
    const echoOut = ctx.createGain();
    echoOut.gain.value = 0.5;
    echoIn.connect(lp);
    lp.connect(d1).connect(echoOut);
    d1.connect(fb).connect(lp);
    lp.connect(d2).connect(echoOut);
    echoOut.connect(master);
    echoOut.connect(reverbIn);

    // soft saturation curve for the blast body
    drive = new Float32Array(2048);
    for (let i = 0; i < drive.length; i++) {
      const x = (i / (drive.length - 1)) * 2 - 1;
      drive[i] = Math.tanh(x * 3.2) / Math.tanh(3.2);
    }
  }
  if (ctx.state === "suspended") void ctx.resume();
  return ctx;
}

function noise(c: AudioContext, dur: number, at = c.currentTime) {
  const src = c.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  src.start(at, Math.random());
  src.stop(at + dur + 0.1);
  return src;
}

function env(c: AudioContext, g: GainNode, a: number, peak: number, d: number, at = c.currentTime) {
  g.gain.cancelScheduledValues(at);
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(peak, at + a);
  g.gain.exponentialRampToValueAtTime(0.0001, at + a + d);
}

/** A bus that plays dry and sends into the valley reverb / echo. */
function placed(c: AudioContext, reverb: number, echo = 0) {
  const out = c.createGain();
  out.connect(master!);
  if (reverb > 0 && reverbIn) {
    const s = c.createGain();
    s.gain.value = reverb;
    out.connect(s).connect(reverbIn);
  }
  if (echo > 0 && echoIn) {
    const s = c.createGain();
    s.gain.value = echo;
    out.connect(s).connect(echoIn);
  }
  return out;
}

function shaper(c: AudioContext) {
  const ws = c.createWaveShaper();
  ws.curve = drive;
  ws.oversample = "2x";
  return ws;
}

/** One small stone knock (debris landing), panned somewhere in front. */
function knock(c: AudioContext, at: number, level: number, out: AudioNode) {
  const n = noise(c, 0.14, at);
  const bp = c.createBiquadFilter();
  bp.type = "bandpass";
  bp.frequency.value = 250 + Math.random() * 1400;
  bp.Q.value = 2.5;
  const g = c.createGain();
  env(c, g, 0.002, level, 0.07 + Math.random() * 0.09, at);
  const pan = c.createStereoPanner();
  pan.pan.value = Math.random() * 1.4 - 0.7;
  n.connect(bp).connect(g).connect(pan).connect(out);
}

/** Shared graph for other procedural audio (ambience) so it obeys the same master + mute. */
export function audioGraph(): { ctx: AudioContext; master: GainNode; noise: AudioBuffer } | null {
  const c = ac();
  return c && master && noiseBuf ? { ctx: c, master, noise: noiseBuf } : null;
}

export const sfx = {
  setMuted(m: boolean) {
    muted = m;
    if (master && ctx) master.gain.setTargetAtTime(m ? 0 : MASTER_GAIN, ctx.currentTime, 0.05);
  },
  unlock() {
    ac();
  },
  click() {
    const c = ac();
    if (!c || muted) return;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = "triangle";
    o.frequency.setValueAtTime(880, c.currentTime);
    o.frequency.exponentialRampToValueAtTime(440, c.currentTime + 0.06);
    env(c, g, 0.003, 0.18, 0.07);
    o.connect(g).connect(master!);
    o.start();
    o.stop(c.currentTime + 0.1);
  },
  tick() {
    const c = ac();
    if (!c || muted) return;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = "square";
    o.frequency.value = 1500;
    env(c, g, 0.002, 0.05, 0.03);
    o.connect(g).connect(master!);
    o.start();
    o.stop(c.currentTime + 0.05);
  },
  /** Ignition thump + crack, then a crackling motor roar that drops in pitch as it flies away. */
  launch() {
    const c = ac();
    if (!c || muted) return;
    const t = c.currentTime;
    const out = placed(c, 0.35, 0.18);
    // ignition thump
    const o = c.createOscillator();
    const og = c.createGain();
    o.type = "sine";
    o.frequency.setValueAtTime(115, t);
    o.frequency.exponentialRampToValueAtTime(36, t + 0.4);
    env(c, og, 0.004, 1.0, 0.5, t);
    o.connect(og).connect(out);
    o.start(t);
    o.stop(t + 0.6);
    // ignition crack
    const cr = noise(c, 0.12, t);
    const crf = c.createBiquadFilter();
    crf.type = "highpass";
    crf.frequency.value = 1100;
    const crg = c.createGain();
    env(c, crg, 0.001, 0.55, 0.09, t);
    cr.connect(crf).connect(crg).connect(out);

    const dur = 3.2;
    // motor roar: saturated low noise, Doppler-dropping as the rocket leaves
    const roar = noise(c, dur, t);
    roar.playbackRate.setValueAtTime(1.15, t);
    roar.playbackRate.exponentialRampToValueAtTime(0.7, t + dur);
    const rlp = c.createBiquadFilter();
    rlp.type = "lowpass";
    rlp.Q.value = 0.9;
    rlp.frequency.setValueAtTime(1900, t);
    rlp.frequency.exponentialRampToValueAtTime(520, t + dur);
    const rws = shaper(c);
    const rg = c.createGain();
    rg.gain.setValueAtTime(0.0001, t);
    rg.gain.exponentialRampToValueAtTime(0.75, t + 0.06);
    rg.gain.setValueAtTime(0.75, t + 0.5);
    rg.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    roar.connect(rlp).connect(rws).connect(rg).connect(out);
    // crackle on top of the roar
    const ck = c.createBufferSource();
    ck.buffer = crackleBuf;
    ck.loop = true;
    ck.playbackRate.setValueAtTime(1, t);
    ck.playbackRate.exponentialRampToValueAtTime(0.75, t + dur);
    const ckf = c.createBiquadFilter();
    ckf.type = "bandpass";
    ckf.frequency.value = 2600;
    ckf.Q.value = 0.7;
    const ckg = c.createGain();
    ckg.gain.setValueAtTime(0.0001, t);
    ckg.gain.exponentialRampToValueAtTime(0.5, t + 0.05);
    ckg.gain.exponentialRampToValueAtTime(0.0001, t + dur * 0.85);
    ck.connect(ckf).connect(ckg).connect(out);
    ck.start(t, Math.random());
    ck.stop(t + dur + 0.1);
    // airy whoosh riding over it
    const wh = noise(c, dur, t);
    const bp = c.createBiquadFilter();
    bp.type = "bandpass";
    bp.Q.value = 0.8;
    bp.frequency.setValueAtTime(500, t);
    bp.frequency.exponentialRampToValueAtTime(1700, t + 0.5);
    bp.frequency.exponentialRampToValueAtTime(650, t + dur);
    const wg = c.createGain();
    wg.gain.setValueAtTime(0.0001, t);
    wg.gain.exponentialRampToValueAtTime(0.35, t + 0.08);
    wg.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    wh.connect(bp).connect(wg).connect(out);
  },
  whistle(dur = 0.8) {
    const c = ac();
    if (!c || muted) return;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = "sine";
    o.frequency.setValueAtTime(1900, c.currentTime);
    o.frequency.exponentialRampToValueAtTime(700, c.currentTime + dur);
    env(c, g, 0.05, 0.12, dur);
    o.connect(g).connect(master!);
    o.start();
    o.stop(c.currentTime + dur + 0.1);
  },
  /**
   * A warhead detonating: a sharp crack, a saturated blast body sweeping down, a sub-bass punch, a long
   * low rumble, stones raining down, and the valley throwing it all back.
   */
  boom(size = 1) {
    const c = ac();
    if (!c || muted) return;
    const t = c.currentTime;
    const out = placed(c, 0.55, 0.4);
    // crack
    const cr = noise(c, 0.1, t);
    const crf = c.createBiquadFilter();
    crf.type = "highpass";
    crf.frequency.value = 900;
    const crg = c.createGain();
    env(c, crg, 0.0008, 0.95 * size, 0.07, t);
    cr.connect(crf).connect(crg).connect(out);
    // body
    const bodyDur = 1.5 + size * 0.7;
    const body = noise(c, bodyDur + 0.3, t);
    const blp = c.createBiquadFilter();
    blp.type = "lowpass";
    blp.Q.value = 0.7;
    blp.frequency.setValueAtTime(3600, t);
    blp.frequency.exponentialRampToValueAtTime(900, t + 0.18);
    blp.frequency.exponentialRampToValueAtTime(150, t + bodyDur);
    const bws = shaper(c);
    const bg = c.createGain();
    env(c, bg, 0.003, 0.85 * size, bodyDur, t);
    body.connect(blp).connect(bws).connect(bg).connect(out);
    // sub punch: two detuned sines falling together
    [
      [74, 30, 1.15],
      [52, 24, 0.7],
    ].forEach(([f0, f1, k]) => {
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = "sine";
      o.frequency.setValueAtTime(f0, t);
      o.frequency.exponentialRampToValueAtTime(f1, t + 0.9);
      env(c, g, 0.003, k * size, 1.1 + size * 0.3, t);
      o.connect(g).connect(master!); // keep the sub dry and centred
      o.start(t);
      o.stop(t + 1.8 + size * 0.3);
    });
    // rumble that swells after the hit and rolls on
    const rDur = 2.6 + size;
    const rum = noise(c, rDur, t);
    const rlp = c.createBiquadFilter();
    rlp.type = "lowpass";
    rlp.frequency.value = 190;
    const rg = c.createGain();
    rg.gain.setValueAtTime(0.0001, t);
    rg.gain.exponentialRampToValueAtTime(0.6 * size, t + 0.12);
    rg.gain.exponentialRampToValueAtTime(0.0001, t + rDur);
    rum.connect(rlp).connect(rg).connect(out);
    // stones coming down
    const n = Math.round(7 + size * 4);
    for (let i = 0; i < n; i++) knock(c, t + 0.35 + Math.random() * 1.5, (0.1 + Math.random() * 0.22) * size, out);
  },
  collapse() {
    const c = ac();
    if (!c || muted) return;
    sfx.boom(1.6);
    const t = c.currentTime;
    const out = placed(c, 0.6, 0.3);
    // deep grinding rumble of the structure going down
    const n = noise(c, 4.5, t);
    const lp = c.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(320, t);
    lp.frequency.exponentialRampToValueAtTime(120, t + 4.5);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.75, t + 0.35);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 4.5);
    n.connect(lp).connect(g).connect(out);
    // masonry cracking and crumbling for a few seconds
    for (let i = 0; i < 26; i++) knock(c, t + 0.2 + Math.random() * 3, 0.08 + Math.random() * 0.26, out);
  },
  /** A damage stage breaking off: a sharp stone crack, then pieces tumbling down. */
  crumble(stage = 1) {
    const c = ac();
    if (!c || muted) return;
    const k = Math.min(1, 0.55 + stage * 0.1);
    const t = c.currentTime;
    const out = placed(c, 0.3, 0.15);
    // crack: a very short bright noise snap
    const n = noise(c, 0.12, t);
    const hp = c.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 1400;
    const g = c.createGain();
    env(c, g, 0.001, 0.55 * k, 0.09, t);
    n.connect(hp).connect(g).connect(out);
    // debris: knocks spaced like stones hitting the ground
    const hits = 5 + stage * 2;
    for (let i = 0; i < hits; i++) knock(c, t + 0.18 + i * 0.07 + Math.random() * 0.16, (0.18 + Math.random() * 0.3) * k, out);
  },
  /** One low heartbeat pulse (looped by the director while the verdict decrypts). */
  heartbeat() {
    const c = ac();
    if (!c || muted) return;
    [0, 0.22].forEach((dt, i) => {
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = "sine";
      const t0 = c.currentTime + dt;
      o.frequency.setValueAtTime(i ? 55 : 64, t0);
      o.frequency.exponentialRampToValueAtTime(42, t0 + 0.22);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(i ? 0.35 : 0.55, t0 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.3);
      o.connect(g).connect(master!);
      o.start(t0);
      o.stop(t0 + 0.35);
    });
  },
  standing() {
    const c = ac();
    if (!c || muted) return;
    [392, 330].forEach((f, i) => {
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = "triangle";
      o.frequency.value = f;
      const t0 = c.currentTime + i * 0.16;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.22, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.35);
      o.connect(g).connect(master!);
      o.start(t0);
      o.stop(t0 + 0.4);
    });
  },
  /** Brassy rising fanfare that lands on a held major chord. */
  fanfare() {
    const c = ac();
    if (!c || muted) return;
    const out = placed(c, 0.35);
    const brass = (f: number, t0: number, len: number, level: number) => {
      [0, 4].forEach((cents) => {
        const o = c.createOscillator();
        o.type = "sawtooth";
        o.frequency.value = f;
        o.detune.value = cents;
        const lp = c.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.setValueAtTime(900, t0);
        lp.frequency.exponentialRampToValueAtTime(2600, t0 + 0.06);
        const g = c.createGain();
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.exponentialRampToValueAtTime(level, t0 + 0.025);
        g.gain.setValueAtTime(level, t0 + len * 0.6);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + len);
        o.connect(lp).connect(g).connect(out);
        o.start(t0);
        o.stop(t0 + len + 0.05);
      });
    };
    const t = c.currentTime;
    [392, 523, 659].forEach((f, i) => brass(f, t + i * 0.12, 0.22, 0.09));
    [523, 659, 784, 1047].forEach((f) => brass(f, t + 0.38, 1.5, 0.07));
  },
  /** Slow falling minor phrase. */
  defeat() {
    const c = ac();
    if (!c || muted) return;
    const out = placed(c, 0.45);
    const t = c.currentTime;
    (
      [
        [392, 0, 0.42],
        [311, 0.36, 0.42],
        [262, 0.72, 1.4],
      ] as const
    ).forEach(([f, dt, len]) => {
      const o = c.createOscillator();
      o.type = "triangle";
      o.frequency.value = f / 2;
      const o2 = c.createOscillator();
      o2.type = "sawtooth";
      o2.frequency.value = f / 2;
      const lp = c.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 800;
      const g = c.createGain();
      const t0 = t + dt;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.16, t0 + 0.04);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + len);
      o.connect(lp);
      o2.connect(lp);
      lp.connect(g).connect(out);
      [o, o2].forEach((x) => {
        x.start(t0);
        x.stop(t0 + len + 0.05);
      });
    });
  },
  /** Two even notes that settle on an open fifth. */
  draw() {
    const c = ac();
    if (!c || muted) return;
    const out = placed(c, 0.4);
    const t = c.currentTime;
    [
      [392, 0],
      [262, 0.3],
      [392, 0.3],
    ].forEach(([f, dt]) => {
      const o = c.createOscillator();
      o.type = "triangle";
      o.frequency.value = f;
      const g = c.createGain();
      const t0 = t + dt;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.14, t0 + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + (dt ? 1.2 : 0.3));
      o.connect(g).connect(out);
      o.start(t0);
      o.stop(t0 + 1.3);
    });
  },
  stamp() {
    const c = ac();
    if (!c || muted) return;
    const n = noise(c, 0.2);
    const lp = c.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 900;
    const g = c.createGain();
    env(c, g, 0.002, 0.9, 0.16);
    n.connect(lp).connect(g).connect(master!);
  },
};
