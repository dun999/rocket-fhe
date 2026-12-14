import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { formatToken, seatOf, type MatchView } from "./siege";

describe("formatToken (6 decimals)", () => {
  it.each([
    [0n, "0"],
    [1n, "0.000001"],
    [1_000_000n, "1"],
    [1_500_000n, "1.5"],
    [10_000_000n, "10"],
    [123_456_789n, "123.456789"],
  ])("%s → %s", (v, s) => expect(formatToken(v)).toBe(s));
});

describe("seatOf", () => {
  const A = "0x00000000000000000000000000000000000000A1" as Address;
  const ZERO = "0x0000000000000000000000000000000000000000" as Address;
  const m = (p1: Address) => ({ players: [A, p1] }) as unknown as MatchView;
  it("finds a player whatever the address casing", () => {
    expect(seatOf(m(ZERO), A.toLowerCase() as Address)).toBe(0);
    expect(seatOf(m("0x00000000000000000000000000000000000000b2"), "0x00000000000000000000000000000000000000B2")).toBe(1);
  });
  it("never seats the empty second chair or a stranger", () => {
    expect(seatOf(m(ZERO), ZERO)).toBe(-1);
    expect(seatOf(m(ZERO), undefined)).toBe(-1);
    expect(seatOf(m(ZERO), "0x00000000000000000000000000000000000000c3")).toBe(-1);
  });
});
