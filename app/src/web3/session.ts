import {
  createWalletClient,
  formatEther,
  http,
  parseEther,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type Transport,
  type WalletClient,
} from "viem";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { NETWORK } from "../config";

export type LocalWallet = WalletClient<Transport, Chain, Account>;

/** Default session duration (24 h; contract allows up to 7 days). */
export const SESSION_TTL_SEC = 24 * 3600;
/** Default gas stipend sent to the ephemeral session key on enable / top-up. */
export const DEFAULT_STIPEND_WEI = NETWORK === "local" ? parseEther("0.02") : parseEther("0.005");
/** Minimum ETH balance required for the session key to submit transactions safely. */
export const MIN_SESSION_ETH = parseEther("0.0004");
/** ETH kept in the owner's wallet so the registration tx itself always has gas. */
const OWNER_GAS_RESERVE = parseEther("0.0012");

const keyStorageId = (chainId: number, game: Address, owner: Address) =>
  `rocket.session.v1:${chainId}:${game.toLowerCase()}:${owner.toLowerCase()}`;

const PREF_KEY = "rocket.oneclick";

export function loadWantSession(isDevWallet: boolean): boolean {
  if (isDevWallet) return false;
  try {
    const v = localStorage.getItem(PREF_KEY);
    return v === null ? true : v === "1";
  } catch {
    return true;
  }
}

export function saveWantSession(v: boolean) {
  try {
    localStorage.setItem(PREF_KEY, v ? "1" : "0");
  } catch {
    /* ignore storage errors */
  }
}

/** Load or generate a persistent per-(chain, game, owner) ephemeral session key in localStorage. */
export function getOrCreateSessionAccount(chainId: number, game: Address, owner: Address): PrivateKeyAccount {
  const k = keyStorageId(chainId, game, owner);
  try {
    const saved = localStorage.getItem(k);
    if (saved && /^0x[0-9a-fA-F]{64}$/.test(saved)) return privateKeyToAccount(saved as Hex);
  } catch {
    /* ignore */
  }
  const pk = generatePrivateKey();
  try {
    localStorage.setItem(k, pk);
  } catch {
    /* ignore */
  }
  return privateKeyToAccount(pk);
}

export function clearSessionAccount(chainId: number, game: Address, owner: Address) {
  try {
    localStorage.removeItem(keyStorageId(chainId, game, owner));
  } catch {
    /* ignore */
  }
}

export function makeSessionWallet(account: PrivateKeyAccount, chain: Chain, rpcUrl: string): LocalWallet {
  return createWalletClient({ chain, transport: http(rpcUrl), account }) as LocalWallet;
}

/**
 * Compute how much ETH to forward to the session key in registerSession / *WithSession.
 * Caps cleanly against the owner's balance so low-ETH testnet wallets don't fail on gas.
 */
export function computeStipend(ownerBalance: bigint, sessionBalance: bigint, target = DEFAULT_STIPEND_WEI): bigint {
  if (sessionBalance >= target / 2n) return 0n;
  const want = target - sessionBalance;
  const maxSafe = ownerBalance > OWNER_GAS_RESERVE ? ownerBalance - OWNER_GAS_RESERVE : 0n;
  return want < maxSafe ? want : maxSafe;
}

/** Sweep remaining session ETH back to the owner wallet (best-effort; leaves nothing above gas). */
export async function refundSessionEth(publicClient: PublicClient, sessionWallet: LocalWallet, to: Address): Promise<bigint> {
  const bal = await publicClient.getBalance({ address: sessionWallet.account.address });
  if (bal === 0n) return 0n;
  let maxFeePerGas: bigint;
  let maxPriorityFeePerGas: bigint | undefined;
  try {
    const fees = await publicClient.estimateFeesPerGas();
    maxFeePerGas = fees.maxFeePerGas ?? (await publicClient.getGasPrice());
    maxPriorityFeePerGas = fees.maxPriorityFeePerGas;
  } catch {
    maxFeePerGas = await publicClient.getGasPrice();
  }
  const gas = 21_000n;
  const feeReserve = (gas * maxFeePerGas * 12n) / 10n;
  if (bal <= feeReserve) return 0n;
  const value = bal - feeReserve;
  const hash = await sessionWallet.sendTransaction({
    to,
    value,
    gas,
    maxFeePerGas,
    ...(maxPriorityFeePerGas !== undefined ? { maxPriorityFeePerGas } : {}),
  } as any);
  await publicClient.waitForTransactionReceipt({ hash });
  return value;
}

export function formatEthShort(wei: bigint): string {
  const n = Number(formatEther(wei));
  if (n === 0) return "0";
  if (n < 0.0001) return "<0.0001";
  return n.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
}
