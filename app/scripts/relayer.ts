/**
 * Standalone permissionless KMS proof relayer for SiegeGame.
 *
 * Every public-decryption relay (`startMatch`, `resolveShot`, `settle`) verifies Zama KMS
 * signatures on-chain via `FHE.checkSignatures` and accepts any caller. Running this daemon
 * lets players who opt out of in-browser 1-Click Session Keys play without ever confirming
 * background relay transactions in MetaMask.
 *
 *   Local:   npx tsx scripts/relayer.ts
 *   Sepolia: SIEGE_NETWORK=sepolia RELAYER_KEY=0x… npx tsx scripts/relayer.ts
 */
import { createPublicClient, createWalletClient, formatEther, http, type Hex } from "viem";
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { hardhat as hardhatChain, sepolia as sepoliaChain } from "viem/chains";
import { ZamaSDK, createConfig, sepolia as sepoliaFhe } from "@zama-fhe/sdk";
import { ViemProvider, ViemSigner } from "@zama-fhe/sdk/viem";
import { node } from "@zama-fhe/sdk/node";
import addresses from "../src/contracts/addresses.json" with { type: "json" };
import { zamaBackend } from "../src/lib/fhe";
import { mockBackend } from "../src/lib/mockFhe";
import { isAlreadyDone, SiegeClient, Status, StatusName } from "../src/lib/siege";

const network = process.env.SIEGE_NETWORK ?? "local";
const isLocal = network === "local";
const chain = isLocal ? hardhatChain : sepoliaChain;
const rpcUrl = isLocal ? "http://127.0.0.1:8545" : process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com";
const fheChain = { ...sepoliaFhe, network: rpcUrl } as const;
const addr = (addresses as Record<string, { SiegeGame: Hex; RocketUSD: Hex }>)[String(chain.id)];
if (!addr) throw new Error(`no deployment for chain ${chain.id}`);

const MNEMONIC = "test test test test test test test test test test test junk";
const relayerKey = process.env.RELAYER_KEY as Hex | undefined;
if (!isLocal && !relayerKey) {
  console.error("Set RELAYER_KEY=0x... (a funded Sepolia account) to run the Sepolia relayer.");
  process.exit(1);
}
const account = isLocal ? mnemonicToAccount(MNEMONIC, { addressIndex: 9 }) : privateKeyToAccount(relayerKey!);
const publicClient = createPublicClient({ chain, transport: http(rpcUrl) });
const walletClient = createWalletClient({ chain, transport: http(rpcUrl), account });

const POLL_MS = Number(process.env.RELAYER_POLL_MS ?? (isLocal ? 1000 : 3000));
const SCAN_LIMIT = Number(process.env.RELAYER_SCAN_LIMIT ?? 40);

async function main() {
  const fhe = isLocal
    ? await mockBackend(rpcUrl, walletClient)
    : zamaBackend(
        new ZamaSDK(
          createConfig({
            chains: [fheChain],
            provider: new ViemProvider({ publicClient: publicClient as any }),
            signer: new ViemSigner({ walletClient: walletClient as any }),
            relayers: { [fheChain.id]: node() } as any,
          } as any),
        ),
      );

  const client = new SiegeClient(fhe, publicClient as any, walletClient as any, { game: addr.SiegeGame, token: addr.RocketUSD });
  const bal = await publicClient.getBalance({ address: account.address });
  console.log(`relayer ${account.address} on ${network} (${formatEther(bal)} ETH) → SiegeGame ${addr.SiegeGame}`);

  const inflight = new Set<string>();
  const scan = async () => {
    try {
      const matches = await client.recentMatches(SCAN_LIMIT);
      for (const m of matches) {
        if (m.status !== Status.Funding && m.status !== Status.AwaitingReveal && m.status !== Status.Finalizing) continue;
        const key = `${m.id}:${m.status}:${m.shotsFired}`;
        if (inflight.has(key)) continue;
        inflight.add(key);
        console.log(`relaying match #${m.id} (${StatusName[m.status]}, shot ${m.shotsFired})…`);
        try {
          const did = await client.relay(m);
          if (did) console.log(`  ✓ relayed match #${m.id}`);
        } catch (e) {
          if (!isAlreadyDone(e)) console.warn(`  ✗ match #${m.id}:`, (e as Error)?.message ?? e);
        } finally {
          setTimeout(() => inflight.delete(key), 15_000);
        }
      }
    } catch (e) {
      console.warn("scan error:", (e as Error)?.message ?? e);
    }
  };

  await scan();
  const iv = setInterval(() => void scan(), POLL_MS);
  const stop = () => {
    clearInterval(iv);
    fhe.dispose?.();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
