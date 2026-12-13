/**
 * FheBackend — the three FHE operations Siege needs, behind one interface.
 *
 *  - zamaBackend: the real Zama Protocol via @zama-fhe/sdk (Sepolia).
 *  - mockBackend: @fhevm/mock-utils against a local `hardhat node` running the
 *    FHEVM mock (fast local development; same contract, same flow).
 */
import type { ZamaSDK } from "@zama-fhe/sdk";
import type { Address, Hex } from "viem";

export type ClearValue = bigint | boolean | string;

export interface FheBackend {
  readonly kind: "zama" | "mock";
  encrypt32(contract: Address, user: Address, value: bigint): Promise<{ handle: Hex; proof: Hex }>;
  /** User decryption: requires the connected account to be on the handle's ACL. */
  userDecrypt(pairs: { handle: Hex; contract: Address }[]): Promise<Record<Hex, ClearValue>>;
  /** Public decryption of publicly decryptable handles: the values, their ABI encoding (what the contract checks), and the KMS proof. */
  publicDecrypt(handles: Hex[]): Promise<{ clear: Record<Hex, ClearValue>; abi: Hex; proof: Hex }>;
  /** Pre-fetch FHE keys / init WASM so the first real encryption is fast. */
  warmup?(contract: Address, user: Address): Promise<void>;
  /** Release underlying workers / providers when the wallet changes or unmounts. */
  dispose?(): void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** True when the user dismissed or rejected a wallet signature/tx prompt. */
export function isUserRejection(err: unknown): boolean {
  const e = err as { code?: unknown; name?: string; shortMessage?: string; message?: string; walk?: (fn: (x: unknown) => boolean) => unknown };
  if (e?.code === "SIGNING_REJECTED" || e?.code === 4001 || e?.code === "ACTION_REJECTED") return true;
  if (e?.name === "SigningRejectedError" || e?.name === "UserRejectedRequestError") return true;
  if (typeof e?.walk === "function") {
    let rejected = false;
    e.walk((x) => {
      const y = x as { code?: unknown; name?: string };
      if (y?.code === 4001 || y?.code === "SIGNING_REJECTED" || y?.name === "UserRejectedRequestError") rejected = true;
      return false;
    });
    if (rejected) return true;
  }
  const msg = String(e?.shortMessage ?? e?.message ?? err ?? "");
  return /user rejected|user denied|rejected the request|denied transaction|denied message|signing rejected/i.test(msg);
}

/**
 * Public RPCs are load-balanced: right after a tx confirms, the SDK's on-chain ACL pre-check can
 * hit a backend a block or two behind and report NOT_ENTITLED for a grant that already exists.
 * Retry those (and anything the SDK marks retryable) for ~20 s; never retry a refused signature.
 */
async function withAclRetry<T>(fn: () => Promise<T>, tries = 7): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e: any) {
      if (isUserRejection(e)) throw e;
      const lag = e?.code === "NOT_ENTITLED" || e?.retryable === true;
      if (!lag || i >= tries - 1) throw e;
      await sleep(1500 + i * 1000);
    }
  }
}

export function zamaBackend(sdk: ZamaSDK, permitContracts?: Address[]): FheBackend {
  let permitInflight: Promise<void> | undefined;
  const ensureCombinedPermit = async () => {
    if (!permitContracts?.length) return;
    const permits = (sdk as unknown as { permits?: { hasPermit(c: Address[]): Promise<boolean>; grantPermit(c: Address[]): Promise<void> } }).permits;
    if (!permits) return;
    if (await permits.hasPermit(permitContracts)) return;
    if (!permitInflight) {
      permitInflight = permits.grantPermit(permitContracts).finally(() => {
        permitInflight = undefined;
      });
    }
    await permitInflight;
  };
  return {
    kind: "zama",
    async encrypt32(contract, user, value) {
      const r = await sdk.encrypt({ values: [{ type: "euint32", value }], contractAddress: contract, userAddress: user });
      return { handle: r.encryptedValues[0], proof: r.inputProof };
    },
    async userDecrypt(pairs) {
      await ensureCombinedPermit();
      const out = await withAclRetry(() => sdk.decryption.decryptValues(pairs.map((p) => ({ encryptedValue: p.handle, contractAddress: p.contract }))));
      return out as Record<Hex, ClearValue>;
    },
    async publicDecrypt(handles) {
      const r = await withAclRetry(() => sdk.decryption.decryptPublicValues(handles));
      return { clear: r.clearValues as Record<Hex, ClearValue>, abi: r.abiEncodedClearValues, proof: r.decryptionProof };
    },
    async warmup(contract, user) {
      // first encryption downloads the network public key + params (~20 s); later ones are fast
      await sdk.encrypt({ values: [{ type: "euint32", value: 0n }], contractAddress: contract, userAddress: user }).catch(() => {});
    },
    dispose() {
      (sdk as { terminate?: () => void }).terminate?.();
    },
  };
}
