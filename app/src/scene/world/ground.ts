/** Ground helpers shared by the terrain, grass and flowers (kept apart to avoid import cycles). */
import * as THREE from "three";
import { PALETTE, TARGET, WORLD } from "../layout";
import { mulberry32, noise2 } from "../util";

const sstep = (e0: number, e1: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** Ridged multifractal in ~[0, 1]: sharp crests and gullies, the look of alpine ridgelines. */
export function ridged(x: number, y: number, octaves = 4) {
  let sum = 0;
  let amp = 0.55;
  let freq = 1;
  let weight = 1;
  for (let i = 0; i < octaves; i++) {
    let n = 1 - Math.abs(noise2(x * freq + i * 17.3, y * freq - i * 9.1));
    n *= n;
    n *= weight;
    weight = Math.min(1, Math.max(0, n * 1.6));
    sum += n * amp;
    freq *= 2.07;
    amp *= 0.5;
  }
  return sum;
}

const GRASS = new THREE.Color(PALETTE.grass);
const GRASS_D = new THREE.Color(PALETTE.grassDark);
const GRASS_L = new THREE.Color(PALETTE.grassLight);
const PASTURE = new THREE.Color("#a3c45e");

/** Lawn colour shared by the battlefield and the valley meadows, so the two meet without a seam. */
export function meadowColor(x: number, z: number, h: number, out: THREE.Color) {
  const n = noise2(x * 0.05, z * 0.05);
  out.copy(GRASS).lerp(n > 0 ? GRASS_L : GRASS_D, Math.min(1, Math.abs(n) * 1.6));
  if (h > 18) out.lerp(PASTURE, sstep(18, 90, h) * 0.55);
  return out;
}

/** Water level of the alpine lake beyond the village. */
export const LAKE = { x: 450, z: 0, rx: 210, rz: 120, level: -1.2 } as const;

/** How far the valley walls step back around the lake. */
export const valleyWiden = (x: number) => 50 * sstep(180, 420, x) * (1 - sstep(560, 760, x));

/** 0 inside the lake ellipse centre, 1 on its rim, >1 outside. */
export function lakeE(x: number, z: number) {
  const qx = (x - LAKE.x) / LAKE.rx;
  const qz = z / (LAKE.rz + valleyWiden(x) * 0.8);
  // wobbly shoreline: bays and points instead of a perfect ellipse
  return (qx * qx + qz * qz) * (1 + 0.16 * noise2(x * 0.011 + 4, z * 0.011) + 0.06 * noise2(x * 0.04, z * 0.04));
}

/**
 * One height function for the whole world, so the battlefield and the valley around it meet
 * without a seam. Across the valley (|z|): flat play lane → rolling meadow → terraced rock
 * cliffs (Lauterbrunnen-style walls) → forested shelf → ridged snow peaks. Along it (x): a pass
 * closes the valley behind the launcher, a lake opens beyond the village, and a big massif ends it.
 */
export function heightAt(x: number, z: number): number {
  const b = Math.abs(z);
  const laneD = Math.max(b - 30, -20 - x, x - 182, 0);
  if (laneD === 0) return 0; // the play lane stays perfectly flat
  const side = z >= 0 ? 0 : 1;
  const bb = b - valleyWiden(x);
  // rolling meadow
  let h = Math.max(0, noise2(x * 0.03, z * 0.03) * 2.2 + noise2(x * 0.09 + 7, z * 0.09) * 0.7) * sstep(0, 25, laneD);
  h += 26 * sstep(40, 205, bb) + noise2(x * 0.02 + 40, z * 0.02) * 4 * sstep(60, 140, bb);
  // rock walls with terraced ledges; the cliff line wanders a little along the valley
  const wig = noise2(x * 0.011, side * 7.7) * 16 + noise2(x * 0.05, side * 3.3) * 4;
  let cliff = 178 * sstep(205, 238, bb + wig);
  cliff = cliff * 0.62 + Math.floor(cliff / 15) * 15 * 0.38;
  h += cliff;
  // shelf above the cliffs: pastures and forest with hummocks
  h += 115 * sstep(238, 440, bb) + noise2(x * 0.015, z * 0.015) * 18 * sstep(240, 300, bb);
  // peaks
  const big = 0.5 + 0.5 * noise2(x * 0.0017 + 3, z * 0.0017 + side * 5);
  const peaks = sstep(370, 800, bb) * (480 + 420 * big) * (0.3 + 0.95 * ridged(x * 0.0032, z * 0.0032));
  h += peaks;
  h *= 1 - 0.55 * sstep(980, 1300, bb); // fall away behind the crest
  // the pass behind the launcher
  const west = sstep(-170, -680, x);
  const westDome = Math.exp(-((x + 980) ** 2 + (z + 90) ** 2) / (2 * 280 * 280));
  h += west * (170 + 560 * ridged(x * 0.003 + 11, z * 0.003) + 160 * sstep(0, 300, b) + 620 * westDome);
  // the massif at the far end of the lake
  // beyond the lake the floor climbs gently through forest, then far snow peaks close the valley
  h += 70 * sstep(700, 1700, x) + noise2(x * 0.01, z * 0.01) * 10 * sstep(700, 900, x);
  const east = sstep(1500, 2300, x);
  const dome = Math.exp(-((x - 2500) ** 2 + (z + 80) ** 2) / (2 * 520 * 520));
  h += east * (220 + 650 * ridged(x * 0.0022 + 5, z * 0.0022 - 2) + 900 * dome);
  // the lake: flatten a shore, then carve the basin
  const e = lakeE(x, z);
  if (e < 1.3) {
    h += (0.3 - h) * sstep(1.28, 1.0, e);
    h += (-12 - h) * sstep(0.99, 0.45, e);
  }
  return h;
}

/** Road strips: centre, length along `axis`, width. Used for drawing and for keeping grass off. */
export const ROADS: { x: number; z: number; len: number; width: number; axis: "x" | "z" }[] = [
  { x: 52, z: -15, len: 110, width: 5, axis: "x" }, // launcher → target service road
  { x: 152, z: 0, len: 52, width: 4.6, axis: "x" }, // village main street
  { x: 150.3, z: -17, len: 14, width: 3.2, axis: "z" },
  { x: 150.3, z: 17, len: 14, width: 3.2, axis: "z" },
];

export function onRoad(x: number, z: number, margin = 0) {
  return ROADS.some((r) => {
    const [along, across] = r.axis === "x" ? [x - r.x, z - r.z] : [z - r.z, x - r.x];
    return Math.abs(along) < r.len / 2 + margin && Math.abs(across) < r.width / 2 + margin;
  });
}

/** True where nothing decorative should grow: pad, hit zone, roads, rim. */
export function keepClear(x: number, z: number) {
  if (Math.hypot(x, z) < 9) return true;
  if (x > TARGET.xMin - 5 && x < TARGET.xMax + 4 && Math.abs(z) < TARGET.halfWidth + 4) return true;
  if (onRoad(x, z, 0.6)) return true;
  return x < WORLD.xMin + 1 || x > WORLD.xMax - 1 || z < WORLD.zMin + 1 || z > WORLD.zMax - 1;
}

/** Draw `fn` at (x,y) and at its wrapped copies near the edges, so the canvas tiles seamlessly. */
function wrapDraw(S: number, W: number, H: number, x: number, y: number, fn: (x: number, y: number) => void) {
  for (const dx of [-W, 0, W])
    for (const dy of [-H, 0, H]) {
      const px = x + dx;
      const py = y + dy;
      if (px > -S && px < W + S && py > -S && py < H + S) fn(px, py);
    }
}

/**
 * Tileable grass detail: near-white with darker clumps and light blade strokes. It multiplies
 * the terrain's vertex colours, so the big colour patches stay and close-ups gain texture.
 */
export function grassDetailTexture() {
  const W = 512;
  const cv = document.createElement("canvas");
  cv.width = cv.height = W;
  const ctx = cv.getContext("2d")!;
  ctx.fillStyle = "#d9dcd4";
  ctx.fillRect(0, 0, W, W);
  const r = mulberry32(9);
  // soft clumps
  for (let i = 0; i < 70; i++) {
    const rad = 18 + r() * 60;
    const dark = r() > 0.5;
    wrapDraw(rad, W, W, r() * W, r() * W, (x, y) => {
      const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
      g.addColorStop(0, dark ? "rgba(60,80,40,0.16)" : "rgba(255,255,235,0.16)");
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g;
      ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    });
  }
  // blades
  ctx.lineCap = "round";
  for (let i = 0; i < 7000; i++) {
    const len = 3 + r() * 7;
    const a = -Math.PI / 2 + (r() - 0.5) * 1.1;
    const light = r() > 0.45;
    ctx.strokeStyle = light ? `rgba(255,255,225,${0.25 + r() * 0.3})` : `rgba(30,50,20,${0.18 + r() * 0.25})`;
    ctx.lineWidth = 1 + r() * 1.4;
    wrapDraw(12, W, W, r() * W, r() * W, (x, y) => {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
      ctx.stroke();
    });
  }
  // clover dots
  for (let i = 0; i < 260; i++) {
    ctx.fillStyle = r() > 0.5 ? "rgba(255,255,240,0.35)" : "rgba(40,70,30,0.25)";
    wrapDraw(4, W, W, r() * W, r() * W, (x, y) => {
      ctx.beginPath();
      ctx.arc(x, y, 1.2 + r() * 1.8, 0, Math.PI * 2);
      ctx.fill();
    });
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  // ~5 m per tile across the 242 × 116 m diorama
  tex.repeat.set((WORLD.xMax - WORLD.xMin) / 5, (WORLD.zMax - WORLD.zMin) / 5);
  return tex;
}

/**
 * Dirt road strip, tileable along its length (u): wobbly grassy edges (alpha), two wheel ruts,
 * pebbles and a few grass tufts sneaking in from the verge.
 */
export function roadTexture() {
  const W = 512; // along
  const H = 128; // across
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext("2d")!;
  const r = mulberry32(21);
  // wobbly edges, periodic in W so the strip tiles
  const edge = (u: number, ph: number) => 0.09 + 0.035 * Math.sin((u / W) * Math.PI * 2 * 3 + ph) + 0.02 * Math.sin((u / W) * Math.PI * 2 * 7 + ph * 2);
  ctx.beginPath();
  for (let u = 0; u <= W; u += 4) ctx.lineTo(u, edge(u, 0) * H);
  for (let u = W; u >= 0; u -= 4) ctx.lineTo(u, H - edge(u, 2.1) * H);
  ctx.closePath();
  ctx.fillStyle = PALETTE.dirt;
  ctx.fill();
  ctx.save();
  ctx.clip();
  // mottling
  for (let i = 0; i < 160; i++) {
    const rad = 6 + r() * 22;
    wrapDraw(rad, W, 1e9, r() * W, r() * H, (x, y) => {
      const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
      g.addColorStop(0, r() > 0.5 ? "rgba(120,80,45,0.18)" : "rgba(255,235,200,0.16)");
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g;
      ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    });
  }
  // wheel ruts
  for (const v of [0.32, 0.68]) {
    ctx.strokeStyle = "rgba(110,72,40,0.33)";
    ctx.lineWidth = 9;
    ctx.beginPath();
    for (let u = 0; u <= W; u += 4) ctx.lineTo(u, (v + 0.015 * Math.sin((u / W) * Math.PI * 4)) * H);
    ctx.stroke();
    ctx.strokeStyle = "rgba(255,240,210,0.18)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let u = 0; u <= W; u += 4) ctx.lineTo(u, (v + 0.045 + 0.015 * Math.sin((u / W) * Math.PI * 4)) * H);
    ctx.stroke();
  }
  // pebbles
  for (let i = 0; i < 240; i++) {
    const s = 1 + r() * 2.6;
    const light = r() > 0.4;
    wrapDraw(4, W, 1e9, r() * W, H * (0.12 + r() * 0.76), (x, y) => {
      ctx.fillStyle = light ? "rgba(235,225,205,0.75)" : "rgba(95,75,60,0.6)";
      ctx.beginPath();
      ctx.ellipse(x, y, s * 1.3, s, r() * 3, 0, Math.PI * 2);
      ctx.fill();
    });
  }
  // a grass ridge down the middle, as on any farm track
  ctx.strokeStyle = "rgba(110,170,70,0.35)";
  ctx.lineWidth = 1.5;
  for (let i = 0; i < 420; i++) {
    const u = r() * W;
    const v = 0.5 + (r() - 0.5) * 0.12;
    ctx.beginPath();
    ctx.moveTo(u, v * H);
    ctx.lineTo(u + (r() - 0.5) * 3, v * H - 2 - r() * 4);
    ctx.stroke();
  }
  ctx.restore();
  // verge tufts overlapping the edges
  for (let i = 0; i < 260; i++) {
    const u = r() * W;
    const top = r() > 0.5;
    const v = top ? edge(u, 0) * H : H - edge(u, 2.1) * H;
    ctx.strokeStyle = r() > 0.5 ? "#6fb24f" : "#5a9a40";
    ctx.lineWidth = 1.6;
    for (let k = 0; k < 3; k++) {
      ctx.beginPath();
      ctx.moveTo(u + k * 1.5, v);
      ctx.lineTo(u + k * 1.5 + (r() - 0.5) * 4, v + (top ? 1 : -1) * (3 + r() * 6));
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}
