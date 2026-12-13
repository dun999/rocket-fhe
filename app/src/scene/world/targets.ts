import * as THREE from "three";
import { PALETTE } from "../layout";
import type { Surface } from "./surface";
import { mulberry32 } from "../util";

/**
 * Target objects are assembled from chunks so they can shatter into rigid bodies.
 * Coordinates are local to the target origin (TARGET.x, 0, TARGET.z); +x points away
 * from the launcher, so the "front" faces −x.
 */
export type Shape = "box" | "cyl" | "cone" | "cone4" | "dome";

export interface Chunk {
  p: [number, number, number];
  /** box: full size; cyl/cone: [radius, height, radius]; dome: [radius, radius, radius] */
  s: [number, number, number];
  c: string;
  shape?: Shape;
  r?: [number, number, number];
  /** Mass multiplier for the physics break-up. */
  heavy?: number;
  /** Surface detail texture (assigned from the target's base material and the chunk colour). */
  m?: Surface;
}

export interface TargetDef {
  name: string;
  chunks: Chunk[];
}

function vary(base: string, r: () => number, amt = 0.08): string {
  const n = parseInt(base.slice(1), 16);
  const k = 1 + (r() - 0.5) * 2 * amt;
  const ch = (v: number) => Math.max(0, Math.min(255, Math.round(v * k)));
  return `#${[(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => ch(v).toString(16).padStart(2, "0")).join("")}`;
}

function stoneWall(): TargetDef {
  const r = mulberry32(11);
  const chunks: Chunk[] = [];
  const half = 6.4;
  const rows = 7;
  const gap = 0.07;
  for (let row = 0; row < rows; row++) {
    const y = row + 0.5;
    const offset = row % 2 === 1;
    let z = -half;
    const lengths: number[] = [];
    if (offset) lengths.push(1.0);
    while (z + lengths.reduce((a, b) => a + b, 0) < half - 0.01) {
      const used = lengths.reduce((a, b) => a + b, 0);
      lengths.push(Math.min(2.0, half * 2 - used));
    }
    for (const len of lengths) {
      chunks.push({ p: [0, y, z + len / 2], s: [2.4, 1 - gap, len - gap], c: vary(PALETTE.stone, r, 0.07) });
      z += len;
    }
  }
  // crenellations
  for (let i = 0; i < 5; i++) {
    const zc = -half + 1.0 + i * ((half * 2 - 2) / 4);
    chunks.push({ p: [0, rows + 0.6, zc], s: [2.4, 1.2, 1.5], c: vary(PALETTE.stoneDark, r, 0.05) });
  }
  // flanking towers
  for (const side of [-1, 1]) {
    const zc = side * (half + 1.35);
    for (let k = 0; k < 3; k++) chunks.push({ p: [0, 1.5 + k * 3, zc], s: [3.0, 2.96, 2.7], c: vary(PALETTE.stoneDark, r, 0.05), heavy: 2 });
    chunks.push({ p: [0, 9 + 1.35, zc], s: [2.3, 2.7, 2.3], c: PALETTE.roofRed, shape: "cone4", r: [0, Math.PI / 4, 0] });
  }
  return { name: "Stone Wall", chunks };
}

function tank(): TargetDef {
  const r = mulberry32(21);
  const chunks: Chunk[] = [];
  const o = PALETTE.olive;
  const od = PALETTE.oliveDark;
  const track = "#3b3d3f";
  for (const side of [-1, 1]) {
    const z = side * 2.9;
    chunks.push({ p: [0, 0.85, z], s: [11, 1.5, 1.45], c: track, heavy: 2 });
    for (let k = -2; k <= 2; k++) chunks.push({ p: [k * 2, 0.75, z + side * 0.05], s: [0.62, 1.52, 0.62], c: "#55595c", shape: "cyl", r: [Math.PI / 2, 0, 0] });
    chunks.push({ p: [0, 1.72, z], s: [11.2, 0.24, 1.75], c: od });
  }
  chunks.push({ p: [0.4, 2.3, 0], s: [9.4, 1.4, 4.4], c: o, heavy: 3 });
  chunks.push({ p: [-4.9, 2.05, 0], s: [1.6, 1.1, 4.4], c: vary(o, r), r: [0, 0, 0.55] });
  chunks.push({ p: [4.9, 2.3, 0], s: [1.2, 1.2, 4.0], c: od });
  // turret
  chunks.push({ p: [0.7, 3.75, 0], s: [4.4, 1.5, 3.7], c: vary(o, r, 0.04), heavy: 2 });
  chunks.push({ p: [-1.7, 3.65, 0], s: [0.9, 1.1, 1.6], c: od });
  chunks.push({ p: [-4.9, 3.65, 0], s: [0.3, 6.0, 0.3], c: od, shape: "cyl", r: [0, 0, Math.PI / 2] });
  chunks.push({ p: [-8.0, 3.65, 0], s: [0.45, 0.9, 0.45], c: "#3f4520", shape: "cyl", r: [0, 0, Math.PI / 2] });
  chunks.push({ p: [1.6, 4.65, 0.9], s: [0.62, 0.35, 0.62], c: od, shape: "cyl" });
  chunks.push({ p: [2.4, 4.6, -1.2], s: [0.7, 0.3, 0.5], c: "#2f3418" });
  chunks.push({ p: [2.6, 5.6, -1.25], s: [0.05, 2.0, 0.05], c: "#222", shape: "cyl" });
  // stowage boxes + team stripe
  chunks.push({ p: [3.1, 3.4, 2.0], s: [1.2, 0.6, 0.5], c: PALETTE.wood });
  chunks.push({ p: [3.1, 3.4, -2.0], s: [1.2, 0.6, 0.5], c: PALETTE.wood });
  chunks.push({ p: [0.7, 3.75, 1.87], s: [3.2, 0.32, 0.06], c: PALETTE.team });
  chunks.push({ p: [0.7, 3.75, -1.87], s: [3.2, 0.32, 0.06], c: PALETTE.team });
  return { name: "Battle Tank", chunks };
}

function bunker(): TargetDef {
  const r = mulberry32(31);
  const chunks: Chunk[] = [];
  const R = 5.0;
  const segs = 8;
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2 + Math.PI / segs;
    const x = Math.cos(a) * R;
    const z = Math.sin(a) * R;
    const len = 2 * R * Math.tan(Math.PI / segs) + 0.5;
    const rotY = -a + Math.PI / 2;
    const front = Math.abs(Math.atan2(z, x)) > Math.PI * 0.8;
    if (front) {
      chunks.push({ p: [x, 0.9, z], s: [1.5, 1.8, len], c: vary(PALETTE.concrete, r), r: [0, rotY + Math.PI / 2, 0], heavy: 2 });
      chunks.push({ p: [x, 2.85, z], s: [1.5, 0.9, len], c: vary(PALETTE.concrete, r), r: [0, rotY + Math.PI / 2, 0] });
    } else {
      chunks.push({ p: [x, 1.65, z], s: [1.5, 3.3, len], c: vary(PALETTE.concrete, r), r: [0, rotY + Math.PI / 2, 0], heavy: 2 });
    }
  }
  for (const [dx, dz] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) chunks.push({ p: [dx * 2.75, 3.85, dz * 2.75], s: [5.6, 1.1, 5.6], c: vary("#a8a49c", r, 0.04), heavy: 2 });
  chunks.push({ p: [1.2, 4.4, 0], s: [1.9, 1.9, 1.9], c: "#9c988f", shape: "dome" });
  chunks.push({ p: [1.2, 5.0, 0], s: [0.15, 2.4, 0.15], c: "#333", shape: "cyl" });
  // sandbag rings in front
  for (let row = 0; row < 2; row++) {
    const n = 12 - row * 2;
    for (let i = 0; i < n; i++) {
      const a = Math.PI * (0.62 + (0.76 * i) / (n - 1));
      const rr = 7.0;
      chunks.push({
        p: [Math.cos(a) * rr, 0.3 + row * 0.56, Math.sin(a) * rr],
        s: [0.75, 0.55, 1.35],
        c: vary(PALETTE.sand, r, 0.06),
        r: [0, -a + (row ? 0.15 : 0), 0],
      });
    }
  }
  return { name: "Bunker", chunks };
}

function castleGate(): TargetDef {
  const r = mulberry32(41);
  const chunks: Chunk[] = [];
  for (const side of [-1, 1]) {
    const z = side * 6.1;
    for (let k = 0; k < 4; k++) chunks.push({ p: [0, 1.2 + k * 2.4, z], s: [2.6, 2.38, 2.6], c: vary(PALETTE.stone, r, 0.05), shape: "cyl", heavy: 2 });
    for (let m = 0; m < 8; m++) {
      const a = (m / 8) * Math.PI * 2;
      chunks.push({ p: [Math.cos(a) * 2.35, 10.15, z + Math.sin(a) * 2.35], s: [0.9, 0.7, 0.9], c: vary(PALETTE.stoneDark, r, 0.05), r: [0, -a, 0] });
    }
    chunks.push({ p: [0, 10.1 + 1.9, z], s: [3.1, 3.8, 3.1], c: side < 0 ? PALETTE.roofBlue : PALETTE.roofRed, shape: "cone" });
  }
  // gatehouse wall with arch opening (z ∈ [-1.9, 1.9], y < 4.6)
  const half = 3.6;
  for (let row = 0; row < 8; row++) {
    const y = row + 0.5;
    const opening = y < 4.6;
    const segs: [number, number][] = opening ? [[-half, -1.9], [1.9, half]] : [[-half, half]];
    for (const [z0, z1] of segs) {
      let z = z0;
      const step = row % 2 ? 1.2 : 1.8;
      while (z < z1 - 0.01) {
        const len = Math.min(step, z1 - z);
        chunks.push({ p: [0, y, z + len / 2], s: [2.6, 0.94, len - 0.06], c: vary(PALETTE.stone, r, 0.07) });
        z += len;
      }
    }
  }
  for (let i = 0; i < 4; i++) chunks.push({ p: [0, 8.55, -half + 0.7 + i * 1.95], s: [2.6, 1.1, 1.1], c: vary(PALETTE.stoneDark, r, 0.05) });
  // wooden door + iron bands
  for (let i = 0; i < 4; i++) chunks.push({ p: [0.5, 2.25, -1.42 + i * 0.95], s: [0.35, 4.5, 0.9], c: vary(PALETTE.wood, r, 0.08) });
  for (const y of [1.2, 3.3]) chunks.push({ p: [0.25, y, 0], s: [0.12, 0.28, 3.8], c: "#3a3a3a" });
  // banners
  chunks.push({ p: [-1.36, 6.2, -2.6], s: [0.06, 2.2, 1.0], c: PALETTE.team });
  chunks.push({ p: [-1.36, 6.2, 2.6], s: [0.06, 2.2, 1.0], c: PALETTE.team });
  return { name: "Castle Gate", chunks };
}

/** Is `c` a (brightness-)varied shade of `ref`? vary() scales all channels together. */
function shadeOf(c: string, ref: string, tol = 0.16) {
  const a = new THREE.Color(c);
  const b = new THREE.Color(ref);
  const la = Math.hypot(a.r, a.g, a.b);
  const lb = Math.hypot(b.r, b.g, b.b);
  if (!la || !lb) return false;
  const cos = (a.r * b.r + a.g * b.g + a.b * b.b) / (la * lb);
  return cos > 0.998 && Math.abs(la / lb - 1) < tol;
}

/** Give every chunk a surface: the target's base material, with wood / roofs / metal / flags picked out by colour. */
function withSurfaces(def: TargetDef, base: Surface): TargetDef {
  for (const c of def.chunks) {
    if (c.m) continue;
    const col = new THREE.Color(c.c);
    const lum = col.r * 0.3 + col.g * 0.59 + col.b * 0.11;
    if (shadeOf(c.c, PALETTE.team, 0.05)) c.m = "plain";
    else if ([PALETTE.wood, PALETTE.woodDark].some((w) => shadeOf(c.c, w))) c.m = "wood";
    else if ([PALETTE.roofRed, PALETTE.roofBlue, PALETTE.roofOrange].some((w) => shadeOf(c.c, w, 0.05))) c.m = "tile";
    else if (shadeOf(c.c, PALETTE.sand)) c.m = "plaster";
    else if (lum < 0.06) c.m = "metal"; // dark iron bands, pipes, antennas
    else c.m = base;
  }
  return def;
}

export const TARGETS: TargetDef[] = [withSurfaces(stoneWall(), "stone"), withSurfaces(tank(), "metal"), withSurfaces(bunker(), "concrete"), withSurfaces(castleGate(), "stone")];

/** World-space AABB of a target (local chunks offset by the target position). */
export function boundsOf(def: TargetDef, ox: number, oz: number) {
  const box = new THREE.Box3();
  const m = new THREE.Matrix4();
  const corner = new THREE.Vector3();
  for (const c of def.chunks) {
    const round = c.shape && c.shape !== "box";
    const hx = round ? c.s[0] : c.s[0] / 2;
    const hz = round ? c.s[2] : c.s[2] / 2;
    const hy = c.s[1] / 2;
    m.compose(new THREE.Vector3(...c.p), new THREE.Quaternion().setFromEuler(new THREE.Euler(...(c.r ?? [0, 0, 0]))), new THREE.Vector3(1, 1, 1));
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) box.expandByPoint(corner.set(sx * hx, sy * hy, sz * hz).applyMatrix4(m));
  }
  return { min: { x: box.min.x + ox, y: 0, z: box.min.z + oz }, max: { x: box.max.x + ox, y: box.max.y, z: box.max.z + oz } };
}
