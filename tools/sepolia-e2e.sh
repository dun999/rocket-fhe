#!/usr/bin/env bash
# End-to-end matches against the already-deployed Sepolia contracts (no redeploy): a staked PvP match
# between two test players derived from the deployer key, a free match vs the FHE bot, and a bot match
# played through a 1-click session key. Needs a funded Sepolia key (players get topped up from it):
#   SEPOLIA_DEPLOYER_KEY=0x… bash tools/sepolia-e2e.sh
set -euo pipefail
cd "$(dirname "$0")/.."
k="${SEPOLIA_DEPLOYER_KEY//[[:space:]]/}"
export SEPOLIA_DEPLOYER_KEY="0x${k#0x}"
export SEPOLIA_RPC_URL="${SEPOLIA_RPC_URL:-https://ethereum-sepolia-rpc.publicnode.com}"
echo "== staked PvP"
(cd app && SIEGE_NETWORK=sepolia npx tsx scripts/e2e.ts)
echo "== vs the FHE bot"
(cd app && SIEGE_NETWORK=sepolia E2E_MODE=bot npx tsx scripts/e2e.ts)
echo "== vs the FHE bot through a 1-click session key"
(cd app && SIEGE_NETWORK=sepolia E2E_MODE=bot E2E_SESSION=1 npx tsx scripts/e2e.ts)
echo "== done"
