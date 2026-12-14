/**
 * Independent check of Zama KMS decryption proofs, in the browser.
 *
 * Every public value the game relies on (the coin, each shot's verdict, the final truth) comes back
 * from Zama's public decryption with a proof: signatures from the KMS nodes over EIP-712
 * `PublicDecryptVerification(ctHandles, decryptedResult, extraData)`. The contract checks it with
 * FHE.checkSignatures before it accepts the values; this does the same check client-side against
 * the signer set and threshold read live from Zama's KMSVerifier, so a player need not trust the
 * relayer either.
 *
 * Proof layout (fhevm v0.9+): uint8 signer count ‖ count × 65-byte signatures ‖ extraData.
 */
import { sepolia } from "@zama-fhe/sdk/chains";
import { type Address, type Hex, concat, getAddress, parseAbi, recoverTypedDataAddress, size, slice } from "viem";

/**
 * Who runs the network on Sepolia, from Zama's protocol registry (testnet.md, operator staking).
 * Names only: the registry does not map operators to signer keys, so a check counts signers, it
 * does not name them.
 */
export const KMS_OPERATORS = [
  "Conduit",
  "Dfns",
  "Etherscan",
  "Figment",
  "Fireblocks",
  "InfStones",
  "LayerZero",
  "Ledger",
  "Omakase",
  "OpenZeppelin",
  "Stake Capital",
  "Unit 410",
  "Zama",
] as const;
export const COPROCESSORS = ["Artifact", "Blockscape", "Luganodes", "P2P", "Zama"] as const;

export const KMS_ABI = parseAbi([
  "function getKmsSigners() view returns (address[])",
  "function getThreshold() view returns (uint256)",
  "function eip712Domain() view returns (bytes1 fields, string name, string version, uint256 chainId, address verifyingContract, bytes32 salt, uint256[] extensions)",
]);

export interface KmsSet {
  verifier: Address;
  signers: Address[];
  threshold: number;
  domain: { name: string; version: string; chainId: bigint; verifyingContract: Address };
}

export interface KmsCheck {
  /** Signatures in the proof. */
  signatures: number;
  /** Distinct current KMS signers among them. */
  valid: number;
  threshold: number;
  /** Size of the KMS signer set. */
  total: number;
  /** At least `threshold` distinct valid signers: what FHE.checkSignatures requires. */
  ok: boolean;
}

/** Minimal read surface (a viem PublicClient fits). */
interface Reader {
  readContract(args: { address: Address; abi: typeof KMS_ABI; functionName: "getKmsSigners" | "getThreshold" | "eip712Domain" }): Promise<unknown>;
}

/** What `kmsSet` needs: reads, the chain id, and raw RPC for the local FHEVM node's metadata. */
type ChainReader = Reader & { chain?: { id: number } | undefined; request(args: { method: string; params?: unknown }): Promise<unknown> };

/**
 * The chain's KMSVerifier: on Sepolia the Zama SDK's network config (= the protocol registry's
 * `KMS_VERIFIER`), on a local FHEVM hardhat node the address the node reports.
 */
async function kmsVerifierOf(client: ChainReader): Promise<Address | null> {
  const id = client.chain?.id;
  if (id === sepolia.id) return sepolia.kmsContractAddress;
  if (id === 31337) {
    const meta = (await client.request({ method: "fhevm_relayer_metadata" })) as { KMSVerifierAddress: Address };
    return meta.KMSVerifierAddress;
  }
  return null;
}

/** Read the live signer set, threshold and EIP-712 domain from a KMSVerifier. */
export async function readKmsSet(client: Reader, verifier: Address): Promise<KmsSet> {
  const [signers, threshold, domain] = await Promise.all([
    client.readContract({ address: verifier, abi: KMS_ABI, functionName: "getKmsSigners" }) as Promise<readonly Address[]>,
    client.readContract({ address: verifier, abi: KMS_ABI, functionName: "getThreshold" }) as Promise<bigint>,
    client.readContract({ address: verifier, abi: KMS_ABI, functionName: "eip712Domain" }) as Promise<readonly [Hex, string, string, bigint, Address, Hex, readonly bigint[]]>,
  ]);
  return {
    verifier,
    signers: signers.map((a) => getAddress(a)),
    threshold: Number(threshold),
    domain: { name: domain[1], version: domain[2], chainId: domain[3], verifyingContract: domain[4] },
  };
}

/** Split a decryption proof into its signatures and extraData. */
export function splitProof(proof: Hex): { signatures: Hex[]; extraData: Hex } {
  if (size(proof) < 1) throw new Error("empty KMS proof");
  const n = Number.parseInt(proof.slice(2, 4), 16);
  const end = 1 + n * 65;
  if (size(proof) < end) throw new Error(`KMS proof too short for ${n} signatures`);
  const signatures = Array.from({ length: n }, (_, i) => slice(proof, 1 + i * 65, 1 + (i + 1) * 65));
  return { signatures, extraData: end < size(proof) ? slice(proof, end) : "0x" };
}

/** Build a proof from signatures (tests). */
export function joinProof(signatures: Hex[], extraData: Hex = "0x00"): Hex {
  return concat([`0x${signatures.length.toString(16).padStart(2, "0")}`, ...signatures, extraData]);
}

export const PUBLIC_DECRYPT_TYPES = {
  PublicDecryptVerification: [
    { name: "ctHandles", type: "bytes32[]" },
    { name: "decryptedResult", type: "bytes" },
    { name: "extraData", type: "bytes" },
  ],
} as const;

/**
 * Check a public decryption proof: `handles` in the order they were decrypted, `clear` the
 * ABI-encoded values exactly as the contract receives them.
 */
export async function checkKmsProof(set: KmsSet, handles: readonly Hex[], clear: Hex, proof: Hex): Promise<KmsCheck> {
  const { signatures, extraData } = splitProof(proof);
  const known = new Set(set.signers.map((a) => a.toLowerCase()));
  const seen = new Set<string>();
  for (const signature of signatures) {
    try {
      const who = await recoverTypedDataAddress({
        domain: set.domain,
        types: PUBLIC_DECRYPT_TYPES,
        primaryType: "PublicDecryptVerification",
        message: { ctHandles: [...handles], decryptedResult: clear, extraData },
        signature,
      });
      if (known.has(who.toLowerCase())) seen.add(who.toLowerCase());
    } catch {
      /* malformed signature: not counted */
    }
  }
  return { signatures: signatures.length, valid: seen.size, threshold: set.threshold, total: set.signers.length, ok: seen.size >= set.threshold };
}

const sets = new Map<number, Promise<KmsSet | null>>();

/** The chain's KMS signer set, read once per page (null on a chain without a known KMSVerifier). */
export function kmsSet(client: ChainReader): Promise<KmsSet | null> {
  const id = client.chain?.id ?? 0;
  let p = sets.get(id);
  if (!p) {
    p = kmsVerifierOf(client).then((verifier) => (verifier ? readKmsSet(client, verifier) : null));
    p.catch(() => sets.delete(id));
    sets.set(id, p);
  }
  return p;
}
