import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { useGame } from "../../state/store";
import { env, glowMaterials } from "../env";
import { currentWind } from "./Wind";
import { smolder } from "../fx/particles";
import { flip } from "../fx/flipbook";
import { PALETTE } from "../layout";
import { mulberry32 } from "../util";
import { onFacade, Parts, PRIM, surfaceByColor, type Side } from "./build";
import { applySurface, type Surface } from "./surface";

export type HouseKind = "cottage" | "townhouse" | "shop" | "longhouse" | "tower" | "barn" | "church";

export interface House {
  x: number;
  z: number;
  w: number;
  d: number;
  /** Total wall height (used for smoke / damage effects). */
  h: number;
  rot: number;
  roof: string;
  wall: string;
  kind: HouseKind;
  church?: boolean;
}

/** Village layout (deterministic). Damage is looked up by index; positions are gameplay-relevant. */
export const HOUSES: House[] = (() => {
  const r = mulberry32(77);
  const roofs = [PALETTE.roofRed, PALETTE.roofOrange, PALETTE.roofBlue, "#b8553a", "#6c8a4a"];
  const walls = [PALETTE.wall, "#f0dcc0", "#e8e2d4", "#f6e3c9", "#efe2b8", "#e6d4c4"];
  const N = 0, S = Math.PI, E = Math.PI / 2, W = -Math.PI / 2; // front faces +z, −z, +x, −x
  const spots: [number, number, number, HouseKind][] = [
    [137, -6.6, N, "townhouse"], [143, -7, N, "shop"], [149.5, -7.2, N, "cottage"], [157, -6.6, N, "townhouse"], [163, -7, N, "tower"], [169.5, -6.8, N, "cottage"],
    [138, 6.8, S, "cottage"], [144.5, 7, S, "townhouse"], [157.5, 7, S, "shop"], [170, 6.6, S, "longhouse"],
    [145.6, -14, E, "cottage"], [145.6, -20.5, E, "longhouse"], [155, -15, W, "townhouse"], [155, 15, W, "cottage"], [145.6, 15, E, "townhouse"], [145.8, 21, E, "cottage"],
    [134, -18, N, "barn"], [136, 17, S, "cottage"], [173, -14, N, "longhouse"], [175, 14, S, "barn"],
  ];
  const size: Record<HouseKind, () => [number, number, number]> = {
    cottage: () => [4 + r() * 1.2, 3.8 + r() * 0.8, 2.8 + r() * 0.3],
    townhouse: () => [4.2 + r() * 0.8, 4 + r() * 0.6, 5.4],
    shop: () => [4.6 + r() * 0.6, 4 + r() * 0.4, 3.1],
    longhouse: () => [6.2 + r() * 0.8, 4.2, 2.9],
    tower: () => [3.6, 3.6, 7.6],
    barn: () => [5.4, 4.4, 3.4],
    church: () => [6, 9, 5.4],
  };
  const out: House[] = spots.map(([x, z, rot, kind]) => {
    const [w, d, h] = size[kind]();
    return {
      x,
      z,
      w,
      d,
      h,
      rot,
      kind,
      roof: kind === "barn" ? "#5d5853" : roofs[Math.floor(r() * roofs.length)],
      wall: kind === "barn" ? "#a2452f" : walls[Math.floor(r() * walls.length)],
    };
  });
  out.push({ x: 164, z: 16, w: 6, d: 9, h: 5.4, rot: S, roof: "#7c4a3a", wall: "#efe6d6", kind: "church", church: true });
  return out;
})();

const TRIM = "#fbf4e4";
const BEAM = "#5a3a24";
const STONE = "#a39a8b";
const BRICK = "#9c5a43";
const SHUTTERS = ["#4f7d5a", "#3f6d9e", "#a8473a", "#6b5aa0", "#c58a2e"];
const DOORS = ["#6e4325", "#3f6d9e", "#4f7d5a", "#8a3b2e"];
const FLOWERS = ["#e8475c", "#ffd34d", "#f28bc4", "#ffffff", "#ff8a3d"];
const GUTTER = "#7d8389";

// surface detail by palette colour (Parts looks these up per part; anything else stays plain)
{
  const reg = (c: THREE.ColorRepresentation, surf: Surface) => surfaceByColor.set(`#${new THREE.Color(c).getHexString()}`, surf);
  for (const h of HOUSES) {
    reg(h.wall, h.kind === "barn" ? "wood" : "plaster");
    reg(new THREE.Color(h.wall).offsetHSL(0, 0, -0.06), "plaster");
    reg(h.roof, "tile");
    reg(new THREE.Color(h.roof).offsetHSL(0, -0.05, -0.12), "tile");
    reg(new THREE.Color(h.roof).offsetHSL(0, 0, -0.12), "tile");
  }
  reg(TRIM, "plaster");
  for (const c of [STONE, BRICK, "#7a4232"]) reg(c, "stone");
  for (const c of [BEAM, ...DOORS, ...SHUTTERS, "#7a4a2a", "#a8743f", "#8a5a36", "#4a3a30", "#7d3424", "#8a3b2a", "#2e2620", PALETTE.wood, PALETTE.woodDark]) reg(c, "wood");
}

interface Built {
  body: THREE.BufferGeometry;
  glass: THREE.BufferGeometry;
  ruin: THREE.BufferGeometry;
  fire: THREE.BufferGeometry;
  chimneys: THREE.Vector3[];
  lanterns: [number, number, number][];
}

/** Gable roof (ridge along x) with real slab thickness, eaves, tile rows and gable ends. */
function gableRoof(p: Parts, w: number, d: number, top: number, rh: number, roof: string, wall: string) {
  const ov = 0.45;
  p.add(PRIM.gable, wall, [0, top, 0], [w, rh, d]);
  const a = Math.atan2(rh, d / 2);
  const L = Math.hypot(rh, d / 2) + ov;
  const dark = new THREE.Color(roof).offsetHSL(0, -0.05, -0.12);
  for (const s of [1, -1]) {
    // slab centre: halfway down the slope, pushed out by half the overhang
    const cz = s * (d / 4 + (Math.cos(a) * ov) / 2);
    const cy = top + rh / 2 - (Math.sin(a) * ov) / 2 + 0.1 / Math.cos(a);
    p.box(roof, [0, cy, cz], [w + 0.7, 0.2, L], [s * a, 0, 0]);
    // tile rows
    for (let k = 1; k < 5; k++) {
      const f = k / 5 - 0.5; // −0.5..0.5 along the slope
      const z = cz + s * Math.cos(a) * f * L;
      const y = cy - Math.sin(a) * f * L + 0.12;
      p.box(dark, [0, y, z], [w + 0.72, 0.06, 0.12], [s * a, 0, 0]);
    }
  }
  p.box(dark, [0, top + rh + 0.08, 0], [w + 0.8, 0.22, 0.32]); // ridge
  // zinc gutters along both eaves, each with a downpipe to the plinth
  p.surface = "metal";
  for (const s of [1, -1]) {
    const cz = s * (d / 4 + (Math.cos(a) * ov) / 2);
    const cy = top + rh / 2 - (Math.sin(a) * ov) / 2 + 0.1 / Math.cos(a);
    const ez = cz + s * Math.cos(a) * 0.5 * L + s * 0.05;
    const ey = cy - Math.sin(a) * 0.5 * L - 0.1;
    p.add(PRIM.cyl, GUTTER, [0, ey, ez], [0.09, w + 0.6, 0.09], [0, 0, Math.PI / 2]);
    const px = s * (w / 2 + 0.12);
    const pz = s * (d / 2 + 0.12);
    p.box(GUTTER, [px, ey - 0.02, (ez + pz) / 2], [0.1, 0.1, Math.abs(ez - pz) + 0.1]);
    p.add(PRIM.cyl, GUTTER, [px, (ey + 0.45) / 2, pz], [0.065, ey - 0.45, 0.065]);
  }
  p.surface = undefined;
}

function addWindow(p: Parts, glass: Parts, side: Side, w: number, d: number, u: number, y: number, o: { shutter?: string | undefined; flowers?: boolean | undefined; tall?: boolean | undefined; r: () => number }) {
  const ww = 0.78;
  const wh = o.tall ? 1.6 : 0.9;
  const f = onFacade(side, w, d, u, y, 0.04);
  p.box(TRIM, f.pos, [ww + 0.22, wh + 0.22, 0.08], [0, f.ry, 0]);
  const g = onFacade(side, w, d, u, y, 0.07);
  glass.box("#ffffff", g.pos, [ww, wh, 0.06], [0, g.ry, 0]);
  const mull = onFacade(side, w, d, u, y, 0.1);
  p.box(TRIM, mull.pos, [0.07, wh, 0.03], [0, mull.ry, 0]);
  p.box(TRIM, mull.pos, [ww, 0.07, 0.03], [0, mull.ry, 0]);
  const sill = onFacade(side, w, d, u, y - wh / 2 - 0.08, 0.1);
  p.box(TRIM, sill.pos, [ww + 0.3, 0.08, 0.2], [0, sill.ry, 0]);
  if (o.shutter)
    for (const s of [-1, 1]) {
      const sh = onFacade(side, w, d, u + s * (ww / 2 + 0.24), y, 0.06);
      p.box(o.shutter, sh.pos, [0.34, wh + 0.1, 0.06], [0, sh.ry, 0]);
    }
  if (o.flowers) {
    const bx = onFacade(side, w, d, u, y - wh / 2 - 0.24, 0.2);
    p.box("#7a4a2a", bx.pos, [ww + 0.1, 0.22, 0.26], [0, bx.ry, 0]);
    for (let k = 0; k < 4; k++) {
      const fl = onFacade(side, w, d, u - ww / 2 + 0.12 + (k * (ww - 0.24)) / 3, y - wh / 2 - 0.08, 0.2);
      p.add(PRIM.ico, FLOWERS[Math.floor(o.r() * FLOWERS.length)], fl.pos, [0.11, 0.11, 0.11]);
    }
  }
}

function door(p: Parts, side: Side, w: number, d: number, u: number, base: number, color: string, lanterns: [number, number, number][], big = false) {
  const dw = big ? 1.5 : 0.95;
  const dh = big ? 2.6 : 1.9;
  const fr = onFacade(side, w, d, u, base + dh / 2 + 0.05, 0.04);
  p.box(TRIM, fr.pos, [dw + 0.24, dh + 0.12, 0.08], [0, fr.ry, 0]);
  const dr = onFacade(side, w, d, u, base + dh / 2, 0.08);
  p.box(color, dr.pos, [dw, dh, 0.08], [0, dr.ry, 0]);
  const knob = onFacade(side, w, d, u + dw * 0.32, base + dh * 0.48, 0.14);
  p.box("#e3c36a", knob.pos, [0.09, 0.09, 0.06], [0, knob.ry, 0]);
  const step = onFacade(side, w, d, u, 0.12, 0.35);
  p.box(STONE, step.pos, [dw + 0.6, 0.24, 0.6], [0, step.ry, 0]);
  const ln = onFacade(side, w, d, u + dw / 2 + 0.38, base + dh + 0.1, 0.2);
  lanterns.push(ln.pos as [number, number, number]);
  const br = onFacade(side, w, d, u + dw / 2 + 0.38, base + dh + 0.42, 0.1);
  p.box("#2b2118", br.pos, [0.06, 0.06, 0.22], [0, br.ry, 0]);
}

function buildHouse(h: House, seed: number): Built {
  const r = mulberry32(seed * 31 + 7);
  const p = new Parts();
  const glass = new Parts();
  const ruin = new Parts();
  const fire = new Parts();
  const chimneys: THREE.Vector3[] = [];
  const lanterns: [number, number, number][] = [];
  const { w, d } = h;
  const shutter = SHUTTERS[Math.floor(r() * SHUTTERS.length)];
  const doorCol = DOORS[Math.floor(r() * DOORS.length)];
  const plinth = 0.45;
  p.box(STONE, [0, plinth / 2, 0], [w + 0.24, plinth, d + 0.24]);

  const winRow = (sides: Side[], y: number, count: (side: Side) => number, opts: { flowers?: boolean; tall?: boolean; skipCentre?: Side }) => {
    for (const side of sides) {
      const len = side === "front" || side === "back" ? w : d;
      const n = count(side);
      for (let i = 0; i < n; i++) {
        const u = n === 1 ? 0 : -len / 2 + len / (n + 1) * (i + 1);
        if (opts.skipCentre === side && Math.abs(u) < 0.9) continue;
        addWindow(p, glass, side, w, d, u, y, { shutter: h.kind === "barn" || h.kind === "church" ? undefined : shutter, flowers: opts.flowers && r() > 0.35, tall: opts.tall, r });
      }
    }
  };

  let top = plinth;
  switch (h.kind) {
    case "cottage": {
      const wh = h.h - plinth;
      p.box(h.wall, [0, plinth + wh / 2, 0], [w, wh, d]);
      top = h.h;
      door(p, "front", w, d, -w * 0.18, plinth, doorCol, lanterns);
      addWindow(p, glass, "front", w, d, w * 0.22, plinth + wh * 0.58, { shutter, flowers: true, r });
      winRow(["back", "left", "right"], plinth + wh * 0.58, (s) => (s === "back" ? 2 : 1), {});
      gableRoof(p, w, d, top, 2.1, h.roof, h.wall);
      // dormer
      if (r() > 0.4) {
        p.box(h.wall, [0.8, top + 0.8, d / 4 + 0.1], [1.1, 1.0, 1.1]);
        p.add(PRIM.gable, h.roof, [0.8, top + 1.3, d / 4 + 0.1], [1.0, 0.6, 1.4], [0, Math.PI / 2, 0]);
        glass.box("#ffffff", [0.8, top + 0.85, d / 4 + 0.68], [0.6, 0.55, 0.05]);
      }
      break;
    }
    case "townhouse": {
      const g1 = 2.6;
      const g2 = h.h - plinth - g1;
      p.box(new THREE.Color(h.wall).offsetHSL(0, 0, -0.06), [0, plinth + g1 / 2, 0], [w, g1, d]);
      // jettied upper floor with timber framing
      const y2 = plinth + g1 + g2 / 2;
      p.box(h.wall, [0, y2, 0], [w + 0.3, g2, d + 0.3]);
      p.box(BEAM, [0, plinth + g1 + 0.06, 0], [w + 0.42, 0.16, d + 0.42]);
      for (const side of ["front", "back"] as Side[]) {
        const W = w + 0.3, D = d + 0.3;
        for (const yy of [plinth + g1 + 0.12, plinth + g1 + g2 - 0.08]) {
          const b = onFacade(side, W, D, 0, yy, 0.03);
          p.box(BEAM, b.pos, [W, 0.14, 0.06], [0, b.ry, 0]);
        }
        for (const u of [-W / 2 + 0.07, -W / 6, W / 6, W / 2 - 0.07]) {
          const b = onFacade(side, W, D, u, y2, 0.03);
          p.box(BEAM, b.pos, [0.14, g2, 0.06], [0, b.ry, 0]);
        }
        for (const [u, s] of [[-W / 3, 1], [W / 3, -1]] as const) {
          const b = onFacade(side, W, D, u, y2, 0.035);
          p.box(BEAM, b.pos, [0.12, Math.hypot(W / 3, g2) * 0.98, 0.05], [0, b.ry, s * Math.atan2(W / 3, g2)]);
        }
      }
      door(p, "front", w, d, 0, plinth, doorCol, lanterns);
      winRow(["front"], plinth + g1 * 0.58, () => 2, { skipCentre: "front", flowers: true });
      winRow(["back"], plinth + g1 * 0.58, () => 2, {});
      winRow(["front", "back"], y2 + 0.1, () => 1, { flowers: true });
      winRow(["left", "right"], y2 + 0.1, () => 1, {});
      top = h.h;
      gableRoof(p, w + 0.3, d + 0.3, top, 2.3, h.roof, h.wall);
      break;
    }
    case "shop": {
      const wh = h.h - plinth;
      p.box(h.wall, [0, plinth + wh / 2, 0], [w, wh, d]);
      top = h.h;
      door(p, "front", w, d, w * 0.25, plinth, doorCol, lanterns);
      // big display window
      const dw = onFacade("front", w, d, -w * 0.15, plinth + 1.2, 0.07);
      glass.box("#ffffff", dw.pos, [1.9, 1.2, 0.06], [0, dw.ry, 0]);
      const fr = onFacade("front", w, d, -w * 0.15, plinth + 1.2, 0.04);
      p.box(BEAM, fr.pos, [2.1, 1.4, 0.06], [0, fr.ry, 0]);
      // striped awning
      const stripes = 7;
      const awn = [PALETTE.rocketRed, "#fbf4e4"];
      for (let i = 0; i < stripes; i++) {
        const u = -w / 2 + 0.2 + ((w - 0.4) / stripes) * (i + 0.5);
        const a = onFacade("front", w, d, u, plinth + 2.35, 0.55);
        p.box(awn[i % 2], a.pos, [(w - 0.4) / stripes, 0.08, 1.15], [-0.42, a.ry, 0]);
      }
      // produce crates
      for (let i = 0; i < 3; i++) {
        const c = onFacade("front", w, d, -w * 0.32 + i * 0.75, 0.3, 0.75);
        p.box("#a8743f", c.pos, [0.62, 0.42, 0.5], [0, c.ry, 0]);
        const fr2 = onFacade("front", w, d, -w * 0.32 + i * 0.75, 0.55, 0.75);
        p.box(["#e8475c", "#ffb238", "#7dbb4a"][i], fr2.pos, [0.5, 0.12, 0.4], [0, fr2.ry, 0]);
      }
      winRow(["back", "left", "right"], plinth + wh * 0.6, () => 1, {});
      gableRoof(p, w, d, top, 1.9, h.roof, h.wall);
      // sign board
      const sb = onFacade("front", w, d, 0, h.h - 0.35, 0.06);
      p.box("#f6e7c8", sb.pos, [1.8, 0.42, 0.06], [0, sb.ry, 0]);
      break;
    }
    case "longhouse": {
      const wh = h.h - plinth;
      p.box(h.wall, [0, plinth + wh / 2, 0], [w, wh, d]);
      top = h.h;
      door(p, "front", w, d, 0, plinth, doorCol, lanterns);
      winRow(["front"], plinth + wh * 0.58, () => 4, { skipCentre: "front", flowers: true });
      winRow(["back"], plinth + wh * 0.58, () => 3, {});
      winRow(["left", "right"], plinth + wh * 0.58, () => 1, {});
      const ov = 0.6;
      p.add(PRIM.hip(Math.max(0, (w - d) / (w + ov))), h.roof, [0, top, 0], [w + ov, 2.1, d + ov]);
      p.box(new THREE.Color(h.roof).offsetHSL(0, 0, -0.12), [0, top + 0.06, 0], [w + ov + 0.04, 0.14, d + ov + 0.04]);
      break;
    }
    case "tower": {
      const wh = h.h - plinth;
      p.box(h.wall, [0, plinth + wh / 2, 0], [w, wh, d]);
      // stone quoins on the corners
      for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]])
        for (let y = plinth + 0.3; y < h.h - 0.2; y += 0.7) p.box(STONE, [sx * (w / 2 - 0.12), y, sz * (d / 2 - 0.12)], [0.3, 0.32, 0.3]);
      p.box(BEAM, [0, plinth + wh / 3, 0], [w + 0.1, 0.14, d + 0.1]);
      p.box(BEAM, [0, plinth + (2 * wh) / 3, 0], [w + 0.1, 0.14, d + 0.1]);
      top = h.h;
      door(p, "front", w, d, 0, plinth, doorCol, lanterns);
      winRow(["front"], plinth + wh / 2, () => 1, { flowers: true });
      winRow(["front", "back", "left", "right"], plinth + (wh * 5) / 6, () => 1, {});
      winRow(["back", "left", "right"], plinth + wh / 2, () => 1, {});
      p.add(PRIM.pyramid, h.roof, [0, top, 0], [w + 0.9, 3.2, d + 0.9]);
      p.add(PRIM.cyl6, "#e3c36a", [0, top + 3.4, 0], [0.06, 0.6, 0.06]);
      break;
    }
    case "barn": {
      const wh = h.h - plinth;
      p.box(h.wall, [0, plinth + wh / 2, 0], [w, wh, d]);
      for (const side of ["front", "back"] as Side[])
        for (let u = -w / 2 + 0.3; u < w / 2; u += 0.55) {
          const b = onFacade(side, w, d, u, plinth + wh / 2, 0.02);
          p.box("#7d3424", b.pos, [0.06, wh, 0.04], [0, b.ry, 0]);
        }
      // big double door with white cross braces
      const dw = 2.4, dh = 2.6;
      const dr = onFacade("front", w, d, 0, plinth + dh / 2, 0.05);
      p.box("#8a3b2a", dr.pos, [dw, dh, 0.08], [0, dr.ry, 0]);
      const fr = onFacade("front", w, d, 0, plinth + dh / 2, 0.09);
      p.box("#fbf4e4", fr.pos, [dw, 0.12, 0.04], [0, fr.ry, 0]);
      for (const s of [-1, 1]) {
        const x = onFacade("front", w, d, (s * dw) / 4, plinth + dh / 2, 0.1);
        p.box("#fbf4e4", x.pos, [0.12, Math.hypot(dw / 2, dh) * 0.95, 0.04], [0, x.ry, s * Math.atan2(dw / 2, dh)]);
        p.box("#fbf4e4", x.pos, [0.12, Math.hypot(dw / 2, dh) * 0.95, 0.04], [0, x.ry, -s * Math.atan2(dw / 2, dh)]);
      }
      const hay = onFacade("front", w, d, 0, plinth + dh + 0.6, 0.06);
      glass.box("#ffffff", hay.pos, [0.9, 0.7, 0.05], [0, hay.ry, 0]);
      lanterns.push(onFacade("front", w, d, dw / 2 + 0.4, plinth + dh + 0.2, 0.2).pos as [number, number, number]);
      top = h.h;
      gableRoof(p, w, d, top, 2.6, h.roof, h.wall);
      break;
    }
    case "church": {
      const wh = h.h - plinth;
      p.box(h.wall, [0, plinth + wh / 2, 0], [w, wh, d]);
      // buttresses
      for (const s of [-1, 1]) for (let z = -d / 2 + 1.2; z < d / 2; z += 2.2) p.box(STONE, [s * (w / 2 + 0.2), plinth + 1.4, z], [0.45, 2.8, 0.5]);
      top = h.h;
      // tall arched windows (stained glass glows at night)
      for (const side of ["left", "right"] as Side[])
        for (const u of [-2.6, 0, 2.6]) {
          addWindow(p, glass, side, w, d, u, plinth + 2.6, { tall: true, r });
          const arch = onFacade(side, w, d, u, plinth + 3.45, 0.05);
          p.add(PRIM.cyl, TRIM, arch.pos, [0.5, 0.08, 0.5], [Math.PI / 2, 0, arch.ry]);
        }
      // big front door with arch + rose window
      door(p, "front", w, d, 0, plinth, "#5a3a24", lanterns, true);
      const arch = onFacade("front", w, d, 0, plinth + 2.75, 0.06);
      p.add(PRIM.cyl, TRIM, arch.pos, [0.88, 0.1, 0.88], [Math.PI / 2, 0, arch.ry]);
      const rose = onFacade("front", w, d, 0, h.h + 1.2, 0.08);
      glass.add(PRIM.cyl, "#ffffff", rose.pos, [0.65, 0.06, 0.65], [Math.PI / 2, 0, rose.ry]);
      gableRoof(p, w, d, top, 3.4, h.roof, h.wall);
      // bell tower behind the nave
      const tz = -d / 2 - 1.5;
      const th = 11;
      p.box(h.wall, [0, th / 2, tz], [3, th, 3]);
      p.box(STONE, [0, 0.6, tz], [3.3, 1.2, 3.3]);
      p.box(BEAM, [0, th - 2.8, tz], [3.15, 0.18, 3.15]);
      for (const side of ["front", "back", "left", "right"] as Side[]) {
        const o = onFacade(side, 3, 3, 0, th - 1.4, 0.02);
        p.box("#2e2620", [o.pos[0], o.pos[1], o.pos[2] + tz], [1.2, 1.7, 0.08], [0, o.ry, 0]);
      }
      const clock = onFacade("front", 3, 3, 0, th - 4.2, 0.05);
      p.add(PRIM.cyl, "#fff6d8", [clock.pos[0], clock.pos[1], clock.pos[2] + tz], [0.75, 0.08, 0.75], [Math.PI / 2, 0, 0]);
      p.box("#2b2118", [0, th - 4.0, -d / 2 - 1.5 + 1.62], [0.07, 0.5, 0.04]);
      p.box("#2b2118", [0.18, th - 4.2, -d / 2 - 1.5 + 1.62], [0.38, 0.07, 0.04]);
      p.add(PRIM.pyramid, h.roof, [0, th, tz], [3.6, 5.2, 3.6]);
      p.box("#e3c36a", [0, th + 5.6, tz], [0.1, 1.0, 0.1]);
      p.box("#e3c36a", [0, th + 5.75, tz], [0.55, 0.1, 0.1]);
      break;
    }
  }

  // chimneys on the back slope (not churches, towers or barns)
  if (h.kind === "cottage" || h.kind === "townhouse" || h.kind === "shop" || h.kind === "longhouse") {
    const xs = h.kind === "longhouse" ? [-w * 0.3, w * 0.3] : [w * (r() > 0.5 ? 0.28 : -0.28)];
    for (const cx of xs) {
      const cz = -d * 0.18;
      p.box(BRICK, [cx, top + 1.4, cz], [0.62, 2.0, 0.62]);
      p.box("#7a4232", [cx, top + 2.45, cz], [0.8, 0.14, 0.8]);
      chimneys.push(new THREE.Vector3(cx, top + 2.6, cz));
    }
  }

  // ruin variant: charred stumps of wall, a fallen roof, rubble and burning windows
  const char = "#4a403a";
  ruin.box(STONE, [0, plinth / 2, 0], [w + 0.24, plinth, d + 0.24]);
  const rr = mulberry32(seed * 17 + 3);
  for (const side of ["front", "back", "left", "right"] as Side[]) {
    const len = side === "front" || side === "back" ? w : d;
    const pieces = 3;
    for (let i = 0; i < pieces; i++) {
      const hh = 0.8 + rr() * Math.min(2.4, h.h * 0.5);
      const o = onFacade(side, w, d, -len / 2 + (len / pieces) * (i + 0.5), plinth + hh / 2, -0.15);
      ruin.box(i % 2 ? char : "#5b524b", o.pos, [len / pieces + 0.02, hh, 0.3], [0, o.ry, 0]);
    }
    const f = onFacade(side, w, d, 0, plinth + 0.9, -0.02);
    fire.box("#ffffff", f.pos, [Math.min(1.2, len * 0.3), 0.8, 0.06], [0, f.ry, 0]);
  }
  ruin.box("#3a2a24", [0.3, plinth + 0.9, 0.2], [w * 0.9, 0.22, d * 0.75], [0.35, 0.2, 0.25]);
  ruin.box("#2e2420", [-0.4, plinth + 0.5, -0.3], [w * 0.7, 0.2, d * 0.5], [-0.25, 0.6, -0.15]);
  for (let i = 0; i < 9; i++) {
    const s = 0.3 + rr() * 0.6;
    ruin.box(rr() > 0.5 ? char : STONE, [(rr() - 0.5) * (w + 2), s / 2, (rr() - 0.5) * (d + 2)], [s * 1.4, s, s], [rr() * 3, rr() * 3, rr() * 3]);
  }

  return { body: p.merge()!, glass: glass.merge()!, ruin: ruin.merge()!, fire: fire.merge()!, chimneys, lanterns };
}

/** Village square furniture: well, market stall, carts, barrels, haystacks, lamp posts, benches. */
function buildProps() {
  const p = new Parts();
  const lamps = new Parts();
  // well
  const wx = 164, wz = -13.5;
  p.add(PRIM.cyl, STONE, [wx, 0.5, wz], [1.1, 1.0, 1.1]);
  p.add(PRIM.cyl, "#3d5a7a", [wx, 1.01, wz], [0.85, 0.02, 0.85]);
  for (const s of [-1, 1]) p.box(PALETTE.woodDark, [wx + s * 0.95, 1.7, wz], [0.16, 1.6, 0.16]);
  p.box(PALETTE.woodDark, [wx, 2.45, wz], [2.1, 0.14, 0.14]);
  p.add(PRIM.gable, PALETTE.roofRed, [wx, 2.5, wz], [2.4, 0.7, 1.6]);
  p.add(PRIM.cyl, PALETTE.wood, [wx, 1.9, wz], [0.18, 0.5, 0.18]);
  // market stall
  const mx = 160.5, mz = -19.5;
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) p.box(PALETTE.woodDark, [mx + sx * 1.3, 1.1, mz + sz * 0.8], [0.12, 2.2, 0.12]);
  p.box(PALETTE.wood, [mx, 0.9, mz], [2.8, 0.14, 1.8]);
  for (let i = 0; i < 6; i++) p.box(i % 2 ? "#fbf4e4" : "#3f6d9e", [mx - 1.25 + i * 0.5, 2.35, mz], [0.5, 0.08, 2.1], [0, 0, i % 2 ? 0.08 : -0.08]);
  for (let i = 0; i < 5; i++) p.add(PRIM.ico, ["#e8475c", "#ffb238", "#7dbb4a", "#f28bc4", "#ffd34d"][i], [mx - 1.0 + i * 0.5, 1.12, mz + (i % 2) * 0.3], [0.22, 0.18, 0.22]);
  // barrels & crates
  const barrels: [number, number][] = [[141.2, -3.6], [141.9, -3.3], [159.6, 3.6], [166.5, -3.4], [133.2, -14.5]];
  for (const [x, z] of barrels) {
    p.add(PRIM.cyl, "#8a5a36", [x, 0.5, z], [0.38, 1.0, 0.38]);
    p.add(PRIM.cyl, "#4a3a30", [x, 0.75, z], [0.4, 0.06, 0.4]);
    p.add(PRIM.cyl, "#4a3a30", [x, 0.25, z], [0.4, 0.06, 0.4]);
  }
  for (const [x, z, s] of [[135.4, -3.7, 0.6], [135.9, -3.2, 0.45], [161.2, 3.4, 0.55], [172, 3.2, 0.6]] as const) p.box("#a8743f", [x, s / 2, z], [s, s, s], [0, x, 0]);
  // haystacks by the barns
  for (const [x, z] of [[129.6, -18.6], [129.9, -16.4], [179.4, 13.2]]) {
    p.add(PRIM.cyl, "#e2bf5a", [x, 0.6, z], [0.9, 1.2, 0.9]);
    p.add(PRIM.cone, "#d8b04a", [x, 1.2, z], [0.95, 0.8, 0.95]);
  }
  // a hand cart
  const cx = 167.8, cz = 3.4;
  p.box(PALETTE.wood, [cx, 0.85, cz], [2.0, 0.5, 1.1], [0, 0.3, 0]);
  for (const s of [-1, 1]) p.add(PRIM.cyl, PALETTE.woodDark, [cx + 0.15, 0.48, cz + s * 0.62], [0.48, 0.1, 0.48], [Math.PI / 2, 0, 0]);
  p.box(PALETTE.woodDark, [cx - 1.4, 0.75, cz - 0.45], [1.2, 0.08, 0.08], [0, 0.3, -0.2]);
  // benches
  for (const [x, z, ry] of [[152.6, -4.0, 0], [147.6, 4.0, 0]] as const) {
    p.box(PALETTE.wood, [x, 0.48, z], [1.8, 0.1, 0.45], [0, ry, 0]);
    for (const s of [-1, 1]) p.box(PALETTE.woodDark, [x + s * 0.7, 0.24, z], [0.1, 0.48, 0.4], [0, ry, 0]);
  }
  // lamp posts along the main street and by the launcher pad (none near the target: they'd block the impact camera)
  const posts: [number, number][] = [[131, -3.2], [140, 3.2], [147.4, -3.2], [153.4, 3.2], [160.2, -3.2], [166.5, 3.2], [174.5, -3.2], [-4, 6.5], [-4, -6.5]];
  for (const [x, z] of posts) {
    p.add(PRIM.cyl6, "#2f2a26", [x, 1.6, z], [0.09, 3.2, 0.09]);
    p.add(PRIM.cyl6, "#2f2a26", [x, 0.15, z], [0.22, 0.3, 0.22]);
    p.box("#2f2a26", [x, 3.25, z], [0.5, 0.08, 0.5]);
    lamps.box("#ffffff", [x, 3.55, z], [0.34, 0.5, 0.34]);
    p.add(PRIM.pyramid, "#2f2a26", [x, 3.8, z], [0.55, 0.32, 0.55]);
  }
  return { props: p.merge()!, lamps: lamps.merge()!, lampSpots: posts };
}

function lanternGeometry(spots: { at: THREE.Vector3 }[]) {
  const p = new Parts();
  for (const s of spots) p.box("#ffffff", [s.at.x, s.at.y, s.at.z], [0.24, 0.32, 0.24]);
  return p.merge();
}

const bodyMat = applySurface(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88 }), { perVertex: true });

export function Village() {
  const damaged = useGame((s) => s.damagedHouses);
  const built = useMemo(() => HOUSES.map((h, i) => buildHouse(h, i)), []);
  const props = useMemo(() => buildProps(), []);
  // chimney + lantern positions in world space
  const world = useMemo(() => {
    const chimneys: { at: THREE.Vector3; house: number }[] = [];
    const lanterns: { at: THREE.Vector3; house: number }[] = [];
    const m = new THREE.Matrix4();
    HOUSES.forEach((h, i) => {
      m.makeRotationY(h.rot).setPosition(h.x, 0, h.z);
      built[i].chimneys.forEach((c) => chimneys.push({ at: c.clone().applyMatrix4(m), house: i }));
      built[i].lanterns.forEach((l) => lanterns.push({ at: new THREE.Vector3(...l).applyMatrix4(m), house: i }));
    });
    return { chimneys, lanterns, lanternGeo: lanternGeometry(lanterns) };
  }, [built]);

  const acc = useRef(0);
  useFrame((_, dt) => {
    if (!damaged.length) return;
    acc.current += dt;
    while (acc.current > 0.12) {
      acc.current -= 0.12;
      for (const i of damaged) {
        const h = HOUSES[i];
        smolder({ x: h.x, y: Math.min(h.h, 3) * 0.8, z: h.z }, 1);
      }
    }
  });

  return (
    <group>
      {HOUSES.map((h, i) => {
        const b = built[i];
        const isRuin = damaged.includes(i);
        return (
          <group key={i} position={[h.x, 0, h.z]} rotation-y={h.rot}>
            {isRuin ? (
              <>
                <mesh geometry={b.ruin} material={bodyMat} castShadow receiveShadow />
                {!flip.has("fire") && <mesh geometry={b.fire} material={glowMaterials.fire} />}
              </>
            ) : (
              <>
                <mesh geometry={b.body} material={bodyMat} castShadow receiveShadow />
                <mesh geometry={b.glass} material={glowMaterials.window} />
              </>
            )}
          </group>
        );
      })}
      <mesh geometry={props.props} material={bodyMat} castShadow receiveShadow />
      <mesh geometry={props.lamps} material={glowMaterials.lamp} />
      {world.lanternGeo && <mesh geometry={world.lanternGeo} material={glowMaterials.lamp} />}
      <ChimneySmoke chimneys={world.chimneys} damaged={damaged} />
      <Windmill />
      <Fences />
    </group>
  );
}

function Windmill() {
  const blades = useRef<THREE.Group>(null);
  useFrame((_, dt) => {
    if (blades.current) blades.current.rotation.x += dt * 0.6;
  });
  const body = useMemo(() => {
    const p = new Parts();
    p.add(PRIM.cyl, STONE, [0, 0.4, 0], [2.4, 0.8, 2.4]);
    p.add(PRIM.cone, "#efe3cf", [0, 0, 0], [2.2, 8.5, 2.2]);
    p.add(PRIM.cyl, "#efe3cf", [0, 4, 0], [1.45, 8, 1.45]);
    p.add(PRIM.cyl, "#efe3cf", [0, 2.2, 0], [1.85, 4.4, 1.85]);
    p.box(BEAM, [0, 4.4, 0], [3.9, 0.16, 3.9], [0, Math.PI / 8, 0]);
    p.add(PRIM.cone, PALETTE.roofRed, [0, 8, 0], [1.95, 2.4, 1.95]);
    // door + windows
    p.box(TRIM, [-1.82, 1.0, 0], [0.1, 2.0, 1.1]);
    p.box(PALETTE.woodDark, [-1.83, 1.0, 0], [0.13, 1.8, 0.9]);
    // gallery railing
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      p.box(BEAM, [Math.cos(a) * 1.95, 4.75, Math.sin(a) * 1.95], [0.08, 0.6, 0.08]);
    }
    return p.merge()!;
  }, []);
  const glass = useMemo(() => {
    const p = new Parts();
    p.box("#ffffff", [-1.5, 6.0, 0], [0.1, 0.7, 0.55]);
    p.box("#ffffff", [0, 6.4, -1.42], [0.55, 0.7, 0.1]);
    return p.merge()!;
  }, []);
  const sails = useMemo(() => {
    const p = new Parts();
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      const c = Math.cos(a), s = Math.sin(a);
      p.box(PALETTE.woodDark, [0, s * 2.4, c * 2.4], [0.14, 0.14, 4.8], [a, 0, 0]);
      // lattice sail
      p.box("#f7f1e6", [0.05, s * 2.9 + c * 0.45, c * 2.9 - s * 0.45], [0.06, 0.04, 3.4], [a, 0, 0]);
      p.box("#f7f1e6", [0.05, s * 2.9 + c * 0.45, c * 2.9 - s * 0.45], [0.05, 0.82, 3.3], [a, 0, 0]);
    }
    p.add(PRIM.cyl, PALETTE.woodDark, [0, 0, 0], [0.38, 0.7, 0.38], [0, 0, Math.PI / 2]);
    return p.merge()!;
  }, []);
  return (
    <group position={[176, 0, -22]} rotation-y={-0.4}>
      <mesh geometry={body} material={bodyMat} castShadow receiveShadow />
      <mesh geometry={glass} material={glowMaterials.window} />
      <group ref={blades} position={[-2.1, 7.6, 0]}>
        <mesh geometry={sails} material={bodyMat} castShadow />
      </group>
    </group>
  );
}

function Fences() {
  const geo = useMemo(() => {
    const p = new Parts();
    for (const z of [-26, 26]) {
      for (let x = 131; x <= 178; x += 2.5) {
        p.box(PALETTE.wood, [x, 0.55, z], [0.18, 1.1, 0.18]);
        p.add(PRIM.pyramid, PALETTE.wood, [x, 1.1, z], [0.18, 0.18, 0.18]);
      }
      for (const y of [0.45, 0.85]) p.box(PALETTE.wood, [154.5, y, z], [47.5, 0.12, 0.08]);
    }
    return p.merge()!;
  }, []);
  return <mesh geometry={geo} material={bodyMat} castShadow />;
}

const PUFFS = 7;
const UP = new THREE.Vector3(0, 1, 0);
const smokeMat = new THREE.MeshStandardMaterial({ color: "#efebe6", roughness: 1, emissive: new THREE.Color("#ffffff"), emissiveIntensity: 0.12 });
const SMOKE_DAY = new THREE.Color("#efebe6");
const SMOKE_NIGHT = new THREE.Color("#7c849c");
const SMOKE_GLOW_DAY = new THREE.Color("#ffffff");
const SMOKE_GLOW_NIGHT = new THREE.Color("#56608a");

/**
 * Continuous chimney plumes: each chimney loops a short chain of puffs that rise, swell, lean
 * with the (public) wind and shrink away — one instanced draw for the whole village.
 */
function ChimneySmoke({ chimneys, damaged }: { chimneys: { at: THREE.Vector3; house: number }[]; damaged: number[] }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const geo = useMemo(() => new THREE.IcosahedronGeometry(1, 1), []);
  const seeds = useMemo(() => chimneys.map((_, i) => mulberry32(i * 97 + 5)()), [chimneys]);
  const lean = useRef({ x: 0.5, z: 0 });
  const m = useMemo(() => new THREE.Matrix4(), []);
  const q = useMemo(() => new THREE.Quaternion(), []);
  const p = useMemo(() => new THREE.Vector3(), []);
  const sc = useMemo(() => new THREE.Vector3(), []);
  const nextWisp = useRef<number[]>([]);
  useFrame((state, dt) => {
    const mesh = ref.current;
    if (!mesh) return;
    // with the volumetric flipbooks loaded, lit chimneys breathe pale sim-smoke wisps instead of beads
    const wisps = flip.has("smoke");
    const w = currentWind();
    // wind units are large integers; squash them into a gentle lean that eases between turns
    const tx = 0.35 + Math.tanh(w.x / 4000) * 0.9;
    const tz = Math.tanh(w.z / 4000) * 0.9;
    lean.current.x += (tx - lean.current.x) * Math.min(1, dt * 0.8);
    lean.current.z += (tz - lean.current.z) * Math.min(1, dt * 0.8);
    const t = state.clock.elapsedTime;
    mesh.visible = !wisps;
    if (!wisps) {
      smokeMat.color.copy(SMOKE_DAY).lerp(SMOKE_NIGHT, env.t);
      // faint self-light keeps night smoke a soft moonlit grey instead of black beads
      smokeMat.emissive.copy(SMOKE_GLOW_DAY).lerp(SMOKE_GLOW_NIGHT, env.t);
      smokeMat.emissiveIntensity = 0.12 + 0.3 * env.t;
      let k = 0;
      chimneys.forEach((c, ci) => {
        const alive = !damaged.includes(c.house);
        for (let i = 0; i < PUFFS; i++, k++) {
          const ph = (t * 0.12 + seeds[ci] + i / PUFFS) % 1;
          const rise = ph * 6.5;
          const sway = Math.sin(t * 0.9 + ci * 1.7 + ph * 5) * 0.25 * ph;
          p.set(c.at.x + lean.current.x * rise * rise * 0.22 + sway, c.at.y + rise, c.at.z + lean.current.z * rise * rise * 0.22 + sway * 0.6);
          // about half the chimneys are lit; puffs start tiny, swell a little and shrink away
          const size = alive && seeds[ci] < 0.55 ? (0.22 + ph * 0.5) * Math.min(1, ph * 6) * Math.min(1, (1 - ph) * 2.5) : 0;
          q.setFromAxisAngle(UP, ph * 2 + ci);
          m.compose(p, q, sc.setScalar(size));
          mesh.setMatrixAt(k, m);
        }
      });
      mesh.instanceMatrix.needsUpdate = true;
    } else {
      const nw = nextWisp.current;
      chimneys.forEach((c, ci) => {
        if (seeds[ci] >= 0.55 || damaged.includes(c.house)) return;
        nw[ci] ??= t + seeds[ci] * 2;
        if (t < nw[ci]) return;
        nw[ci] = t + 1.5 + Math.random() * 0.6;
        flip.emit({
          kind: "smoke",
          pos: { x: c.at.x, y: c.at.y - 0.3, z: c.at.z },
          size: 3.8,
          life: 7,
          alpha: 0.72,
          bright: 4.6,
          vel: { x: lean.current.x * 0.9, y: 0.25, z: lean.current.z * 0.9 },
          drag: 0.02,
          roll: 0.15,
        });
      });
    }
  });
  // the offline cinematic re-creates the plumes from these (lit chimneys only)
  const lit = useMemo(() => chimneys.filter((c, i) => seeds[i] < 0.55 && !damaged.includes(c.house)).map((c) => c.at.toArray()), [chimneys, seeds, damaged]);
  return <instancedMesh name="chimneySmoke" userData={{ chimneys: lit }} ref={ref} args={[geo, smokeMat, chimneys.length * PUFFS]} frustumCulled={false} />;
}
