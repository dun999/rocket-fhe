/**
 * SiegeClient — framework-agnostic driver for the SiegeGame contract.
 *
 * Works in the browser and in Node scripts. All FHE work goes through an FheBackend
 * (real Zama SDK on Sepolia, mock-utils on a local hardhat node):
 *  - encrypt32      → encrypted power input + proof
 *  - userDecrypt    → private hints (shooter-only ACL) and own balance
 *  - publicDecrypt  → public bits + KMS proof relayed back on-chain for verification
 *
 * Every contract call is typed against the generated ABI, so a renamed function or a changed
 * argument list fails `tsc`, not a player's transaction.
 */
import type { ClearValue, FheBackend } from "./fhe";
import { checkKmsProof, kmsSet, type KmsCheck } from "./kms";
import {
  type Abi,
  type Account,
  type Address,
  type Chain,
  type ContractFunctionArgs,
  type ContractFunctionName,
  type ContractFunctionReturnType,
  type Hex,
  type PublicClient,
  type Transport,
  type WalletClient,
  BaseError,
  ContractFunctionRevertedError,
  decodeEventLog,
  parseEventLogs,
  zeroHash,
  type TransactionReceipt,
} from "viem";
import { SiegeGameAbi } from "../contracts/SiegeGame.abi";
import { ConfidentialUSDCAbi } from "../contracts/ConfidentialUSDC.abi";
import { USDCAbi } from "../contracts/USDC.abi";
import { EndReason, RULES, Status } from "../contracts/rules";

export { EndReason, RULES, Status } from "../contracts/rules";
export const StatusName = Object.fromEntries(Object.entries(Status).map(([k, v]) => [v, k])) as Record<Status, keyof typeof Status>;
export const EndReasonName = Object.fromEntries(Object.entries(EndReason).map(([k, v]) => [v, k])) as Record<EndReason, keyof typeof EndReason>;

export const Hint = {
  Scratch: 0,
  Cracked: 1,
  Crumbling: 2,
  Village: 3,
  Destroyed: 4,
} as const;
export type Hint = (typeof Hint)[keyof typeof Hint];

export const HINT_INFO: Record<Hint, { label: string; range: string; tone: "cold" | "warm" | "hot" | "bad" | "win" }> = {
  [Hint.Scratch]: { label: "Scratch", range: "under 50% of its defense", tone: "cold" },
  [Hint.Cracked]: { label: "Cracked", range: "50–79% of its defense", tone: "warm" },
  [Hint.Crumbling]: { label: "Crumbling", range: "80–99% of its defense", tone: "hot" },
  [Hint.Village]: { label: "Overshot", range: "over 115% — hit the village (-25% / -50% pts)", tone: "bad" },
  [Hint.Destroyed]: { label: "Destroyed", range: "100–115% — direct kill", tone: "win" },
};

export const OBJECTS = ["Stone Wall", "Battle Tank", "Bunker", "Castle Gate"] as const;
/** Shots per match and per player, and the score both players start with (from the deployed contract). */
export const TOTAL_SHOTS = RULES.TOTAL_SHOTS;
export const SHOTS_EACH = RULES.TOTAL_SHOTS / 2;
export const STARTING_SCORE = RULES.STARTING_SCORE;

export type MatchView = {
  id: bigint;
  players: readonly [Address, Address];
  winner: Address;
  stake: bigint;
  turnDeadline: bigint;
  /** While waiting on a public result (Funding / AwaitingReveal / Finalizing): abortStuck() opens after this. */
  relayDeadline: bigint;
  status: Status;
  endReason: EndReason;
  objectType: number;
  shotsFired: number;
  /** Seat whose turn it is. */
  current: number;
  /** Seat that fires shots 0, 2 and 4: the joiner when their coin call was right (seat 0 vs the bot). */
  opener: number;
  /** Counts the waits for a public result; reveal() must name the current one. */
  relays: number;
  strikes: readonly [number, number];
  /** The joiner's coin call, and the coin once revealed (meaningful from Active on). */
  calledHeads: boolean;
  coinHeads: boolean;
  truthRecorded: boolean;
  revealedDefense: number;
  defense: Hex;
  scores: readonly [Hex, Hex];
  /** Handles the match waits to see publicly decrypted, in reveal() order (empty when not waiting). */
  pending: readonly Hex[];
  /** Seat 1 is the game contract's FHE bot. */
  vsBot: boolean;
};

export type ShotView = {
  shooter: Address;
  timedOut: boolean;
  destroyed: boolean;
  overshot: boolean;
  powerRevealed: boolean;
  revealedPower: number;
  power: Hex;
  hint: Hex;
  /** Encrypted "destroyed" / "overshot" bits (public as soon as the shot is fired). */
  hit: Hex;
  over: Hex;
};

export type Truth = {
  defense: number;
  powers: (number | null)[]; // null for timed-out shots
  hints: (Hint | null)[];
  scores: [number, number];
  /** Zama's KMS signatures over these values, checked in this browser. */
  kms?: KmsCheck | undefined;
};

export interface SiegeAddresses {
  game: Address;
  /** The stake token: Zama's confidential USDC (ERC-7984 wrapper; a local mock of it on the dev chain). */
  token: Address;
  /** The plain ERC-20 USDC the token wraps. */
  usdc: Address;
}

const ZERO_ADDR = "0x0000000000000000000000000000000000000000" as Address;

type GameAbi = typeof SiegeGameAbi;
type TokenAbi = typeof ConfidentialUSDCAbi;
type UsdcAbi = typeof USDCAbi;
type RawMatch = ContractFunctionReturnType<GameAbi, "view", "getMatch">;
type RawShot = ContractFunctionReturnType<GameAbi, "view", "getShots">[number];

function toMatch(v: RawMatch): MatchView {
  return {
    id: v.id,
    players: v.players,
    winner: v.winner,
    stake: v.stake,
    turnDeadline: v.turnDeadline,
    relayDeadline: v.relayDeadline,
    status: v.status as Status,
    endReason: v.endReason as EndReason,
    objectType: v.objectType,
    shotsFired: v.shotsFired,
    current: v.current,
    opener: v.opener,
    relays: v.relays,
    strikes: [v.strikes[0], v.strikes[1]],
    calledHeads: v.calledHeads,
    coinHeads: v.coinHeads,
    truthRecorded: v.truthRecorded,
    revealedDefense: v.revealedDefense,
    defense: v.defense,
    scores: v.scores,
    pending: v.pending,
    vsBot: v.vsBot,
  };
}

function toShot(s: RawShot): ShotView {
  return {
    shooter: s.shooter,
    timedOut: s.timedOut,
    destroyed: s.destroyed,
    overshot: s.overshot,
    powerRevealed: s.powerRevealed,
    revealedPower: s.revealedPower,
    power: s.power,
    hint: s.hint,
    hit: s.hit,
    over: s.over,
  };
}

/** Shot `index` answers a destroy: the opener's shot just before it, in the same round, destroyed the target. */
export function isReply(shots: readonly Pick<ShotView, "destroyed">[], index: number): boolean {
  return index % 2 === 1 && Boolean(shots[index - 1]?.destroyed);
}

/** True when a revert means "someone else already relayed this step". */
export function isAlreadyDone(err: unknown): boolean {
  if (err instanceof BaseError) {
    const revert = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName;
      return name === "BadStatus" || name === "NotWaiting";
    }
  }
  return /BadStatus|NotWaiting/.test(String(err));
}

/** Contract errors that are never caused by a lagging RPC backend and shouldn't be retried. */
const PERMANENT_REVERTS = new Set([
  "MintTooLarge",
  "CannotJoinOwnMatch",
  "BadTier",
  "NotCreator",
  "BadTruth",
  "AlreadyRecorded",
  "BadSession",
  "BadSessionSignature",
  "NotStalled",
  "SessionInUse",
  "SessionExpired",
  "EthTransferFailed",
  "ERC7984UnauthorizedSpender",
]);

/** A revert from a dry run or gas estimate (nothing was sent), not a wallet rejection or permanent error. */
function isRetryablePreSendRevert(e: unknown): boolean {
  if (e instanceof BaseError) {
    const revert = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError && revert.data?.errorName && PERMANENT_REVERTS.has(revert.data.errorName)) return false;
  }
  const err = e as { walk?: (fn: (x: unknown) => boolean) => unknown };
  if (!err?.walk) return false;
  const names = new Set<string>();
  err.walk((x) => (names.add((x as { name?: string })?.name ?? ""), false));
  if (names.has("UserRejectedRequestError")) return false;
  return ["ContractFunctionRevertedError", "ExecutionRevertedError", "EstimateGasExecutionError", "CallExecutionError"].some((n) => names.has(n));
}

export interface SessionBinding {
  wallet: WalletClient<Transport, Chain, Account>;
  fhe: FheBackend;
  onSpend?: () => void;
}

/** Everything a *WithSession / registerSession call needs: the key, its expiry, its signed consent, and gas money. */
export interface SessionGrant {
  address: Address;
  expiry: number;
  /** The session key's EIP-712 signature of Session(owner, expiry) (see web3/session.ts signSessionConsent). */
  sig: Hex;
  /** ETH forwarded to the session key for gas. */
  value: bigint;
}

/**
 * The session key's consent to act for `owner` until `expiry`, exactly as SiegeGame._bindSession checks
 * it: EIP-712 Session(address owner, uint48 expiry) in this game's "Rocket" v1 domain. Signed with the
 * local session key, so the player sees no wallet popup for it.
 */
export function signSessionConsent(session: WalletClient<Transport, Chain, Account>, owner: Address, expiry: number, game: Address): Promise<Hex> {
  return session.signTypedData({
    account: session.account,
    domain: { name: "Rocket", version: "1", chainId: session.chain.id, verifyingContract: game },
    types: {
      Session: [
        { name: "owner", type: "address" },
        { name: "expiry", type: "uint48" },
      ],
    },
    primaryType: "Session",
    message: { owner, expiry },
  });
}

type WriteOpts = {
  allowSession?: boolean | undefined;
  value?: bigint | undefined;
  onStep?: ((step: "signing" | "confirming") => void) | undefined;
  onSubmitted?: ((hash: Hex) => void) | undefined;
};
type GameWrite = ContractFunctionName<GameAbi, "nonpayable" | "payable">;
type TokenWrite = ContractFunctionName<TokenAbi, "nonpayable" | "payable">;
type UsdcWrite = ContractFunctionName<UsdcAbi, "nonpayable" | "payable">;

export class SiegeClient {
  readonly fhe: FheBackend;
  readonly publicClient: PublicClient;
  readonly walletClient: WalletClient<Transport, Chain, Account> | undefined;
  readonly addresses: SiegeAddresses;
  private session: SessionBinding | undefined;
  private sessionQueue: Promise<unknown> = Promise.resolve();

  constructor(
    fhe: FheBackend,
    publicClient: PublicClient,
    walletClient: WalletClient<Transport, Chain, Account> | undefined,
    addresses: SiegeAddresses,
    session?: SessionBinding,
  ) {
    this.fhe = fhe;
    this.publicClient = publicClient;
    this.walletClient = walletClient;
    this.addresses = addresses;
    this.session = session;
  }

  setSession(session: SessionBinding | undefined) {
    this.session = session;
  }

  get hasSession(): boolean {
    return !!this.session;
  }

  get sessionAddress(): Address | undefined {
    return this.session?.wallet.account.address;
  }

  get account(): Address | undefined {
    return this.walletClient?.account.address;
  }

  private requireWallet() {
    if (!this.walletClient) throw new Error("Connect a wallet first");
    return this.walletClient;
  }

  private actionWallet(allowSession: boolean) {
    if (allowSession && this.session) return this.session.wallet;
    return this.requireWallet();
  }

  private enqueueSession<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.sessionQueue.then(fn, fn);
    this.sessionQueue = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  /** Send a SiegeGame transaction (typed against the generated ABI). */
  private write<const F extends GameWrite>(functionName: F, args: ContractFunctionArgs<GameAbi, "nonpayable" | "payable", F>, opts?: WriteOpts) {
    return this.send(this.addresses.game, SiegeGameAbi, functionName, args as readonly unknown[], opts);
  }

  /** Send a cUSDC transaction (typed against the generated ABI). */
  private writeToken<const F extends TokenWrite>(functionName: F, args: ContractFunctionArgs<TokenAbi, "nonpayable" | "payable", F>) {
    return this.send(this.addresses.token, ConfidentialUSDCAbi, functionName, args as readonly unknown[]);
  }

  /** Send a USDC (plain ERC-20) transaction. */
  private writeUsdc<const F extends UsdcWrite>(functionName: F, args: ContractFunctionArgs<UsdcAbi, "nonpayable" | "payable", F>) {
    return this.send(this.addresses.usdc, USDCAbi, functionName, args as readonly unknown[]);
  }

  /**
   * Simulate + estimate, sign, and wait. Public testnet RPCs are load-balanced, so a dry run can hit a
   * backend that hasn't seen the previous transaction yet; such pre-send reverts are retried (nothing
   * was sent), while permanent contract errors and wallet rejections are not.
   */
  private send(address: Address, abi: Abi, functionName: string, args: readonly unknown[], opts?: WriteOpts) {
    const wallet = this.actionWallet(Boolean(opts?.allowSession));
    const isSession = wallet === this.session?.wallet;
    const isLocal = this.publicClient.chain?.id === 31337;
    const run = async () => {
      const tries = isLocal ? 1 : 5;
      let hash: Hex;
      for (let i = 1; ; i++) {
        try {
          // The arguments were type-checked by write()/writeToken(); viem can't follow a generic ABI here.
          const call = { address, abi, functionName, args, account: wallet.account, ...(opts?.value ? { value: opts.value } : {}) } as unknown as Parameters<PublicClient["simulateContract"]>[0];
          // Run simulation and gas estimation concurrently to halve pre-send latency on testnets
          const [{ request }, gas] = await Promise.all([
            this.publicClient.simulateContract(call),
            this.publicClient.estimateContractGas(call as Parameters<PublicClient["estimateContractGas"]>[0]),
          ]);
          opts?.onStep?.("signing");
          hash = await wallet.writeContract({ ...request, gas: (gas * 5n) / 4n } as Parameters<typeof wallet.writeContract>[0]);
          opts?.onSubmitted?.(hash);
          break;
        } catch (e) {
          if (i >= tries || !isRetryablePreSendRevert(e)) throw e;
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
      opts?.onStep?.("confirming");
      const receipt = await this.publicClient.waitForTransactionReceipt({
        hash,
        confirmations: 1,
        pollingInterval: isLocal ? 300 : 2_000,
        timeout: isLocal ? 20_000 : 90_000,
      });
      if (receipt.status !== "success") throw new Error(`${functionName} reverted (${hash})`);
      if (isSession) this.session?.onSpend?.();
      return receipt;
    };
    return isSession ? this.enqueueSession(run) : run();
  }

  // ───────────── reads ─────────────

  /** RULES_VERSION of the deployed contract; the app refuses to play if it differs from rules.ts. */
  async rulesVersion(): Promise<number> {
    return this.publicClient.readContract({ address: this.addresses.game, abi: SiegeGameAbi, functionName: "RULES_VERSION" });
  }

  async stakeTiers(): Promise<bigint[]> {
    return [...(await this.publicClient.readContract({ address: this.addresses.game, abi: SiegeGameAbi, functionName: "stakeTiers" }))];
  }

  async getMatch(id: bigint): Promise<MatchView> {
    return toMatch(await this.publicClient.readContract({ address: this.addresses.game, abi: SiegeGameAbi, functionName: "getMatch", args: [id] }));
  }

  async getShots(id: bigint): Promise<ShotView[]> {
    const raw = await this.publicClient.readContract({ address: this.addresses.game, abi: SiegeGameAbi, functionName: "getShots", args: [id] });
    return raw.map(toShot);
  }

  async recentMatches(limit = 20): Promise<MatchView[]> {
    const raw = await this.publicClient.readContract({ address: this.addresses.game, abi: SiegeGameAbi, functionName: "recentMatches", args: [BigInt(limit)] });
    return raw.map(toMatch);
  }

  async isOperator(holder: Address): Promise<boolean> {
    return this.publicClient.readContract({ address: this.addresses.token, abi: ConfidentialUSDCAbi, functionName: "isOperator", args: [holder, this.addresses.game] });
  }

  /** Plain (public) USDC balance. */
  async usdcBalance(holder: Address): Promise<bigint> {
    return this.publicClient.readContract({ address: this.addresses.usdc, abi: USDCAbi, functionName: "balanceOf", args: [holder] });
  }

  /** The on-chain session key registered by `owner` (zero address if none). */
  async getSession(owner: Address): Promise<{ key: Address; expiry: number }> {
    const [key, expiry] = await this.publicClient.readContract({ address: this.addresses.game, abi: SiegeGameAbi, functionName: "sessions", args: [owner] });
    return { key, expiry: Number(expiry) };
  }

  /** Decrypted cUSDC balance of the connected account (needs a decryption permit signature once). */
  async myBalance(): Promise<bigint> {
    const me = this.requireWallet().account.address;
    const handle = await this.publicClient.readContract({ address: this.addresses.token, abi: ConfidentialUSDCAbi, functionName: "confidentialBalanceOf", args: [me] });
    if (handle === zeroHash) return 0n;
    const out = await this.fhe.userDecrypt([{ handle, contract: this.addresses.token }]);
    return BigInt(out[handle] as bigint);
  }

  // ───────────── wallet setup & sessions ─────────────

  /**
   * Get test stakes: mint USDC (Zama's Sepolia USDC_MOCK has an open mint) and shield it into
   * cUSDC with the wrapper: mint → approve → wrap. Three wallet confirmations.
   */
  async shieldTestUsdc(amount = TEST_GRANT, onStep?: (step: 1 | 2 | 3) => void) {
    const me = this.requireWallet().account.address;
    onStep?.(1);
    await this.writeUsdc("mint", [me, amount]);
    const allowance = await this.publicClient.readContract({ address: this.addresses.usdc, abi: USDCAbi, functionName: "allowance", args: [me, this.addresses.token] });
    onStep?.(2);
    if (allowance < amount) await this.writeUsdc("approve", [this.addresses.token, amount]);
    onStep?.(3);
    await this.writeToken("wrap", [me, amount]);
  }

  /**
   * Unshield the whole cUSDC balance back to plain USDC. unwrap() burns it and makes the burnt
   * amount publicly decryptable; Zama decrypts it with KMS signatures (checked here too), and
   * finalizeUnwrap() pays the USDC once the contract has checked them. The request id is kept in
   * localStorage until it is paid, so an interrupted cash-out resumes with `finishCashOut`.
   */
  async cashOut(): Promise<{ amount: bigint; kms: KmsCheck | undefined } | null> {
    const me = this.requireWallet().account.address;
    const handle = await this.publicClient.readContract({ address: this.addresses.token, abi: ConfidentialUSDCAbi, functionName: "confidentialBalanceOf", args: [me] });
    if (handle === zeroHash) return null;
    const receipt = await this.writeToken("unwrap", [me, me, handle]);
    const requested = parseEventLogs({ abi: ConfidentialUSDCAbi, logs: receipt.logs, eventName: "UnwrapRequested" })[0];
    if (!requested) throw new Error("unwrap: no UnwrapRequested event");
    const request = requested.args.unwrapRequestId;
    webStorage()?.setItem(pendingCashOutKey(me), request);
    return this.finishCashOut(request);
  }

  /** The caller's unwrap request that was started but not yet paid out, if any. */
  pendingCashOut(): Hex | null {
    const me = this.walletClient?.account.address;
    return me ? ((webStorage()?.getItem(pendingCashOutKey(me)) ?? null) as Hex | null) : null;
  }

  /** Finalize an unwrap request: Zama's public decryption of the amount, then finalizeUnwrap(). */
  async finishCashOut(request: Hex): Promise<{ amount: bigint; kms: KmsCheck | undefined }> {
    const me = this.requireWallet().account.address;
    const r = await this.fhe.publicDecrypt([request]);
    const amount = BigInt(r.clear[request] as bigint);
    const kms = await this.checkKms([request], r.abi, r.proof);
    try {
      // A dry run on an RPC node that hasn't seen the unwrap yet reverts InvalidUnwrapRequest; send() retries it.
      await this.writeToken("finalizeUnwrap", [request, amount, r.proof]);
    } catch (err) {
      // No requester left means it was already paid out (say, from another tab): stop offering to resume it.
      const requester = await this.publicClient.readContract({ address: this.addresses.token, abi: ConfidentialUSDCAbi, functionName: "unwrapRequester", args: [request] });
      if (requester === ZERO_ADDR) webStorage()?.removeItem(pendingCashOutKey(me));
      throw err;
    }
    webStorage()?.removeItem(pendingCashOutKey(me));
    return { amount, kms };
  }

  /** Let the game pull the stake (ERC-7984 operator, valid 30 days). */
  async ensureOperator() {
    const me = this.requireWallet().account.address;
    if (await this.isOperator(me)) return;
    const until = Math.floor(Date.now() / 1000) + 30 * 24 * 3600;
    await this.writeToken("setOperator", [this.addresses.game, until]);
  }

  /** Authorize an ephemeral session key (and optionally fund it with gas in the same tx). */
  async registerSession(g: SessionGrant) {
    return this.write("registerSession", [g.address, g.expiry, g.sig], { value: g.value });
  }

  /** Revoke the caller's on-chain session key. */
  async revokeSession() {
    return this.write("revokeSession", []);
  }

  // ───────────── lobby ─────────────

  async createMatch(tier: number, stake?: bigint): Promise<bigint> {
    const s = stake ?? (await this.stakeTiers())[tier];
    if (s > 0n) await this.ensureOperator();
    return this.createdId(await this.write("createMatch", [tier], { allowSession: s === 0n }));
  }

  async createMatchWithSession(tier: number, g: SessionGrant, stake?: bigint): Promise<bigint> {
    const s = stake ?? (await this.stakeTiers())[tier];
    if (s > 0n) await this.ensureOperator();
    return this.createdId(await this.write("createMatchWithSession", [tier, g.address, g.expiry, g.sig], { value: g.value }));
  }

  async createBotMatch(): Promise<bigint> {
    return this.createdId(await this.write("createBotMatch", [], { allowSession: true }));
  }

  async createBotMatchWithSession(g: SessionGrant): Promise<bigint> {
    return this.createdId(await this.write("createBotMatchWithSession", [g.address, g.expiry, g.sig], { value: g.value }));
  }

  private createdId(receipt: TransactionReceipt): bigint {
    for (const log of receipt.logs) {
      try {
        const ev = decodeEventLog({ abi: SiegeGameAbi, data: log.data, topics: log.topics });
        if (ev.eventName === "MatchCreated") return ev.args.id;
      } catch {
        /* other contract's log */
      }
    }
    throw new Error("MatchCreated event not found");
  }

  async cancelOpen(id: bigint) {
    return this.write("cancelOpen", [id], { allowSession: true });
  }

  /** Join and call the coin flip: right call → you open, wrong → the creator opens. */
  async joinMatch(id: bigint, callHeads: boolean, stake?: bigint) {
    const s = stake ?? (await this.getMatch(id)).stake;
    if (s > 0n) await this.ensureOperator();
    return this.write("joinMatch", [id, callHeads], { allowSession: s === 0n });
  }

  async joinMatchWithSession(id: bigint, callHeads: boolean, g: SessionGrant, stake?: bigint) {
    const s = stake ?? (await this.getMatch(id)).stake;
    if (s > 0n) await this.ensureOperator();
    return this.write("joinMatchWithSession", [id, callHeads, g.address, g.expiry, g.sig], { value: g.value });
  }

  // ───────────── play ─────────────

  async fire(
    id: bigint,
    power: number,
    onStep?: (step: "encrypting" | "signing" | "confirming") => void,
    onSubmitted?: (hash: Hex) => void,
  ) {
    onStep?.("encrypting");
    const { handle, proof } = await this.encryptShot(power);
    return this.write("fire", [id, handle, proof], { allowSession: true, onStep, onSubmitted });
  }

  private preEncrypted: { key: string; enc: Promise<{ handle: Hex; proof: Hex }> } | undefined;

  /**
   * Start encrypting a power before the player fires (while they aim, or while the rival plays):
   * encryption plus Zama's input proof takes seconds on Sepolia, and fire() reuses the result when
   * the power and signer still match. Each ciphertext is used once.
   */
  preEncrypt(power: number) {
    if (!this.walletClient && !this.session) return;
    const signer = this.actionWallet(true);
    const key = `${signer.account.address}:${power}`;
    if (this.preEncrypted?.key === key) return;
    const fhe = signer === this.session?.wallet ? this.session.fhe : this.fhe;
    const enc = fhe.encrypt32(this.addresses.game, signer.account.address, BigInt(power));
    enc.catch(() => {
      if (this.preEncrypted?.enc === enc) this.preEncrypted = undefined;
    });
    this.preEncrypted = { key, enc };
  }

  private async encryptShot(power: number) {
    const signer = this.actionWallet(true);
    const key = `${signer.account.address}:${power}`;
    const ready = this.preEncrypted;
    this.preEncrypted = undefined;
    if (ready?.key === key) {
      try {
        return await ready.enc;
      } catch {
        /* fall through and encrypt again */
      }
    }
    const fhe = signer === this.session?.wallet ? this.session.fhe : this.fhe;
    return fhe.encrypt32(this.addresses.game, signer.account.address, BigInt(power));
  }

  async claimTimeout(id: bigint) {
    return this.write("claimTimeout", [id], { allowSession: true });
  }

  /** Cancel a match whose public result never arrived within RELAY_TIMEOUT; refunds both stakes. */
  async abortStuck(id: bigint) {
    return this.write("abortStuck", [id], { allowSession: true });
  }

  async myHint(shot: ShotView): Promise<Hint | null> {
    if (shot.hint === zeroHash) return null;
    const fhe = this.session ? this.session.fhe : this.fhe;
    const out = await fhe.userDecrypt([{ handle: shot.hint, contract: this.addresses.game }]);
    return Number(out[shot.hint]) as Hint;
  }

  async myShotIntel(shot: ShotView, opts?: { useOwner?: boolean }): Promise<{ hint: Hint | null; power: number | null }> {
    const pairs = [shot.hint, shot.power].filter((h) => h !== zeroHash).map((handle) => ({ handle, contract: this.addresses.game }));
    if (!pairs.length) return { hint: null, power: null };
    const fhe = this.session && !opts?.useOwner ? this.session.fhe : this.fhe;
    const out = await fhe.userDecrypt(pairs);
    return {
      hint: shot.hint !== zeroHash ? (Number(out[shot.hint]) as Hint) : null,
      power: shot.power !== zeroHash ? Number(out[shot.power]) : null,
    };
  }

  // ───────────── relays (public decryption → on-chain verification) ─────────────

  private async publicDecrypt(handles: Hex[]) {
    const r = await this.fhe.publicDecrypt(handles);
    return { values: handles.map((h) => r.clear[h]), proof: r.proof };
  }

  private pendingCache = new Map<string, ReturnType<FheBackend["publicDecrypt"]>>();

  /**
   * Zama's public decryption of what the match is waiting for. Anyone can ask for it as soon as the
   * values are marked public, so a client can show a verdict before anyone relays it on-chain. One
   * request per wait, shared by peeking and relaying.
   */
  decryptPending(m: MatchView): ReturnType<FheBackend["publicDecrypt"]> {
    const key = `${m.id}:${m.relays}`;
    let p = this.pendingCache.get(key);
    if (!p) {
      p = this.fhe.publicDecrypt([...m.pending]);
      p.catch(() => this.pendingCache.delete(key));
      if (this.pendingCache.size > 32) this.pendingCache.clear();
      this.pendingCache.set(key, p);
    }
    return p;
  }

  /**
   * Advance whichever public result the match is waiting on (coin flip + funding, a shot's verdict,
   * or the points comparison): decrypt `m.pending` with Zama and hand the values + KMS proof to
   * reveal(). Uses the session key silently when active. `onDecrypted` fires as soon as the clear
   * values are known, before the transaction confirms, so the UI can show the verdict early.
   */
  async relay(m: MatchView, onDecrypted?: (values: ClearValue[]) => void): Promise<boolean> {
    if (m.pending.length === 0) return false;
    try {
      const r = await this.decryptPending(m);
      onDecrypted?.(m.pending.map((h) => r.clear[h] as ClearValue));
      await this.write("reveal", [m.id, m.relays, r.abi, r.proof], { allowSession: true });
      return true;
    } catch (err) {
      if (isAlreadyDone(err)) return false;
      throw err;
    }
  }

  /**
   * Check a public decryption's KMS signatures here, against the signer set read from Zama's
   * KMSVerifier: what FHE.checkSignatures does on-chain, without trusting the relayer. Never throws.
   */
  async checkKms(handles: readonly Hex[], abi: Hex, proof: Hex): Promise<KmsCheck | undefined> {
    try {
      const set = await kmsSet(this.publicClient as Parameters<typeof kmsSet>[0]);
      return set ? await checkKmsProof(set, handles, abi, proof) : undefined;
    } catch (err) {
      console.warn("[kms]", err);
      return undefined;
    }
  }

  async truth(m: MatchView, shots: ShotView[]): Promise<Truth> {
    const powered = shots.map((s, i) => ({ s, i })).filter(({ s }) => !s.timedOut);
    const hinted = shots.map((s, i) => ({ s, i })).filter(({ s }) => s.hint !== zeroHash);
    const handles = [...new Set([m.defense, m.scores[0], m.scores[1], ...powered.map(({ s }) => s.power), ...hinted.map(({ s }) => s.hint)])];
    const { clear, abi, proof } = await this.fhe.publicDecrypt(handles);
    const kms = await this.checkKms(handles, abi, proof);
    const r = { clearValues: clear };
    const powers: (number | null)[] = shots.map(() => null);
    const hints: (Hint | null)[] = shots.map(() => null);
    powered.forEach(({ s, i }) => (powers[i] = Number(r.clearValues[s.power])));
    hinted.forEach(({ s, i }) => (hints[i] = Number(r.clearValues[s.hint]) as Hint));
    return {
      defense: Number(r.clearValues[m.defense]),
      scores: [Number(r.clearValues[m.scores[0]]), Number(r.clearValues[m.scores[1]])],
      powers,
      hints,
      kms,
    };
  }

  async recordTruth(m: MatchView, shots: ShotView[]) {
    const powered = shots.filter((s) => !s.timedOut);
    const { values, proof } = await this.publicDecrypt([m.defense, ...powered.map((s) => s.power)]);
    try {
      return await this.write("recordTruth", [m.id, Number(values[0]), values.slice(1).map((v) => Number(v)), proof], { allowSession: true });
    } catch (err) {
      if (/BadStatus|AlreadyRecorded|already/i.test(String(err))) return undefined;
      throw err;
    }
  }
}

export function seatOf(m: MatchView, who: Address | undefined): 0 | 1 | -1 {
  if (!who) return -1;
  const w = who.toLowerCase();
  if (m.players[0].toLowerCase() === w) return 0;
  if (m.players[1] !== ZERO_ADDR && m.players[1].toLowerCase() === w) return 1;
  return -1;
}

/** The stake token's symbol in the UI. */
export const TOKEN = "cUSDC";

/** What one "get test cUSDC" grants: 1,000 (6 decimals). */
export const TEST_GRANT = 1_000_000_000n;

const pendingCashOutKey = (who: Address) => `rocket.cashout.${who.toLowerCase()}`;
/** localStorage in a browser; none in Node scripts. */
const webStorage = (): Storage | undefined => (typeof localStorage === "undefined" ? undefined : localStorage);

export function stakeLabel(stake: bigint): string {
  return stake === 0n ? "Free" : `${formatToken(stake)} ${TOKEN}`;
}

/** A 6-decimal token amount, trailing zeros trimmed. */
export function formatToken(v: bigint): string {
  const whole = v / 1_000_000n;
  const frac = (v % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}
