/**
 * Seeded Monte Carlo of whole matches under the game's exact rules, to check the balance the design
 * relies on. It reuses the app's own rule code (evaluateHit, deduce) and mirrors the contract's bot
 * (SiegeGame._botFire / _botLearn) step for step, including its encrypted ±6 % jitter.
 *
 *   cd app && npx tsx ../tools/sim/balance.ts            (SIM_N=20000 SIM_SEED=1 by default)
 *
 * Player types:
 *   bisect   uses only their own private hints: fires the middle of what the hints still allow
 *            (geometric mean), or the top of it once that is sure to destroy
 *   careful  never overshoots: fires 1.15 × the lowest defense their hints still allow (too slow:
 *            it loses to bisect from either seat, so the overshoot penalty doesn't make caution optimal)
 *   random   ignores everything and fires a random power
 *   bot      the contract's FHE bot
 */
import { evaluateHit } from "../../app/src/lib/verify";
import { deduce, DEFENSE_MAX, DEFENSE_MIN, POWER_CAP } from "../../app/src/lib/intel";
import { Hint, RULES } from "../../app/src/lib/siege";

const N = Number(process.env.SIM_N ?? 20_000);
const SEED = Number(process.env.SIM_SEED ?? 1);
const WINDOW = RULES.DESTROY_WINDOW_PCT;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(SEED);
const int = (lo: number, hi: number) => lo + Math.floor(rng() * (hi - lo + 1));

interface Player {
  fire(): number;
  /** Called after a shot that did not end the match, with the shooter's private result. */
  learn(power: number, hint: Hint, defense: number): void;
}

type Kind = "bisect" | "careful" | "random" | "bot";

function make(kind: Kind): Player {
  const intel: { power: number; hint: Hint }[] = [];
  const own = { learn: (power: number, hint: Hint) => void intel.push({ power, hint }) };
  switch (kind) {
    case "bisect":
      return {
        ...own,
        fire() {
          const { lo, hi } = deduce(intel);
          return hi * 100 <= lo * WINDOW ? hi : Math.round(Math.sqrt(lo * hi));
        },
      };
    case "careful":
      return {
        ...own,
        fire() {
          const { lo, hi } = deduce(intel);
          return Math.min(hi, Math.floor((lo * WINDOW) / 100));
        },
      };
    case "random":
      return { learn() {}, fire: () => int(1, POWER_CAP) };
    case "bot": {
      // SiegeGame._botFire / _botLearn on plain integers (tools/proofs/arith.py proves they never overflow)
      let lo = DEFENSE_MIN;
      let hi = DEFENSE_MAX;
      return {
        fire() {
          if (hi * 100 <= lo * WINDOW) return hi;
          const mid = (lo + hi) >> 1;
          const jitter = 120 + int(0, 15);
          return Math.floor((Math.floor((mid * 137) / 128) * jitter) / 128);
        },
        learn(p, _hint, d) {
          const p100 = p * 100;
          const half = p100 >= d * 50;
          const eighty = p100 >= d * 80;
          const reached = p100 >= d * 100;
          const over = p100 > d * WINDOW;
          const twoP = 2 * p;
          const p125 = p + (p >> 2);
          let newLo = !reached ? Math.max(lo, p) : lo;
          if (!eighty) newLo = Math.max(lo, p125);
          if (!half) newLo = Math.max(lo, twoP);
          const hi0 = over ? Math.min(hi, Math.floor((p * 112) / 128)) : hi;
          let newHi = !reached ? Math.min(hi, p125) : hi0;
          if (!eighty) newHi = Math.min(hi, twoP);
          if (!half) newHi = hi;
          lo = Math.min(newLo, newHi);
          hi = Math.max(newLo, newHi);
        },
      };
    }
  }
}

type Result = { winner: 0 | 1 | -1; destroyedAt: number };

/**
 * One match. Seat 0 opens. Mirrors the contract (rules v3): 6 alternating shots; when the opener
 * destroys the target, the other player still gets the reply shot of that round, and if it destroys
 * too the closer (lower) power wins, identical powers tie; else the sealed scores decide.
 */
function play(a: Kind, b: Kind): Result {
  const d = int(DEFENSE_MIN, DEFENSE_MAX);
  const players = [make(a), make(b)];
  const scores = [RULES.STARTING_SCORE, RULES.STARTING_SCORE];
  let breach = 0; // the opener's destroying power, waiting for the reply
  for (let shot = 0; shot < RULES.TOTAL_SHOTS; shot++) {
    const seat = shot % 2;
    const p = Math.max(1, Math.min(POWER_CAP, players[seat]!.fire()));
    const r = evaluateHit(d, p);
    if (breach) {
      if (!r.destroyed) return { winner: 0, destroyedAt: shot };
      return { winner: p < breach ? 1 : p > breach ? 0 : -1, destroyedAt: shot + 1 };
    }
    if (r.destroyed) {
      if (seat === 1) return { winner: 1, destroyedAt: shot + 1 };
      breach = p;
      continue;
    }
    const s = scores[seat]!;
    scores[seat] = r.heavyOver ? s >> 1 : r.over ? s - (s >> 2) : s + r.decile * 10;
    players[seat]!.learn(p, r.hint, d);
  }
  return { winner: scores[0]! > scores[1]! ? 0 : scores[1]! > scores[0]! ? 1 : -1, destroyedAt: 0 };
}

function series(a: Kind, b: Kind) {
  const t = { first: 0, second: 0, tie: 0, destroyed: 0, shotsToKill: 0, firstShotKills: 0 };
  for (let i = 0; i < N; i++) {
    const r = play(a, b);
    if (r.winner === 0) t.first++;
    else if (r.winner === 1) t.second++;
    else t.tie++;
    if (r.destroyedAt) {
      t.destroyed++;
      t.shotsToKill += r.destroyedAt;
      if (r.destroyedAt === 1) t.firstShotKills++;
    }
  }
  return {
    first: t.first / N,
    second: t.second / N,
    tie: t.tie / N,
    destroyed: t.destroyed / N,
    avgShotsToKill: t.destroyed ? t.shotsToKill / t.destroyed : NaN,
    firstShotKill: t.firstShotKills / N,
  };
}

const pct = (x: number) => `${(100 * x).toFixed(1).padStart(5)} %`;
const rows: [string, Kind, Kind][] = [
  ["bisect  vs bisect", "bisect", "bisect"],
  ["careful vs bisect", "careful", "bisect"],
  ["bisect  vs careful", "bisect", "careful"],
  ["bisect  vs random", "bisect", "random"],
  ["random  vs bisect", "random", "bisect"],
  ["bisect  vs bot", "bisect", "bot"],
  ["careful vs bot", "careful", "bot"],
  ["random  vs bot", "random", "bot"],
];
console.log(`${N} matches per row, seed ${SEED}; the first name opens (vs the bot, the human always opens)`);
console.log("(two identical players tie every match: the reply shot cancels the opener's head start)\n");
console.log("matchup              1st wins  2nd wins     ties  destroyed  avg shot of kill  kill on shot 1");
const out = new Map<string, ReturnType<typeof series>>();
for (const [label, a, b] of rows) {
  const r = series(a, b);
  out.set(label, r);
  console.log(
    `${label.padEnd(19)} ${pct(r.first)}  ${pct(r.second)}  ${pct(r.tie)}    ${pct(r.destroyed)}        ${r.avgShotsToKill.toFixed(2)}          ${pct(r.firstShotKill)}`,
  );
}

// ── Design claims. Each must hold, or the rules changed the game's balance. ──
let failed = 0;
const claim = (text: string, ok: boolean) => {
  console.log(`${ok ? "  ✓" : "  ✗"} ${text}`);
  if (!ok) failed++;
};
const r = (k: string) => out.get(k)!;
console.log("\nclaims");
claim("a blind first shot rarely wins: under 10 % of matches end on shot 1", [...out.values()].every((x) => x.firstShotKill < 0.1));
claim(
  "the turn order alone decides nothing: two identical hint-readers never beat each other from either seat",
  r("bisect  vs bisect").first === 0 && r("bisect  vs bisect").second === 0,
);
claim(
  "private hints matter: a player who reads them beats one who fires at random ≥ 75 % of the time, from either seat",
  r("bisect  vs random").first >= 0.75 && r("random  vs bisect").second >= 0.75,
);
claim("the bot is competent: it beats a random shooter ≥ 75 % of the time", r("random  vs bot").second >= 0.75);
claim(
  "the bot is beatable but not trivial: against a hint-reading player each side wins ≥ 20 %",
  r("bisect  vs bot").first >= 0.2 && r("bisect  vs bot").second >= 0.2,
);
if (failed) {
  console.log(`\n${failed} claim(s) failed`);
  process.exit(1);
}
console.log("\nall claims hold");
