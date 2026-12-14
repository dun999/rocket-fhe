#!/usr/bin/env bash
# One-shot Sepolia rollout:
#   balance check → deploy → publish the source (Sourcify) → export ABIs, rules and addresses to the app
#   → end-to-end matches on Sepolia: staked PvP (shield USDC, stake, cash out), vs the FHE bot, and 1-click session play.
# Needs a funded Sepolia key in SEPOLIA_DEPLOYER_KEY (take it from your secret manager; never commit it):
#   SEPOLIA_DEPLOYER_KEY=0x… bash tools/sepolia-rollout.sh
set -euo pipefail
cd "$(dirname "$0")/.."
k="${SEPOLIA_DEPLOYER_KEY//[[:space:]]/}"
export SEPOLIA_DEPLOYER_KEY="0x${k#0x}"
export SEPOLIA_RPC_URL="${SEPOLIA_RPC_URL:-https://ethereum-sepolia-rpc.publicnode.com}"
# Stakes are in Zama's confidential USDC (cUSDCMock, from Zama's protocol registry); see
# contracts/deploy/deploy.ts. SIEGE_TOKEN picks another ERC-7984 token.

echo "== 1/5 deployer balance"
(cd app && node --input-type=module -e '
import { createPublicClient, http, formatEther, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
const a = privateKeyToAccount(process.env.SEPOLIA_DEPLOYER_KEY);
const c = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL) });
const b = await c.getBalance({ address: a.address });
console.log("deployer", a.address, formatEther(b), "ETH");
if (b < parseEther("0.03")) { console.error("need at least ~0.03 Sepolia ETH (deploy + funding two test players)"); process.exit(3); }
')

echo "== 2/5 deploy (token: ${SIEGE_TOKEN:-the Zama registry cUSDCMock})"
(cd contracts && npx hardhat deploy --network sepolia --tags Siege)

echo "== 3/5 publish the source code"
(cd contracts && npx hardhat siege:verify --network sepolia) || echo "   verification failed; retry later with: (cd contracts && npx hardhat siege:verify --network sepolia)"

echo "== 4/5 export ABIs, rules and addresses to the app (and deployments.json)"
(cd contracts && npx hardhat siege:export --network sepolia)

echo "== 5/5 end-to-end matches on Sepolia (real FHE, relayer, key-service signatures)"
(cd app && SIEGE_NETWORK=sepolia npx tsx scripts/e2e.ts)
(cd app && SIEGE_NETWORK=sepolia E2E_MODE=bot npx tsx scripts/e2e.ts)
(cd app && SIEGE_NETWORK=sepolia E2E_MODE=bot E2E_SESSION=1 npx tsx scripts/e2e.ts)
echo "== done"
