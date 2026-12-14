import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import { FhevmType } from "@fhevm/hardhat-plugin";
import { ConfidentialUSDCMock, SiegeGame, USDCMock } from "../types";
import { deployStakeToken, shield } from "./helpers/stakeToken";

/**
 * Who can decrypt what, and when — checked against the FHEVM access-control list (ACL) itself,
 * not inferred from game logic. This is the README's "who can see what" table, made executable:
 *
 *   value                         | during the match                    | after it ends
 *   ------------------------------|-------------------------------------|--------------
 *   defense (the target's HP)     | nobody (only the game computes)     | everyone
 *   running scores                | nobody, not even their owner        | everyone
 *   a shot's power                | the shooter (and their session key) | everyone
 *   a shot's private hint         | the shooter (and their session key) | everyone
 *   "destroyed?" / "overshot?"    | everyone, right after the shot      | everyone
 *   the coin flip (who opens)     | everyone, at the start              | everyone
 *   "both paid?" (staked start)   | everyone                            | everyone
 *   the lead: closer shot of a    | everyone, but it only exists once   | everyone
 *   double destroy, or points     | the deciding shot is fired          |
 *   the bot's belief about D      | nobody (only the game computes)     | nobody
 *   the bot's own shots and hints | nobody (only the game computes)     | everyone
 */

const ACL_ABI = [
  "function isAllowed(bytes32 handle, address account) view returns (bool)",
  "function isAllowedForDecryption(bytes32 handle) view returns (bool)",
];
const Status = { Funding: 2, Active: 3, AwaitingReveal: 4, Settled: 6 } as const;

type Viewer = "alice" | "bob" | "carol" | "session" | "game" | "public";
type Access = Record<Viewer, boolean>;

describe("Confidentiality: who can decrypt each hidden value, phase by phase", function () {
  let alice: HardhatEthersSigner, bob: HardhatEthersSigner, carol: HardhatEthersSigner, session: HardhatEthersSigner;
  let usdc: USDCMock, token: ConfidentialUSDCMock, game: SiegeGame, gameAddr: string;
  let acl: InstanceType<typeof ethers.Contract>;

  before(function () {
    if (!fhevm.isMock) this.skip();
  });

  beforeEach(async () => {
    [, alice, bob, carol, session] = await ethers.getSigners();
    ({ usdc, token } = await deployStakeToken());
    game = (await (
      await ethers.getContractFactory("SiegeGame")
    ).deploy(await token.getAddress(), [0n, 10_000_000n, 50_000_000n, 100_000_000n])) as unknown as SiegeGame;
    gameAddr = await game.getAddress();
    for (const s of [alice, bob]) {
      await shield(usdc, token, s);
      await (await token.connect(s).setOperator(gameAddr, 2n ** 47n)).wait();
    }
    const meta = (await ethers.provider.send("fhevm_relayer_metadata", [])) as { ACLAddress: string };
    acl = new ethers.Contract(meta.ACLAddress, ACL_ABI, ethers.provider);
  });

  // ───────────── helpers ─────────────

  async function access(handle: string): Promise<Access> {
    const who = { alice, bob, carol, session } as const;
    const out = { public: (await acl.isAllowedForDecryption(handle)) as boolean } as Access;
    for (const [k, s] of Object.entries(who)) out[k as Viewer] = (await acl.isAllowed(handle, s.address)) as boolean;
    out.game = (await acl.isAllowed(handle, gameAddr)) as boolean;
    return out;
  }

  /** `who` lists the viewers that must have access; every other viewer must not. */
  async function expectAccess(label: string, handle: string, who: Viewer[]) {
    expect(handle, `${label}: handle`).to.not.eq(ethers.ZeroHash);
    const got = await access(handle);
    const want = Object.fromEntries(Object.keys(got).map((k) => [k, who.includes(k as Viewer)]));
    expect(got, label).to.deep.eq(want);
  }

  async function fireAs(id: bigint, signer: HardhatEthersSigner, power: number) {
    const enc = await fhevm.createEncryptedInput(gameAddr, signer.address).add32(power).encrypt();
    await (await game.connect(signer).fire(id, enc.handles[0], enc.inputProof)).wait();
  }

  /** Anyone relays the public result the match waits for. */
  async function resolve(id: bigint) {
    const m = await game.getMatch(id);
    const r = await fhevm.publicDecrypt([...m.pending]);
    await (await game.connect(carol).reveal(id, m.relays, r.abiEncodedClearValues, r.decryptionProof)).wait();
  }

  const name = (addr: string) => (addr === alice.address ? "alice" : addr === bob.address ? "bob" : "game");

  // ───────────── PvP, staked ─────────────

  it("PvP: the defense and scores stay sealed from both players until the end; each shot is private to its shooter", async () => {
    await (await game.connect(alice).createMatch(1)).wait();
    const id = await game.matchCount();
    await (await game.connect(bob).joinMatch(id, true)).wait();

    // Funding: only the "both paid" bit and the coin are public, so anyone can start the match.
    const funding = await game.getMatch(id);
    expect(Number(funding.status)).to.eq(Status.Funding);
    expect(funding.pending).to.have.length(2);
    await expectAccess("both-paid bit", funding.pending[0], ["game", "public"]);
    await expectAccess("coin", funding.pending[1], ["game", "public"]);
    await resolve(id);

    const live = await game.getMatch(id);
    expect(Number(live.status)).to.eq(Status.Active);
    await expectAccess("defense (live)", live.defense, ["game"]);
    await expectAccess("score 0 (live)", live.scores[0], ["game"]);
    await expectAccess("score 1 (live)", live.scores[1], ["game"]);

    // Six weak shots (power 1 never destroys), checking every shot right after it's fired.
    for (let n = 0; n < 6; n++) {
      const m = await game.getMatch(id);
      const shooter = m.players[Number(m.current)] === alice.address ? alice : bob;
      await fireAs(id, shooter, 1);

      const after = await game.getMatch(id);
      expect(Number(after.status)).to.eq(Status.AwaitingReveal);
      const shot = (await game.getShots(id))[n];
      const me = name(shooter.address) as Viewer;
      await expectAccess(`shot ${n + 1} power`, shot.power, [me, "game"]);
      await expectAccess(`shot ${n + 1} hint`, shot.hint, [me, "game"]);
      // only the last shot carries the lead ("who has more points?"), never the scores themselves
      expect(after.pending).to.deep.eq(n < 5 ? [shot.hit, shot.over] : [shot.hit, shot.over, after.pending[2]]);
      await expectAccess(`shot ${n + 1} destroyed bit`, shot.hit, ["game", "public"]);
      await expectAccess(`shot ${n + 1} overshot bit`, shot.over, ["game", "public"]);
      if (n === 5) await expectAccess("points lead", after.pending[2], ["game", "public"]);
      // the scores were just recomputed: the new handles are just as sealed
      await expectAccess(`score 0 after shot ${n + 1}`, after.scores[0], ["game"]);
      await expectAccess(`score 1 after shot ${n + 1}`, after.scores[1], ["game"]);
      await resolve(id);
    }

    // Settled: everything is revealed, so anyone can re-check the match.
    const done = await game.getMatch(id);
    expect(Number(done.status)).to.eq(Status.Settled);
    await expectAccess("defense (settled)", done.defense, ["game", "public"]);
    await expectAccess("score 0 (settled)", done.scores[0], ["game", "public"]);
    await expectAccess("score 1 (settled)", done.scores[1], ["game", "public"]);
    const shots = await game.getShots(id);
    for (const [i, sh] of shots.entries()) {
      const me = name(sh.shooter) as Viewer;
      await expectAccess(`shot ${i + 1} power (settled)`, sh.power, [me, "game", "public"]);
      await expectAccess(`shot ${i + 1} hint (settled)`, sh.hint, [me, "game", "public"]);
    }
  });

  it("an opener's destroy: both powers stay sealed through the reply; only who was closer becomes public", async () => {
    await (await game.connect(alice).createMatch(0)).wait();
    const id = await game.matchCount();
    await (await game.connect(bob).joinMatch(id, false)).wait();
    await resolve(id);
    const m0 = await game.getMatch(id);
    const opener = m0.players[Number(m0.opener)] === alice.address ? alice : bob;
    const replier = opener === alice ? bob : alice;
    const D = await fhevm.debugger.decryptEuint(FhevmType.euint32, m0.defense);
    await fireAs(id, opener, Number(D));
    await resolve(id); // the opener destroyed it: the reply turn starts, nothing more is public
    const reply = await game.getMatch(id);
    expect(Number(reply.status)).to.eq(Status.Active);
    expect(reply.pending).to.have.length(0);
    const [a] = await game.getShots(id);
    await expectAccess("opener's power during the reply", a.power, [name(opener.address) as Viewer, "game"]);
    await expectAccess("defense during the reply", reply.defense, ["game"]);

    await fireAs(id, replier, Number(D) + 1);
    const waiting = await game.getMatch(id);
    expect(waiting.pending).to.have.length(3);
    await expectAccess("closer lead", waiting.pending[2], ["game", "public"]);
    const [, b] = await game.getShots(id);
    await expectAccess("reply power before the reveal", b.power, [name(replier.address) as Viewer, "game"]);
    await resolve(id);
    const done = await game.getMatch(id);
    expect(Number(done.status)).to.eq(Status.Settled);
    expect(done.winner).to.eq(opener.address);
    await expectAccess("reply power (settled)", b.power, [name(replier.address) as Viewer, "game", "public"]);
  });

  // ───────────── session key ─────────────

  it("a session key sees exactly what its owner sees, and nothing of the opponent", async () => {
    const expiry = (await time.latest()) + 3600;
    const { chainId } = await ethers.provider.getNetwork();
    const sig = await session.signTypedData(
      { name: "Rocket", version: "1", chainId, verifyingContract: gameAddr },
      {
        Session: [
          { name: "owner", type: "address" },
          { name: "expiry", type: "uint48" },
        ],
      },
      { owner: alice.address, expiry },
    );
    await (await game.connect(alice).registerSession(session.address, expiry, sig)).wait();
    await (await game.connect(session).createMatch(0)).wait(); // free match: the session key may open it
    const id = await game.matchCount();
    await (await game.connect(bob).joinMatch(id, true)).wait();
    await resolve(id);

    for (let n = 0; n < 2; n++) {
      const m = await game.getMatch(id);
      const aliceTurn = m.players[Number(m.current)] === alice.address;
      await fireAs(id, aliceTurn ? session : bob, 1);
      const shot = (await game.getShots(id))[n];
      const viewers: Viewer[] = aliceTurn ? ["alice", "session", "game"] : ["bob", "game"];
      await expectAccess(`shot ${n + 1} power`, shot.power, viewers);
      await expectAccess(`shot ${n + 1} hint`, shot.hint, viewers);
      await expectAccess(`defense after shot ${n + 1}`, (await game.getMatch(id)).defense, ["game"]);
      await resolve(id);
    }
  });

  // ───────────── vs the FHE bot ─────────────

  it("bot: its belief about the defense is never decryptable; its shots stay sealed until the end", async () => {
    await (await game.connect(alice).createBotMatch()).wait();
    const id = await game.matchCount();

    const [lo0, hi0] = await game.botBelief(id);
    await expectAccess("bot belief lo (start)", lo0, ["game"]);
    await expectAccess("bot belief hi (start)", hi0, ["game"]);

    // Alice fires; relaying her result makes the bot fire in the same transaction.
    await fireAs(id, alice, 1);
    await resolve(id);
    const m = await game.getMatch(id);
    expect(Number(m.status)).to.eq(Status.AwaitingReveal); // the bot's shot waits for its public result
    const botShot = (await game.getShots(id))[1];
    expect(botShot.shooter).to.eq(gameAddr);
    await expectAccess("bot shot power", botShot.power, ["game"]);
    await expectAccess("bot shot hint", botShot.hint, ["game"]);
    expect(m.pending).to.deep.eq([botShot.hit, botShot.over]);
    await expectAccess("bot shot destroyed bit", botShot.hit, ["game", "public"]);
    await expectAccess("bot shot overshot bit", botShot.over, ["game", "public"]);
    const [lo1, hi1] = await game.botBelief(id);
    await expectAccess("bot belief lo (after learning)", lo1, ["game"]);
    await expectAccess("bot belief hi (after learning)", hi1, ["game"]);
    await expectAccess("alice's shot hint", (await game.getShots(id))[0].hint, ["alice", "game"]);
  });
  // ───────────── the stake token ─────────────

  it("stakes in cUSDC: each balance is private to its holder; a cash-out makes only the cashed-out amount public", async () => {
    await expectAccess("alice's cUSDC balance", await token.confidentialBalanceOf(alice.address), ["alice"]);
    await expectAccess("bob's cUSDC balance", await token.confidentialBalanceOf(bob.address), ["bob"]);

    // alice unshields 400 of her 1,000: the burnt amount becomes public, so the wrapper can pay it out
    const tokenAddr = await token.getAddress();
    const enc = await fhevm.createEncryptedInput(tokenAddr, alice.address).add64(400_000_000n).encrypt();
    const rc = (await (
      await token
        .connect(alice)
        ["unwrap(address,address,bytes32,bytes)"](alice.address, alice.address, enc.handles[0], enc.inputProof)
    ).wait())!;
    const requested = rc.logs.map((l) => token.interface.parseLog(l)).find((e) => e?.name === "UnwrapRequested")!;
    await expectAccess("cash-out amount", requested.args.unwrapRequestId as string, ["alice", "public"]);
    await expectAccess("alice's balance after the cash-out", await token.confidentialBalanceOf(alice.address), [
      "alice",
    ]);
    await expectAccess("bob's balance", await token.confidentialBalanceOf(bob.address), ["bob"]);
  });
});
