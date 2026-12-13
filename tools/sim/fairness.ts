/**
 * Does the turn order decide the match? Compares four formats with the same rules and the same
 * players, who read their own hints and aim with human-like noise (±10 % around the middle of
 * what their hints still allow).
 *   alternating   A B A B A B, each result public right away (Rocket! v2: the opener wins ~63 %)
 *   abba          A B B A A B, each result public right away
 *   simultaneous  three rounds; both fire sealed, results revealed together. If both destroy in the
 *                 same round, the shot closer to the defense wins; identical powers tie.
 *   reply         A B A B A B, results public right away, but when the opener destroys, the other
 *                 player still gets the reply shot of that round; both destroy -> closer wins.
 *                 This is Rocket! v3 (a Zama coin flip picks the opener), and the claim at the end
 *                 checks that it leaves the opener no real edge.
 *   cd app && npx tsx ../tools/sim/fairness.ts      (SIM_N, SIM_SEED)
 */
import { evaluateHit } from "../../app/src/lib/verify";
import { deduce, DEFENSE_MAX, DEFENSE_MIN, POWER_CAP } from "../../app/src/lib/intel";
import { Hint, RULES } from "../../app/src/lib/siege";

const N = Number(process.env.SIM_N ?? 40_000);
let a = Number(process.env.SIM_SEED ?? 1) >>> 0;
const rng = () => {
  a = (a + 0x6d2b79f5) >>> 0;
  let t = a;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

class Player {
  intel: { power: number; hint: Hint }[] = [];
  score: number = RULES.STARTING_SCORE;
  fire(): number {
    const { lo, hi } = deduce(this.intel);
    if (hi * 100 <= lo * RULES.DESTROY_WINDOW_PCT) return hi;
    const p = Math.sqrt(lo * hi) * (0.9 + 0.2 * rng());
    return Math.max(1, Math.min(POWER_CAP, Math.round(p)));
  }
  take(d: number, p: number) {
    const r = evaluateHit(d, p);
    if (!r.destroyed) {
      const s = this.score;
      this.score = r.heavyOver ? s >> 1 : r.over ? s - (s >> 2) : s + r.decile * 10;
      this.intel.push({ power: p, hint: r.hint });
    }
    return r.destroyed;
  }
}

type Out = 0 | 1 | -1;
const byScore = (p: Player[]): Out => (p[0]!.score > p[1]!.score ? 0 : p[1]!.score > p[0]!.score ? 1 : -1);

function sequential(order: number[]): Out {
  const d = DEFENSE_MIN + Math.floor(rng() * (DEFENSE_MAX - DEFENSE_MIN + 1));
  const p = [new Player(), new Player()];
  for (const seat of order) if (p[seat]!.take(d, p[seat]!.fire())) return seat as 0 | 1;
  return byScore(p);
}

function simultaneous(): Out {
  const d = DEFENSE_MIN + Math.floor(rng() * (DEFENSE_MAX - DEFENSE_MIN + 1));
  const p = [new Player(), new Player()];
  for (let round = 0; round < 3; round++) {
    const shots = [p[0]!.fire(), p[1]!.fire()];
    const hit = [p[0]!.take(d, shots[0]!), p[1]!.take(d, shots[1]!)];
    if (hit[0] && hit[1]) return shots[0]! < shots[1]! ? 0 : shots[1]! < shots[0]! ? 1 : -1;
    if (hit[0]) return 0;
    if (hit[1]) return 1;
  }
  return byScore(p);
}

function reply(): Out {
  const d = DEFENSE_MIN + Math.floor(rng() * (DEFENSE_MAX - DEFENSE_MIN + 1));
  const p = [new Player(), new Player()];
  for (let round = 0; round < 3; round++) {
    const a = p[0]!.fire();
    if (!p[0]!.take(d, a)) {
      if (p[1]!.take(d, p[1]!.fire())) return 1;
      continue;
    }
    const b = p[1]!.fire();
    if (!p[1]!.take(d, b)) return 0;
    return a < b ? 0 : b < a ? 1 : -1;
  }
  return byScore(p);
}

const formats: [string, () => Out][] = [
  ["alternating (v2)", () => sequential([0, 1, 0, 1, 0, 1])],
  ["abba", () => sequential([0, 1, 1, 0, 0, 1])],
  ["simultaneous rounds", simultaneous],
  ["alternating + reply", reply],
];
const edges = new Map<string, number>();
console.log(`${N} matches each, identical noisy hint-reading players\n`);
console.log("format                 seat 1 wins  seat 2 wins   ties   edge of seat 1");
for (const [name, play] of formats) {
  const w = [0, 0, 0];
  for (let i = 0; i < N; i++) {
    const r = play();
    w[r === -1 ? 2 : r]!++;
  }
  const [s1, s2, t] = w.map((x) => (100 * x) / N) as [number, number, number];
  edges.set(name, s1 - s2);
  console.log(`${name.padEnd(22)} ${s1.toFixed(1).padStart(8)} %  ${s2.toFixed(1).padStart(8)} %  ${t.toFixed(1).padStart(5)} %  ${(s1 - s2).toFixed(1).padStart(8)} pts`);
}

// ── Claim: with the reply shot, going first is no longer a real advantage. ──
const v2 = edges.get("alternating (v2)")!;
const v3 = edges.get("alternating + reply")!;
const ok = Math.abs(v3) < 2 && v2 > 20;
console.log(`\n${ok ? "  ✓" : "  ✗"} the reply shot removes the opener's edge: ${v2.toFixed(1)} pts in v2, ${v3.toFixed(1)} pts in v3 (must be under 2)`);
if (!ok) process.exit(1);
