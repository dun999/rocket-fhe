# Rocket!

[![CI](https://github.com/dun999/rocket-fhe/actions/workflows/ci.yml/badge.svg)](https://github.com/dun999/rocket-fhe/actions/workflows/ci.yml)

A two-player rocket duel on Ethereum where the target's strength is a secret that **nobody knows**: not the players, not the app, not the people who wrote the contract. The contract creates that number already encrypted, judges every shot against it while it stays encrypted, and reveals it only when the match is over.

It runs on [Zama's FHEVM](https://docs.zama.ai/protocol). FHE (fully homomorphic encryption) lets a smart contract add and compare numbers it cannot read.

Built for the **Zama Developer Program, Mainnet Season 5: Confidential Gaming**. The contract keeps the project's working name, `SiegeGame`.

- [Introduction](#introduction)
- [The problem, and why it must be sealed](#the-problem-and-why-it-must-be-sealed)
- [How it works](#how-it-works)
- [Architecture map](#architecture-map)
- [Run it locally](#run-it-locally)
- [Limitations](#limitations)
- [License](#license)

---

## Introduction

Two players take turns firing rockets at the same fortified target. Each shot is just a number: its **power**. The target has a hidden **defense**, a random number between 10,000 and 100,000. Hit it with a power between 100 % and 115 % of the defense and it collapses: you win. Fire too weak and it holds. Fire too hard and the rocket flies over it and sets a house in the village behind on fire.

You get **3 shots**, and after each one only you learn how close you came. Your opponent probes the same target with their own shots. It's a race to find a number neither of you can see.

**Three ways to play**
- **Against the bot.** Free, starts at once. The bot plays by the same rules and sees only encrypted data too.
- **A free match** against another person.
- **A staked match:** each player puts in 10, 50 or 100 **rUSD**, a test token whose balances are also encrypted. The winner takes both stakes.

**The rules**
- Both players start with **100 points**. Scores stay sealed until the end, even from their owner.
- **Short** (power below the defense): the target holds. Only you get a private hint: **Scratch** (under 50 % of the defense), **Cracked** (50–79 %) or **Crumbling** (80–99 %). Your sealed score goes up 10 points for every full 10 % of the defense you reached.
- **Destroyed** (from 100 % to 115 % of the defense): the match ends and you win.
- **Overshot** (above 115 %): the rocket burns a house, and everyone sees it. You lose 25 % of your sealed score, or 50 % above 150 % of the defense.
- If nobody destroys the target in 6 shots, the higher sealed score wins. A tie refunds both players.
- 3 minutes per turn. If you run out of time your turn is skipped; two skips in a row and you lose.
- Who shoots first is a coin flip. Against the bot, you always open.

**Live on Sepolia** (Ethereum's test network). The source code of both contracts is verified on Sourcify:

| Contract | Address | Source |
|---|---|---|
| `SiegeGame` (the game) | [`0xCdacf1693EB0a430125d0bf09997241891E0d82e`](https://sepolia.etherscan.io/address/0xCdacf1693EB0a430125d0bf09997241891E0d82e) | [verified](https://repo.sourcify.dev/11155111/0xCdacf1693EB0a430125d0bf09997241891E0d82e) |
| `RocketUSD` (rUSD, confidential token) | [`0x952aDd10C0860D20d8FD84eAc4C98d7C9Df7A862`](https://sepolia.etherscan.io/address/0x952aDd10C0860D20d8FD84eAc4C98d7C9Df7A862) | [verified](https://repo.sourcify.dev/11155111/0x952aDd10C0860D20d8FD84eAc4C98d7C9Df7A862) |

The deployment record, with transactions, blocks and code fingerprints, is in [`deployments.json`](deployments.json). After every match, anyone can press **Verify** and the app re-checks every outcome against the revealed numbers ([how](#3-after-the-match-anyone-can-check-it)).

## The problem, and why it must be sealed

On a public blockchain everything is visible: every stored value and every transaction input. A game built on hidden information doesn't survive that. Rocket! needs four things kept secret, and each one alone would break it:

| If this were public… | …the game breaks |
|---|---|
| The defense | The first player fires exactly that number and wins on shot 1. |
| A shot's power | Your opponent watches what you tried, sees the public result, and learns from your shot without spending their own. |
| A shot's hint (how close it came) | Your opponent learns the defense from *your* shot for free. |
| The running scores | A score jump shows exactly which 10 % band each shot reached, which pins the defense down to ±5 %. |

The usual workarounds don't fit:
- **Commit-reveal** needs someone who knows the secret and commits to it. Here *nobody* may know the defense, and every shot must be judged against it while it stays hidden.
- **A game server** that holds the secret can leak it or cheat, and the players can't check it.

With FHE, the contract draws the defense itself in encrypted form, compares every encrypted shot against it, and publishes only the few yes/no answers the game needs. Those answers are decrypted by Zama's key service: a group of independent operators who jointly hold the decryption key, so no single party can decrypt anything on its own. They sign each result, and the contract checks the signatures before using it, so a faked result is rejected.

**What becomes public during a match**
1. "Did both stakes arrive?" Once, at the start of a staked match.
2. "Was the target destroyed?" After every shot.
3. "Did the rocket overshoot?" After every shot. This one is public by design: the village visibly burns.
4. "Does the first player lead?" and "Is it a tie?" Once, at the end, only if nobody destroyed the target.

Everything else stays encrypted until the match ends. Then all of it is revealed so anyone can audit the match.

**Who can decrypt what, and when.** This table is checked against Zama's on-chain access list at every phase of a match by [`contracts/test/Confidentiality.ts`](contracts/test/Confidentiality.ts):

| Value | During the match | After the match |
|---|---|---|
| The defense | nobody (only the contract computes with it) | everyone |
| Running scores | nobody, not even their owner | everyone |
| A shot's power | the shooter (and their 1-click session key) | everyone |
| A shot's private hint | the shooter (and their 1-click session key) | everyone |
| "Destroyed?" / "Overshot?" | everyone, right after the shot | everyone |
| "Both stakes arrived?" | everyone | everyone |
| The bot's guess range for the defense | nobody | nobody |
| The bot's own shots and hints | nobody | everyone |
| rUSD balances and stakes | each holder only | each holder only |

**Why your own score is sealed from you.** Your score goes up by exactly 10 points per 10 % band you reached. If you could read it after a shot, you would know your band to within 10 % and could finish the target on your next shot. With only the three-level hint, a good player needs several shots and has to weigh the risk of overshooting.

## How it works

### 1. One shot

The power is encrypted in the browser, judged under encryption on-chain, and only two yes/no answers come back in the clear.

```mermaid
sequenceDiagram
    autonumber
    actor S as Shooter (browser)
    participant G as SiegeGame contract
    participant C as Zama coprocessor
    participant K as Zama key service
    S->>S: Encrypt the power with the Zama SDK
    S->>G: fire(match, encrypted power, proof)
    G->>C: Compare power × 100 with the 12 sealed thresholds of the defense
    C-->>G: Sealed results: destroyed?, overshot?, hint, new score
    Note over G: Only the shooter may decrypt the hint.<br/>Anyone may decrypt destroyed? and overshot?
    S->>K: Decrypt destroyed? and overshot?
    K-->>S: Two yes/no answers + signatures
    S->>G: resolveShot(match, destroyed, overshot, signatures)
    G->>G: Check the signatures, then end the match or pass the turn
    S->>K: Decrypt my hint (signed by my wallet)
    K-->>S: Scratch / Cracked / Crumbling / Overshot
```

The contract can't divide encrypted numbers, so when a match starts it multiplies the defense by 10 %, 20 % … 100 %, 115 % and 150 %. Each shot is then a set of encrypted comparisons against those 12 thresholds. Anyone can send `resolveShot`, because it only carries signed answers. The app has the player who benefits most send it, and the other player's app takes over if they don't.

### 2. A match from start to finish

```mermaid
stateDiagram-v2
    [*] --> Open: createMatch
    [*] --> Active: createBotMatch
    Open --> Cancelled: cancelOpen (creator leaves)
    Open --> Active: joinMatch (free)
    Open --> Funding: joinMatch (staked)
    Funding --> Active: startMatch (both stakes arrived)
    Funding --> Cancelled: startMatch (a stake is missing, refund)
    Active --> AwaitingReveal: fire
    AwaitingReveal --> Active: resolveShot (not destroyed, shots left)
    AwaitingReveal --> Settled: resolveShot (destroyed)
    AwaitingReveal --> Finalizing: resolveShot (6th shot)
    Active --> Active: claimTimeout (turn skipped)
    Active --> Finalizing: claimTimeout (6th turn skipped)
    Active --> Settled: claimTimeout (2nd skip in a row, forfeit)
    Finalizing --> Settled: settle (higher score wins, tie refunds)
    Funding --> Cancelled: abortStuck
    AwaitingReveal --> Cancelled: abortStuck
    Finalizing --> Cancelled: abortStuck
    Settled --> [*]
    Cancelled --> [*]
```

`Funding`, `AwaitingReveal` and `Finalizing` wait for an answer from Zama's key service. If none arrives within a day, anyone can call `abortStuck`: the match is cancelled, stakes are refunded and the hidden values are revealed.

### 3. After the match, anyone can check it

```mermaid
flowchart LR
    A[Match settled] --> B[The contract marks the defense,<br/>every power, every hint<br/>and both scores as public]
    B --> C[Anyone asks Zama's key service<br/>to decrypt them, with signatures]
    C --> D[The browser replays the rules<br/>on those numbers: verifyMatch]
    D --> E{Do all hints, destroyed/overshot<br/>results, scores and the winner match?}
    E -->|yes| F[✓ Verified]
    E -->|no| G[✗ The mismatch is shown per shot]
    C --> H[recordTruth: the contract checks the<br/>signatures and stores the defense<br/>and powers on-chain for good]
```

The check in the browser ([`verifyMatch`](app/src/lib/verify.ts)) uses the same integer math as the contract. It is tested against hand-computed matches and tampered data.

### 4. The bot

The bot keeps an encrypted guess range for the defense and narrows it after each of its shots, using only its own three-level hint, exactly as a person would. It fires a little above the middle of its range, scaled by a random factor between 0.94× and 1.05×. That factor comes from Zama's encrypted randomness, so nobody can compute the bot's power from public data. Once its range is narrow enough, it fires the top of the range, which is guaranteed to destroy. Nothing it uses is ever decrypted, not even for the bot. [`tools/proofs/arith.py`](tools/proofs/arith.py) proves with the Z3 solver, for every possible input, that its range always contains the real defense and that the "guaranteed" shot always destroys.

### 5. 1-click play

Without help, every shot needs two wallet confirmations: one to fire, one to send the result. Instead, the app creates a throwaway key in your browser that acts for your wallet:
- **One confirmation** registers the key and gives it a little gas money (0.005 Sepolia ETH). After that, firing, sending results and reading your hints need no popups.
- The key signs its consent to act for your wallet (EIP-712), so nobody can register someone else's wallet as their session key.
- It can't open or join staked matches, and payouts always go to your wallet. It expires after 24 hours (7 days at most), and you can sweep its leftover ETH back at any time.

## Architecture map

```mermaid
flowchart LR
    subgraph Browser["Browser app (app/)"]
        UI["React UI + 3D scene<br/>src/ui, src/scene"] --> Client["SiegeClient<br/>src/lib/siege.ts"]
        Client --> FHE["Zama SDK wrapper<br/>src/lib/fhe.ts"]
        Session["1-click session key<br/>src/web3/session.ts"] --> Client
        Verify["Match checker<br/>src/lib/verify.ts"] --> UI
    end
    subgraph Chain["Ethereum Sepolia"]
        Game["SiegeGame.sol<br/>game rules on encrypted values"]
        Token["RocketUSD.sol<br/>confidential token (ERC-7984)"]
        Game <-->|stakes and payouts| Token
    end
    subgraph Zama["Zama Protocol"]
        Cop["Coprocessor<br/>runs the encrypted math"]
        Keys["Key service + relayer<br/>decrypt with signatures"]
    end
    Client -->|transactions| Game
    Game -.->|encrypted operations| Cop
    FHE -->|encrypt inputs, request decryptions| Keys
    Keys -.->|signed results| Client
```

### Where the Zama code lives

| What it does | Contract: [`SiegeGame.sol`](contracts/contracts/SiegeGame.sol) | App (TypeScript) |
|---|---|---|
| Draws the hidden defense from encrypted randomness and builds its 12 sealed thresholds | [`_begin`](contracts/contracts/SiegeGame.sol#L461): `FHE.randEuint32`, `FHE.rem`, `FHE.mul` | |
| Accepts an encrypted shot and caps its power | [`fire`](contracts/contracts/SiegeGame.sol#L498): `externalEuint32`, `FHE.fromExternal`, `FHE.min` | [`encrypt32`](app/src/lib/fhe.ts#L80), [`fire`](app/src/lib/siege.ts#L475) |
| Judges the shot without decrypting it | [`_evaluateHit`](contracts/contracts/SiegeGame.sol#L841), [`_deciles`](contracts/contracts/SiegeGame.sol#L868): `FHE.ge`, `FHE.gt`, `FHE.and`, `FHE.not` | [`evaluateHit`](app/src/lib/verify.ts#L31) (the same math in the clear, for checking) |
| Private hint that only the shooter can read | [`_storeHint`](contracts/contracts/SiegeGame.sol#L882): `FHE.select`, `FHE.allow` | [`myShotIntel`](app/src/lib/siege.ts#L504), [`userDecrypt`](app/src/lib/fhe.ts#L84), [`deduce`](app/src/lib/intel.ts) |
| Sealed scores: +10 per 10 % band, −25 % / −50 % on overshoot | [`_updateScore`](contracts/contracts/SiegeGame.sol#L899): `FHE.select`, `FHE.shr`, `FHE.sub` | |
| Publishes only yes/no answers and checks Zama's signatures before acting on them | [`_shoot`](contracts/contracts/SiegeGame.sol#L513) → [`resolveShot`](contracts/contracts/SiegeGame.sol#L601); [`_advance`](contracts/contracts/SiegeGame.sol#L914) → [`settle`](contracts/contracts/SiegeGame.sol#L647); [`startMatch`](contracts/contracts/SiegeGame.sol#L445): `FHE.makePubliclyDecryptable`, `FHE.checkSignatures` | [`relay`](app/src/lib/siege.ts#L523), [`publicDecrypt`](app/src/lib/fhe.ts#L89), optional relayer daemon [`scripts/relayer.ts`](app/scripts/relayer.ts) |
| Encrypted stakes with an encrypted "did both stakes arrive?" check | [`_joinMatch`](contracts/contracts/SiegeGame.sol#L419), [`_pull`](contracts/contracts/SiegeGame.sol#L979), [`_pay`](contracts/contracts/SiegeGame.sol#L988); [`RocketUSD.sol`](contracts/contracts/RocketUSD.sol) (ERC-7984) | [`createMatch`](app/src/lib/siege.ts#L425), [`joinMatch`](app/src/lib/siege.ts#L461) |
| A bot that plays on encrypted data only | [`_botFire`](contracts/contracts/SiegeGame.sol#L534) (`FHE.randEuint8` jitter), [`_botLearn`](contracts/contracts/SiegeGame.sol#L550) | |
| Reveals everything at the end and stores the truth on-chain | [`_revealAll`](contracts/contracts/SiegeGame.sol#L960), [`recordTruth`](contracts/contracts/SiegeGame.sol#L688) | [`truth`](app/src/lib/siege.ts#L550), [`recordTruth`](app/src/lib/siege.ts#L568), [`verifyMatch`](app/src/lib/verify.ts), Verify panel [`TruthReveal`](app/src/ui/TruthReveal.tsx#L157) |
| Refund when Zama's answer never arrives | [`abortStuck`](contracts/contracts/SiegeGame.sol#L670) | [`StalledNotice`](app/src/ui/Overlays.tsx#L356) |
| 1-click session keys with signed consent | [`registerSession`](contracts/contracts/SiegeGame.sol#L266), [`_bindSession`](contracts/contracts/SiegeGame.sol#L1006), [`_actor`](contracts/contracts/SiegeGame.sol#L1029) | [`signSessionConsent`](app/src/lib/siege.ts#L216), [`session.ts`](app/src/web3/session.ts) |
| Zama SDK setup on Sepolia, and the local mock | `ZamaEthereumConfig` (inherited) | [`makeBackend`](app/src/web3/SiegeProvider.tsx#L107), [`zamaBackend`](app/src/lib/fhe.ts#L64), [`mockBackend`](app/src/lib/mockFhe.ts#L11) |

### How it is tested

| What | Where | Run |
|---|---|---|
| Rules, payouts, timeouts, session keys, forged signatures, the cost limit of every transaction (37 tests) | [`contracts/test/SiegeGame.ts`](contracts/test/SiegeGame.ts) | `npm test --prefix contracts` |
| Who can decrypt each hidden value, at every phase of a PvP, session-key and bot match (3 tests) | [`contracts/test/Confidentiality.ts`](contracts/test/Confidentiality.ts) | (same) |
| Random action sequences by players, an outsider and would-be session keys, forged consents included. After every action: money is conserved, nothing is left stuck, finished matches never change, matches only move along legal steps, and session bindings change only with the key's own consent | [`contracts/test/Model.ts`](contracts/test/Model.ts) | (same) |
| Hint deductions and the match checker, with property-based tests | [`app/src/lib/*.test.ts`](app/src/lib), [`app/src/web3/session.test.ts`](app/src/web3/session.test.ts) | `npm test --prefix app` |
| Proofs for every possible input: no overflow, the bot's range is always right, the app's deductions are exact | [`tools/proofs/arith.py`](tools/proofs/arith.py) | `npm run check:proofs` |
| Game balance over 160,000 simulated matches | [`tools/sim/balance.ts`](tools/sim/balance.ts) | `npm run check:sim` |
| Whole matches through the real app code on a local chain (PvP, free, bot, session keys, random matches with timeouts) | [`tools/e2e-local.sh`](tools/e2e-local.sh), [`app/scripts/e2e.ts`](app/scripts/e2e.ts) | `bash tools/e2e-local.sh` |
| Whole matches on Sepolia with real encryption and signatures | [`tools/sepolia-e2e.sh`](tools/sepolia-e2e.sh) | needs a funded Sepolia key |
| The live deployment still runs the recorded code, and Zama still decrypts (daily in CI, no keys) | [`app/scripts/check-deployment.ts`](app/scripts/check-deployment.ts) | `npm run check:deployment` |

FHE work per transaction, measured by the tests. Zama allows at most 20 million units per transaction, and 5 million along the longest chain of steps that depend on each other:

| Transaction | Total | Longest chain |
|---|---|---|
| `startMatch` (draw the defense, build the thresholds) | 4.09 M | 1.18 M |
| `fire` | 3.40 M | 1.27 M |
| `resolveShot` when the bot fires in the same transaction | 7.23 M | 2.02 M |
| `joinMatch` (staked) | 0.69 M | 0.37 M |

### Folder layout

| Folder | What's in it |
|---|---|
| [`contracts/contracts/`](contracts/contracts) | `SiegeGame.sol` (the game) and `RocketUSD.sol` (the confidential test token) |
| [`contracts/test/`](contracts/test) | Contract tests on Zama's local mock |
| [`contracts/deploy/`](contracts/deploy), [`contracts/tasks/`](contracts/tasks) | Deploy script; `siege:export` (ABIs, addresses and rules into the app) and `siege:verify` (publish the source) |
| [`app/src/lib/`](app/src/lib) | Talking to the chain and to Zama: `siege.ts`, `fhe.ts`, `mockFhe.ts`, `verify.ts`, `intel.ts` |
| [`app/src/web3/`](app/src/web3) | Wallet connection and 1-click session keys |
| [`app/src/state/`](app/src/state) | Match state, polling and the shot "director" that drives the animations |
| [`app/src/scene/`](app/src/scene), [`app/src/ui/`](app/src/ui), [`app/src/audio/`](app/src/audio) | The 3D world, the screens, and generated sound |
| [`app/src/contracts/`](app/src/contracts) | Generated: ABIs, addresses and [`rules.ts`](app/src/contracts/rules.ts) (the game's constants, read from the deployed contract) |
| [`app/scripts/`](app/scripts) | Headless matches, the optional relayer, the deployment check |
| [`tools/`](tools) | Local and Sepolia test runners, proofs, the balance simulation, Blender scripts for the art |

## Run it locally

**What you need first**
- **Node.js 22** and npm 10 (`nvm use` picks the version from [`.nvmrc`](.nvmrc)).
- Nothing else for the local version. No wallet extension, no test ETH, no API keys: the local chain simulates Zama's encryption, and the app gives you two funded test wallets.
- Optional: Python 3 with `pip install z3-solver`, for the proofs.
- Only for Sepolia: a browser wallet such as MetaMask with a little Sepolia ETH. rUSD comes from the faucet in the app.

**Start it**
```bash
git clone https://github.com/dun999/rocket-fhe.git
cd rocket-fhe
npm run setup      # installs contracts/ and app/
npm run chain      # terminal 1: local chain with Zama's mock; deploys the contracts automatically
npm run dev        # terminal 2: the app on http://localhost:5173
```

Open **http://localhost:5173/?dev=5** and **http://localhost:5173/?dev=6** in two tabs. Each tab is a different funded test wallet. Play the bot from one tab, or create a match in one and join it from the other. Get rUSD from the faucet for staked matches.

The local chain always deploys to the same addresses, which are already in `app/src/contracts/addresses.json`. If you change the contracts, restart `npm run chain` and run `cd contracts && npx hardhat siege:export --network localhost` to refresh the ABIs and rules in the app.

**Then**
- `npm run check:fast` runs every check except the end-to-end matches: contract lint and tests, app types, lint, unit tests, unused-code scan, build, proofs and balance. It takes a minute or two.
- `npm run check` also plays the end-to-end matches on a fresh local chain. Stop `npm run chain` first, because the check starts its own chain.
- Play one match headless while the chain runs: `cd app && npx tsx scripts/e2e.ts`. Add `E2E_MODE=bot`, `E2E_TIER=0` (free), `E2E_SESSION=1` (1-click key) or `E2E_RANDOM=10` (random matches).
- Use the live Sepolia contracts: `cd app && VITE_NETWORK=sepolia npm run dev`.
- Deploy your own copy to Sepolia: `SEPOLIA_DEPLOYER_KEY=0x… bash tools/sepolia-rollout.sh`. It needs a key with about 0.1 Sepolia ETH. The script checks the balance, deploys, publishes the source on Sourcify, updates the app, and plays three matches on Sepolia. All variables are listed in [`.env.example`](.env.example).
- Turn on the pre-commit check once per clone: `git config core.hooksPath .githooks`.

## Limitations

- **Testnet only.** rUSD is a test token with no value, and the contracts have not been audited.
- **Slow turns.** A shot takes about 30–50 seconds on Sepolia: a transaction, the encrypted computation, a signed decryption, and a second transaction. The app shows each stage while you wait.
- **Depends on Zama's services.** Results need Zama's relayer and key service. If an answer never comes, anyone can cancel the match after one day, and the stakes are refunded.
- **The overshoot result is public by design.** Everyone sees the house burn, so everyone learns that shot went above 115 %. Your power stays sealed, so this alone doesn't reveal the defense.
- **Going first is an edge.** In the simulation, when two players use the same strategy, the one who shoots first wins 71 % of matches and the other never wins (the rest are ties). The coin flip for who goes first, and the target's look, come from public block data (`prevrandao`), which a block producer could bias. The hidden defense and the bot's randomness come from Zama's encrypted randomness and can't be biased that way.
- **The bot follows a fixed strategy.** In the simulation, a player who reads their hints and opens against it wins about 60 % of the time.
- **The 1-click key lives in your browser's storage**, with a small amount of ETH. Anyone with access to that browser profile could use it until it expires, but only for your free and bot matches: it can never move stakes or receive payouts.
- **You can't see your own score during a match.** This is on purpose (see above).
- **Everything about a finished match becomes public for good.** That is what makes it checkable.
- **The contract can't be upgraded.** New rules mean a new deployment. The app reads the contract's rules version and refuses to run against a different one.
- **Heavy 3D.** Older phones may struggle; the "lite" graphics setting helps. On first load the Sepolia build also downloads Zama's encryption code (several MB).

## License

[MIT](LICENSE) © 2026 dun999.

`contracts/` started from Zama's [fhevm-hardhat-template](https://github.com/zama-ai/fhevm-hardhat-template); the tooling that comes from it keeps its BSD-3-Clause-Clear license ([`contracts/LICENSE`](contracts/LICENSE)). Dependencies keep their own licenses.
