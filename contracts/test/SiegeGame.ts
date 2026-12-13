import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import { FhevmType } from "@fhevm/hardhat-plugin";
import { RocketUSD, SiegeGame } from "../types";

const STAKE = 10_000_000n; // 10 rUSD (tier 1; tier 0 is free)
const FAUCET = 1_000_000_000n; // 1,000 rUSD

enum Status {
  None,
  Open,
  Funding,
  Active,
  AwaitingReveal,
  Finalizing,
  Settled,
  Cancelled,
}
enum EndReason {
  None,
  Destroyed,
  Points,
  Tie,
  Forfeit,
  Unfunded,
  Withdrawn,
  Stalled,
}
const HINT = { Scratch: 0n, Cracked: 1n, Crumbling: 2n, Village: 3n, Destroyed: 4n };
const RELAY_TIMEOUT = 86_400;

describe("SiegeGame", function () {
  let alice: HardhatEthersSigner, bob: HardhatEthersSigner, carol: HardhatEthersSigner;
  let token: RocketUSD, game: SiegeGame;
  let tokenAddr: string, gameAddr: string;

  before(function () {
    if (!fhevm.isMock) this.skip();
  });

  beforeEach(async () => {
    [, alice, bob, carol] = await ethers.getSigners();
    token = (await (await ethers.getContractFactory("RocketUSD")).deploy()) as unknown as RocketUSD;
    tokenAddr = await token.getAddress();
    game = (await (
      await ethers.getContractFactory("SiegeGame")
    ).deploy(tokenAddr, [0n, STAKE, 50_000_000n, 100_000_000n])) as unknown as SiegeGame;
    gameAddr = await game.getAddress();
    const until = 2n ** 47n;
    for (const s of [alice, bob]) {
      await (await token.connect(s).faucet()).wait();
      await (await token.connect(s).setOperator(gameAddr, until)).wait();
    }
    await (await token.connect(carol).setOperator(gameAddr, until)).wait();
  });

  // ───────────── helpers ─────────────

  async function balanceOf(s: HardhatEthersSigner): Promise<bigint> {
    const h = await token.confidentialBalanceOf(s.address);
    if (h === ethers.ZeroHash) return 0n;
    return fhevm.userDecryptEuint(FhevmType.euint64, h, tokenAddr, s);
  }

  async function relay(handles: string[]) {
    const r = await fhevm.publicDecrypt(handles);
    return { values: handles.map((h) => r.clearValues[h as `0x${string}`]), proof: r.decryptionProof };
  }

  /** alice creates, bob joins, anyone relays the funding proof. Returns match id. */
  async function startMatch(joiner = bob): Promise<bigint> {
    await (await game.connect(alice).createMatch(1)).wait();
    const id = await game.matchCount();
    await (await game.connect(joiner).joinMatch(id)).wait();
    const m = await game.getMatch(id);
    const { values, proof } = await relay([m.pending]);
    await (await game.connect(carol).startMatch(id, values[0] as boolean, proof)).wait();
    return id;
  }

  async function defenseOf(id: bigint): Promise<bigint> {
    const m = await game.getMatch(id);
    return fhevm.debugger.decryptEuint(FhevmType.euint32, m.defense);
  }

  function signerFor(addr: string) {
    return [alice, bob].find((s) => s.address === addr)!;
  }

  /** The session key's EIP-712 consent to act for `owner` until `expiry` (signed locally, no wallet popup). */
  async function consent(
    session: HardhatEthersSigner,
    owner: string,
    expiry: number | bigint,
    verifyingContract = gameAddr,
  ) {
    const { chainId } = await ethers.provider.getNetwork();
    return session.signTypedData(
      { name: "Rocket", version: "1", chainId, verifyingContract },
      {
        Session: [
          { name: "owner", type: "address" },
          { name: "expiry", type: "uint48" },
        ],
      },
      { owner, expiry },
    );
  }

  async function shooter(id: bigint) {
    const m = await game.getMatch(id);
    return signerFor(m.players[Number(m.current)]);
  }

  /** Relay every pending (destroyed, overshot) reveal (a resolve can trigger the bot's shot, which needs one too). */
  async function relayReveals(id: bigint) {
    let rc;
    for (;;) {
      const m = await game.getMatch(id);
      if (Number(m.status) !== Status.AwaitingReveal) return rc;
      const { values, proof } = await relay([m.pending, m.pendingAux]);
      rc = (await (
        await game.connect(carol).resolveShot(id, values[0] as boolean, values[1] as boolean, proof)
      ).wait())!;
    }
  }

  /** Current player fires with the given power, then relays the public (destroyed, overshot) reveal. */
  async function fire(id: bigint, power: bigint | number) {
    const m = await game.getMatch(id);
    const s = signerFor(m.players[Number(m.current)]);
    const enc = await fhevm.createEncryptedInput(gameAddr, s.address).add32(BigInt(power)).encrypt();
    const tx = await game.connect(s).fire(id, enc.handles[0], enc.inputProof);
    const receipt = (await tx.wait())!;
    let destroyed = false;
    let overshot = false;
    const after = await game.getMatch(id);
    if (Number(after.status) === Status.AwaitingReveal) {
      const { values, proof } = await relay([after.pending, after.pendingAux]);
      destroyed = values[0] as boolean;
      overshot = values[1] as boolean;
      await (await game.connect(carol).resolveShot(id, destroyed, overshot, proof)).wait();
    }
    const shots = await game.getShots(id);
    return { shooter: s, receipt, destroyed, overshot, shot: shots[shots.length - 1], index: shots.length - 1 };
  }

  async function hintOf(id: bigint, index: number, who: HardhatEthersSigner) {
    const shots = await game.getShots(id);
    return fhevm.userDecryptEuint(FhevmType.euint8, shots[index].hint, gameAddr, who);
  }

  /** Scores are sealed from players mid-match, so tests read them through the mock debugger. */
  async function scoreOf(id: bigint, who: HardhatEthersSigner) {
    const m = await game.getMatch(id);
    const idx = m.players[0] === who.address ? 0 : 1;
    return fhevm.debugger.decryptEuint(FhevmType.euint16, m.scores[idx]);
  }

  async function settleFinal(id: bigint) {
    const m = await game.getMatch(id);
    expect(Number(m.status)).to.eq(Status.Finalizing);
    const { values, proof } = await relay([m.pending, m.pendingAux]);
    await (await game.connect(carol).settle(id, values[0] as boolean, values[1] as boolean, proof)).wait();
  }

  // ───────────── lobby ─────────────

  it("escrows both stakes and starts with a hidden defense in range", async () => {
    const id = await startMatch();
    const m = await game.getMatch(id);
    expect(Number(m.status)).to.eq(Status.Active);
    expect(await balanceOf(alice)).to.eq(FAUCET - STAKE);
    expect(await balanceOf(bob)).to.eq(FAUCET - STAKE);
    const d = await defenseOf(id);
    expect(d).to.be.gte(10_000n).and.lte(100_000n);
    // the defense is NOT readable by either player
    await expect(fhevm.userDecryptEuint(FhevmType.euint32, m.defense, gameAddr, alice)).to.be.rejected;
  });

  it("cancels and refunds when the joiner has no funds (ERC-7984 transfers 0 silently)", async () => {
    await (await game.connect(alice).createMatch(1)).wait();
    const id = await game.matchCount();
    await (await game.connect(carol).joinMatch(id)).wait(); // carol never used the faucet
    const m = await game.getMatch(id);
    const { values, proof } = await relay([m.pending]);
    expect(values[0]).to.eq(false);
    await (await game.startMatch(id, false, proof)).wait();
    const after = await game.getMatch(id);
    expect(Number(after.status)).to.eq(Status.Cancelled);
    expect(Number(after.endReason)).to.eq(EndReason.Unfunded);
    expect(await balanceOf(alice)).to.eq(FAUCET);
  });

  it("rejects a forged funding result", async () => {
    await (await game.connect(alice).createMatch(1)).wait();
    const id = await game.matchCount();
    await (await game.connect(carol).joinMatch(id)).wait();
    const m = await game.getMatch(id);
    const { proof } = await relay([m.pending]);
    await expect(game.startMatch(id, true, proof)).to.be.reverted;
  });

  it("creator can withdraw an unjoined match", async () => {
    await (await game.connect(alice).createMatch(1)).wait();
    const id = await game.matchCount();
    await expect(game.connect(bob).cancelOpen(id)).to.be.revertedWithCustomError(game, "NotCreator");
    await (await game.connect(alice).cancelOpen(id)).wait();
    expect(await balanceOf(alice)).to.eq(FAUCET);
    await expect(game.connect(alice).joinMatch(id)).to.be.revertedWithCustomError(game, "BadStatus");
  });

  it("cannot join own match", async () => {
    await (await game.connect(alice).createMatch(1)).wait();
    await expect(game.connect(alice).joinMatch(1)).to.be.revertedWithCustomError(game, "CannotJoinOwnMatch");
  });

  // ───────────── shots ─────────────

  it("only the current player can fire", async () => {
    const id = await startMatch();
    const m = await game.getMatch(id);
    const other = signerFor(m.players[1 - Number(m.current)]);
    const enc = await fhevm.createEncryptedInput(gameAddr, other.address).add32(1).encrypt();
    await expect(game.connect(other).fire(id, enc.handles[0], enc.inputProof)).to.be.revertedWithCustomError(
      game,
      "NotYourTurn",
    );
  });

  it("power exactly D destroys the object and pays the whole pot to the shooter", async () => {
    const id = await startMatch();
    const d = await defenseOf(id);
    const { shooter: s, destroyed } = await fire(id, d);
    expect(destroyed).to.eq(true);
    const m = await game.getMatch(id);
    expect(Number(m.status)).to.eq(Status.Settled);
    expect(Number(m.endReason)).to.eq(EndReason.Destroyed);
    expect(m.winner).to.eq(s.address);
    const loser = s === alice ? bob : alice;
    expect(await balanceOf(s)).to.eq(FAUCET + STAKE);
    expect(await balanceOf(loser)).to.eq(FAUCET - STAKE);
  });

  it("the destroy window is inclusive at 115 % and exclusive just above it", async () => {
    let id = await startMatch();
    let d = await defenseOf(id);
    const top = (d * 115n) / 100n;
    expect((await fire(id, top)).destroyed).to.eq(true);

    id = await startMatch();
    d = await defenseOf(id);
    const over = (d * 115n) / 100n + 1n;
    const r = await fire(id, over);
    expect(r.destroyed).to.eq(false);
    expect(r.overshot).to.eq(true);
    expect(r.shot.overshot).to.eq(true);
    expect(await hintOf(id, r.index, r.shooter)).to.eq(HINT.Village);
    // Shot-1 mild overshoot (115%..150%) reduces starting 100 score by 25% → 75
    expect(await scoreOf(id, r.shooter)).to.eq(75n);
  });

  it("D − 1 is Crumbling, +90 points (100 → 190), and the match continues", async () => {
    const id = await startMatch();
    const d = await defenseOf(id);
    const r = await fire(id, d - 1n);
    expect(r.destroyed).to.eq(false);
    expect(r.overshot).to.eq(false);
    expect(await hintOf(id, r.index, r.shooter)).to.eq(HINT.Crumbling);
    expect(await scoreOf(id, r.shooter)).to.eq(190n);
    const m = await game.getMatch(id);
    expect(Number(m.status)).to.eq(Status.Active);
    expect(m.players[Number(m.current)]).to.not.eq(r.shooter.address);
  });

  it("hint tiers and decile scoring", async () => {
    const id = await startMatch();
    const d = await defenseOf(id);
    // starting score = 100; shooter A: 30 % → Scratch (+30 = 130); shooter B: 55 % → Cracked (+50 = 150)
    const a1 = await fire(id, (d * 30n) / 100n + 1n);
    const b1 = await fire(id, (d * 55n) / 100n + 1n);
    expect(await hintOf(id, a1.index, a1.shooter)).to.eq(HINT.Scratch);
    expect(await hintOf(id, b1.index, b1.shooter)).to.eq(HINT.Cracked);
    expect(await scoreOf(id, a1.shooter)).to.eq(130n);
    expect(await scoreOf(id, b1.shooter)).to.eq(150n);
    // 49.99 % stays Scratch (+40 = 170); 80 % is Crumbling (+80 = 230)
    const a2 = await fire(id, (d * 50n) / 100n - 1n);
    const b2 = await fire(id, (d * 80n + 99n) / 100n);
    expect(await hintOf(id, a2.index, a2.shooter)).to.eq(HINT.Scratch);
    expect(await hintOf(id, b2.index, b2.shooter)).to.eq(HINT.Crumbling);
    expect(await scoreOf(id, a1.shooter)).to.eq(170n);
    expect(await scoreOf(id, b1.shooter)).to.eq(230n);
  });

  it("only the shooter can read their hint; scores are sealed from everyone mid-match", async () => {
    const id = await startMatch();
    const d = await defenseOf(id);
    const half = (d + 1n) / 2n; // ≥ 50 % → Cracked
    const r = await fire(id, half);
    const other = r.shooter === alice ? bob : alice;
    expect(await hintOf(id, r.index, r.shooter)).to.eq(HINT.Cracked);
    await expect(hintOf(id, r.index, other)).to.be.rejected;
    const m = await game.getMatch(id);
    for (const idx of [0, 1])
      for (const who of [alice, bob])
        await expect(fhevm.userDecryptEuint(FhevmType.euint16, m.scores[idx], gameAddr, who)).to.be.rejected;
    // the shooter can re-read their own power; the opponent cannot
    expect(await fhevm.userDecryptEuint(FhevmType.euint32, r.shot.power, gameAddr, r.shooter)).to.eq(half);
    await expect(fhevm.userDecryptEuint(FhevmType.euint32, r.shot.power, gameAddr, other)).to.be.rejected;
  });

  it("overshooting into the village is revealed publicly and deducts 25% (mild) or 50% (heavy)", async () => {
    const id = await startMatch();
    const d = await defenseOf(id);
    const a1 = await fire(id, (d * 95n) / 100n); // 100 + 90 = 190
    expect(a1.overshot).to.eq(false);
    expect(Number((await game.getMatch(id)).shotsFired)).to.eq(1);
    await fire(id, 1); // B: 100 + 0 = 100
    expect(await scoreOf(id, a1.shooter)).to.eq(190n);
    // Mild overshoot: 130% of D (115% < P ≤ 150%) → -25% (190 - 47 = 143)
    const a2 = await fire(id, (d * 130n) / 100n);
    expect(a2.destroyed).to.eq(false);
    expect(a2.overshot).to.eq(true);
    expect(await hintOf(id, a2.index, a2.shooter)).to.eq(HINT.Village);
    expect(await scoreOf(id, a1.shooter)).to.eq(143n);
    await fire(id, 1);
    // Heavy overshoot: > 150% of D (capped at 200k; 200k > 1.5*D for any D ≤ 100k) → -50% (143 >> 1 = 71)
    const a3 = await fire(id, 200_000);
    expect(a3.overshot).to.eq(true);
    expect(await scoreOf(id, a1.shooter)).to.eq(71n);
  });

  it("does not exceed the FHE HCU limits (20M global / 5M depth per tx)", async () => {
    await (await game.connect(alice).createMatch(1)).wait();
    const id = await game.matchCount();
    const join = (await (await game.connect(bob).joinMatch(id)).wait())!;
    const m = await game.getMatch(id);
    const { values, proof } = await relay([m.pending]);
    const start = (await (await game.startMatch(id, values[0] as boolean, proof)).wait())!;
    const d = await defenseOf(id);
    const hit = await fire(id, d / 3n);
    for (const [name, rc] of [
      ["joinMatch", join],
      ["startMatch", start],
      ["fire (hit)", hit.receipt],
    ] as const) {
      const info = fhevm.computeTransactionHCU(rc);
      console.log(
        `      ${name}: global HCU ${info.globalHCU.toLocaleString()}, depth ${info.maxHCUDepth.toLocaleString()}`,
      );
      expect(info.globalHCU).to.be.lt(20_000_000);
      expect(info.maxHCUDepth).to.be.lt(5_000_000);
    }
  });

  // ───────────── endings ─────────────

  it("after 6 shots (3 each) without a kill, the higher hidden score wins the pot", async () => {
    const id = await startMatch();
    const d = await defenseOf(id);
    const first = await shooter(id);
    const second = first === alice ? bob : alice;
    for (let i = 0; i < 3; i++) {
      await fire(id, (d * 85n) / 100n); // first: +80 each
      await fire(id, (d * 25n) / 100n); // second: +20 each
    }
    await settleFinal(id);
    const m = await game.getMatch(id);
    expect(Number(m.endReason)).to.eq(EndReason.Points);
    expect(m.winner).to.eq(first.address);
    expect(await balanceOf(first)).to.eq(FAUCET + STAKE);
    expect(await balanceOf(second)).to.eq(FAUCET - STAKE);
  });

  it("a tie refunds both players", async () => {
    const id = await startMatch();
    const d = await defenseOf(id);
    for (let i = 0; i < 6; i++) await fire(id, (d * 45n) / 100n);
    await settleFinal(id);
    const m = await game.getMatch(id);
    expect(Number(m.endReason)).to.eq(EndReason.Tie);
    expect(m.winner).to.eq(ethers.ZeroAddress);
    expect(await balanceOf(alice)).to.eq(FAUCET);
    expect(await balanceOf(bob)).to.eq(FAUCET);
  });

  it("timeouts burn turns; two in a row forfeit the match", async () => {
    const id = await startMatch();
    await expect(game.claimTimeout(id)).to.be.revertedWithCustomError(game, "TurnNotExpired");
    const slow = await shooter(id);
    const fast = slow === alice ? bob : alice;
    await time.increase(181);
    await (await game.connect(fast).claimTimeout(id)).wait(); // strike 1 for slow
    await fire(id, 1); // fast plays normally
    await time.increase(181);
    await (await game.connect(fast).claimTimeout(id)).wait(); // strike 2 → forfeit
    const m = await game.getMatch(id);
    expect(Number(m.status)).to.eq(Status.Settled);
    expect(Number(m.endReason)).to.eq(EndReason.Forfeit);
    expect(m.winner).to.eq(fast.address);
    expect(await balanceOf(fast)).to.eq(FAUCET + STAKE);
  });

  it("firing resets the strike counter", async () => {
    const id = await startMatch();
    const slow = await shooter(id);
    await time.increase(181);
    await (await game.claimTimeout(id)).wait(); // slow: 1 strike
    await fire(id, 1); // other
    expect(await shooter(id)).to.eq(slow);
    await fire(id, 1); // slow fires → strikes reset
    await fire(id, 1);
    await time.increase(181);
    await (await game.claimTimeout(id)).wait(); // slow: 1 strike again, not a forfeit
    expect(Number((await game.getMatch(id)).status)).to.eq(Status.Active);
  });

  it("after the match everything is public and the truth can be anchored on-chain", async () => {
    const id = await startMatch();
    const d = await defenseOf(id);
    await fire(id, d / 4n);
    await time.increase(181);
    await (await game.claimTimeout(id)).wait(); // a timed-out shot has no power
    await fire(id, d);
    const m = await game.getMatch(id);
    expect(Number(m.status)).to.eq(Status.Settled);

    const shots = await game.getShots(id);
    const powered = shots.filter((s) => !s.timedOut);
    const handles = [m.defense, ...powered.map((s) => s.power)];
    const { values, proof } = await relay(handles);
    expect(values[0]).to.eq(d);
    const powers = values.slice(1).map((v) => v as bigint);

    await expect(game.recordTruth(id, d + 1n, powers, proof)).to.be.reverted; // forged
    await (await game.recordTruth(id, d, powers, proof)).wait();
    const after = await game.getMatch(id);
    expect(after.truthRecorded).to.eq(true);
    expect(after.revealedDefense).to.eq(d);
    const s2 = await game.getShots(id);
    expect(s2[0].revealedPower).to.eq(d / 4n);
    expect(s2[2].revealedPower).to.eq(d);
    // hints and scores are public now too
    expect(await fhevm.publicDecryptEuint(FhevmType.euint8, s2[2].hint)).to.eq(HINT.Destroyed);
    expect(await fhevm.publicDecryptEuint(FhevmType.euint16, after.scores[0])).to.be.gte(0n);
  });

  // ───────────── free matches ─────────────

  it("a free match (tier 0) starts on join without moving any tokens", async () => {
    await (await game.connect(alice).createMatch(0)).wait();
    const id = await game.matchCount();
    await (await game.connect(bob).joinMatch(id)).wait();
    let m = await game.getMatch(id);
    expect(m.stake).to.eq(0n);
    expect(Number(m.status)).to.eq(Status.Active);
    expect(m.vsBot).to.eq(false);
    const d = await defenseOf(id);
    expect(d).to.be.gte(10_000n).and.lte(100_000n);
    const { shooter: s } = await fire(id, d);
    m = await game.getMatch(id);
    expect(Number(m.endReason)).to.eq(EndReason.Destroyed);
    expect(m.winner).to.eq(s.address);
    expect(await balanceOf(alice)).to.eq(FAUCET);
    expect(await balanceOf(bob)).to.eq(FAUCET);
  });

  it("a free match can be withdrawn and played to a tie without any token transfers", async () => {
    await (await game.connect(carol).createMatch(0)).wait(); // carol has no rUSD at all
    let id = await game.matchCount();
    await (await game.connect(carol).cancelOpen(id)).wait();
    expect(Number((await game.getMatch(id)).status)).to.eq(Status.Cancelled);

    await (await game.connect(alice).createMatch(0)).wait();
    id = await game.matchCount();
    await (await game.connect(bob).joinMatch(id)).wait();
    const d = await defenseOf(id);
    for (let i = 0; i < 6; i++) await fire(id, (d * 45n) / 100n);
    await settleFinal(id);
    expect(Number((await game.getMatch(id)).endReason)).to.eq(EndReason.Tie);
    expect(await balanceOf(alice)).to.eq(FAUCET);
  });

  // ───────────── vs the FHE bot ─────────────

  /** A bot match: it starts at once, and the human always opens. */
  async function botMatch() {
    const rc = (await (await game.connect(alice).createBotMatch()).wait())!;
    const id = await game.matchCount();
    return { id, rc };
  }

  async function belief(id: bigint) {
    const [lo, hi] = await game.botBelief(id);
    return [
      await fhevm.debugger.decryptEuint(FhevmType.euint32, lo),
      await fhevm.debugger.decryptEuint(FhevmType.euint32, hi),
    ];
  }

  it("the contract itself is the bot: it fires on its own turn, free, and its shots stay sealed", async () => {
    const { id } = await botMatch();
    let m = await game.getMatch(id);
    expect(m.vsBot).to.eq(true);
    expect(Number(m.status)).to.eq(Status.Active);
    expect((await game.getShots(id)).length).to.eq(0); // the human always opens
    expect(m.players[1]).to.eq(gameAddr);
    expect(m.players[0]).to.eq(alice.address);
    expect(m.stake).to.eq(0n);
    expect(m.players[Number(m.current)]).to.eq(alice.address);
    const d = await defenseOf(id);

    const enc = await fhevm.createEncryptedInput(gameAddr, alice.address).add32(1n).encrypt();
    await (await game.connect(alice).fire(id, enc.handles[0], enc.inputProof)).wait();
    await relayReveals(id); // resolving alice's shot makes the bot fire; its reveal is relayed too
    const shots = await game.getShots(id);
    expect(shots.length).to.eq(2);
    expect(shots[1].shooter).to.eq(gameAddr);
    await expect(fhevm.userDecryptEuint(FhevmType.euint32, shots[1].power, gameAddr, alice)).to.be.rejected;
    await expect(fhevm.userDecryptEuint(FhevmType.euint8, shots[1].hint, gameAddr, alice)).to.be.rejected;
    // the bot plays by the same rules: its (sealed) hint matches its power against D
    const p = await fhevm.debugger.decryptEuint(FhevmType.euint32, shots[1].power);
    const h = await fhevm.debugger.decryptEuint(FhevmType.euint8, shots[1].hint);
    const expected =
      p * 100n > d * 115n
        ? HINT.Village
        : p >= d
          ? HINT.Destroyed
          : p * 100n >= d * 80n
            ? HINT.Crumbling
            : p * 100n >= d * 50n
              ? HINT.Cracked
              : HINT.Scratch;
    expect(h).to.eq(expected);
    m = await game.getMatch(id);
    if (!shots[1].destroyed) expect(m.players[Number(m.current)]).to.eq(alice.address);
  });

  it("the bot's encrypted belief always contains the true defense and shrinks", async () => {
    let kills = 0;
    for (let g = 0; g < 4; g++) {
      const { id } = await botMatch();
      const d = await defenseOf(id);
      let [lo, hi] = await belief(id);
      while (Number((await game.getMatch(id)).status) === Status.Active) {
        const enc = await fhevm.createEncryptedInput(gameAddr, alice.address).add32(1n).encrypt();
        await (await game.connect(alice).fire(id, enc.handles[0], enc.inputProof)).wait();
        await relayReveals(id);
        const [lo2, hi2] = await belief(id);
        expect(lo2 <= d && d <= hi2, `D=${d} outside [${lo2}, ${hi2}]`).to.eq(true);
        expect(hi2 - lo2 <= hi - lo).to.eq(true);
        [lo, hi] = [lo2, hi2];
      }
      const m = await game.getMatch(id);
      if (Number(m.endReason) === EndReason.Destroyed && m.winner === gameAddr) kills++;
      if (Number(m.status) === Status.Finalizing) await settleFinal(id);
      expect(Number((await game.getMatch(id)).status)).to.eq(Status.Settled);
    }
    console.log(`      bot destroyed the target in ${kills}/4 matches against a 1-power player`);
  });

  it("human timeouts hand the turn to the bot, and a human can still win", async () => {
    const { id } = await botMatch();
    await time.increase(181);
    await (await game.claimTimeout(id)).wait(); // alice strike 1 → bot fires immediately
    await relayReveals(id);
    let m = await game.getMatch(id);
    if (Number(m.status) === Status.Settled) return; // the bot got lucky on its first shot
    expect(m.players[Number(m.current)]).to.eq(alice.address);
    const d = await defenseOf(id);
    const enc = await fhevm.createEncryptedInput(gameAddr, alice.address).add32(d).encrypt();
    await (await game.connect(alice).fire(id, enc.handles[0], enc.inputProof)).wait();
    await relayReveals(id);
    m = await game.getMatch(id);
    expect(Number(m.endReason)).to.eq(EndReason.Destroyed);
    expect(m.winner).to.eq(alice.address);
  });

  it("bot turns stay within the FHE HCU limits", async () => {
    const human = await botMatch();
    const enc = await fhevm.createEncryptedInput(gameAddr, alice.address).add32(1n).encrypt();
    await (await game.connect(alice).fire(human.id, enc.handles[0], enc.inputProof)).wait();
    const m = await game.getMatch(human.id);
    const { values, proof } = await relay([m.pending, m.pendingAux]);
    const resolve = (await (
      await game.connect(carol).resolveShot(human.id, values[0] as boolean, values[1] as boolean, proof)
    ).wait())!;
    for (const [name, rc] of [
      ["createBotMatch", human.rc],
      ["resolveShot + bot turn", resolve],
    ] as const) {
      const info = fhevm.computeTransactionHCU(rc);
      console.log(
        `      ${name}: global HCU ${info.globalHCU.toLocaleString()}, depth ${info.maxHCUDepth.toLocaleString()}`,
      );
      expect(info.globalHCU).to.be.lt(20_000_000);
      expect(info.maxHCUDepth).to.be.lt(5_000_000);
    }
  });

  // ───────────── Session keys (1-click play) ─────────────

  it("session key can be registered + funded atomically, fire, and decrypt hints silently", async () => {
    const [, , , , session] = await ethers.getSigners();
    const expiry = (await time.latest()) + 3600;
    const beforeBal = await ethers.provider.getBalance(session.address);
    const stipend = ethers.parseEther("0.005");

    const sig = await consent(session, alice.address, expiry);
    await (
      await game.connect(alice).createBotMatchWithSession(session.address, expiry, sig, { value: stipend })
    ).wait();
    const id = await game.matchCount();

    expect(await ethers.provider.getBalance(session.address)).to.eq(beforeBal + stipend);
    expect(await game.activeSession(alice.address)).to.eq(session.address);
    const m0 = await game.getMatch(id);
    expect(m0.players[0]).to.eq(alice.address);
    expect(m0.vsBot).to.eq(true);

    // Session key encrypts with its own address and fires on Alice's behalf
    const d = await defenseOf(id);
    const shotPower = d - 1n; // Crumbling
    const enc = await fhevm.createEncryptedInput(gameAddr, session.address).add32(shotPower).encrypt();
    await (await game.connect(session).fire(id, enc.handles[0], enc.inputProof)).wait();

    // Both the session key AND Alice can decrypt the private hint + power; Bob cannot
    const shots = await game.getShots(id);
    expect(shots[0].shooter).to.eq(alice.address);
    expect(await fhevm.userDecryptEuint(FhevmType.euint8, shots[0].hint, gameAddr, session)).to.eq(HINT.Crumbling);
    expect(await fhevm.userDecryptEuint(FhevmType.euint32, shots[0].power, gameAddr, session)).to.eq(shotPower);
    expect(await fhevm.userDecryptEuint(FhevmType.euint8, shots[0].hint, gameAddr, alice)).to.eq(HINT.Crumbling);
    await expect(fhevm.userDecryptEuint(FhevmType.euint8, shots[0].hint, gameAddr, bob)).to.be.rejected;

    // Session key relays its own shot and the bot's shot, then starts a 2nd bot match with zero owner txs
    await relayReveals(id);
    await (await game.connect(session).createBotMatch()).wait();
    const id2 = await game.matchCount();
    expect((await game.getMatch(id2)).players[0]).to.eq(alice.address);
  });

  it("session key works for free PvP and staked firing, but can never open or join staked matches", async () => {
    const [, , , , sesA, sesB] = await ethers.getSigners();
    const expiry = (await time.latest()) + 3600;

    // Atomic staked match creation + session registration (owner signs the stake)
    const sigA = await consent(sesA, alice.address, expiry);
    const sigB = await consent(sesB, bob.address, expiry);
    await (await game.connect(alice).createMatchWithSession(1, sesA.address, expiry, sigA)).wait();
    const stakedId = await game.matchCount();
    expect((await game.getMatch(stakedId)).players[0]).to.eq(alice.address);

    // Session key CANNOT create or join a staked match
    await expect(game.connect(sesA).createMatch(1)).to.be.revertedWithCustomError(game, "BadSession");
    await (await game.connect(bob).registerSession(sesB.address, expiry, sigB)).wait();
    await expect(game.connect(sesB).joinMatch(stakedId)).to.be.revertedWithCustomError(game, "BadSession");

    // Bob joins the staked match directly (with session update in 1 tx)
    await (await game.connect(bob).joinMatchWithSession(stakedId, sesB.address, expiry, sigB)).wait();
    const mFund = await game.getMatch(stakedId);
    const { values, proof } = await relay([mFund.pending]);
    await (await game.connect(sesA).startMatch(stakedId, values[0] as boolean, proof)).wait();

    // Active player's session key fires the killing shot; winnings pay out to the OWNER, not the session key
    const m = await game.getMatch(stakedId);
    const owner = m.players[Number(m.current)] === alice.address ? alice : bob;
    const ses = owner === alice ? sesA : sesB;
    const d = await defenseOf(stakedId);
    const enc = await fhevm.createEncryptedInput(gameAddr, ses.address).add32(d).encrypt();
    await (await game.connect(ses).fire(stakedId, enc.handles[0], enc.inputProof)).wait();
    await relayReveals(stakedId);

    const settled = await game.getMatch(stakedId);
    expect(settled.winner).to.eq(owner.address);
    expect(await balanceOf(owner)).to.eq(FAUCET + STAKE);

    // Free PvP match can be created AND joined purely by session keys
    await (await game.connect(sesA).createMatch(0)).wait();
    const freeId = await game.matchCount();
    expect((await game.getMatch(freeId)).players[0]).to.eq(alice.address);
    await (await game.connect(sesB).joinMatch(freeId)).wait();
    const freeMatch = await game.getMatch(freeId);
    expect(freeMatch.players[1]).to.eq(bob.address);
    expect(Number(freeMatch.status)).to.eq(Status.Active);
  });

  it("session keys enforce uniqueness, TTL, expiry, revocation, and recordTruth idempotency", async () => {
    const [, , , , sesA] = await ethers.getSigners();
    const now = await time.latest();

    // Bad TTL / self-session / taking over another owner's session key (even with its signature)
    const self = await consent(alice, alice.address, now + 600);
    await expect(game.connect(alice).registerSession(alice.address, now + 600, self)).to.be.revertedWithCustomError(
      game,
      "BadSession",
    );
    const long = await consent(sesA, alice.address, now + 8 * 86400);
    await expect(
      game.connect(alice).registerSession(sesA.address, now + 8 * 86400, long),
    ).to.be.revertedWithCustomError(game, "BadSession");
    await (
      await game.connect(alice).registerSession(sesA.address, now + 600, await consent(sesA, alice.address, now + 600))
    ).wait();
    const forBob = await consent(sesA, bob.address, now + 600);
    await expect(game.connect(bob).registerSession(sesA.address, now + 600, forBob)).to.be.revertedWithCustomError(
      game,
      "SessionInUse",
    );

    // Expiry blocks session key
    await time.increase(601);
    expect(await game.activeSession(alice.address)).to.eq(ethers.ZeroAddress);
    await expect(game.connect(sesA).createBotMatch()).to.be.revertedWithCustomError(game, "SessionExpired");

    // Re-register then revoke
    const expiry2 = (await time.latest()) + 3600;
    await (
      await game.connect(alice).registerSession(sesA.address, expiry2, await consent(sesA, alice.address, expiry2))
    ).wait();
    await (await game.connect(alice).revokeSession()).wait();
    expect(await game.activeSession(alice.address)).to.eq(ethers.ZeroAddress);
    await (await game.connect(alice).createBotMatch()).wait();
    const id = await game.matchCount();
    const d = await defenseOf(id);
    const encBad = await fhevm.createEncryptedInput(gameAddr, sesA.address).add32(d).encrypt();
    await expect(game.connect(sesA).fire(id, encBad.handles[0], encBad.inputProof)).to.be.revertedWithCustomError(
      game,
      "NotYourTurn",
    );

    // Settle and verify recordTruth can only be anchored once
    const encOk = await fhevm.createEncryptedInput(gameAddr, alice.address).add32(d).encrypt();
    await (await game.connect(alice).fire(id, encOk.handles[0], encOk.inputProof)).wait();
    await relayReveals(id);
    const m = await game.getMatch(id);
    const shots = await game.getShots(id);
    const { values, proof } = await relay([m.defense, shots[0].power]);
    await (await game.recordTruth(id, Number(values[0]), [Number(values[1])], proof)).wait();
    await expect(game.recordTruth(id, Number(values[0]), [Number(values[1])], proof)).to.be.revertedWithCustomError(
      game,
      "AlreadyRecorded",
    );
  });

  // ───────────── Session consent (regression: nobody can hijack another wallet) ─────────────

  it("nobody can register someone else's wallet as their session key", async () => {
    const [, , , , aliceSession] = await ethers.getSigners();
    const mallory = carol;
    await (await game.connect(alice).createMatch(1)).wait();
    const id = await game.matchCount();
    const expiry = (await time.latest()) + 7 * 86400;

    // Mallory has no signature from Alice: her own, an empty one, and Alice's real session
    // consent (signed for Alice, not for Mallory) are all refused.
    const own = await consent(mallory, mallory.address, expiry);
    await expect(game.connect(mallory).registerSession(alice.address, expiry, own)).to.be.revertedWithCustomError(
      game,
      "BadSessionSignature",
    );
    await expect(game.connect(mallory).registerSession(alice.address, expiry, "0x")).to.be.revertedWithCustomError(
      game,
      "BadSessionSignature",
    );
    const forAlice = await consent(aliceSession, alice.address, expiry);
    await expect(
      game.connect(mallory).registerSession(aliceSession.address, expiry, forAlice),
    ).to.be.revertedWithCustomError(game, "BadSessionSignature");
    expect(await game.sessionOwner(alice.address)).to.eq(ethers.ZeroAddress);

    // Alice keeps full control of her wallet and her match.
    await (await game.connect(alice).registerSession(aliceSession.address, expiry, forAlice)).wait();
    expect(await game.activeSession(alice.address)).to.eq(aliceSession.address);
    await (await game.connect(alice).cancelOpen(id)).wait();
    expect(await balanceOf(alice)).to.eq(FAUCET);
  });

  it("session edge cases: zero key, past expiry, a session key cannot own a session, swapping keys frees the old one", async () => {
    const [, , , , ses1, ses2] = await ethers.getSigners();
    const now = await time.latest();
    await (await game.connect(alice).revokeSession()).wait(); // nothing to revoke is fine
    await expect(
      game.connect(alice).registerSession(ethers.ZeroAddress, now + 600, "0x"),
    ).to.be.revertedWithCustomError(game, "BadSession");
    const past = await consent(ses1, alice.address, now - 1);
    await expect(game.connect(alice).registerSession(ses1.address, now - 1, past)).to.be.revertedWithCustomError(
      game,
      "BadSession",
    );
    const exp = now + 3600;
    await (
      await game.connect(alice).registerSession(ses1.address, exp, await consent(ses1, alice.address, exp))
    ).wait();
    // ses1 now acts for alice, so it cannot register a session of its own
    const nested = await consent(ses2, ses1.address, exp);
    await expect(game.connect(ses1).registerSession(ses2.address, exp, nested)).to.be.revertedWithCustomError(
      game,
      "BadSession",
    );
    // swapping alice's key to ses2 releases ses1
    await (
      await game.connect(alice).registerSession(ses2.address, exp, await consent(ses2, alice.address, exp))
    ).wait();
    expect(await game.sessionOwner(ses1.address)).to.eq(ethers.ZeroAddress);
    expect(await game.activeSession(alice.address)).to.eq(ses2.address);
  });

  it("a consent signature only works for its owner, expiry and contract", async () => {
    const [, , , , ses] = await ethers.getSigners();
    const expiry = (await time.latest()) + 3600;
    const other = (await (
      await ethers.getContractFactory("SiegeGame")
    ).deploy(tokenAddr, [0n, STAKE])) as unknown as SiegeGame;
    const wrongContract = await consent(ses, alice.address, expiry, await other.getAddress());
    const wrongExpiry = await consent(ses, alice.address, expiry + 1);
    const wrongSigner = await consent(bob, alice.address, expiry);
    for (const sig of [wrongContract, wrongExpiry, wrongSigner, "0x1234"]) {
      await expect(game.connect(alice).registerSession(ses.address, expiry, sig)).to.be.revertedWithCustomError(
        game,
        "BadSessionSignature",
      );
    }
    const ok = await consent(ses, alice.address, expiry);
    await expect(game.connect(alice).createMatchWithSession(9, ses.address, expiry, ok)).to.be.revertedWithCustomError(
      game,
      "BadTier",
    );
    await (await game.connect(alice).registerSession(ses.address, expiry, ok)).wait();
    expect(await game.sessionOwner(ses.address)).to.eq(alice.address);
    const [, , version, chainId, verifyingContract] = await game.eip712Domain();
    expect(version).to.eq("1");
    expect(chainId).to.eq((await ethers.provider.getNetwork()).chainId);
    expect(verifyingContract).to.eq(gameAddr);
  });

  // ───────────── Stalled relays: refund after RELAY_TIMEOUT ─────────────

  it("a match stuck in Funding can be aborted after a day, refunding both stakes", async () => {
    await (await game.connect(alice).createMatch(1)).wait();
    const id = await game.matchCount();
    await (await game.connect(bob).joinMatch(id)).wait();
    const m = await game.getMatch(id);
    expect(Number(m.status)).to.eq(Status.Funding);
    expect(m.relayDeadline).to.eq(BigInt(await time.latest()) + BigInt(RELAY_TIMEOUT));
    await expect(game.connect(carol).abortStuck(id)).to.be.revertedWithCustomError(game, "NotStalled");
    await time.increase(RELAY_TIMEOUT + 1);
    await (await game.connect(carol).abortStuck(id)).wait();
    const after = await game.getMatch(id);
    expect(Number(after.status)).to.eq(Status.Cancelled);
    expect(Number(after.endReason)).to.eq(EndReason.Stalled);
    expect(await balanceOf(alice)).to.eq(FAUCET);
    expect(await balanceOf(bob)).to.eq(FAUCET);
    await expect(game.connect(carol).abortStuck(id)).to.be.revertedWithCustomError(game, "NotStalled");
  });

  it("an unrelayed shot can be aborted after a day: stakes come back and the match becomes public", async () => {
    const id = await startMatch();
    const d = await defenseOf(id);
    const s = await shooter(id);
    const enc = await fhevm
      .createEncryptedInput(gameAddr, s.address)
      .add32(d / 2n)
      .encrypt();
    await (await game.connect(s).fire(id, enc.handles[0], enc.inputProof)).wait();
    expect(Number((await game.getMatch(id)).status)).to.eq(Status.AwaitingReveal);
    await time.increase(RELAY_TIMEOUT - 10);
    await expect(game.abortStuck(id)).to.be.revertedWithCustomError(game, "NotStalled");
    await time.increase(11);
    await (await game.connect(carol).abortStuck(id)).wait();
    const m = await game.getMatch(id);
    expect(Number(m.endReason)).to.eq(EndReason.Stalled);
    expect(await balanceOf(alice)).to.eq(FAUCET);
    expect(await balanceOf(bob)).to.eq(FAUCET);
    expect(await fhevm.publicDecryptEuint(FhevmType.euint32, m.defense)).to.eq(d);
    const shots = await game.getShots(id);
    expect(await fhevm.publicDecryptEuint(FhevmType.euint32, shots[0].power)).to.eq(d / 2n);
  });

  it("a match stuck in Finalizing can be aborted; an Active match cannot (it has turn timeouts)", async () => {
    const id = await startMatch();
    await time.increase(RELAY_TIMEOUT + 1);
    await expect(game.abortStuck(id)).to.be.revertedWithCustomError(game, "NotStalled");
    const d = await defenseOf(id);
    for (let i = 0; i < 6; i++) await fire(id, (d * 45n) / 100n);
    expect(Number((await game.getMatch(id)).status)).to.eq(Status.Finalizing);
    await time.increase(RELAY_TIMEOUT + 1);
    await (await game.abortStuck(id)).wait();
    const m = await game.getMatch(id);
    expect(Number(m.status)).to.eq(Status.Cancelled);
    expect(Number(m.endReason)).to.eq(EndReason.Stalled);
    expect(await balanceOf(alice)).to.eq(FAUCET);
    expect(await fhevm.publicDecryptEuint(FhevmType.euint16, m.scores[0])).to.eq(100n + (6n * 40n) / 2n);
  });

  it("a late relay still works as long as nobody aborted", async () => {
    const id = await startMatch();
    const s = await shooter(id);
    const enc = await fhevm.createEncryptedInput(gameAddr, s.address).add32(1).encrypt();
    await (await game.connect(s).fire(id, enc.handles[0], enc.inputProof)).wait();
    await time.increase(2 * RELAY_TIMEOUT);
    await relayReveals(id);
    expect(Number((await game.getMatch(id)).status)).to.eq(Status.Active);
  });

  // ───────────── Bad inputs and lobby views ─────────────

  it("rejects unknown tiers and truth with the wrong number of powers", async () => {
    await expect(game.connect(alice).createMatch(4)).to.be.revertedWithCustomError(game, "BadTier");
    const id = await startMatch();
    const d = await defenseOf(id);
    await fire(id, d / 4n);
    await fire(id, d);
    const m = await game.getMatch(id);
    const shots = await game.getShots(id);
    const { values, proof } = await relay([m.defense, shots[0].power, shots[1].power]);
    const powers = values.slice(1).map((v) => v as bigint);
    await expect(game.recordTruth(id, d, powers.slice(0, 1), proof)).to.be.revertedWithCustomError(game, "BadTruth");
    await expect(game.recordTruth(id, d, [...powers, 1n], proof)).to.be.revertedWithCustomError(game, "BadTruth");
    await (await game.recordTruth(id, d, powers, proof)).wait();
  });

  it("the rUSD faucet drips once per hour", async () => {
    await expect(token.connect(alice).faucet()).to.be.revertedWithCustomError(token, "FaucetCooldown");
    await time.increase(3600);
    await (await token.connect(alice).faucet()).wait();
    expect(await balanceOf(alice)).to.eq(2n * FAUCET);
  });

  it("lobby views: rules version, stake tiers, bot address, newest matches first", async () => {
    expect(await game.RULES_VERSION()).to.eq(2n);
    expect(await game.stakeTiers()).to.deep.eq([0n, STAKE, 50_000_000n, 100_000_000n]);
    expect(await game.bot()).to.eq(gameAddr);
    expect(await game.recentMatches(5)).to.have.length(0);
    await (await game.connect(alice).createMatch(0)).wait();
    await (await game.connect(bob).createBotMatch()).wait();
    const recent = await game.recentMatches(5);
    expect(recent.map((v) => v.id)).to.deep.eq([2n, 1n]);
    expect(recent[0].vsBot).to.eq(true);
    expect(await game.recentMatches(1)).to.have.length(1);
  });
});
