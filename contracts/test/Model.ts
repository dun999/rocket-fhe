import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { expect } from "chai";
import fc from "fast-check";
import { ethers, fhevm } from "hardhat";
import { FhevmType } from "@fhevm/hardhat-plugin";
import { RocketUSD, SiegeGame } from "../types";

/**
 * Stateful fuzzing: random sequences of actions by random actors — players, an outsider, and two
 * would-be session keys — including actions that should fail, such as registering someone else's
 * wallet as a session key with a forged consent. After EVERY action the invariants below must hold.
 * fast-check shrinks any failure to a minimal sequence. MODEL_RUNS=50 for a longer local run.
 *
 *   1. Money is conserved: the rUSD of every actor plus the game's escrow never changes in total.
 *   2. Nothing is stuck: when no staked match is in play, the game holds no rUSD.
 *   3. A finished match never changes again (status, winner, reason).
 *   4. Matches only move along the state machine's edges; at most 6 shots, at most 2 strikes;
 *      the opener is the joiner exactly when their call matched the revealed coin.
 *   5. Who a wallet acts as changes only with that wallet's own signed consent.
 *   6. Nothing leaks mid-match: while a match is in play, no defense, score, power or hint is
 *      publicly decryptable (checked on the ACL itself). The one exception is the starting score:
 *      every match starts from the same trivially encrypted 100, a public constant, so its shared
 *      handle turns public as soon as any match that kept it ends.
 *   7. Equal tries: a match won by a destroy, a double destroy or points always ends after an even
 *      number of turns, so both players had the same number of shots.
 */

const S = { None: 0, Open: 1, Funding: 2, Active: 3, AwaitingReveal: 4, Finalizing: 5, Settled: 6, Cancelled: 7 };
const E = { Destroyed: 1, Points: 2, Tie: 3 };
const ACL_ABI = ["function isAllowedForDecryption(bytes32 handle) view returns (bool)"];
const NEXT: Record<number, number[]> = {
  [S.Open]: [S.Open, S.Funding, S.Cancelled],
  [S.Funding]: [S.Funding, S.Active, S.Cancelled],
  [S.Active]: [S.Active, S.AwaitingReveal, S.Finalizing, S.Settled],
  [S.AwaitingReveal]: [S.AwaitingReveal, S.Active, S.Settled, S.Cancelled],
  [S.Finalizing]: [S.Finalizing, S.Settled, S.Cancelled],
  [S.Settled]: [S.Settled],
  [S.Cancelled]: [S.Cancelled],
};
const LIVE_STAKED = new Set([S.Open, S.Funding, S.Active, S.AwaitingReveal, S.Finalizing]);
const RUNS = Number(process.env.MODEL_RUNS ?? 20);
const stats = new Map<string, { tried: number; ok: number }>(); // MODEL_STATS=1 prints what actually happened
const reasons = new Map<string, number>();
let current = "";

const actor = fc.integer({ min: 0, max: 4 }); // alice, bob, carol, key1, key2
const owner = fc.integer({ min: 0, max: 2 });
const pick = fc.nat({ max: 50 });
const command = fc.oneof(
  {
    arbitrary: fc.record({ t: fc.constant("create" as const), who: actor, tier: fc.integer({ min: 0, max: 3 }) }),
    weight: 3,
  },
  { arbitrary: fc.record({ t: fc.constant("bot" as const), who: actor }), weight: 2 },
  { arbitrary: fc.record({ t: fc.constant("join" as const), who: actor, m: pick, heads: fc.boolean() }), weight: 3 },
  {
    arbitrary: fc.record({
      t: fc.constant("fire" as const),
      who: actor,
      m: pick,
      power: fc.integer({ min: 1, max: 200_000 }),
    }),
    weight: 9,
  },
  { arbitrary: fc.record({ t: fc.constant("relay" as const), m: pick }), weight: 10 },
  { arbitrary: fc.record({ t: fc.constant("timeout" as const), m: pick }), weight: 1 },
  { arbitrary: fc.record({ t: fc.constant("cancel" as const), who: actor, m: pick }), weight: 1 },
  { arbitrary: fc.record({ t: fc.constant("abort" as const), m: pick }), weight: 1 },
  {
    arbitrary: fc.record({
      t: fc.constant("register" as const),
      owner,
      key: actor,
      signer: actor,
      ttl: fc.integer({ min: 60, max: 3600 }),
    }),
    weight: 3,
  },
  { arbitrary: fc.record({ t: fc.constant("revoke" as const), owner }), weight: 1 },
);
type Cmd = typeof command extends fc.Arbitrary<infer T> ? T : never;

describe("Model: random action sequences keep every invariant", function () {
  this.timeout(600_000);
  let signers: HardhatEthersSigner[];

  before(async function () {
    if (!fhevm.isMock) this.skip();
    const all = await ethers.getSigners();
    signers = [all[1], all[2], all[3], all[6], all[7]]; // alice, bob, carol, key1, key2
  });

  it(`holds across ${RUNS} random runs of up to 40 actions`, async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(command, { minLength: 5, maxLength: 40 }), async (cmds) => {
        await runSequence(cmds);
      }),
      { numRuns: RUNS, endOnFailure: true },
    );
    if (process.env.MODEL_STATS) {
      for (const [t, v] of stats) console.log(`      ${t.padEnd(8)} ${v.ok}/${v.tried} succeeded`);
      for (const [r, k] of [...reasons].sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log(`        ${k}× ${r}`);
    }
  });

  async function runSequence(cmds: Cmd[]) {
    const token = (await (await ethers.getContractFactory("RocketUSD")).deploy()) as unknown as RocketUSD;
    const game = (await (
      await ethers.getContractFactory("SiegeGame")
    ).deploy(await token.getAddress(), [0n, 10_000_000n, 50_000_000n, 100_000_000n])) as unknown as SiegeGame;
    const gameAddr = await game.getAddress();
    for (const s of signers.slice(0, 3)) {
      await (await token.connect(s).faucet()).wait();
      await (await token.connect(s).setOperator(gameAddr, 2n ** 47n)).wait();
    }
    const { chainId } = await ethers.provider.getNetwork();
    const meta = (await ethers.provider.send("fhevm_relayer_metadata", [])) as { ACLAddress: string };
    const acl = new ethers.Contract(meta.ACLAddress, ACL_ABI, ethers.provider);
    const isPublic = async (h: string) => h !== ethers.ZeroHash && ((await acl.isAllowedForDecryption(h)) as boolean);
    const holders = [...signers.map((s) => s.address), gameAddr];

    const balance = async (who: string) => {
      const h = await token.confidentialBalanceOf(who);
      return h === ethers.ZeroHash ? 0n : await fhevm.debugger.decryptEuint(FhevmType.euint64, h);
    };
    const total = async () => {
      let sum = 0n;
      for (const h of holders) sum += await balance(h); // one at a time: the mock's event reader isn't concurrent
      return sum;
    };
    const supply = await total();

    // ghost state: what the chain must show
    const finished = new Map<bigint, string>();
    const lastStatus = new Map<bigint, number>();
    const startScores = new Set<string>(); // the shared handle(s) of the public constant 100
    const boundOwner = new Map<string, string>(); // session key → owner, only via the key's own consent

    const matchCount = async () => Number(await game.matchCount());
    /** Mostly a match in one of the `wanted` states (so the action can succeed); otherwise any match. */
    const matchId = async (m: number, wanted: number[] = []) => {
      const n = await matchCount();
      const ids: bigint[] = [];
      for (let i = 1; i <= n; i++)
        if (wanted.includes(Number((await game.getMatch(BigInt(i))).status))) ids.push(BigInt(i));
      if (ids.length > 0 && m % 5 !== 0) return ids[m % ids.length];
      return n === 0 ? null : BigInt((m % n) + 1);
    };
    const signerOf = (addr: string) => signers.find((s) => s.address === addr);
    /** who 0-2: the rightful player; 3: their session key if they have one; 4: someone else (an attack). */
    const actingFor = (rightful: string, who: number) => {
      if (who <= 2) return signerOf(rightful) ?? signers[who];
      if (who === 3) {
        const key = [...boundOwner].find(([, o]) => o === rightful)?.[0];
        return (key && signerOf(key)) || signers[3];
      }
      return signers.find((x) => x.address !== rightful && boundOwner.get(x.address) !== rightful) ?? signers[4];
    };
    const attempt = async (f: () => Promise<{ wait: () => Promise<unknown> }>) => {
      try {
        await (await f()).wait();
        return true;
      } catch (e) {
        const why =
          /custom error '([A-Za-z]+)/.exec(String((e as Error).message))?.[1] ??
          String((e as Error).message).slice(0, 40);
        reasons.set(`${current}: ${why}`, (reasons.get(`${current}: ${why}`) ?? 0) + 1);
        return false; // a rejected action must leave every invariant intact
      }
    };

    async function step(c: Cmd) {
      const carol = signers[2];
      switch (c.t) {
        case "create":
          return attempt(() => game.connect(signers[c.who]).createMatch(c.tier));
        case "bot":
          return attempt(() => game.connect(signers[c.who]).createBotMatch());
        case "join": {
          const id = await matchId(c.m, [S.Open]);
          return id !== null && attempt(() => game.connect(signers[c.who]).joinMatch(id, c.heads));
        }
        case "fire": {
          const id = await matchId(c.m, [S.Active]);
          if (id === null) return false;
          const m = await game.getMatch(id);
          const s = actingFor(m.players[Number(m.current)], c.who);
          const enc = await fhevm.createEncryptedInput(gameAddr, s.address).add32(c.power).encrypt();
          return attempt(() => game.connect(s).fire(id, enc.handles[0], enc.inputProof));
        }
        case "relay": {
          const id = await matchId(c.m, [S.Funding, S.AwaitingReveal, S.Finalizing]);
          if (id === null) return false;
          const m = await game.getMatch(id);
          if (m.pending.length === 0) return attempt(() => game.connect(carol).reveal(id, m.relays, "0x", "0x"));
          const r = await fhevm.publicDecrypt([...m.pending]);
          return attempt(() => game.connect(carol).reveal(id, m.relays, r.abiEncodedClearValues, r.decryptionProof));
        }
        case "timeout": {
          const id = await matchId(c.m, [S.Active]);
          if (id === null) return false;
          await time.increase(181);
          return attempt(() => game.connect(carol).claimTimeout(id));
        }
        case "cancel": {
          const id = await matchId(c.m, [S.Open]);
          if (id === null) return false;
          const creator = (await game.getMatch(id)).players[0];
          return attempt(() => game.connect(actingFor(creator, c.who)).cancelOpen(id));
        }
        case "abort": {
          const id = await matchId(c.m, [S.Funding, S.AwaitingReveal, S.Finalizing]);
          if (id === null) return false;
          await time.increase(86_401);
          return attempt(() => game.connect(carol).abortStuck(id));
        }
        case "register": {
          const own = signers[c.owner];
          const key = signers[c.key];
          const expiry = (await time.latest()) + c.ttl;
          const sig = await signers[c.signer].signTypedData(
            { name: "Rocket", version: "1", chainId, verifyingContract: gameAddr },
            {
              Session: [
                { name: "owner", type: "address" },
                { name: "expiry", type: "uint48" },
              ],
            },
            { owner: own.address, expiry },
          );
          const ok = await attempt(() => game.connect(own).registerSession(key.address, expiry, sig));
          if (ok) {
            expect(c.signer, "a session was registered without the key's own consent").to.eq(c.key);
            for (const [k, o] of boundOwner) if (o === own.address) boundOwner.delete(k);
            boundOwner.set(key.address, own.address);
          }
          return ok;
        }
        case "revoke": {
          const own = signers[c.owner];
          const ok = await attempt(() => game.connect(own).revokeSession());
          if (ok) for (const [k, o] of boundOwner) if (o === own.address) boundOwner.delete(k);
          return ok;
        }
      }
    }

    for (const c of cmds) {
      current = c.t;
      const ok = await step(c);
      const st = stats.get(c.t) ?? { tried: 0, ok: 0 };
      st.tried++;
      if (ok) st.ok++;
      stats.set(c.t, st);

      // 1. money is conserved
      expect(await total(), `rUSD created or destroyed after ${c.t}`).to.eq(supply);

      const n = await matchCount();
      let stakedInPlay = false;
      for (let i = 1; i <= n; i++) {
        const id = BigInt(i);
        const m = await game.getMatch(id);
        const status = Number(m.status);
        // 4. only legal transitions, bounded shots and strikes
        const prev = lastStatus.get(id);
        if (prev !== undefined) expect(NEXT[prev], `match ${i}: ${prev} → ${status} after ${c.t}`).to.include(status);
        lastStatus.set(id, status);
        expect(Number(m.shotsFired)).to.be.at.most(6);
        expect(Number(m.strikes[0])).to.be.at.most(2);
        expect(Number(m.strikes[1])).to.be.at.most(2);
        if (!m.vsBot && [S.Active, S.AwaitingReveal, S.Finalizing, S.Settled].includes(status))
          expect(Number(m.opener), `match ${i}: opener vs coin`).to.eq(m.coinHeads === m.calledHeads ? 1 : 0);
        // 6. nothing leaks while the match is in play
        if (status === S.Active && Number(m.shotsFired) === 0) for (const sc of m.scores) startScores.add(sc);
        if (status === S.Active || status === S.AwaitingReveal || status === S.Finalizing) {
          expect(await isPublic(m.defense), `match ${i}: defense public mid-match`).to.eq(false);
          for (const sc of m.scores)
            if (!startScores.has(sc)) expect(await isPublic(sc), `match ${i}: score public mid-match`).to.eq(false);
          for (const sh of await game.getShots(id)) {
            expect(await isPublic(sh.power), `match ${i}: a power is public mid-match`).to.eq(false);
            expect(await isPublic(sh.hint), `match ${i}: a hint is public mid-match`).to.eq(false);
          }
        }
        // 7. equal tries
        const reason = Number(m.endReason);
        if (status === S.Settled && (reason === E.Destroyed || reason === E.Points || reason === E.Tie))
          expect(Number(m.shotsFired) % 2, `match ${i}: ended after an odd number of turns`).to.eq(0);
        // 3. finished matches are frozen
        const fingerprint = `${status}/${m.winner}/${m.endReason}`;
        if (status === S.Settled || status === S.Cancelled) {
          const before = finished.get(id);
          if (before !== undefined) expect(fingerprint, `finished match ${i} changed after ${c.t}`).to.eq(before);
          finished.set(id, fingerprint);
        }
        if (m.stake > 0n && LIVE_STAKED.has(status)) stakedInPlay = true;
      }
      // 2. nothing stuck in the game once no staked match is in play
      if (!stakedInPlay) expect(await balance(gameAddr), `escrow left behind after ${c.t}`).to.eq(0n);

      // 5. session bindings match the ghost (changed only with the key's own consent)
      for (const k of [signers[3], signers[4], ...signers.slice(0, 3)]) {
        expect(await game.sessionOwner(k.address), `binding of ${k.address} after ${c.t}`).to.eq(
          boundOwner.get(k.address) ?? ethers.ZeroAddress,
        );
      }
    }
  }
});
