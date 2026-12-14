import { useEffect, useMemo, useRef, useState } from "react";
import { sfx } from "../audio/sfx";
import { ADDRESSES, EXPLORER } from "../config";
import { fmtN, WINDOW_PCT } from "../lib/intel";
import { EndReason, formatToken, HINT_INFO, type MatchView, OBJECTS, seatOf, type ShotView, TOKEN, TOTAL_SHOTS } from "../lib/siege";
import type { KmsCheck } from "../lib/kms";
import { verifyMatch } from "../lib/verify";
import { mulberry32 } from "../scene/util";
import { useGame } from "../state/store";
import { syncNow } from "../state/sync";
import { useSiege } from "../web3/SiegeProvider";
import { useMatchActions } from "./pages/actions";
import { errText, publicOutcome } from "./common";
import { requestBalanceRefresh } from "./TopBar";

const ZERO = "0x0000000000000000000000000000000000000000";
const STEP = 0.28;
/** How long the big centred result holds before it docks into the side panel. */
const MOMENT_MS = 3600;

type Truth = NonNullable<ReturnType<typeof useGame.getState>["truth"]>;

function useCountUp(target: number, ms = 1400, delay = 250) {
  const [v, setV] = useState(0);
  useEffect(() => {
    let raf = 0;
    const t0 = performance.now() + delay;
    const tick = (t: number) => {
      const k = Math.min(1, Math.max(0, (t - t0) / ms));
      setV(Math.round(target * (1 - Math.pow(1 - k, 3))));
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, ms, delay]);
  return v;
}

const COINS = (() => {
  const r = mulberry32(0xc01a);
  return Array.from({ length: 42 }, () => ({ left: r() * 100, delay: r() * 1.8, dur: 1.8 + r() * 1.6, size: 16 + r() * 12 }));
})();

function Coins() {
  return (
    <div className="coins" aria-hidden="true">
      {COINS.map((c, i) => (
        <span key={i} className="coin" style={{ left: `${c.left}%`, width: c.size, height: c.size, animationDelay: `${c.delay}s`, animationDuration: `${c.dur}s` }} />
      ))}
    </div>
  );
}

/** How a player is named in a sentence, from the viewer's point of view. */
interface Name {
  subj: string;
  obj: string;
  poss: string;
  /** Short label for the shot list. */
  tag: string;
}

function namesFor(m: MatchView, me: number): [Name, Name] {
  return ([0, 1] as const).map((seat): Name => {
    if (seat === me) return { subj: "You", obj: "you", poss: "Your", tag: "You" };
    if (m.vsBot && seat === 1) return { subj: "The bot", obj: "the bot", poss: "The bot's", tag: "Bot" };
    if (me >= 0) return { subj: "Your rival", obj: "your rival", poss: "Your rival's", tag: "Rival" };
    const c = ["Red", "Blue"][seat];
    return { subj: c, obj: c, poss: `${c}'s`, tag: c };
  }) as [Name, Name];
}

const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"}`;

interface Result {
  word: string;
  tone: "win" | "lose" | "draw";
  sentence: string;
  reward: string;
  winnerSeat: number;
  me: number;
  names: [Name, Name];
}

/** The outcome in plain words: who won, and the one thing that decided it. */
function describe(m: MatchView, shots: ShotView[], truth: Truth | undefined, account: string | undefined): Result {
  const me = seatOf(m, account as `0x${string}` | undefined);
  const winnerSeat = m.winner !== ZERO ? seatOf(m, m.winner) : -1;
  const names = namesFor(m, me);
  const tie = m.endReason === EndReason.Tie;
  const obj = OBJECTS[m.objectType % OBJECTS.length];

  const word = tie ? "DRAW" : me >= 0 ? (winnerSeat === me ? "VICTORY" : "DEFEAT") : `${winnerSeat < 0 ? "NOBODY" : ["RED", "BLUE"][winnerSeat]} WINS`;
  const tone: Result["tone"] = tie ? "draw" : me >= 0 && winnerSeat !== me ? "lose" : "win";
  // seat indices as plain numbers (-1 = no winner, e.g. a tie)
  const ws: number = winnerSeat < 0 ? 0 : winnerSeat;
  const W = names[ws];
  const L = names[1 - ws];

  let sentence: string;
  switch (m.endReason) {
    case EndReason.Destroyed: {
      // the winner's destroying shot; with a reply rule there can be two destroys (closer one wins)
      const k = shots.findIndex((s) => s.destroyed && seatOf(m, s.shooter) === winnerSeat);
      const shooter = k >= 0 ? seatOf(m, shots[k].shooter) : winnerSeat;
      const nth = k >= 0 ? shots.slice(0, k + 1).filter((s) => s.shooter.toLowerCase() === shots[k].shooter.toLowerCase()).length : 0;
      const p = k >= 0 ? truth?.powers[k] : null;
      const who = shooter < 0 ? W : names[shooter as number];
      const other = shots.findIndex((s) => s.destroyed && seatOf(m, s.shooter) !== winnerSeat);
      const q = other >= 0 ? truth?.powers[other] : null;
      const reply = k >= 0 && k % 2 === 0 ? shots[k + 1] : undefined;
      sentence = `${who.poss} ${nth ? `${ordinal(nth)} ` : ""}rocket ${p ? `hit with ${fmtN(p)} power and ` : ""}brought the ${obj} down`;
      if (other >= 0)
        sentence += `. ${L.subj === "You" ? "You" : L.subj} broke it too${q ? ` at ${fmtN(q)}` : ""}, but ${W.subj === "You" ? "yours" : W.poss.toLowerCase()} was closer to the defense.`;
      else if (reply?.timedOut) sentence += `; ${L.subj === "You" ? "you" : L.obj} let the reply shot time out.`;
      else if (reply) sentence += `; ${L.poss.toLowerCase()} reply shot didn't.`;
      else sentence += ".";
      break;
    }
    case EndReason.Points: {
      const lead = `The ${obj} survived all ${TOTAL_SHOTS} rockets.`;
      sentence = truth
        ? `${lead} ${W.subj} outscored ${L.obj}, ${truth.scores[ws]} to ${truth.scores[1 - ws]}.`
        : `${lead} ${W.subj} ${W.subj === "You" ? "were" : "was"} closer overall.`;
      break;
    }
    case EndReason.Tie: {
      const k = shots.findIndex((s) => s.destroyed);
      const p = k >= 0 ? truth?.powers[k] : null;
      sentence =
        k >= 0
          ? `Both rockets brought the ${obj} down with exactly the same power${p ? ` (${fmtN(p)})` : ""}, so it's a draw.`
          : `The ${obj} survived all ${TOTAL_SHOTS} rockets and ${me >= 0 ? "you both" : "both sides"} scored ${truth ? truth.scores[0] : "the same"}.`;
      break;
    }
    case EndReason.Forfeit:
      sentence = `${L.subj} missed two turns in a row, so ${W.subj === "You" ? "the match is yours" : `the match went to ${W.obj}`}.`;
      break;
    default:
      sentence = "The match has ended.";
  }

  let reward: string;
  if (m.stake === 0n) reward = m.vsBot ? "Free match vs the FHE bot" : "Free match";
  else if (tie) reward = `${formatToken(m.stake)} ${TOKEN} returned to each player`;
  else if (me >= 0) reward = winnerSeat === me ? `+${formatToken(m.stake * 2n)} ${TOKEN}` : `−${formatToken(m.stake)} ${TOKEN} stake`;
  else reward = `${W.subj} takes ${formatToken(m.stake * 2n)} ${TOKEN}`;

  return { word, tone, sentence, reward, winnerSeat, me, names };
}

/** The viewer's attempt that came closest to the destroy window, said plainly. */
function closestAttempt(m: MatchView, shots: ShotView[], truth: Truth, me: number): string | null {
  if (me < 0) return null;
  const D = truth.defense;
  const hi = Math.floor((D * WINDOW_PCT) / 100);
  let best: { p: number; miss: number } | null = null;
  shots.forEach((s, i) => {
    const p = truth.powers[i];
    if (s.timedOut || p === null || seatOf(m, s.shooter) !== me) return;
    const miss = p < D ? D - p : p > hi ? p - hi : 0;
    if (!best || miss < best.miss) best = { p, miss };
  });
  if (!best) return null;
  const { p, miss } = best as { p: number; miss: number };
  if (miss === 0) return null; // they landed it
  return p < D
    ? `Your closest rocket was ${fmtN(p)}: ${Math.round((p / D) * 100)}% of the defense, ${fmtN(miss)} short.`
    : `Your closest rocket was ${fmtN(p)}: ${fmtN(miss)} past the top of the window.`;
}

/** End of match: a big centred result that docks into a side panel telling the story of every shot. */
export function TruthReveal() {
  const { account } = useSiege();
  const m = useGame((s) => s.match);
  const shots = useGame((s) => s.shots);
  const truth = useGame((s) => s.truth);
  const [docked, setDocked] = useState(false);
  const played = useRef<bigint | undefined>(undefined);
  const res = m ? describe(m, shots, truth, account) : null;

  useEffect(() => {
    const t = setTimeout(() => setDocked(true), MOMENT_MS);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    if (!m || !res || played.current === m.id) return;
    played.current = m.id;
    if (res.tone === "win") sfx.fanfare();
    else if (res.tone === "lose") sfx.defeat();
    else sfx.draw();
    requestBalanceRefresh();
  }, [m, res]);

  if (!m || !res) return null;
  return (
    <>
      {res.tone === "win" && res.me >= 0 && <Coins />}
      {!docked ? <ResultMoment res={res} onSkip={() => setDocked(true)} /> : <ResultPanel res={res} truth={truth} />}
    </>
  );
}

function ResultMoment({ res, onSkip }: { res: Result; onSkip: () => void }) {
  return (
    <div className={`result-moment ${res.tone}`} onClick={onSkip} role="status" aria-live="assertive">
      <div className="rm-stack">
        <div className="rm-word">{res.word}</div>
        <p className="rm-sentence">{res.sentence}</p>
        <div className="rm-reward">{res.reward}</div>
        <div className="rm-skip">Click to see every shot</div>
      </div>
    </div>
  );
}

function ResultPanel({ res, truth }: { res: Result; truth: Truth | undefined }) {
  const { client, account } = useSiege();
  const m = useGame((s) => s.match)!;
  const shots = useGame((s) => s.shots);
  const toast = useGame((s) => s.toast);
  const leave = useGame((s) => s.leaveMatch);
  const { bot, busy } = useMatchActions();
  const [anchoring, setAnchoring] = useState(false);
  const [showVerify, setShowVerify] = useState(false);
  const check = useMemo(() => (truth ? verifyMatch(m, shots, truth) : null), [m, shots, truth]);
  const D = useCountUp(truth?.defense ?? 0);
  const obj = OBJECTS[m.objectType % OBJECTS.length];

  const playAgain = () => {
    sfx.click();
    if (m.vsBot && res.me === 0) {
      bot();
      return;
    }
    const g = useGame.getState();
    g.go("play");
    useGame.setState({ quick: true });
  };

  return (
    <div className="truth">
      <div className="truth-hero-wrap">
        <div className={`truth-hero ${res.tone}`}>
          <div className="rs-word">{res.word}</div>
          <p>{res.sentence}</p>
          <div className="payout">{res.reward}</div>
          <div className="actions rs-actions">
            <button className={`btn skewed ${res.tone === "win" ? "ink-solid" : "primary"}`} onClick={playAgain} disabled={!!busy}>
              <span>{busy ? "Starting…" : "Play again"}</span>
            </button>
            <button className="btn ghost" onClick={leave}>
              Lobby
            </button>
          </div>
        </div>
      </div>

      {!truth ? (
        <div className="truth-defense pending">
          <span className="spin" aria-hidden="true" />
          <div>
            <div className="td-lbl">Revealing the hidden numbers</div>
            <div className="td-win">The defense and every rocket's power are being decrypted.</div>
          </div>
        </div>
      ) : (
        <>
          <div className="truth-defense">
            <div>
              <div className="td-lbl">The hidden defense was</div>
              <div className="td-win">
                Any rocket from {fmtN(truth.defense)} to {fmtN(Math.floor((truth.defense * WINDOW_PCT) / 100))} would have brought the {obj} down.
              </div>
            </div>
            <span className="num">{fmtN(D)}</span>
          </div>

          <ShotStory res={res} truth={truth} />

          {(m.endReason === EndReason.Points || m.endReason === EndReason.Tie) && (
            <div className="plate-shell">
              <div className="plate-frame wing-l">
                <div className="plate-body truth-block">
                  <h3>Final score</h3>
                  <div className="scores">
                    {([0, 1] as const).map((seat) => (
                      <div key={seat} className={`score seat${seat} ${seat === res.winnerSeat ? "lead" : ""}`}>
                        <b>{truth.scores[seat]}</b>
                        <span>{res.names[seat].tag}</span>
                      </div>
                    ))}
                  </div>
                  <p className="muted rs-note">Everyone starts at 100. Short hits add more the closer they land; a village hit cuts the score.</p>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {showVerify && check && <VerifyTable check={check} kms={truth?.kms} />}

      <div className="plate-shell">
        <div className="plate-frame">
          <div className="plate-body" style={{ padding: "12px 18px" }}>
            <div className="rs-links">
              {check && (
                <button className="linkish" onClick={() => setShowVerify((v) => !v)}>
                  {showVerify ? "Hide the math" : check.ok ? "✓ Check the math" : "✕ Check the math"}
                </button>
              )}
              {client?.account && !m.truthRecorded && truth && (
                <button
                  className="linkish"
                  disabled={anchoring}
                  onClick={async () => {
                    setAnchoring(true);
                    try {
                      await client.recordTruth(m, shots);
                      toast("success", "The revealed numbers are now stored on-chain with KMS proofs.");
                      syncNow.current();
                    } catch (e) {
                      toast("error", errText(e));
                    } finally {
                      setAnchoring(false);
                    }
                  }}
                >
                  {anchoring ? "Saving…" : "Save the reveal on-chain"}
                </button>
              )}
              {m.truthRecorded && <span className="chip">✓ Saved on-chain</span>}
              {EXPLORER && account && (
                <a className="linkish" href={`${EXPLORER}/address/${ADDRESSES?.game ?? ""}`} target="_blank" rel="noreferrer">
                  Contract ↗
                </a>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Every rocket in order, measured against the revealed defense. */
function ShotStory({ res, truth }: { res: Result; truth: Truth }) {
  const m = useGame((s) => s.match)!;
  const shots = useGame((s) => s.shots);
  const maxPower = Math.max(0, ...truth.powers.map((p) => p ?? 0));
  const scale = Math.max(truth.defense * 1.4, maxPower * 1.06, 1);
  const x = (v: number) => `${(v / scale) * 100}%`;
  const hi = Math.floor((truth.defense * WINDOW_PCT) / 100);
  const closest = closestAttempt(m, shots, truth, res.me);

  return (
    <div className="plate-shell">
      <div className="plate-frame">
        <div className="plate-body truth-block">
          <h3>
            Every rocket <span className="sub">power vs the hidden defense</span>
          </h3>
          <div className="chart">
            <div className="window" style={{ left: `calc(52px + 8px + (100% - 60px) * ${truth.defense / scale})`, width: `calc((100% - 60px) * ${(hi - truth.defense) / scale})` }} />
            <div className="lbl" style={{ left: `calc(52px + 8px + (100% - 60px) * ${truth.defense / scale})` }}>
              {fmtN(truth.defense)}
            </div>
            <div className="bars">
              {shots.map((s, i) => {
                const seat = seatOf(m, s.shooter) as 0 | 1;
                const p = truth.powers[i];
                const o = publicOutcome(s);
                const pct = p !== null ? Math.round((p / truth.defense) * 100) : 0;
                const note =
                  o === "burned"
                    ? "missed the turn"
                    : o === "kill"
                      ? `★ ${fmtN(p ?? 0)} · destroyed`
                      : o === "overshot"
                        ? `${fmtN(p ?? 0)} · overshot`
                        : `${fmtN(p ?? 0)} · ${pct}%`;
                const ghost = o === "burned";
                return (
                  <div key={i} className={`barrow seat${seat} ${o}`} style={{ animationDelay: `${0.28 + i * STEP}s` }}>
                    <span className="who">
                      <span className={`dot seat${seat}`} style={{ width: 6, height: 6 }} />
                      {res.names[seat].tag}
                    </span>
                    <div className="track">
                      {!ghost && <div className="fill" style={{ width: x(p ?? 0), animationDelay: `${0.28 + i * STEP}s` }} />}
                      <span className={`note ${!ghost && (p ?? 0) / scale > 0.55 ? "inside" : ""}`} style={{ left: ghost ? "0%" : x(p ?? 0) }}>
                        {note}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          <p className="muted rs-note">
            The yellow band is the window that destroys it: 100–115% of the defense. Below it the target holds; above it the rocket flies on into the
            village.
            {m.endReason === EndReason.Destroyed && " A destroy decides the match once the rival has had their reply shot, so scores didn't count."}
          </p>
          {closest && <p className="rs-closest">{closest}</p>}
        </div>
      </div>
    </div>
  );
}

function VerifyTable({ check, kms }: { check: NonNullable<ReturnType<typeof verifyMatch>>; kms: KmsCheck | undefined }) {
  return (
    <div className="plate-shell">
      <div className="plate-frame notched">
        <div className="plate-body truth-block verify">
          <h3>
            {check.ok ? "✓ The math checks out" : "✕ Mismatch"} <span className="sub">{check.ok ? "recomputed here, matches the chain" : "please report this"}</span>
          </h3>
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Power</th>
                <th>Hint</th>
                <th>Outcome</th>
                <th>Red / Blue</th>
              </tr>
            </thead>
            <tbody>
              {check.shots.map((c) => (
                <tr key={c.index}>
                  <td>
                    <span className={`dot seat${c.seat}`} style={{ width: 6, height: 6 }} /> {c.index + 1}
                  </td>
                  <td className="mono">{c.power === null ? "timeout" : fmtN(c.power)}</td>
                  <td className={!c.hint || c.hint.ok ? "ok" : "bad"}>{c.hint ? HINT_INFO[c.hint.expected].label : "—"}</td>
                  <td className={c.destroyed.ok && c.overshot.ok ? "ok" : "bad"}>{c.destroyed.expected ? "destroy" : c.overshot.expected ? "overshot" : "short"}</td>
                  <td className="mono">
                    {c.scores[0]} / {c.scores[1]}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="kv">
            <span>Final scores</span>
            <b className={check.scores.ok ? "ok" : "bad"}>
              {check.scores.expected[0]} / {check.scores.expected[1]} {check.scores.ok ? "✓ matches" : `✕ chain ${check.scores.revealed.join("/")}`}
            </b>
          </div>
          <div className="kv">
            <span>Payout</span>
            <b className={check.winner.ok ? "ok" : "bad"}>{check.winner.ok ? "✓ verified" : "✕ unexpected"}</b>
          </div>
          {kms && (
            <div className="kv" title="The decrypted numbers above carry Zama's KMS threshold signatures; this browser recovered each signer and matched it against the live KMSVerifier set.">
              <span>Zama KMS signatures</span>
              <b className={kms.ok ? "ok" : "bad"}>
                {kms.ok ? "✓" : "✕"} {kms.valid} of {kms.total} nodes signed · {kms.threshold} needed
              </b>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
