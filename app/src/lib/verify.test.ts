import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { evaluateHit, verifyMatch } from "./verify";
import { EndReason, Hint, RULES, Status, type MatchView, type ShotView, type Truth } from "./siege";

const A = "0x00000000000000000000000000000000000000a1" as Address;
const B = "0x00000000000000000000000000000000000000b2" as Address;
const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const H = "0x00" as const;

function match(endReason: EndReason, winner: Address, shotsFired: number): MatchView {
  return {
    id: 1n,
    players: [A, B],
    winner,
    stake: 0n,
    turnDeadline: 0n,
    relayDeadline: 0n,
    status: endReason === EndReason.Stalled ? Status.Cancelled : Status.Settled,
    endReason,
    objectType: 0,
    shotsFired,
    current: 0,
    strikes: [0, 0],
    truthRecorded: false,
    revealedDefense: 0,
    defense: H,
    scores: [H, H],
    pending: H,
    pendingAux: H,
    vsBot: false,
  };
}

type Played = { by: Address; power: number | null; destroyed?: boolean; overshot?: boolean };
/** Builds what the chain shows (public bits) and what the final reveal returns (truth) for a scripted match. */
function play(defense: number, shots: Played[], scores: [number, number]): { shots: ShotView[]; truth: Truth } {
  return {
    shots: shots.map((s) => ({
      shooter: s.by,
      timedOut: s.power === null,
      destroyed: s.destroyed ?? false,
      overshot: s.overshot ?? false,
      powerRevealed: true,
      revealedPower: s.power ?? 0,
      power: H,
      hint: H,
    })),
    truth: {
      defense,
      powers: shots.map((s) => s.power),
      hints: shots.map((s) => (s.power === null ? null : evaluateHit(defense, s.power).hint)),
      scores,
    },
  };
}

describe("evaluateHit: the contract's integer rules at their exact edges (D = 50,000)", () => {
  const D = 50_000;
  it.each([
    [24_999, Hint.Scratch, 4],
    [25_000, Hint.Cracked, 5],
    [39_999, Hint.Cracked, 7],
    [40_000, Hint.Crumbling, 8],
    [49_999, Hint.Crumbling, 9],
  ])("power %i → hint %i, %i tenths", (p, hint, decile) => {
    const r = evaluateHit(D, p);
    expect(r.hint).toBe(hint);
    expect(r.decile).toBe(decile);
    expect(r.destroyed || r.over).toBe(false);
  });

  it("destroys from exactly D up to exactly 115 % of D", () => {
    expect(evaluateHit(D, 50_000).destroyed).toBe(true);
    expect(evaluateHit(D, 57_500).destroyed).toBe(true);
    expect(evaluateHit(D, 57_501)).toMatchObject({ destroyed: false, over: true, heavyOver: false, hint: Hint.Village });
  });

  it("counts a heavy overshoot only above 150 % of D", () => {
    expect(evaluateHit(D, 75_000)).toMatchObject({ over: true, heavyOver: false });
    expect(evaluateHit(D, 75_001)).toMatchObject({ over: true, heavyOver: true });
  });

  it("caps power at the game's limit, like the contract's FHE.min", () => {
    expect(evaluateHit(RULES.DEFENSE_MAX, RULES.POWER_CAP + 1)).toEqual(evaluateHit(RULES.DEFENSE_MAX, RULES.POWER_CAP));
  });
});

describe("verifyMatch: re-checks a finished match from its revealed values", () => {
  // D = 50,000. Alice: 20,000 = 40 % → +40 (140). Bob: 60,000 = 120 % → overshoot, −25 % (75). Alice: 50,000 → destroyed.
  const destroyGame = () =>
    play(
      50_000,
      [
        { by: A, power: 20_000 },
        { by: B, power: 60_000, overshot: true },
        { by: A, power: 50_000, destroyed: true },
      ],
      [140, 75],
    );

  it("accepts an honest match won by destroying the target", () => {
    const { shots, truth } = destroyGame();
    const r = verifyMatch(match(EndReason.Destroyed, A, 3), shots, truth);
    expect(r.ok).toBe(true);
    expect(r.scores.expected).toEqual([140, 75]);
  });

  it("accepts an honest match decided on points, with both overshoot penalties and a timeout", () => {
    // A 10k (+20 → 120) · B 30k (+60 → 160) · A 45k (+90 → 210) · B 100k = 200 % (heavy: halved → 80)
    // · A times out · B 70k = 140 % (−25 % → 60)
    const { shots, truth } = play(
      50_000,
      [
        { by: A, power: 10_000 },
        { by: B, power: 30_000 },
        { by: A, power: 45_000 },
        { by: B, power: 100_000, overshot: true },
        { by: A, power: null },
        { by: B, power: 70_000, overshot: true },
      ],
      [210, 60],
    );
    expect(verifyMatch(match(EndReason.Points, A, 6), shots, truth).ok).toBe(true);
  });

  it("accepts a tie with no winner", () => {
    const six = [A, B, A, B, A, B].map((by) => ({ by, power: 10_000 }));
    const { shots, truth } = play(50_000, six, [160, 160]);
    expect(verifyMatch(match(EndReason.Tie, ZERO, 6), shots, truth).ok).toBe(true);
  });

  it("accepts a match called off while its last shot waited for a public result", () => {
    const { shots, truth } = play(50_000, [{ by: A, power: 50_000 }], [100, 100]);
    expect(verifyMatch(match(EndReason.Stalled, ZERO, 1), shots, truth).ok).toBe(true);
  });

  it("rejects a hidden defense that would have changed any outcome", () => {
    const { shots, truth } = destroyGame();
    // At 40,000 the first shot is 50 % (Cracked, not Scratch) and the last one overshoots instead of destroying.
    expect(verifyMatch(match(EndReason.Destroyed, A, 3), shots, { ...truth, defense: 40_000 }).ok).toBe(false);
    // 49,000 yields exactly the same hints, bits and scores: outcomes alone can't tell them apart,
    // which is why the defense itself comes from the key service's signed reveal.
    expect(verifyMatch(match(EndReason.Destroyed, A, 3), shots, { ...truth, defense: 49_000 }).ok).toBe(true);
  });

  it("rejects a tampered private hint", () => {
    const { shots, truth } = destroyGame();
    truth.hints[0] = Hint.Cracked;
    expect(verifyMatch(match(EndReason.Destroyed, A, 3), shots, truth).ok).toBe(false);
  });

  it("rejects wrong final scores", () => {
    const { shots, truth } = destroyGame();
    expect(verifyMatch(match(EndReason.Destroyed, A, 3), shots, { ...truth, scores: [140, 100] }).ok).toBe(false);
  });

  it("rejects the wrong winner", () => {
    const { shots, truth } = destroyGame();
    expect(verifyMatch(match(EndReason.Destroyed, B, 3), shots, truth).ok).toBe(false);
  });

  it("rejects a public bit that does not follow from the hidden values", () => {
    const { shots, truth } = destroyGame();
    shots[1] = { ...shots[1]!, overshot: false };
    expect(verifyMatch(match(EndReason.Destroyed, A, 3), shots, truth).ok).toBe(false);
  });
});
