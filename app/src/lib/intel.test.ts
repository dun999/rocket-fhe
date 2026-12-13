import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { deduce, DEFENSE_MAX, DEFENSE_MIN, POWER_CAP } from "./intel";
import { evaluateHit } from "./verify";
import { Hint } from "./siege";

const defense = fc.integer({ min: DEFENSE_MIN, max: DEFENSE_MAX });
const power = fc.integer({ min: 1, max: POWER_CAP });

describe("deduce: what a player learns from their own private hints", () => {
  it("never rules out the real defense, whatever the shots", () => {
    fc.assert(
      fc.property(defense, fc.array(power, { minLength: 1, maxLength: 6 }), (d, powers) => {
        const intel = powers.map((p) => ({ power: p, hint: evaluateHit(d, p).hint })).filter((x) => x.hint !== Hint.Destroyed);
        const { lo, hi } = deduce(intel);
        expect(lo).toBeLessThanOrEqual(d);
        expect(hi).toBeGreaterThanOrEqual(d);
      }),
      { numRuns: 5000 },
    );
  });

  it("is exact: both ends of the bracket would have produced the same hint", () => {
    fc.assert(
      fc.property(defense, power, (d, p) => {
        const hint = evaluateHit(d, p).hint;
        fc.pre(hint !== Hint.Destroyed);
        const { lo, hi } = deduce([{ power: p, hint }]);
        expect(evaluateHit(lo, p).hint).toBe(hint);
        expect(evaluateHit(hi, p).hint).toBe(hint);
        // one step outside the bracket the hint changes (unless the bracket hit the game's limits)
        if (lo > DEFENSE_MIN) expect(evaluateHit(lo - 1, p).hint).not.toBe(hint);
        if (hi < DEFENSE_MAX) expect(evaluateHit(hi + 1, p).hint).not.toBe(hint);
      }),
      { numRuns: 5000 },
    );
  });

  it("starts from the full defense range", () => {
    expect(deduce([])).toEqual({ lo: DEFENSE_MIN, hi: DEFENSE_MAX });
  });
});
