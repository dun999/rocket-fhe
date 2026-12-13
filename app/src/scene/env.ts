import * as THREE from "three";

/**
 * Time of day, shared by the sky, lights, materials, critters and ambience.
 *  t = 0 → day, 0.5 → sunset/moonrise, 1 → night. Animated by <DayNight/>.
 */
export const env = {
  t: 0,
  /** Unit direction towards the sun / moon (world space). */
  sunDir: new THREE.Vector3(),
  moonDir: new THREE.Vector3(),
  /** Direction of the main (shadow-casting) light: sun by day, moon by night. */
  keyDir: new THREE.Vector3(),
  keyColor: new THREE.Color(),
  keyIntensity: 2.6,
  skyTop: new THREE.Color(),
  skyHorizon: new THREE.Color(),
  skyBottom: new THREE.Color(),
  /** 0..1: how lit-up windows, lamps and fireflies are. */
  glow: 0,
};

const C = (h: string) => new THREE.Color(h);
const DAY = { top: C("#5fb4ff"), horizon: C("#ffe3c2"), bottom: C("#c9d9e8"), key: C("#fff1dc") };
const DUSK = { top: C("#4b5fa8"), horizon: C("#ff9a6b"), bottom: C("#b98fa0"), key: C("#ff9a5c") };
const NIGHT = { top: C("#0b1430"), horizon: C("#2c3d6b"), bottom: C("#1a2342"), key: C("#9fb8ff") };

function dir(out: THREE.Vector3, elevDeg: number, azDeg: number) {
  const e = THREE.MathUtils.degToRad(elevDeg);
  const a = THREE.MathUtils.degToRad(azDeg);
  return out.set(Math.cos(e) * Math.cos(a), Math.sin(e), Math.cos(e) * Math.sin(a));
}

function tri(out: THREE.Color, a: THREE.Color, b: THREE.Color, c: THREE.Color, t: number) {
  return t < 0.5 ? out.copy(a).lerp(b, t * 2) : out.copy(b).lerp(c, t * 2 - 1);
}

const smooth = (x: number) => x * x * (3 - 2 * x);

/** Recompute every derived value for a given t (0 day … 1 night). */
export function applyTime(t: number) {
  env.t = t;
  // The sun sinks behind the village (downrange, +x) while the moon climbs on the other side,
  // so the swap plays out in front of the usual camera angles.
  dir(env.sunDir, THREE.MathUtils.lerp(50, -18, smooth(Math.min(1, t * 1.25))), THREE.MathUtils.lerp(135, 25, t));
  dir(env.moonDir, THREE.MathUtils.lerp(-18, 42, smooth(Math.max(0, t * 1.25 - 0.25))), THREE.MathUtils.lerp(-80, -35, t));
  tri(env.skyTop, DAY.top, DUSK.top, NIGHT.top, t);
  tri(env.skyHorizon, DAY.horizon, DUSK.horizon, NIGHT.horizon, t);
  tri(env.skyBottom, DAY.bottom, DUSK.bottom, NIGHT.bottom, t);
  tri(env.keyColor, DAY.key, DUSK.key, NIGHT.key, t);
  // key light: sun while it is up, moon after it has set — both are low at the hand-over, so no pop
  const useSun = t < 0.5;
  const src = useSun ? env.sunDir : env.moonDir;
  env.keyDir.copy(src);
  if (env.keyDir.y < 0.12) env.keyDir.y = 0.12; // keep shadows sane near the horizon
  env.keyDir.normalize();
  const height = Math.max(0, src.y);
  env.keyIntensity = useSun ? 0.35 + 2.25 * Math.min(1, height / 0.75) : 0.25 + 0.75 * Math.min(1, height / 0.65);
  env.glow = smooth(THREE.MathUtils.clamp((t - 0.35) / 0.5, 0, 1));
}

applyTime(0);

/** Shared materials whose glow follows the time of day. */
export const glowMaterials = {
  window: new THREE.MeshStandardMaterial({ color: "#8fc8ef", roughness: 0.25, metalness: 0.1, emissive: new THREE.Color("#ffc46b"), emissiveIntensity: 0 }),
  lamp: new THREE.MeshStandardMaterial({ color: "#fff2c4", roughness: 0.4, emissive: new THREE.Color("#ffbf5e"), emissiveIntensity: 0.2 }),
  /** Burning houses: always glowing. */
  fire: new THREE.MeshStandardMaterial({ color: "#1a1a1a", emissive: new THREE.Color("#ff5a1f"), emissiveIntensity: 1.6 }),
};

const GLASS_DAY = C("#8fc8ef");
const GLASS_NIGHT = C("#4a3a28");

export function updateGlowMaterials() {
  const g = env.glow;
  glowMaterials.window.emissiveIntensity = g * 2.4;
  glowMaterials.window.color.copy(GLASS_DAY).lerp(GLASS_NIGHT, g);
  glowMaterials.lamp.emissiveIntensity = 0.2 + g * 3.2;
}
