import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { parseEther } from "viem";
import { computeStipend } from "./session";

const RESERVE = parseEther("0.0012");
const wei = fc.bigInt({ min: 0n, max: parseEther("5") });

describe("computeStipend: gas money moved to a 1-click session key", () => {
  const target = parseEther("0.005");
  it("tops the session key up to the target and no further", () => {
    fc.assert(
      fc.property(wei, wei, (owner, session) => {
        const s = computeStipend(owner, session, target);
        expect(s).toBeGreaterThanOrEqual(0n);
        expect(session + s).toBeLessThanOrEqual(session >= target ? session : target);
      }),
    );
  });
  it("always leaves the owner enough gas for the registration itself", () => {
    fc.assert(
      fc.property(wei, wei, (owner, session) => {
        const s = computeStipend(owner, session, target);
        expect(s === 0n || owner - s >= RESERVE).toBe(true);
      }),
    );
  });
  it("sends nothing while the key still holds half the target", () => {
    expect(computeStipend(parseEther("1"), target / 2n, target)).toBe(0n);
    expect(computeStipend(parseEther("1"), target / 2n - 1n, target)).toBe(target - (target / 2n - 1n));
  });
});
