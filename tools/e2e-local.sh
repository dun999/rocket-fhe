#!/usr/bin/env bash
# Plays every kind of match on a throwaway local chain (hardhat node + mock FHEVM) through the real
# app client code, checks each finished match with the app's verifier, then stops the chain.
#   bash tools/e2e-local.sh                    # staked PvP, free PvP, vs bot, session keys, 6 random matches
#   E2E_RANDOM=20 E2E_SEED=7 bash tools/e2e-local.sh
set -euo pipefail
cd "$(dirname "$0")/.."
rpc='{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}'
if curl -s -o /dev/null -H 'content-type: application/json' --data "$rpc" http://127.0.0.1:8545; then
  echo "Something is already listening on 127.0.0.1:8545. Stop it first: this script starts its own chain." >&2
  exit 2
fi

logdir=$(mktemp -d)
(cd contracts && exec ./node_modules/.bin/hardhat node >"$logdir/node.log" 2>&1) &
node_pid=$!
trap 'kill "$node_pid" 2>/dev/null || true; wait "$node_pid" 2>/dev/null || true; rm -rf "$logdir"' EXIT
for _ in $(seq 1 180); do
  grep -q "Started HTTP" "$logdir/node.log" && break
  kill -0 "$node_pid" 2>/dev/null || { cat "$logdir/node.log"; exit 1; }
  sleep 1
done
grep -q "Started HTTP" "$logdir/node.log" || { echo "the local chain did not start" >&2; cat "$logdir/node.log"; exit 1; }
echo "local chain up (contracts deployed)"

run() {
  local label=$1; shift
  printf '== %-28s' "$label"
  if (cd app && env "$@" npx tsx scripts/e2e.ts >"$logdir/run.log" 2>&1); then
    grep -E "settled:|random matches verified" "$logdir/run.log" | tail -1 | sed 's/^\[[ 0-9.]*s\] //'
  else
    echo "FAILED"; cat "$logdir/run.log"; exit 1
  fi
}
run "staked PvP"            E2E_TIER=1
run "free PvP"              E2E_TIER=0
run "vs the FHE bot"        E2E_MODE=bot
run "bot via session key"   E2E_MODE=bot E2E_SESSION=1
run "PvP via session key"   E2E_SESSION=1
run "random matches"        E2E_RANDOM="${E2E_RANDOM:-6}" E2E_SEED="${E2E_SEED:-1}"
echo "all local end-to-end matches verified"
