import { EndReason, Hint, RULES, seatOf, STARTING_SCORE, type MatchView, type ShotView, type Truth } from "./siege";

const { POWER_CAP, DESTROY_WINDOW_PCT, HEAVY_OVERKILL_PCT } = RULES;
const ZERO = "0x0000000000000000000000000000000000000000";

/**
 * Independent re-computation of a finished match from its revealed values.
 * Mirrors SiegeGame.fire/_evaluateHit exactly (integer math), so anyone can check that
 * every public outcome and the payout follow from the hidden defense and the sealed powers.
 * Turn rules (rules v3): when the opener of a round destroys the target, the other player still
 * fires the reply shot of that round; if both destroy it, the lower power (closer to D) wins and
 * equal powers tie. Otherwise the first destroy wins, and after 6 shots the higher score wins.
 */
export interface ShotCheck {
  index: number;
  seat: 0 | 1;
  timedOut: boolean;
  power: number | null;
  /** Expected private hint (every shot that was fired hits). */
  hint?: { expected: Hint; revealed: Hint | null; ok: boolean };
  destroyed: { expected: boolean; onChain: boolean; ok: boolean };
  overshot: { expected: boolean; onChain: boolean; ok: boolean };
  /** Running scores after this shot. */
  scores: [number, number];
  /** This shot answered the opener's destroy (rules v3 reply shot). */
  reply: boolean;
}

/** How the shots decide the match: a destroy (or double destroy), or nothing yet (points decide). */
export type Decision = { by: "destroy"; winner: 0 | 1 | null } | { by: "none" };

/** Which seat the destroys make the winner (null = equal-power double destroy, a tie). */
export function decide(shots: { seat: 0 | 1; destroyed: boolean; power: number | null }[]): Decision {
  for (let k = 0; k < shots.length; k++) {
    const s = shots[k]!;
    const prev = k % 2 === 1 ? shots[k - 1] : undefined;
    if (prev?.destroyed) {
      // the reply to the opener's destroy decides the match either way
      if (!s.destroyed) return { by: "destroy", winner: prev.seat };
      const a = prev.power ?? 0;
      const b = s.power ?? 0;
      return { by: "destroy", winner: a < b ? prev.seat : b < a ? s.seat : null };
    }
    // the replier destroying first wins at once; an opener's destroy (k even) waits for the reply,
    // so a match that ended on it, with no reply shot, does not follow the rules
    if (s.destroyed && k % 2 === 1) return { by: "destroy", winner: s.seat };
  }
  return { by: "none" };
}

export interface MatchCheck {
  shots: ShotCheck[];
  scores: { expected: [number, number]; revealed: [number, number]; ok: boolean };
  winner: { expected: string; ok: boolean };
  ok: boolean;
}

export function evaluateHit(defense: number, power: number) {
  const p100 = Math.min(power, POWER_CAP) * 100;
  let decile = 0;
  for (let k = 1; k <= 9; k++) if (p100 >= defense * k * 10) decile++;
  const reached = p100 >= defense * 100;
  const over = p100 > defense * DESTROY_WINDOW_PCT;
  const heavyOver = p100 > defense * HEAVY_OVERKILL_PCT;
  const destroyed = reached && !over;
  let hint: Hint = decile >= 8 ? Hint.Crumbling : decile >= 5 ? Hint.Cracked : Hint.Scratch;
  if (over) hint = Hint.Village;
  if (destroyed) hint = Hint.Destroyed;
  return { decile, reached, over, heavyOver, destroyed, hint };
}

export function verifyMatch(m: MatchView, shots: ShotView[], truth: Truth): MatchCheck {
  const scores: [number, number] = [STARTING_SCORE, STARTING_SCORE];
  const checks: ShotCheck[] = [];

  shots.forEach((s, i) => {
    const seat = seatOf(m, s.shooter) as 0 | 1;
    const check: ShotCheck = {
      index: i,
      seat,
      timedOut: s.timedOut,
      power: truth.powers[i],
      destroyed: { expected: false, onChain: s.destroyed, ok: true },
      overshot: { expected: false, onChain: s.overshot, ok: true },
      scores: [STARTING_SCORE, STARTING_SCORE],
      reply: i % 2 === 1 && Boolean(checks[i - 1]?.destroyed.expected),
    };
    if (!s.timedOut) {
      const p = truth.powers[i] ?? 0;
      const r = evaluateHit(truth.defense, p);
      check.hint = { expected: r.hint, revealed: truth.hints[i], ok: truth.hints[i] === r.hint };
      check.destroyed.expected = r.destroyed;
      check.overshot.expected = r.over;
      if (r.heavyOver) scores[seat] = scores[seat] >> 1;
      else if (r.over) scores[seat] = scores[seat] - (scores[seat] >> 2);
      else if (!r.reached) scores[seat] += r.decile * 10;
    }
    // A stalled match was cancelled while its last shot waited for its public result, so that
    // shot's on-chain bits were never written (both still false). Nothing to compare there.
    const neverResolved = m.endReason === EndReason.Stalled && i === shots.length - 1 && !s.destroyed && !s.overshot;
    check.destroyed.ok = neverResolved || check.destroyed.expected === s.destroyed;
    check.overshot.ok = neverResolved || check.overshot.expected === s.overshot;
    check.scores = [scores[0], scores[1]];
    checks.push(check);
  });

  const revealed = truth.scores;
  const scoresOk = revealed[0] === scores[0] && revealed[1] === scores[1];
  const d = decide(checks.map((c) => ({ seat: c.seat, destroyed: c.destroyed.expected, power: c.power })));
  const is = (a: string) => m.winner.toLowerCase() === a.toLowerCase();
  let expectedWinner = "";
  let winnerOk = true;
  if (m.endReason === EndReason.Destroyed) {
    expectedWinner = d.by === "destroy" && d.winner !== null ? m.players[d.winner] : "";
    winnerOk = expectedWinner !== "" && is(expectedWinner);
  } else if (m.endReason === EndReason.Points) {
    expectedWinner = scores[0] > scores[1] ? m.players[0] : m.players[1];
    winnerOk = d.by === "none" && scores[0] !== scores[1] && is(expectedWinner);
  } else if (m.endReason === EndReason.Tie) {
    // equal powers in a double destroy, or equal scores after every shot
    expectedWinner = ZERO;
    const tie = d.by === "destroy" ? d.winner === null : scores[0] === scores[1];
    winnerOk = tie && is(ZERO);
  } else if (m.endReason === EndReason.Stalled) {
    // cancelled for lack of a public result: no winner, both stakes refunded
    expectedWinner = ZERO;
    winnerOk = m.winner.toLowerCase() === ZERO;
  } else {
    // forfeit: decided by timeouts, not by hidden values
    expectedWinner = m.winner;
  }
  const ok = checks.every((c) => c.destroyed.ok && c.overshot.ok && (!c.hint || c.hint.ok)) && scoresOk && winnerOk;
  return { shots: checks, scores: { expected: scores, revealed, ok: scoresOk }, winner: { expected: expectedWinner, ok: winnerOk }, ok };
}
