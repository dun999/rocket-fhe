import * as THREE from "three";
import { aimAtPoint, aimFor, flightSeconds, trajectoryAt, type Face } from "./flight";
import { LAUNCHER, PIVOT_HEIGHT, RAIL_LENGTH, TARGET } from "./layout";
import { boundsOf, TARGETS } from "./world/targets";
import { HOUSES } from "./world/Village";

export type ShotMode = "target" | "overshoot";

/**
 * Everything the stage needs to animate one shot.
 *  - `"target"` flies into the fortified target face.
 *  - `"overshoot"` sails cleanly OVER the target and slams into a village house behind it.
 */
export interface ShotPlan {
  index: number;
  mode: ShotMode;
  yaw: number;
  pitch: number;
  speed: number;
  /** Total ballistic flight time (s) to the ground. */
  flight: number;
  /** Time (s) at which the rocket reaches its impact point. */
  stopAt: number;
  impact: THREE.Vector3;
  muzzle: THREE.Vector3;
  /** Muzzle offset relative to the ballistic origin; fades out during flight. */
  offset: THREE.Vector3;
  /** Sim time when flight started (set by the runner). */
  simStart: number;
  /** Seeded roll rate & turbulence phase for organic non-rigid motion. */
  spinRate: number;
  wobbleSeed: number;
  /** Village house index targeted if `mode === "overshoot"`. */
  houseIndex?: number;
}

/** Secondary fiery arc launched over the target crest into a village house when overshoot resolves post-impact. */
export interface OvershootArc {
  start: THREE.Vector3;
  end: THREE.Vector3;
  apexY: number;
  duration: number;
  simStart: number;
  houseIndex: number;
  impacted: boolean;
}

export function muzzleOf(yaw: number, pitch: number): THREE.Vector3 {
  const y = (-yaw / 10) * (Math.PI / 180);
  const p = (pitch / 10) * (Math.PI / 180);
  const dir = new THREE.Vector3(Math.cos(p), Math.sin(p), 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), y);
  return new THREE.Vector3(LAUNCHER.x, PIVOT_HEIGHT, LAUNCHER.z).addScaledVector(dir, RAIL_LENGTH - 1.2);
}

/** Position along the visual path at time t (s), with subtle organic turbulence mid-flight. */
export function pathAt(plan: Pick<ShotPlan, "yaw" | "pitch" | "speed" | "flight" | "offset" | "wobbleSeed">, t: number, out = new THREE.Vector3()) {
  const p = trajectoryAt(plan.yaw, plan.pitch, t, plan.speed);
  const fade = Math.max(0, 1 - t / (plan.flight * 0.45));
  const env = Math.sin(Math.min(1, t / Math.max(0.1, plan.flight)) * Math.PI);
  const wob = Math.sin(t * 7.5 + plan.wobbleSeed) * 0.14 * env;
  return out.set(p.x + plan.offset.x * fade, p.y + plan.offset.y * fade + wob * 0.5, p.z + plan.offset.z * fade + wob);
}

/** Position along a parabolic overshoot streak from the target crest into a village house. */
export function overshootArcAt(arc: OvershootArc, t: number, out = new THREE.Vector3()) {
  const u = Math.min(1, Math.max(0, t / arc.duration));
  out.lerpVectors(arc.start, arc.end, u);
  const linearY = arc.start.y + (arc.end.y - arc.start.y) * u;
  const lift = Math.max(4, arc.apexY - Math.max(arc.start.y, arc.end.y));
  out.y = linearY + 4 * lift * u * (1 - u);
  return out;
}

/** Deterministically pick an intact front/mid village house for an overshot rocket. */
export function pickVillageHouse(shotIndex: number, damaged: readonly number[]): number {
  const front = HOUSES.map((h, idx) => ({ h, idx })).filter(({ h, idx }) => !damaged.includes(idx) && h.x < 162);
  const pool = front.length ? front : HOUSES.map((h, idx) => ({ h, idx })).filter(({ idx }) => !damaged.includes(idx));
  if (!pool.length) return shotIndex % HOUSES.length;
  return pool[(shotIndex * 7 + 3) % pool.length].idx;
}

/** The front face of a target type, as seen from the launcher. */
const faces = new Map<number, Face>();
export function faceOf(objectType: number): Face {
  const type = objectType % TARGETS.length;
  let f = faces.get(type);
  if (!f) {
    const b = boundsOf(TARGETS[type], TARGET.x, TARGET.z);
    f = { x: b.min.x - LAUNCHER.x, height: b.max.y, halfWidth: (b.max.z - b.min.z) / 2 };
    faces.set(type, f);
  }
  return f;
}

/** Launcher pose for shot `index` at a target type (public, outcome-independent). */
export const aimForShot = (index: number, objectType: number) => aimFor(index, faceOf(objectType));

/** Plan a rocket flying into the fortified target face. */
export function planShot(index: number, objectType: number): ShotPlan {
  const { yaw, pitch, speed } = aimForShot(index, objectType);
  const flight = flightSeconds(pitch, speed);
  const muzzle = muzzleOf(yaw, pitch);
  const offset = muzzle.clone(); // ballistic origin is (0,0,0)
  const wobbleSeed = index * 2.31 + 0.7;
  const base = { yaw, pitch, speed, flight, offset, wobbleSeed };
  let stopAt = flight;
  const impact = pathAt(base, flight);
  impact.y = Math.max(0.5, impact.y);

  // first point along the path that enters the target's bounds
  const b = boundsOf(TARGETS[objectType % TARGETS.length], TARGET.x, TARGET.z);
  const p = new THREE.Vector3();
  const steps = 600;
  for (let i = 1; i <= steps; i++) {
    const t = (flight * i) / steps;
    pathAt(base, t, p);
    if (p.x >= b.min.x && p.x <= b.max.x && p.z >= b.min.z && p.z <= b.max.z && p.y <= b.max.y) {
      stopAt = t;
      impact.copy(p);
      break;
    }
  }
  return {
    index,
    mode: "target",
    ...base,
    stopAt,
    impact,
    muzzle,
    simStart: 0,
    spinRate: (index % 2 === 0 ? 1 : -1) * (3.8 + (index % 3) * 1.1),
  };
}

/** Plan a hotter, higher rocket arc that sails cleanly OVER the target and hits a village house. */
export function planOvershootShot(index: number, objectType: number, houseIndex: number): ShotPlan {
  const h = HOUSES[houseIndex % HOUSES.length];
  const dx = h.x - LAUNCHER.x;
  const dy = Math.max(2.0, h.h * 0.75);
  const dz = h.z - LAUNCHER.z;
  // Slightly faster speed so the arc clears the target crest comfortably and arrives hot in the village
  const b = boundsOf(TARGETS[objectType % TARGETS.length], TARGET.x, TARGET.z);
  const speed = 47.5 + (index % 3) * 1.4;
  let { yaw, pitch } = aimAtPoint(dx, dy, dz, speed, false);
  // Guarantee clearance over the target's top edge
  const minPitch = Math.ceil(((Math.atan2(b.max.y + 4.5, b.min.x - LAUNCHER.x) * 180) / Math.PI) * 10);
  if (pitch < minPitch) pitch = minPitch;
  const flight = flightSeconds(pitch, speed);
  const muzzle = muzzleOf(yaw, pitch);
  const offset = muzzle.clone();
  const wobbleSeed = index * 3.17 + 1.4;
  const base = { yaw, pitch, speed, flight, offset, wobbleSeed };
  const targetPos = new THREE.Vector3(h.x, dy, h.z);
  const p = new THREE.Vector3();
  let bestT = flight * 0.92;
  let bestDist = Infinity;
  for (let i = 1; i <= 600; i++) {
    const t = (flight * i) / 600;
    pathAt(base, t, p);
    const d = p.distanceToSquared(targetPos);
    if (d < bestDist) {
      bestDist = d;
      bestT = t;
    }
  }
  const impact = pathAt(base, bestT);
  impact.y = Math.max(1.2, impact.y);
  return {
    index,
    mode: "overshoot",
    ...base,
    stopAt: bestT,
    impact,
    muzzle,
    simStart: 0,
    spinRate: (index % 2 === 0 ? 1 : -1) * 5.8,
    houseIndex,
  };
}

/** The shot (and optional verdict-resolved overshoot streak) currently being animated. */
export const active: { plan: ShotPlan | null; overshootArc: OvershootArc | null } = {
  plan: null,
  overshootArc: null,
};
