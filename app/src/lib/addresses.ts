import type { Address } from "viem";
import all from "../contracts/addresses.json" with { type: "json" };
import type { SiegeAddresses } from "./siege";

type Entry = { SiegeGame?: Address; ConfidentialUSDC?: Address; USDC?: Address };

/** The deployed game and its stake token pair on a chain, as `siege:export` wrote them. */
export function addressesFor(chainId: number): SiegeAddresses | undefined {
  const d = (all as unknown as Record<string, Entry>)[String(chainId)];
  return d?.SiegeGame && d.ConfidentialUSDC && d.USDC ? { game: d.SiegeGame, token: d.ConfidentialUSDC, usdc: d.USDC } : undefined;
}
