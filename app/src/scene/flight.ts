/**
 * Visual flight model. Angles are in tenths of a degree; distances in metres, +x downrange
 * from the launcher. Every rocket gets subtle organic arc variation seeded from its shot index,
 * and overshot rockets can solve a hotter arc that sails cleanly over the target into the village.
 */
import { mulberry32 } from "./util";

const V0 = 44.29446918; // standard launch speed (m/s): 200 m max range at 45°
const G = 9.81;

/** Where on the target's front face a shot may strike. */
export interface Face {
  /** Downrange distance of the front face (m). */
  x: number;
  /** Height of the target (m). */
  height: number;
  /** Half the target's width across the firing line (m). */
  halfWidth: number;
}

/** Solve the low ballistic arc from (0,0,0) through (dx, dy, dz) at launch speed `speed`. */
export function aimAtPoint(dx: number, dy: number, dz: number, speed = V0, high = false): { yaw: number; pitch: number; speed: number } {
  const d = Math.hypot(dx, dz);
  const a = (G * d * d) / (2 * speed * speed);
  const disc = Math.max(0, d * d - 4 * a * (dy + a));
  const u = (d + (high ? 1 : -1) * Math.sqrt(disc)) / (2 * a);
  const pitch = Math.round(((Math.atan(u) * 180) / Math.PI) * 10);
  const yaw = Math.round(((Math.atan2(dz, dx) * 180) / Math.PI) * 10);
  return { yaw, pitch, speed };
}

/**
 * The launcher pose for shot `index`: aim at a seeded point on the front face (28–72 % of the
 * height, within the middle 65 % of the width) with subtle speed variation for an organic feel.
 */
export function aimFor(index: number, face: Face): { yaw: number; pitch: number; speed: number } {
  const r = mulberry32(0x5eed + index * 7919);
  const h = face.height * (0.28 + r() * 0.44);
  const z = (r() * 2 - 1) * face.halfWidth * 0.65;
  const speed = V0 * (0.94 + r() * 0.14); // subtle loft diversity — never stiff/identical
  return aimAtPoint(face.x, h, z, speed, false);
}

/** Total flight time to the ground (s). */
export function flightSeconds(pitch: number, speed = V0): number {
  return (2 * speed * Math.sin((pitch / 10) * (Math.PI / 180))) / G;
}

/** Ballistic position at time t (s), from an origin at the launcher projected to the ground. */
export function trajectoryAt(yaw: number, pitch: number, tSeconds: number, speed = V0): { x: number; y: number; z: number } {
  const p = (pitch / 10) * (Math.PI / 180);
  const yw = (yaw / 10) * (Math.PI / 180);
  const T = (2 * speed * Math.sin(p)) / G;
  const t = Math.min(Math.max(tSeconds, 0), T);
  const horiz = speed * Math.cos(p) * t;
  return { x: horiz * Math.cos(yw), y: speed * Math.sin(p) * t - 0.5 * G * t * t, z: horiz * Math.sin(yw) };
}
