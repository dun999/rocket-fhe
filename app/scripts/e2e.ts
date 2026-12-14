/**
 * Plays full Rocket! matches between two wallets using the real client code, then checks every
 * finished match with the same verifier the app uses.
 *
 *   Local (hardhat node + mock FHEVM):  npx tsx scripts/e2e.ts
 *   Sepolia:  SEPOLIA_DEPLOYER_KEY=0x… SIEGE_NETWORK=sepolia npx tsx scripts/e2e.ts
 *             (player wallets are derived from the deployer key and topped up with a little Sepolia ETH;
 *              or pass E2E_KEY_A / E2E_KEY_B explicitly)
 *
 * Each player plays a "smart bisect" strategy driven only by their own decrypted hints,
 * so this also exercises user decryption, public-decryption relays and the final reveal.
 *
 *   E2E_TIER=0       free match (no tokens move); default 1 = 10 cUSDC escrowed
 *   E2E_MODE=bot     Alice plays the contract's FHE bot (free) instead of Bob
 *   E2E_SESSION=1    Alice registers a 1-click session key (with its signed consent) and plays through it
 *   E2E_RANDOM=N     local only: N matches with random powers (overshoots included), random timeouts
 *                    and a mix of PvP / bot / free / staked; every one must pass verifyMatch.
 *                    E2E_SEED picks the sequence (default 1).
 *
 * Every run ends with a timing table per stage (encrypt, fire tx, Zama public decryption, reveal tx),
 * the numbers behind the README's "how long a match takes".
 */
import { concat, createPublicClient, createWalletClient, formatEther, http, keccak256, parseEther, toHex, type Hex } from "viem";
import { generatePrivateKey, mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { hardhat as hardhatChain, sepolia as sepoliaChain } from "viem/chains";
import { ZamaSDK, createConfig, sepolia as sepoliaFhe } from "@zama-fhe/sdk";
import { ViemProvider, ViemSigner } from "@zama-fhe/sdk/viem";
import { node } from "@zama-fhe/sdk/node";
import { zamaBackend, type FheBackend } from "../src/lib/fhe";
import { mockBackend } from "../src/lib/mockFhe";
import { addressesFor } from "../src/lib/addresses";
import {
  SiegeClient,
  Status,
  Hint,
  HINT_INFO,
  EndReasonName,
  RULES,
  formatToken,
  OBJECTS,
  signSessionConsent,
  stakeLabel,
  TOKEN,
  type MatchView,
} from "../src/lib/siege";
import { verifyMatch } from "../src/lib/verify";

const network = process.env.SIEGE_NETWORK ?? "local";
const isLocal = network === "local";
const chain = isLocal ? hardhatChain : sepoliaChain;
const rpcUrl = isLocal ? "http://127.0.0.1:8545" : (process.env.SEPOLIA_RPC_URL ?? sepoliaFhe.network);
const fheChain = { ...sepoliaFhe, network: rpcUrl } as const;
const found = addressesFor(chain.id);
if (!found) throw new Error(`no deployment for chain ${chain.id}`);
const addr = found;

const MNEMONIC = "test test test test test test test test test test test junk"; // public hardhat test mnemonic
const deployerKey = process.env.SEPOLIA_DEPLOYER_KEY as Hex | undefined;
/** Deterministic throwaway key derived from the deployer key (never printed). */
const derive = (tag: string) => keccak256(concat([deployerKey!, toHex(`siege-e2e-${tag}`)]));
const accounts = isLocal
  ? [mnemonicToAccount(MNEMONIC, { addressIndex: 5 }), mnemonicToAccount(MNEMONIC, { addressIndex: 6 })]
  : [privateKeyToAccount((process.env.E2E_KEY_A as Hex) ?? derive("A")), privateKeyToAccount((process.env.E2E_KEY_B as Hex) ?? derive("B"))];

const publicClient = createPublicClient({ chain, transport: http(rpcUrl) });
type Wallet = ReturnType<typeof createWalletClient>;

/** Sepolia: make sure both players have gas, funded from the deployer. */
async function topUpPlayers() {
  if (isLocal || !deployerKey) return;
  const funder = createWalletClient({ chain, transport: http(rpcUrl), account: privateKeyToAccount(deployerKey) });
  const min = parseEther("0.015");
  for (const a of accounts) {
    const bal = await publicClient.getBalance({ address: a.address });
    console.log(`player ${a.address}: ${formatEther(bal)} ETH`);
    if (bal >= min) continue;
    // the deployer may be an EIP-7702 delegated account: nodes then allow it one transaction in flight,
    // and a load-balanced RPC can still count the last one as pending for a few seconds
    const hash = await retry("top-up", () => funder.sendTransaction({ to: a.address, value: parseEther("0.03") }));
    await publicClient.waitForTransactionReceipt({ hash });
    console.log(`  topped up with 0.03 ETH (${hash})`);
  }
}

async function makeBackend(walletClient: Wallet): Promise<FheBackend> {
  if (isLocal) return mockBackend(rpcUrl, walletClient as any);
  return zamaBackend(
    new ZamaSDK(
      createConfig({
        chains: [fheChain],
        provider: new ViemProvider({ publicClient: publicClient as any }),
        signer: new ViemSigner({ walletClient: walletClient as any }),
        relayers: { [fheChain.id]: node() } as any,
      } as any),
    ),
  );
}

async function makeClient(i: number) {
  const walletClient = createWalletClient({ chain, transport: http(rpcUrl), account: accounts[i] });
  return new SiegeClient(await makeBackend(walletClient), publicClient as any, walletClient as any, addr);
}

/** Belief interval for D, updated from my own hints only. */
class Brain {
  lo: number = RULES.DEFENSE_MIN;
  hi: number = RULES.DEFENSE_MAX;
  nextPower(): number {
    if (this.hi <= (RULES.DESTROY_WINDOW_PCT / 100) * this.lo) return Math.ceil(this.hi);
    return Math.round(Math.sqrt(this.lo * this.hi));
  }
  learn(p: number, h: Hint) {
    if (h === Hint.Scratch) {
      this.lo = Math.max(this.lo, 2 * p);
    } else if (h === Hint.Cracked) {
      this.lo = Math.max(this.lo, 1.25 * p);
      this.hi = Math.min(this.hi, 2 * p);
    } else if (h === Hint.Crumbling) {
      this.lo = Math.max(this.lo, p);
      this.hi = Math.min(this.hi, 1.25 * p);
    } else if (h === Hint.Village) {
      this.hi = Math.min(this.hi, p / 1.15);
    }
  }
}

/** Small seeded PRNG (mulberry32) so a failing random run can be replayed with the same E2E_SEED. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const t0 = Date.now();
const log = (...a: unknown[]) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s]`, ...a);

/** Milliseconds per stage, collected over the whole run and printed at the end. */
const timings = new Map<string, number[]>();
const timed = (stage: string, ms: number) => timings.set(stage, [...(timings.get(stage) ?? []), ms]);
function printTimings() {
  if (timings.size === 0) return;
  log("timings (seconds)            n    median   mean    max");
  for (const [stage, xs] of timings) {
    const v = [...xs].sort((a, b) => a - b);
    const sec = (x: number) => (x / 1000).toFixed(1).padStart(6);
    const mean = v.reduce((a, b) => a + b, 0) / v.length;
    log(`  ${stage.padEnd(26)} ${String(v.length).padStart(2)}  ${sec(v[Math.floor(v.length / 2)]!)} ${sec(mean)} ${sec(v[v.length - 1]!)}`);
  }
}

type Mode = { vsBot: boolean; tier: number; session: boolean; rng?: () => number };

/** What the shooter does this turn: a power, or let the clock run out (random mode only). */
function choose(brain: Brain, rng: (() => number) | undefined, fixed: number | undefined): number | "timeout" {
  if (fixed !== undefined) return fixed;
  if (!rng) return brain.nextPower();
  const r = rng();
  if (r < 0.1) return "timeout";
  if (r < 0.45) return brain.nextPower();
  if (r < 0.75) return 1 + Math.floor(rng() * RULES.POWER_CAP); // anything, overshoots included
  return Math.min(RULES.POWER_CAP, Math.round(brain.hi * (1.2 + rng()))); // a deliberate overshoot
}

async function playMatch(A: SiegeClient, Bc: SiegeClient, mode: Mode) {
  const { vsBot, tier } = mode;
  const name = (a: string) => (a.toLowerCase() === addr.game.toLowerCase() ? "Bot" : a.toLowerCase() === accounts[0].address.toLowerCase() ? "Alice" : "Bob");
  log(`network=${network} game=${addr.game} mode=${vsBot ? "vs bot" : `pvp tier ${tier}`}${mode.session ? " via session key" : ""}${mode.rng ? " (random)" : ""}`);

  const stake = vsBot ? 0n : (await A.stakeTiers())[tier];
  if (stake > 0n) {
    // stakes are confidential USDC: mint test USDC and shield it (mint → approve → wrap) when short
    for (const c of [A, Bc]) if ((await c.myBalance()) < stake) await c.shieldTestUsdc();
    log("shielded; Alice balance", formatToken(await A.myBalance()), TOKEN);
  }

  // 1-click session: a throwaway key signs its consent locally; Alice registers + funds it in the same tx
  // that opens the match, then every shot, hint decryption and relay goes through the session key.
  let grant: Parameters<SiegeClient["createBotMatchWithSession"]>[0] | undefined;
  if (mode.session) {
    const sesAccount = privateKeyToAccount(isLocal ? generatePrivateKey() : derive("S"));
    const sesWallet = createWalletClient({ chain, transport: http(rpcUrl), account: sesAccount });
    const expiry = Math.floor(Date.now() / 1000) + 3600;
    // same allowance the app gives a session key (web3/session.ts DEFAULT_STIPEND_WEI)
    const stipend = parseEther(isLocal ? "0.02" : "0.005");
    const sesBal = await publicClient.getBalance({ address: sesAccount.address });
    const value = sesBal >= stipend / 2n ? 0n : stipend - sesBal;
    grant = { address: sesAccount.address, expiry, sig: await signSessionConsent(sesWallet as any, accounts[0].address, expiry, addr.game), value };
    A.setSession({ wallet: sesWallet as any, fhe: await makeBackend(sesWallet) });
  }

  let id: bigint;
  let m: MatchView;
  if (vsBot) {
    id = grant ? await A.createBotMatchWithSession(grant) : await A.createBotMatch();
    log(`Alice opened match #${id} against the FHE bot`);
    m = await advance(A, id, (x) => x.status === Status.Active || x.status === Status.Settled);
  } else {
    id = grant ? await A.createMatchWithSession(tier, grant, stake) : await A.createMatch(tier, stake);
    log(`Alice created match #${id} (${stakeLabel(stake)})`);
    const call = mode.rng ? mode.rng() < 0.5 : true;
    await Bc.joinMatch(id, call, stake);
    log(`Bob joined and called ${call ? "heads" : "tails"}; relaying the coin flip${stake > 0n ? " and the funding proof" : ""}…`);
    const tStart = Date.now();
    m = await advance(Bc, id, (x) => x.status === Status.Active);
    timed("join → first turn", Date.now() - tStart);
    log(`coin: ${m.coinHeads ? "HEADS" : "TAILS"} → ${m.coinHeads === m.calledHeads ? "Bob called it and opens" : "Bob called it wrong, Alice opens"}`);
  }
  if (grant) log(`session key ${grant.address.slice(0, 10)}… registered for Alice with its signed consent`);
  log(`match live — target: ${OBJECTS[m.objectType]}, first shooter: ${name(m.players[m.current])}`);

  const brains = new Map([
    [accounts[0].address, new Brain()],
    [accounts[1].address, new Brain()],
  ]);
  const byAddr = new Map([
    [accounts[0].address.toLowerCase(), A],
    [accounts[1].address.toLowerCase(), Bc],
  ]);

  // dev aids: E2E_SHOTS=N stops after N shots (leaves the match live for a browser to join);
  // E2E_POWER=P fires a fixed power instead of the bisecting brain
  const maxShots = Number(process.env.E2E_SHOTS ?? Infinity);
  const fixedPower = process.env.E2E_POWER ? Number(process.env.E2E_POWER) : undefined;
  while (m.status === Status.Active) {
    if (m.shotsFired >= maxShots) {
      log(`stopping after ${m.shotsFired} shots — match #${id} is still live`);
      return;
    }
    const shooterAddr = m.players[m.current];
    const c = byAddr.get(shooterAddr.toLowerCase())!;
    const brain = brains.get(shooterAddr as Hex)!;
    const move = choose(brain, mode.rng, fixedPower);
    const fired = m.shotsFired + 1;
    // after this turn: wait until the turn has moved on; vs the bot, resolving Alice's shot makes the bot
    // fire, so keep relaying until it's Alice's turn again
    const settledOrNext = (x: MatchView) =>
      x.shotsFired >= fired && (x.status === Status.Settled || (x.status === Status.Active && (!vsBot || x.players[x.current] === shooterAddr)));
    if (move === "timeout") {
      await publicClient.request({ method: "evm_increaseTime" as any, params: [RULES.TURN_TIME + 1] as any });
      await publicClient.request({ method: "evm_mine" as any, params: [] as any });
      await (c === A ? Bc : A).claimTimeout(id);
      m = await advance(c, id, settledOrNext);
      log(`${name(shooterAddr).padEnd(5)} let the clock run out → turn burned`);
      continue;
    }
    let at = Date.now();
    const tTurn = at;
    await fireWithRetry(c, id, move, (step) => {
      if (step === "signing") timed("encrypt (input proof)", Date.now() - at);
      at = Date.now();
    });
    timed("fire tx", Date.now() - at);
    m = await advance(c, id, settledOrNext);
    timed("whole turn (fire → next)", Date.now() - tTurn);
    const shots = await retry("shots", async () => {
      const all = await c.getShots(id);
      if (all.length < m.shotsFired) throw new Error("stale read");
      return all;
    });
    const shot = shots[fired - 1];
    const hint = await retry("hint", () => c.myHint(shot));
    if (hint !== null) brain.learn(move, hint);
    // like a player aiming during the rival's turn: the next shot is encrypted before it is needed
    if (!mode.rng && fixedPower === undefined && m.status === Status.Active) c.preEncrypt(brain.nextPower());
    log(`${name(shooterAddr).padEnd(5)} fires power ${String(move).padStart(6)} → private hint: ${hint === null ? "-" : HINT_INFO[hint].label}`);
    if (vsBot && m.shotsFired > fired) log(`Bot   fires (its power and hint stay sealed${shots.length > fired && shots[fired]?.destroyed ? ") → 💥 DESTROYED" : ")"}`);
  }

  if (shotsAfterBreach(await A.getShots(id))) log("the opener destroyed it; the reply shot decided the match");
  log(`settled: ${EndReasonName[m.endReason]} — winner ${m.winner === "0x0000000000000000000000000000000000000000" ? "none (tie)" : name(m.winner)}`);
  const shots = await A.getShots(id);
  const truth = await retry("truth", () => A.truth(m, shots));
  log(`TRUTH: defense was ${truth.defense}; scores ${truth.scores.join(" / ")}`);
  shots.forEach((s, i) =>
    log(
      `  shot ${i + 1}: ${name(s.shooter).padEnd(5)} ${s.timedOut ? "timed out" : `power ${String(truth.powers[i] ?? "-").padStart(6)} = ${((100 * truth.powers[i]!) / truth.defense).toFixed(1)}%`} ${s.destroyed ? "💥 DESTROYED" : s.overshot ? "↗ overshot" : ""}`,
    ),
  );
  const check = verifyMatch(m, shots, truth);
  if (!check.ok) throw new Error(`verifyMatch failed for match #${id}: ${JSON.stringify(check)}`);
  log("client-side verification passed (hints, destroy and overshoot bits, scores, winner)");
  await retry("recordTruth", () => A.recordTruth(m, shots));
  const anchored = await advance(A, id, (x) => x.truthRecorded);
  log(`truth anchored on-chain: ${anchored.truthRecorded} (defense ${anchored.revealedDefense})`);
  if (stake > 0n) {
    log("balances:", "Alice", formatToken(await retry("balance", () => A.myBalance())), "| Bob", formatToken(await retry("balance", () => Bc.myBalance())));
    // Alice unshields everything back to plain USDC: unwrap, Zama's KMS-signed decryption, finalizeUnwrap
    A.setSession(undefined);
    const before = await A.usdcBalance(A.account!);
    const out = await A.cashOut();
    if (!out) throw new Error("cash-out: no cUSDC balance");
    // public RPCs are load-balanced: wait until the node we read from has seen the payout
    let after = before;
    for (let i = 0; i < 15 && after - before !== out.amount; i++) {
      if (i) await new Promise((r) => setTimeout(r, 2000));
      after = await A.usdcBalance(A.account!);
    }
    if (after - before !== out.amount) throw new Error(`cash-out paid ${after - before}, expected ${out.amount}`);
    if (!out.kms?.ok) throw new Error(`cash-out proof failed the KMS check: ${JSON.stringify(out.kms)}`);
    log(`Alice cashed out ${formatToken(out.amount)} USDC; the amount carried ${out.kms.valid}/${out.kms.total} KMS signatures`);
  }
  A.setSession(undefined);
}

async function main() {
  await topUpPlayers();
  const [A, Bc] = await Promise.all([makeClient(0), makeClient(1)]);
  const n = Number(process.env.E2E_RANDOM ?? 0);
  if (n > 0) {
    if (!isLocal) throw new Error("E2E_RANDOM moves the chain clock, so it only runs on the local node");
    const seed = Number(process.env.E2E_SEED ?? 1);
    const rng = mulberry32(seed);
    for (let k = 1; k <= n; k++) {
      log(`── random match ${k}/${n} (seed ${seed}) ──`);
      await playMatch(A, Bc, { vsBot: rng() < 0.4, tier: rng() < 0.5 ? 0 : 1, session: rng() < 0.3, rng });
    }
    log(`all ${n} random matches verified`);
    printTimings();
    return;
  }
  await playMatch(A, Bc, { vsBot: process.env.E2E_MODE === "bot", tier: Number(process.env.E2E_TIER ?? 1), session: process.env.E2E_SESSION === "1" });
  printTimings();
}

/** True when a reply shot answered the opener's destroy (rules v3). */
function shotsAfterBreach(shots: { destroyed: boolean }[]): boolean {
  return shots.some((s, i) => i % 2 === 0 && s.destroyed && i + 1 < shots.length);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Retry transient testnet failures (stale RPC backend, ciphertext not computed yet, relayer busy). */
async function retry<T>(label: string, fn: () => Promise<T>, tries = isLocal ? 3 : 25): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e: any) {
      if (i >= tries) throw e;
      if (i === 1 || i % 5 === 0) log(`  …${label} not ready yet (${String(e?.shortMessage ?? e?.message ?? e).split("\n")[0].slice(0, 90)}), retrying`);
      await sleep(isLocal ? 300 : 3000);
    }
  }
}

/**
 * Fire, but don't hang forever: on Sepolia a request to Zama's relayer for the input proof can stall
 * without an error. After a timeout, check the chain: if the shot landed, go on; otherwise fire again.
 */
async function fireWithRetry(c: SiegeClient, id: bigint, power: number, onStep: (s: string) => void) {
  const limit = isLocal ? 30_000 : 150_000;
  for (let i = 1; ; i++) {
    const before = (await c.getMatch(id)).shotsFired;
    const attempt = c.fire(id, power, onStep);
    attempt.catch(() => {}); // an abandoned attempt may still fail later (e.g. NotYourTurn)
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stalled = new Promise<"stalled">((r) => (timer = setTimeout(() => r("stalled"), limit)));
    try {
      if ((await Promise.race([attempt, stalled])) !== "stalled") return;
    } finally {
      clearTimeout(timer);
    }
    if ((await c.getMatch(id)).shotsFired > before) return;
    if (i >= 4) throw new Error(`fire did not go through after ${i} attempts`);
    log(`  …fire stalled for ${limit / 1000}s (Zama relayer), retrying`);
  }
}

const relayed = new Set<string>();

/** Poll the match until `done`, relaying any pending decryption step on the way (like the app's sync loop). */
async function advance(c: SiegeClient, id: bigint, done: (m: MatchView) => boolean): Promise<MatchView> {
  const deadline = Date.now() + (isLocal ? 30_000 : 600_000);
  while (Date.now() < deadline) {
    const m = await c.getMatch(id);
    if (done(m)) return m;
    if (m.pending.length > 0) {
      if (m.status === Status.Finalizing) log("the last turn timed out — relaying the points comparison…");
      const key = `${m.id}:${m.relays}`;
      try {
        const t = Date.now();
        await c.decryptPending(m);
        if (!relayed.has(key)) timed("Zama public decryption", Date.now() - t);
        const tx = Date.now();
        if (await c.relay(m)) timed("reveal tx", Date.now() - tx);
        relayed.add(key);
      } catch (e: any) {
        log(`  …relay not ready (${String(e?.shortMessage ?? e?.message ?? e).split("\n")[0].slice(0, 90)})`);
      }
    }
    await sleep(isLocal ? 300 : 3000);
  }
  throw new Error(`match #${id} did not reach the expected state in time`);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
