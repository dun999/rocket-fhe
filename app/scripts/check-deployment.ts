/**
 * Key-free health check of the live Sepolia deployment (runs daily in CI; no wallet, no secrets):
 *   1. the RPC answers on the right chain;
 *   2. the code at each address is exactly the code recorded in deployments.json, and the app's
 *      addresses.json points at the same contracts;
 *   3. the contract runs the rules version this app was built for;
 *   4. Zama's relayer and key service still answer: the hidden defense of a finished match is
 *      publicly decrypted again, with signatures, and must equal the value anchored on-chain.
 *
 *   npx tsx scripts/check-deployment.ts        (SEPOLIA_RPC_URL overrides the public RPC)
 */
import { createPublicClient, createWalletClient, http, keccak256, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { sepolia as sepoliaChain } from "viem/chains";
import { ZamaSDK, createConfig, sepolia as sepoliaFhe } from "@zama-fhe/sdk";
import { ViemProvider, ViemSigner } from "@zama-fhe/sdk/viem";
import { node } from "@zama-fhe/sdk/node";
import { zamaBackend } from "../src/lib/fhe";
import { SiegeClient, Status, RULES } from "../src/lib/siege";
import addresses from "../src/contracts/addresses.json" with { type: "json" };
import deployments from "../../deployments.json" with { type: "json" };

const CHAIN = 11155111;
const rpcUrl = process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com";
const publicClient = createPublicClient({ chain: sepoliaChain, transport: http(rpcUrl) });

let failed = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "✓" : "✗"} ${what}`);
  if (!ok) failed++;
};

async function main() {
  const chainId = await publicClient.getChainId();
  check(chainId === CHAIN, `RPC answers on Sepolia (chain ${chainId})`);

  type Deployed = { address: Address; runtimeCodeHash: Hex };
  const rec = (deployments as unknown as Record<string, { SiegeGame: Deployed; ConfidentialUSDC: Deployed & { underlying: Address } }>)[String(CHAIN)]!;
  const app = (addresses as Record<string, Record<string, Address>>)[String(CHAIN)]!;
  for (const name of ["SiegeGame", "ConfidentialUSDC"] as const) {
    const d = rec[name];
    const code = await publicClient.getCode({ address: d.address });
    check(!!code && keccak256(code) === d.runtimeCodeHash, `${name} at ${d.address} runs the recorded code`);
    check(app[name]?.toLowerCase() === d.address.toLowerCase(), `the app points at the same ${name}`);
  }

  // A throwaway signer: public decryption needs no permission, and this key never holds funds.
  const walletClient = createWalletClient({ chain: sepoliaChain, transport: http(rpcUrl), account: privateKeyToAccount(generatePrivateKey()) });
  const fheChain = { ...sepoliaFhe, network: rpcUrl } as const;
  const fhe = zamaBackend(
    new ZamaSDK(
      createConfig({
        chains: [fheChain],
        provider: new ViemProvider({ publicClient: publicClient as any }),
        signer: new ViemSigner({ walletClient: walletClient as any }),
        relayers: { [fheChain.id]: node() } as any,
      } as any),
    ),
  );
  const client = new SiegeClient(fhe, publicClient as any, walletClient as any, { game: rec.SiegeGame.address, token: rec.ConfidentialUSDC.address, usdc: rec.ConfidentialUSDC.underlying });

  const version = await client.rulesVersion();
  check(version === RULES.RULES_VERSION, `contract rules v${version}, app built for v${RULES.RULES_VERSION}`);

  const anchored = (await client.recentMatches(50)).find((m) => m.status === Status.Settled && m.truthRecorded);
  if (!anchored) {
    console.log("· no finished match with an anchored result yet: skipping the decryption check");
  } else {
    const { clear, abi, proof } = await fhe.publicDecrypt([anchored.defense]);
    const value = Number(clear[anchored.defense]);
    check(
      value === anchored.revealedDefense,
      `Zama's key service re-decrypts match #${anchored.id}'s hidden defense (${value}) = the value anchored on-chain`,
    );
    const kms = await client.checkKms([anchored.defense], abi, proof);
    check(
      !!kms?.ok,
      kms
        ? `its proof carries ${kms.valid} valid signatures from the ${kms.total} KMS signers (threshold ${kms.threshold})`
        : "could not read the KMS signer set",
    );
  }
  fhe.dispose?.();
}

main().then(
  () => {
    if (failed) console.log(`\n${failed} check(s) failed`);
    process.exit(failed ? 1 : 0);
  },
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
