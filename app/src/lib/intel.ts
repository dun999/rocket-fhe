import { Hint, RULES } from "./siege";

/** The game's limits, as the deployed contract reports them (generated into contracts/rules.ts). */
export const DEFENSE_MIN = RULES.DEFENSE_MIN;
export const DEFENSE_MAX = RULES.DEFENSE_MAX;
export const POWER_CAP = RULES.POWER_CAP;
export const WINDOW_PCT = RULES.DESTROY_WINDOW_PCT;

export interface Bracket {
  lo: number;
  hi: number;
}

/**
 * What a player can deduce about the hidden defense D from their OWN private hints.
 * Mirrors the contract's integer comparisons (p100 = P·100 against D·k·10 and D·115):
 *   Scratch   P·100 <  D·50           → D ≥ 2P + 1
 *   Cracked   D·50 ≤ P·100 < D·80     → ⌊1.25P⌋ + 1 ≤ D ≤ 2P
 *   Crumbling D·80 ≤ P·100, P < D     → P + 1 ≤ D ≤ ⌊1.25P⌋
 *   Village   P·100 > D·115           → D ≤ ⌊(100P − 1) / 115⌋
 */
export function deduce(intel: { power: number; hint: Hint }[]): Bracket {
  let lo: number = DEFENSE_MIN;
  let hi: number = DEFENSE_MAX;
  for (const { power: p, hint } of intel) {
    switch (hint) {
      case Hint.Scratch:
        lo = Math.max(lo, 2 * p + 1);
        break;
      case Hint.Cracked:
        lo = Math.max(lo, Math.floor((p * 100) / 80) + 1);
        hi = Math.min(hi, 2 * p);
        break;
      case Hint.Crumbling:
        lo = Math.max(lo, p + 1);
        hi = Math.min(hi, Math.floor((p * 100) / 80));
        break;
      case Hint.Village:
        hi = Math.min(hi, Math.floor((p * 100 - 1) / WINDOW_PCT));
        break;
    }
  }
  return { lo, hi };
}

export const fmtN = (v: number) => v.toLocaleString("en-US");
