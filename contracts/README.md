# Rocket! contracts

`SiegeGame.sol` (the game, on Zama FHEVM), staking Zama's confidential USDC (cUSDC, ERC-7984); `mocks/` holds local
stand-ins for Zama's Sepolia USDC and cUSDC. Setup, the file map and how everything fits together are in the
[main README](../README.md).

```bash
npx hardhat node                                  # local chain with Zama's mock; deploys automatically
npm test                                          # all contract tests, including Confidentiality.ts
npm run lint                                      # solhint (0 warnings allowed), eslint, prettier
npx hardhat siege:export --network localhost      # ABIs, addresses and rules into ../app/src/contracts
npx hardhat siege:verify --network sepolia        # publish the deployed source on Sourcify
```

## Lint rules turned off, and why

[`.solhint.json`](.solhint.json) extends `solhint:recommended` and turns off only these rules:

| Rule                      | Why it's off                                                                                                               |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `not-rely-on-time`        | Turn timers and the one-day stall refund need `block.timestamp`; a few seconds of drift doesn't matter for 3-minute turns. |
| `no-console`              | Only the template's local scripts log; no contract imports `console.sol`.                                                  |
| `gas-indexed-events`      | Events index only what the app filters on; indexing more would cost gas on every shot.                                     |
| `gas-strict-inequalities` | The game's thresholds are inclusive (`≥ D`, `≤ 1.15·D`) by design.                                                         |
| `gas-increment-by-one`    | Asks for `++i` instead of `i++`; it saves a few gas, and some counters need the old value (`shotsFired++`).                |
| `gas-struct-packing`      | `Match` and `Shot` are laid out for readability; reordering saves little next to the FHE work.                             |
| `gas-small-strings`       | The EIP-712 type string must be the full standard text.                                                                    |
| `use-natspec` author tag  | Every public function, event and error has NatSpec; author tags are not used.                                              |

This folder started from Zama's [fhevm-hardhat-template](https://github.com/zama-ai/fhevm-hardhat-template), whose
tooling keeps its BSD-3-Clause-Clear license ([LICENSE](LICENSE)).
