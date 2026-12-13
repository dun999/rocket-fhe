import type { Address } from "viem";
import addresses from "./contracts/addresses.json";

/** `local` = hardhat node + FHEVM mock (dev); `sepolia` = real Zama Protocol. */
export const NETWORK: "local" | "sepolia" = (import.meta.env.VITE_NETWORK as "local" | "sepolia") ?? "local";
export const CHAIN_ID = NETWORK === "local" ? 31337 : 11155111;
export const RPC_URL: string =
  NETWORK === "local" ? "http://127.0.0.1:8545" : (import.meta.env.VITE_SEPOLIA_RPC as string) || "https://ethereum-sepolia-rpc.publicnode.com";

/** Fallback RPC endpoints on Sepolia so one sluggish/rate-limited node never stalls receipts or reads. */
export const SEPOLIA_RPCS: readonly string[] = Array.from(
  new Set([
    RPC_URL,
    "https://ethereum-sepolia-rpc.publicnode.com",
    "https://sepolia.drpc.org",
    "https://1rpc.io/sepolia",
  ]),
);

const deployed = (addresses as Record<string, { SiegeGame: Address; RocketUSD: Address }>)[String(CHAIN_ID)];
export const ADDRESSES = deployed ? { game: deployed.SiegeGame, token: deployed.RocketUSD } : undefined;

/** Poll interval for match state. */
export const POLL_MS = NETWORK === "local" ? 900 : 2500;
/** How long the non-priority player waits before relaying a decryption step themselves. */
export const RELAY_FALLBACK_MS = NETWORK === "local" ? 2500 : 25000;

export const EXPLORER = NETWORK === "sepolia" ? "https://sepolia.etherscan.io" : undefined;
