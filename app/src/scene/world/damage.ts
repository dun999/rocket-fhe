import { mulberry32 } from "../util";
import type { Chunk } from "./targets";

/**
 * Fixed damage stages. Every hit knocks the same share of the target off, whatever the
 * (encrypted) power was, so the visible damage only counts hits and reveals nothing about
 * the defense. The full collapse is reserved for a real, publicly decrypted destroy.
 */

/** Share of the target's chunks that break off per hit. */
const PER_HIT = 0.06;
/** Hits after which the target stops visibly losing pieces (it never looks finished). */
export const MAX_STAGE = 6;

export interface Debris {
  /** Index into the target's chunk list. */
  i: number;
  from: [number, number, number];
  to: [number, number, number];
  rotFrom: [number, number, number];
  rotTo: [number, number, number];
  /** Fall start delay and duration (s). */
  delay: number;
  dur: number;
}

/**
 * Which chunks break off at hit number `stage` (1-based), struck at `impact` (target-local).
 * Prefers high pieces near the impact, so pieces fall from the top down and nothing floats.
 */
export function breakOff(chunks: Chunk[], removed: Set<number>, stage: number, impact: { x: number; y: number; z: number }, type: number): Debris[] {
  if (stage > MAX_STAGE) return [];
  const r = mulberry32(0xd00d + type * 101 + stage * 977);
  const count = Math.max(1, Math.round(chunks.length * PER_HIT));
  const scored = chunks
    .map((c, i) => ({ c, i }))
    .filter(({ i }) => !removed.has(i))
    .map(({ c, i }) => {
      const top = c.p[1] + c.s[1] / 2;
      const dz = Math.abs(c.p[2] - impact.z);
      return { c, i, score: top - dz * 0.45 + r() * 0.3 };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, count);
  return scored.map(({ c, i }, k) => {
    const rest = c.shape === "dome" ? 0 : c.shape && c.shape !== "box" ? c.s[0] : Math.min(...c.s) / 2;
    // knocked backwards (away from the launcher) and outwards from the middle
    const back = 1.5 + r() * 4;
    const side = Math.sign(c.p[2] || r() - 0.5) * (0.5 + r() * 2.5);
    const lying = c.shape && c.shape !== "box" && c.shape !== "dome" ? Math.PI / 2 : 0;
    return {
      i,
      from: [...c.p] as [number, number, number],
      to: [c.p[0] + back, Math.max(0.15, rest), c.p[2] + side],
      rotFrom: [...(c.r ?? [0, 0, 0])] as [number, number, number],
      rotTo: [(r() - 0.5) * 0.5 + lying, r() * Math.PI * 2, (r() - 0.5) * 0.5],
      delay: k * 0.05 + r() * 0.12,
      dur: 0.55 + r() * 0.35,
    };
  });
}
