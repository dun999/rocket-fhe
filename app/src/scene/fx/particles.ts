import * as THREE from "three";
import { uploadFirst } from "../util";
import { currentWind } from "../world/Wind";
import { contrail } from "./Contrail";
import { flip } from "./flipbook";

/**
 * Stylized particle engine. Four instanced layers, all CPU-simulated:
 *  - puff:   low-poly spheres (smoke, dust) — lit, opaque, grow then shrink to nothing
 *  - glow:   unlit HDR spheres (fire, flashes, exhaust) — feed the bloom pass
 *  - spark:  thin unlit boxes stretched along velocity
 *  - debris: lit boxes with gravity, ground bounce and spin
 * Opaque "shrink-out" puffs (instead of alpha sprites) keep the diorama look crisp
 * and avoid sorting artefacts.
 */
export type Layer = "puff" | "glow" | "spark" | "debris";

export interface EmitOpts {
  layer: Layer;
  pos: THREE.Vector3Like;
  vel?: THREE.Vector3Like;
  /** Seconds. */
  life: number;
  size: number;
  /** Size multiplier at end of life (before the final shrink). */
  grow?: number;
  color: THREE.ColorRepresentation;
  /** Optional colour at end of life (lerped). */
  color2?: THREE.ColorRepresentation;
  /** HDR multiplier for glow/spark layers. */
  intensity?: number;
  drag?: number;
  gravity?: number;
  /** Upward acceleration (buoyancy) for smoke. */
  lift?: number;
  spin?: number;
  /** Per-axis scale for debris boxes. */
  shape?: THREE.Vector3Like;
}

export const CAP: Record<Layer, number> = { puff: 900, glow: 500, spark: 350, debris: 280 };


class Pool {
  readonly cap: number;
  count = 0;
  pos: Float32Array;
  vel: Float32Array;
  age: Float32Array;
  life: Float32Array;
  size: Float32Array;
  grow: Float32Array;
  c1: Float32Array;
  c2: Float32Array;
  drag: Float32Array;
  grav: Float32Array;
  lift: Float32Array;
  rot: Float32Array; // euler xyz
  spin: Float32Array; // angular velocity xyz
  shape: Float32Array;
  constructor(cap: number) {
    this.cap = cap;
    this.pos = new Float32Array(cap * 3);
    this.vel = new Float32Array(cap * 3);
    this.age = new Float32Array(cap);
    this.life = new Float32Array(cap);
    this.size = new Float32Array(cap);
    this.grow = new Float32Array(cap);
    this.c1 = new Float32Array(cap * 3);
    this.c2 = new Float32Array(cap * 3);
    this.drag = new Float32Array(cap);
    this.grav = new Float32Array(cap);
    this.lift = new Float32Array(cap);
    this.rot = new Float32Array(cap * 3);
    this.spin = new Float32Array(cap * 3);
    this.shape = new Float32Array(cap * 3);
  }
  /** Swap-remove particle i. */
  kill(i: number) {
    const j = --this.count;
    if (i === j) return;
    const copy = (a: Float32Array, n: number) => {
      for (let k = 0; k < n; k++) a[i * n + k] = a[j * n + k];
    };
    copy(this.pos, 3);
    copy(this.vel, 3);
    copy(this.c1, 3);
    copy(this.c2, 3);
    copy(this.rot, 3);
    copy(this.spin, 3);
    copy(this.shape, 3);
    this.age[i] = this.age[j];
    this.life[i] = this.life[j];
    this.size[i] = this.size[j];
    this.grow[i] = this.grow[j];
    this.drag[i] = this.drag[j];
    this.grav[i] = this.grav[j];
    this.lift[i] = this.lift[j];
  }
}

const tmpC = new THREE.Color();
const tmpC2 = new THREE.Color();
const m4 = new THREE.Matrix4();
const q = new THREE.Quaternion();
const e = new THREE.Euler();
const p3 = new THREE.Vector3();
const s3 = new THREE.Vector3();
const up = new THREE.Vector3(0, 1, 0);
const dir = new THREE.Vector3();

export class ParticleEngine {
  pools: Record<Layer, Pool> = {
    puff: new Pool(CAP.puff),
    glow: new Pool(CAP.glow),
    spark: new Pool(CAP.spark),
    debris: new Pool(CAP.debris),
  };
  meshes: Partial<Record<Layer, THREE.InstancedMesh>> = {};

  emit(o: EmitOpts) {
    const p = this.pools[o.layer];
    let i = p.count;
    if (i >= p.cap) {
      // recycle the oldest-looking slot (cheap: random) rather than drop the effect
      i = Math.floor(Math.random() * p.cap);
    } else p.count++;
    p.pos.set([o.pos.x, o.pos.y, o.pos.z], i * 3);
    p.vel.set([o.vel?.x ?? 0, o.vel?.y ?? 0, o.vel?.z ?? 0], i * 3);
    p.age[i] = 0;
    p.life[i] = o.life;
    p.size[i] = o.size;
    p.grow[i] = o.grow ?? 1;
    const k = o.intensity ?? 1;
    tmpC.set(o.color);
    p.c1.set([tmpC.r * k, tmpC.g * k, tmpC.b * k], i * 3);
    tmpC2.set(o.color2 ?? o.color);
    p.c2.set([tmpC2.r * k, tmpC2.g * k, tmpC2.b * k], i * 3);
    p.drag[i] = o.drag ?? 0;
    p.grav[i] = o.gravity ?? 0;
    p.lift[i] = o.lift ?? 0;
    p.rot.set([Math.random() * 6.28, Math.random() * 6.28, Math.random() * 6.28], i * 3);
    const sp = o.spin ?? 0;
    p.spin.set([(Math.random() - 0.5) * sp, (Math.random() - 0.5) * sp, (Math.random() - 0.5) * sp], i * 3);
    p.shape.set([o.shape?.x ?? 1, o.shape?.y ?? 1, o.shape?.z ?? 1], i * 3);
  }

  update(dt: number) {
    if (dt <= 0) return;
    const w = currentWind();
    const wx = Math.tanh(w.x / 4000) * 1.4;
    const wz = Math.tanh(w.z / 4000) * 1.4;
    for (const layer of Object.keys(this.pools) as Layer[]) {
      const p = this.pools[layer];
      const windMul = layer === "puff" ? 0.55 : layer === "glow" ? 0.12 : layer === "spark" ? 0.2 : 0;
      for (let i = p.count - 1; i >= 0; i--) {
        p.age[i] += dt;
        if (p.age[i] >= p.life[i]) {
          p.kill(i);
          continue;
        }
        const d = Math.exp(-p.drag[i] * dt);
        const b = i * 3;
        p.vel[b] *= d;
        p.vel[b + 2] *= d;
        p.vel[b + 1] = p.vel[b + 1] * d - p.grav[i] * dt + p.lift[i] * dt;
        p.pos[b] += (p.vel[b] + wx * windMul) * dt;
        p.pos[b + 1] += p.vel[b + 1] * dt;
        p.pos[b + 2] += (p.vel[b + 2] + wz * windMul) * dt;
        p.rot[b] += p.spin[b] * dt;
        p.rot[b + 1] += p.spin[b + 1] * dt;
        p.rot[b + 2] += p.spin[b + 2] * dt;
        if (layer === "debris" || layer === "spark") {
          const half = layer === "debris" ? p.size[i] * p.shape[b + 1] * 0.5 : 0.05;
          if (p.pos[b + 1] < half) {
            p.pos[b + 1] = half;
            if (p.vel[b + 1] < 0) {
              p.vel[b + 1] *= -0.35;
              p.vel[b] *= 0.6;
              p.vel[b + 2] *= 0.6;
              p.spin[b] *= 0.5;
              p.spin[b + 1] *= 0.5;
              p.spin[b + 2] *= 0.5;
            }
          }
        }
      }
      this.write(layer);
    }
  }

  private write(layer: Layer) {
    const mesh = this.meshes[layer];
    if (!mesh) return;
    const p = this.pools[layer];
    for (let i = 0; i < p.count; i++) {
      const b = i * 3;
      const t = p.age[i] / p.life[i];
      let s: number;
      if (layer === "puff") {
        // quick pop-in, grow, then shrink out over the last 35 %
        const pop = Math.min(1, t / 0.08);
        const g = 1 + (p.grow[i] - 1) * Math.sqrt(t);
        const out = t > 0.65 ? 1 - (t - 0.65) / 0.35 : 1;
        s = p.size[i] * pop * g * out * out;
      } else if (layer === "glow") {
        const g = 1 + (p.grow[i] - 1) * t;
        s = p.size[i] * g * (1 - t * t);
      } else if (layer === "spark") {
        s = p.size[i] * (1 - t);
      } else {
        s = p.size[i] * (t > 0.85 ? 1 - (t - 0.85) / 0.15 : 1);
      }
      p3.set(p.pos[b], p.pos[b + 1], p.pos[b + 2]);
      if (layer === "spark") {
        dir.set(p.vel[b], p.vel[b + 1], p.vel[b + 2]);
        const speed = dir.length();
        if (speed > 1e-6) q.setFromUnitVectors(up, dir.divideScalar(speed));
        else q.identity();
        s3.set(s * 0.18, s * (0.6 + speed * 0.06), s * 0.18);
      } else {
        e.set(p.rot[b], p.rot[b + 1], p.rot[b + 2]);
        q.setFromEuler(e);
        s3.set(s * p.shape[b], s * p.shape[b + 1], s * p.shape[b + 2]);
      }
      m4.compose(p3, q, s3);
      mesh.setMatrixAt(i, m4);
      tmpC.setRGB(p.c1[b], p.c1[b + 1], p.c1[b + 2]);
      tmpC2.setRGB(p.c2[b], p.c2[b + 1], p.c2[b + 2]);
      tmpC.lerp(tmpC2, Math.min(1, t * 1.4));
      mesh.setColorAt(i, tmpC);
    }
    mesh.count = p.count;
    if (p.count > 0) {
      uploadFirst(mesh.instanceMatrix, p.count);
      if (mesh.instanceColor) uploadFirst(mesh.instanceColor, p.count);
    }
  }

  clear() {
    for (const p of Object.values(this.pools)) p.count = 0;
  }
}

export const fx = new ParticleEngine();

// ───────────────────────── recipes ─────────────────────────

const rnd = (a: number, b: number) => a + Math.random() * (b - a);
function randDir(out: THREE.Vector3, upBias = 0) {
  out.set(rnd(-1, 1), rnd(-1, 1) + upBias, rnd(-1, 1));
  return out.normalize();
}
const v = new THREE.Vector3();

const NO_BACK = { x: -1, y: 0, z: 0 } as const;

/**
 * Warhead hit on the target face. Identical for every non-lethal hit (it plays before the verdict and
 * must never hint at the power): white-hot flash, a fireball blooming in front of the face, a dark
 * smoke column, a dust skirt, burning fragments and stone chunks.
 * `back` points from the face towards where the rocket came from.
 */
export function impactShort(at: THREE.Vector3Like, debrisColor: THREE.ColorRepresentation = "#9a9187", back: THREE.Vector3Like = NO_BACK) {
  const s = rnd(0.96, 1.06);
  const c = { x: at.x + back.x * 1.8, y: at.y + back.y * 1.8 + 0.3, z: at.z + back.z * 1.8 };
  // white-hot core, then a longer orange bloom
  fx.emit({ layer: "glow", pos: c, life: 0.1, size: 1.1 * s, grow: 2, color: "#fff3d6", color2: "#ffb060", intensity: 6 });
  fx.emit({ layer: "glow", pos: c, life: 0.26, size: 0.9 * s, grow: 2.2, color: "#ffc865", color2: "#b8320c", intensity: 3.5 });
  const vol = flip.emit({ kind: "explosion", pos: c, size: 10.5 * s, life: rnd(2.3, 2.7), roll: 0.5 });
  if (vol) {
    // secondary fireballs so the silhouette is never one round ball
    flip.emit({
      kind: "explosion",
      pos: { x: c.x + back.x * 1.2 + rnd(-1, 1), y: c.y + rnd(-0.3, 0.6), z: c.z + back.z * 1.2 + rnd(-1.4, 1.4) },
      size: rnd(6, 7.2) * s,
      life: rnd(1.9, 2.3),
      delay: 0.06,
      roll: 0.7,
      alpha: 0.92,
    });
    flip.emit({
      kind: "explosion",
      pos: { x: c.x + rnd(-1, 1), y: c.y + rnd(1.2, 2.2), z: c.z + rnd(-1.6, 1.6) },
      size: rnd(5, 6.2) * s,
      life: rnd(1.8, 2.2),
      delay: 0.15,
      roll: 0.7,
      alpha: 0.85,
    });
    // a thick, dark column of smoke rolling up from the blast
    for (let i = 0; i < 3; i++) {
      flip.emit({
        kind: "smoke",
        pos: { x: c.x + rnd(-0.8, 0.8), y: c.y + 0.8 + i * 1.3, z: c.z + rnd(-0.8, 0.8) },
        size: rnd(8, 10.5) * s,
        life: rnd(4.2, 5.4),
        delay: 0.22 + i * 0.16,
        vel: { x: back.x * 0.6 + rnd(-0.4, 0.4), y: rnd(1.4, 2.3), z: back.z * 0.6 + rnd(-0.4, 0.4) },
        drag: 0.18,
        alpha: 0.86,
        bright: 0.78,
      });
    }
    if (at.y < 8) {
      flip.emit({ kind: "dust", pos: { x: c.x, y: 0.05, z: c.z }, size: 12 * s, life: 2.7, roll: 0 });
      for (let i = 0; i < 3; i++) {
        const a = Math.atan2(back.z, back.x) + rnd(-1.3, 1.3);
        flip.emit({
          kind: "dust",
          pos: { x: c.x + Math.cos(a) * 2, y: 0.05, z: c.z + Math.sin(a) * 2 },
          size: rnd(6.5, 8.5),
          life: 2.4,
          delay: 0.05,
          vel: { x: Math.cos(a) * 5, y: 0, z: Math.sin(a) * 5 },
          drag: 1.3,
          roll: 0,
          alpha: 0.8,
        });
      }
    }
  } else {
    // procedural fallback while the flipbooks load
    for (let i = 0; i < 12; i++) {
      randDir(v, 0.8).multiplyScalar(rnd(4, 9) * s);
      fx.emit({
        layer: "puff",
        pos: c,
        vel: v,
        life: rnd(1.4, 2.4),
        size: rnd(0.7, 1.2) * s,
        grow: 2.2,
        color: i % 3 ? "#5b5550" : "#3e3a37",
        color2: "#a7a098",
        drag: 1.9,
        lift: rnd(1.2, 2.6),
        spin: 1,
      });
    }
    for (let i = 0; i < 10; i++) {
      randDir(v, 0.5).multiplyScalar(rnd(5, 12) * s);
      fx.emit({ layer: "glow", pos: c, vel: v, life: rnd(0.35, 0.8), size: rnd(1, 2) * s, color: "#ffd36b", color2: "#e2481f", intensity: 3.5, drag: 3, lift: 4 });
    }
  }
  // burning fragments arcing out of the blast
  for (let i = 0; i < 14; i++) {
    randDir(v, 0.9);
    v.x += back.x * 0.7;
    v.z += back.z * 0.7;
    v.normalize().multiplyScalar(rnd(8, 17));
    fx.emit({ layer: "glow", pos: c, vel: v, life: rnd(0.9, 1.6), size: rnd(0.2, 0.38), color: "#ffd27a", color2: "#d23d0e", intensity: 5, gravity: 16, drag: 0.45 });
  }
  // a few hot sparks (kept sparse: a shower of thin streaks reads as a firecracker)
  for (let i = 0; i < 8; i++) {
    randDir(v, 0.5);
    v.x += back.x;
    v.z += back.z;
    v.normalize().multiplyScalar(rnd(14, 26));
    fx.emit({ layer: "spark", pos: c, vel: v, life: rnd(0.3, 0.6), size: rnd(1, 1.5), color: "#ffc768", intensity: 6, gravity: 22, drag: 0.8 });
  }
  // stone chunks knocked off the face
  for (let i = 0; i < 16; i++) {
    randDir(v, 1.0);
    v.x += back.x * 0.8;
    v.z += back.z * 0.8;
    v.normalize().multiplyScalar(rnd(6, 15));
    fx.emit({
      layer: "debris",
      pos: { x: at.x + back.x * 0.6, y: at.y, z: at.z + back.z * 0.6 },
      vel: v,
      life: rnd(2.2, 3.4),
      size: rnd(0.25, 0.7),
      color: debrisColor,
      gravity: 24,
      spin: 12,
      shape: { x: rnd(0.6, 1.4), y: rnd(0.5, 1), z: rnd(0.6, 1.4) },
    });
  }
}

/** Big stylized explosion with randomized multi-stage sub-bursts so every blast feels organic. */
export function explosion(
  at: THREE.Vector3Like,
  scale = 1,
  debrisColor: THREE.ColorRepresentation = "#8b8680",
  back?: THREE.Vector3Like,
) {
  const jitter = rnd(0.9, 1.12) * scale;
  // bloom in front of the surface that was hit, not inside it
  if (back) at = { x: at.x + back.x * 1.6 * scale, y: at.y + back.y * 1.6 * scale + 0.3, z: at.z + back.z * 1.6 * scale };
  // core flash
  fx.emit({ layer: "glow", pos: at, life: 0.34, size: 3.2 * jitter, grow: 2.3, color: "#fff6d5", color2: "#ffb347", intensity: 6 });
  // pre-rendered volumetric fireball → smoke, plus a dust ring when it's near the ground
  const volumetric = flip.emit({ kind: "explosion", pos: at, size: 8.2 * jitter, life: rnd(2.7, 3.3), roll: 0.55 });
  if (volumetric) {
    // offset secondary blast puff for non-rigid silhouette
    flip.emit({
      kind: "explosion",
      pos: { x: at.x + rnd(-1.4, 1.4) * scale, y: at.y + rnd(0.3, 1.8) * scale, z: at.z + rnd(-1.4, 1.4) * scale },
      size: rnd(5.2, 6.8) * scale,
      life: rnd(2.2, 2.8),
      delay: rnd(0.12, 0.26),
      roll: 0.7,
      alpha: 0.85,
    });
    // dark smoke column climbing out of the fireball
    for (let i = 0; i < 3; i++) {
      flip.emit({
        kind: "smoke",
        pos: { x: at.x + rnd(-0.9, 0.9), y: at.y + (1.2 + i * 1.4) * scale, z: at.z + rnd(-0.9, 0.9) },
        size: rnd(8.5, 11) * jitter,
        life: rnd(4.2, 5.6),
        delay: 0.3 + i * 0.18,
        vel: { x: rnd(0.2, 1.1), y: rnd(1.2, 2.1), z: rnd(-0.5, 0.5) },
        drag: 0.18,
        alpha: 0.86,
        bright: 0.78,
      });
    }
    if (at.y < 8) flip.emit({ kind: "dust", pos: { x: at.x, y: 0.05, z: at.z }, size: 12.5 * jitter, life: rnd(2.3, 2.9), roll: 0 });
  }
  // burning fragments
  for (let i = 0; i < 14 * scale; i++) {
    randDir(v, 1).multiplyScalar(rnd(8, 18) * scale);
    fx.emit({ layer: "glow", pos: at, vel: v, life: rnd(1, 1.8), size: rnd(0.22, 0.42), color: "#ffd27a", color2: "#d23d0e", intensity: 5, gravity: 15, drag: 0.4 });
  }
  // fireballs (fewer when the volumetric one is playing)
  for (let i = 0; i < (volumetric ? 5 : 14) * scale; i++) {
    randDir(v, 0.5).multiplyScalar(rnd(5, 14) * scale);
    fx.emit({
      layer: "glow",
      pos: { x: at.x + v.x * 0.05, y: at.y + v.y * 0.05, z: at.z + v.z * 0.05 },
      vel: v,
      life: rnd(0.4, 0.95),
      size: rnd(1.1, 2.4) * scale,
      color: "#ffd36b",
      color2: "#e2481f",
      intensity: 3.5,
      drag: 3.1,
      lift: rnd(3, 5.5),
    });
  }
  // smoke column (procedural fallback)
  for (let i = 0; i < (volumetric ? 0 : 16) * scale; i++) {
    randDir(v, 0.9).multiplyScalar(rnd(3, 9) * scale);
    fx.emit({
      layer: "puff",
      pos: { x: at.x + rnd(-1, 1), y: at.y + rnd(0, 1.5), z: at.z + rnd(-1, 1) },
      vel: v,
      life: rnd(1.3, 2.4),
      size: rnd(0.5, 0.95) * scale,
      grow: 1.8,
      color: i % 4 === 0 ? "#9a938c" : "#bdb6ae",
      color2: "#ece6de",
      drag: 1.8,
      lift: rnd(1.5, 3.5),
      spin: 1,
    });
  }
  // ground dust skirt (procedural fallback)
  for (let i = 0; i < (volumetric ? 0 : 10) * scale; i++) {
    const a = (i / (10 * scale)) * Math.PI * 2;
    v.set(Math.cos(a), 0.15, Math.sin(a)).multiplyScalar(rnd(8, 14) * scale);
    fx.emit({
      layer: "puff",
      pos: { x: at.x, y: Math.max(0.4, at.y * 0.2), z: at.z },
      vel: v,
      life: rnd(1.0, 1.7),
      size: rnd(0.55, 1.0) * scale,
      grow: 1.7,
      color: "#d8c4a0",
      color2: "#efe6d6",
      drag: 2.8,
    });
  }
  // sparks
  for (let i = 0; i < 10 * scale; i++) {
    randDir(v, 0.6).multiplyScalar(rnd(14, 30));
    fx.emit({ layer: "spark", pos: at, vel: v, life: rnd(0.35, 0.8), size: rnd(1, 1.6), color: "#ffc768", intensity: 7, gravity: 22, drag: 0.7 });
  }
  // debris chunks
  for (let i = 0; i < 12 * scale; i++) {
    randDir(v, 1.2).multiplyScalar(rnd(6, 16));
    const sz = rnd(0.25, 0.7);
    fx.emit({
      layer: "debris",
      pos: at,
      vel: v,
      life: rnd(2.4, 3.8),
      size: sz,
      color: debrisColor,
      gravity: 24,
      spin: 14,
      shape: { x: rnd(0.6, 1.4), y: rnd(0.5, 1), z: rnd(0.6, 1.4) },
    });
  }
}

/** Dramatic fiery blast when an overshot rocket slams into a village house. */
export function villageBlast(at: THREE.Vector3Like) {
  explosion(at, 1.25, "#8f4e37");
  // extra flaming timber + ember shower + volumetric flame kick-off
  flip.emit({ kind: "fire", pos: { x: at.x, y: Math.max(1, at.y - 0.5), z: at.z }, size: 6.2, life: 2.8, alpha: 0.95, roll: 0.2 });
  for (let i = 0; i < 24; i++) {
    randDir(v, 1.1).multiplyScalar(rnd(8, 22));
    fx.emit({
      layer: "spark",
      pos: at,
      vel: v,
      life: rnd(0.8, 1.7),
      size: rnd(0.9, 1.6),
      color: i % 2 ? "#ffbe55" : "#ff6b2b",
      intensity: 7.5,
      gravity: 11,
      drag: 1.1,
    });
  }
}

/** Rocket exhaust — call every frame while flying: a hot flame plume and a continuous smoke trail. */
export function exhaust(at: THREE.Vector3Like, back: THREE.Vector3Like, _dt: number) {
  // flame: a few short-lived hot blobs stretched out behind the nozzle
  for (let i = 0; i < 3; i++) {
    const f = Math.random();
    fx.emit({
      layer: "glow",
      pos: { x: at.x - back.x * f * 1.4 + rnd(-0.08, 0.08), y: at.y - back.y * f * 1.4 + rnd(-0.08, 0.08), z: at.z - back.z * f * 1.4 + rnd(-0.08, 0.08) },
      vel: { x: -back.x * 9, y: -back.y * 9, z: -back.z * 9 },
      life: rnd(0.07, 0.13),
      size: rnd(0.32, 0.5) * (1 - f * 0.45),
      color: "#ffe2a0",
      color2: "#ff5a1a",
      intensity: 3.5,
    });
  }
  // the long trail: one continuous smoke ribbon (sprites along it read as a string of balls)
  contrail.add({ x: at.x - back.x * 0.9, y: at.y - back.y * 0.9, z: at.z - back.z * 0.9 });
}

/** Launch blast at the muzzle. */
export function launchBlast(at: THREE.Vector3Like, forward: THREE.Vector3Like) {
  contrail.cut();
  fx.emit({ layer: "glow", pos: at, life: 0.3, size: 2.8, grow: 1.9, color: "#fff6dc", color2: "#ff9a3c", intensity: 7 });
  // backblast: a burst of flame and a ground-hugging dust cloud behind the launcher
  const rear = { x: at.x - forward.x * 3, y: Math.max(0.8, at.y - 1.2), z: at.z - forward.z * 3 };
  flip.emit({ kind: "explosion", pos: rear, size: 4.2, life: 1.3, roll: 0.6, alpha: 0.75 });
  flip.emit({ kind: "dust", pos: { x: at.x - forward.x * 3, y: 0.05, z: at.z - forward.z * 3 }, size: 9, life: 2.6, roll: 0, alpha: 0.85 });
  flip.emit({ kind: "smoke", pos: { x: rear.x - forward.x * 2, y: rear.y + 0.5, z: rear.z - forward.z * 2 }, size: 6, life: 3.4, delay: 0.15, vel: { x: -forward.x * 1.5, y: 0.8, z: -forward.z * 1.5 }, drag: 0.4, alpha: 0.6, bright: 1.8 });
  for (let i = 0; i < 18; i++) {
    randDir(v, 0.2);
    v.x -= forward.x * 1.4;
    v.y = Math.abs(v.y) * 0.5;
    v.z -= forward.z * 1.4;
    v.normalize().multiplyScalar(rnd(4, 10));
    fx.emit({
      layer: "puff",
      pos: { x: at.x - forward.x * 3, y: Math.max(0.5, at.y - 1.5), z: at.z - forward.z * 3 },
      vel: v,
      life: rnd(1.4, 2.4),
      size: rnd(0.55, 1.0),
      grow: 2.0,
      color: "#efe9e2",
      color2: "#c9c2ba",
      drag: 2.2,
      lift: 0.8,
      spin: 1,
    });
  }
}

/** Lingering volumetric flames + floating embers + wind-drifting dark smoke on a damaged house. */
export function smolder(at: THREE.Vector3Like, strength = 1) {
  const hasFire = flip.has("fire");
  if (hasFire && Math.random() < 0.34) {
    flip.emit({
      kind: "fire",
      pos: { x: at.x + rnd(-1.0, 1.0), y: at.y + rnd(-0.2, 0.4), z: at.z + rnd(-1.0, 1.0) },
      size: rnd(4.2, 6.2) * strength,
      life: rnd(1.8, 2.7),
      vel: { x: rnd(-0.2, 0.2), y: rnd(0.3, 0.7), z: rnd(-0.2, 0.2) },
      drag: 0.3,
      alpha: rnd(0.78, 0.96),
      roll: 0.2,
    });
  }
  if (flip.has("smoke") && Math.random() < 0.28) {
    flip.emit({
      kind: "smoke",
      pos: { x: at.x + rnd(-0.8, 0.8), y: at.y + 1.0, z: at.z + rnd(-0.8, 0.8) },
      size: rnd(4.0, 6.0) * strength,
      life: rnd(3.4, 5.2),
      vel: { x: rnd(-0.2, 0.2), y: rnd(0.9, 1.7), z: rnd(-0.2, 0.2) },
      drag: 0.12,
      alpha: rnd(0.45, 0.68),
      roll: 0.4,
    });
  } else if (!flip.has("smoke")) {
    fx.emit({
      layer: "puff",
      pos: { x: at.x + rnd(-0.6, 0.6), y: at.y, z: at.z + rnd(-0.6, 0.6) },
      vel: { x: rnd(-0.3, 0.3), y: rnd(1.5, 2.6), z: rnd(-0.3, 0.3) },
      life: rnd(2.5, 4),
      size: rnd(0.6, 1.1) * strength,
      grow: 2.6,
      color: "#3d3936",
      color2: "#8d8780",
      drag: 0.6,
      lift: 0.6,
      spin: 0.6,
    });
  }
  // swirling glowing embers rising in the heat
  if (Math.random() < 0.55) {
    fx.emit({
      layer: "glow",
      pos: { x: at.x + rnd(-1.1, 1.1), y: at.y + rnd(-0.2, 0.6), z: at.z + rnd(-1.1, 1.1) },
      vel: { x: rnd(-0.8, 0.8), y: rnd(2.2, 5.0), z: rnd(-0.8, 0.8) },
      life: rnd(0.6, 1.4),
      size: rnd(0.14, 0.32) * strength,
      color: "#ffdc75",
      color2: "#e8491c",
      intensity: 4.5,
      drag: 0.5,
      lift: 1.2,
    });
  }
}
