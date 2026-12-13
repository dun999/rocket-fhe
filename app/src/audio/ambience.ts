/**
 * Procedural nature ambience: day = breeze + songbirds, night = crickets + owl + a softer breeze.
 * Crossfades with the scene's time of day. Routed through the sfx master, so mute covers it.
 */
import { env } from "../scene/env";
import { audioGraph } from "./sfx";

let started = false;

const smooth = (x: number) => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};
const rand = (a: number, b: number) => a + Math.random() * (b - a);

export function startAmbience() {
  if (started) return;
  const g = audioGraph();
  if (!g) return;
  started = true;
  const { ctx, master, noise } = g;

  const bus = ctx.createGain();
  bus.gain.value = 0;
  bus.gain.setTargetAtTime(1, ctx.currentTime, 2.5); // fade in gently
  bus.connect(master);
  const day = ctx.createGain();
  const night = ctx.createGain();
  day.connect(bus);
  night.connect(bus);

  // ---- breeze: looped noise through a lowpass whose cutoff and level drift in slow gusts
  const wind = ctx.createBufferSource();
  wind.buffer = noise;
  wind.loop = true;
  const lp = ctx.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = 380;
  lp.Q.value = 0.6;
  const windGain = ctx.createGain();
  windGain.gain.value = 0.12;
  const gust = ctx.createOscillator();
  gust.frequency.value = 0.06;
  const gustDepth = ctx.createGain();
  gustDepth.gain.value = 160;
  gust.connect(gustDepth).connect(lp.frequency);
  const swell = ctx.createOscillator();
  swell.frequency.value = 0.043;
  const swellDepth = ctx.createGain();
  swellDepth.gain.value = 0.05;
  swell.connect(swellDepth).connect(windGain.gain);
  wind.connect(lp).connect(windGain).connect(bus);
  wind.start();
  gust.start();
  swell.start();

  const pan = (dest: AudioNode, p: number) => {
    const sp = ctx.createStereoPanner();
    sp.pan.value = p;
    sp.connect(dest);
    return sp;
  };

  // ---- songbirds: short warbles of rapid pitch sweeps, from random directions
  function bird() {
    const t0 = ctx.currentTime + 0.02;
    const out = pan(day, rand(-0.8, 0.8));
    const g = ctx.createGain();
    g.gain.value = 0;
    g.connect(out);
    const o = ctx.createOscillator();
    o.type = "sine";
    o.connect(g);
    const base = rand(2600, 4200);
    const notes = 2 + Math.floor(Math.random() * 5);
    const vol = rand(0.05, 0.11);
    let t = t0;
    for (let i = 0; i < notes; i++) {
      const len = rand(0.04, 0.11);
      const f0 = base * rand(0.85, 1.2);
      o.frequency.setValueAtTime(f0, t);
      o.frequency.exponentialRampToValueAtTime(f0 * rand(0.6, 1.5), t + len);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(vol, t + 0.01);
      g.gain.linearRampToValueAtTime(0, t + len);
      t += len + rand(0.02, 0.09);
    }
    o.start(t0);
    o.stop(t + 0.05);
    o.onended = () => out.disconnect();
  }

  // ---- owl: a soft two-note "hoo… hoooo"
  function owl() {
    const t0 = ctx.currentTime + 0.05;
    const out = pan(night, rand(-0.7, 0.7));
    const f = ctx.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.value = 900;
    f.connect(out);
    const g = ctx.createGain();
    g.gain.value = 0;
    g.connect(f);
    const o = ctx.createOscillator();
    o.type = "sine";
    o.connect(g);
    const p = rand(330, 390);
    const hoot = (at: number, len: number, f0: number) => {
      o.frequency.setValueAtTime(f0 * 1.04, at);
      o.frequency.exponentialRampToValueAtTime(f0 * 0.93, at + len);
      g.gain.setValueAtTime(0, at);
      g.gain.linearRampToValueAtTime(0.14, at + 0.07);
      g.gain.setValueAtTime(0.14, at + len - 0.12);
      g.gain.linearRampToValueAtTime(0, at + len);
    };
    hoot(t0, 0.32, p);
    hoot(t0 + 0.55, 0.75, p * 0.97);
    o.start(t0);
    o.stop(t0 + 1.5);
    o.onended = () => out.disconnect();
  }

  // ---- crickets: a few persistent voices whose gain is pulsed in chirp trains
  const crickets = [4300, 4650, 5050, 3900].map((freq, i) => {
    const o = ctx.createOscillator();
    o.type = "sine";
    o.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.value = 0;
    o.connect(g).connect(pan(night, [-0.6, 0.5, -0.15, 0.75][i]));
    o.start();
    return { g, next: ctx.currentTime + rand(0, 1), period: rand(0.55, 0.95), pulses: 3 + (i % 2), vol: rand(0.03, 0.05) };
  });
  function scheduleCrickets() {
    const now = ctx.currentTime;
    const horizon = now + 0.6;
    for (const c of crickets) {
      if (c.next < now) c.next = now + rand(0, 0.4);
      while (c.next < horizon) {
        for (let k = 0; k < c.pulses; k++) {
          const at = c.next + k * 0.032;
          c.g.gain.setValueAtTime(0, at);
          c.g.gain.linearRampToValueAtTime(c.vol, at + 0.006);
          c.g.gain.linearRampToValueAtTime(0, at + 0.02);
        }
        c.next += c.period * rand(0.9, 1.1);
      }
    }
  }

  // ---- director: crossfade by time of day, and trigger the occasional calls
  let birdAt = ctx.currentTime + 1.5;
  let owlAt = ctx.currentTime + rand(6, 12);
  setInterval(() => {
    const now = ctx.currentTime;
    const n = smooth((env.t - 0.3) / 0.55);
    const d = 1 - smooth((env.t - 0.05) / 0.45);
    day.gain.setTargetAtTime(d, now, 0.4);
    night.gain.setTargetAtTime(n, now, 0.4);
    windGain.gain.setTargetAtTime(0.12 - 0.06 * n, now, 0.8);
    if (n > 0.02) scheduleCrickets();
    if (d > 0.05 && now > birdAt) {
      bird();
      if (Math.random() < 0.35) setTimeout(bird, rand(120, 400)); // a reply
      birdAt = now + rand(0.9, 4.2);
    }
    if (n > 0.5 && now > owlAt) {
      owl();
      owlAt = now + rand(14, 28);
    }
  }, 200);
}

/** Begin on the first gesture anywhere (browsers block audio before one). */
export function armAmbience() {
  if (typeof window === "undefined") return;
  const go = () => {
    startAmbience();
    window.removeEventListener("pointerdown", go);
    window.removeEventListener("keydown", go);
  };
  window.addEventListener("pointerdown", go);
  window.addEventListener("keydown", go);
}
