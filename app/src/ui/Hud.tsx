import { useState } from "react";
import { HINT_INFO, isReply, OBJECTS, seatOf, SHOTS_EACH, Status, TOTAL_SHOTS, type Hint } from "../lib/siege";
import { deduce, fmtN, DEFENSE_MAX, DEFENSE_MIN } from "../lib/intel";
import { useGame } from "../state/store";
import { syncNow } from "../state/sync";
import { useSiege } from "../web3/SiegeProvider";
import { errText, Lock, OUTCOME_GLYPH, OUTCOME_LABEL, publicOutcome, Sealed, seatLabel, ToneTag, useNow } from "./common";

export function TurnBanner() {
  const { client, account } = useSiege();
  const m = useGame((s) => s.match);
  const shots = useGame((s) => s.shots);
  const playing = useGame((s) => s.playing);
  const phase = useGame((s) => s.phase);
  const toast = useGame((s) => s.toast);
  const kms = useGame((s) => (s.playing ? s.verdicts[s.playing.index]?.kms : undefined));
  const now = useNow(500);
  const [claiming, setClaiming] = useState(false);
  if (!m) return null;
  const mySeat = seatOf(m, account);
  const playerShots = (seat: number) => shots.filter((s) => s.shooter.toLowerCase() === m.players[seat].toLowerCase()).length;

  let title = "";
  let meta = "";
  let mine = false;
  if (playing) {
    const seat = seatOf(m, playing.shot.shooter);
    const who = seat >= 0 ? seatLabel(m, seat as 0 | 1, account) : "?";
    title =
      phase === "verdict"
        ? "DECRYPTING VERDICT"
        : phase === "destroyed"
          ? "DESTROYED!"
          : phase === "breach"
            ? "BREACHED!"
          : phase === "overshoot"
            ? "OVERSHOT!"
            : phase === "standing"
              ? "TARGET HELD"
              : who === "You"
                ? "YOUR ROCKET"
                : `${who.toUpperCase()}'S ROCKET`;
    const replier = seat >= 0 ? seatLabel(m, (1 - seat) as 0 | 1, account) : "?";
    meta =
      phase === "breach"
        ? `${replier === "You" ? "YOU GET" : `${replier.toUpperCase()} GETS`} ONE REPLY SHOT`
        : `SHOT ${playing.index + 1} / ${TOTAL_SHOTS}` +
          (kms?.ok && (phase === "destroyed" || phase === "overshoot" || phase === "standing") ? ` · ${kms.valid} OF ${kms.total} KMS NODES SIGNED ✓` : "");
  } else if (m.status === Status.Active) {
    mine = mySeat === m.current;
    const who = seatLabel(m, m.current as 0 | 1, account);
    const reply = isReply(shots, m.shotsFired);
    title = reply
      ? mine
        ? "YOUR REPLY SHOT"
        : `${mySeat === -1 || who === "Bot" ? who.toUpperCase() : "RIVAL"}'S REPLY`
      : mine
        ? "YOUR SHOT"
        : mySeat === -1 || who === "Bot"
          ? `${who.toUpperCase()}'S TURN`
          : "RIVAL'S TURN";
    const opener = seatLabel(m, m.opener as 0 | 1, account);
    meta = reply
      ? "BREACHED · DESTROY IT CLOSER TO WIN"
      : m.shotsFired === 0 && !m.vsBot
        ? `COIN: ${m.coinHeads ? "HEADS" : "TAILS"} · ${opener === "You" ? "YOU OPEN" : `${opener.toUpperCase()} OPENS`}`
        : `${mine ? "YOUR" : "THEIR"} SHOT ${playerShots(m.current) + 1} / ${SHOTS_EACH}`;
  } else if (m.status === Status.AwaitingReveal) {
    title = "DECRYPTING VERDICT";
    meta = "ZAMA PUBLIC DECRYPTION";
  } else if (m.status === Status.Finalizing) {
    title = "COMPARING SEALED SCORES";
    meta = "ENCRYPTED COMPARISON";
  } else if (m.status === Status.Settled) {
    title = "MATCH OVER";
    meta = `${OBJECTS[m.objectType]} · #${m.id}`;
  } else return null;

  const deadline = Number(m.turnDeadline) * 1000;
  const left = Math.max(0, deadline - now);
  const showTimer = m.status === Status.Active && !playing && !m.vsBot;
  const canClaim = showTimer && mySeat >= 0 && mySeat !== m.current && left === 0;

  return (
    <div className="banner-wrap">
      <div className={`banner ${mine ? "is-mine" : ""}`} role="status">
        <div>
          <div className="title">{title}</div>
          <div className="meta">{meta}</div>
        </div>
        {showTimer && (
          <span className={`timer ${left < 30_000 ? "low" : ""}`} title="Turn timer — opponent can skip an idle turn">
            {Math.floor(left / 60000)}:{String(Math.floor((left % 60000) / 1000)).padStart(2, "0")}
          </span>
        )}
        {canClaim && (
          <button
            className="btn sm ink-solid"
            disabled={claiming}
            onClick={async () => {
              if (!client) return;
              setClaiming(true);
              try {
                await client.claimTimeout(m.id);
                toast("info", "Timeout claimed — their turn is skipped. Two in a row forfeits.");
                syncNow.current();
              } catch (e) {
                toast("error", errText(e));
              } finally {
                setClaiming(false);
              }
            }}
          >
            {claiming ? "Claiming…" : "Claim timeout"}
          </button>
        )}
      </div>
    </div>
  );
}

/** Slanted Overwatch-style team battery wings + hexagonal lock badge. */
export function PlayersCard() {
  const { account } = useSiege();
  const m = useGame((s) => s.match);
  const shots = useGame((s) => s.shots);
  const animated = useGame((s) => s.animated);
  const playing = useGame((s) => s.playing);
  if (!m) return null;
  return (
    <>
      {([0, 1] as const).map((seat) => {
        const addr = m.players[seat];
        const mineShots = shots.map((s, i) => ({ s, i })).filter(({ s }) => s.shooter.toLowerCase() === addr.toLowerCase());
        const on = !playing && m.status === Status.Active && m.current === seat;
        const label = seatLabel(m, seat, account);
        const tag = label === "You" ? "YOU" : label === "Rival" ? "RIVAL" : label === "Bot" ? "BOT" : null;
        return (
          <div key={seat} className={`sb-rail seat${seat} ${on ? "on" : ""}`} title={addr}>
            <div className="sb-name">
              {tag ? ["Red", "Blue"][seat] : label}
              {tag && <em>{tag}</em>}
              {m.strikes[seat] > 0 && (
                <b className="strike" title={`${m.strikes[seat]} timeout strike — two in a row forfeits`}>
                  !
                </b>
              )}
            </div>
            <div className="pips" aria-label={`${label} shots`}>
              {Array.from({ length: SHOTS_EACH }, (_, k) => {
                const entry = mineShots[k];
                if (entry && entry.i < animated) {
                  const o = publicOutcome(entry.s);
                  return (
                    <span key={k} className={`pip done ${o}`} title={`Shot ${entry.i + 1}: ${OUTCOME_LABEL[o]}`}>
                      {OUTCOME_GLYPH[o]}
                    </span>
                  );
                }
                const next = on && k === mineShots.length;
                return <span key={k} className={`pip ${next ? "next" : ""}`} />;
              })}
            </div>
            <span className="lockchip" title={`Encrypted score handle: ${m.scores[seat]}`}>
              <Lock size={11} />
            </span>
          </div>
        );
      })}
      <div className="sb-foot">
        <Lock size={10} /> SCORES SEALED · #{String(m.id)}
      </div>
    </>
  );
}

/** Sculpted notched target optics visor & private rangefinder bracket. */
export function ObjectCard() {
  const { account } = useSiege();
  const m = useGame((s) => s.match);
  const shots = useGame((s) => s.shots);
  const animated = useGame((s) => s.animated);
  const hints = useGame((s) => s.hints);
  const powers = useGame((s) => s.myPowers);
  if (!m) return null;
  const me = seatOf(m, account);
  const mine = shots
    .map((s, i) => ({ s, i }))
    .filter(({ s, i }) => me >= 0 && i < animated && s.shooter.toLowerCase() === account!.toLowerCase());
  const known = mine.filter(({ i }) => hints[i] !== undefined && powers[i] !== undefined).map(({ i }) => ({ power: powers[i], hint: hints[i] as Hint }));
  const b = deduce(known);
  const span = DEFENSE_MAX - DEFENSE_MIN;
  return (
    <div className="plate-shell">
      <div className="plate-frame wing-l">
        <div className="plate-body optics-body">
          <div className="obj-head">
            <div className="objname">{OBJECTS[m.objectType]}</div>
            <Sealed handle={m.defense} label="defense" />
          </div>
          {me >= 0 && (
            <div className="bracket">
              <div className="bar" aria-hidden="true">
                <i style={{ left: `${((b.lo - DEFENSE_MIN) / span) * 100}%`, width: `${Math.max(1.5, ((b.hi - b.lo) / span) * 100)}%` }} />
              </div>
              <div className="ticks">
                <span>10K</span>
                <span>55K</span>
                <span>100K</span>
              </div>
              <p>
                {known.length === 0 ? (
                  <span className="muted">Land a hit to narrow your private bracket.</span>
                ) : b.lo > b.hi ? (
                  <span className="muted">Readings conflict — check shots.</span>
                ) : (
                  <>
                    Bracket: <b className="mono">{fmtN(b.lo)}</b> – <b className="mono">{fmtN(b.hi)}</b>
                  </>
                )}
              </p>
              {mine.length > 0 && (
                <div className="intel-list">
                  {mine.map(({ s, i }) => {
                    const o = publicOutcome(s);
                    return (
                      <div className="intel" key={i} title={hints[i] !== undefined ? HINT_INFO[hints[i]].range : OUTCOME_LABEL[o]}>
                        <span className="n">#{i + 1}</span>
                        <span className="p">{s.timedOut ? "—" : powers[i] !== undefined ? fmtN(powers[i]) : "…"}</span>
                        {o === "hit" ? (
                          <ToneTag hint={hints[i]} />
                        ) : (
                          <span className={`tone ${o === "overshot" ? "bad" : o === "kill" ? "win" : "none"}`}>
                            {o === "overshot" ? "Overshot" : o === "kill" ? "Destroyed" : OUTCOME_LABEL[o]}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
          <div className="obj-foot">
            DESTROY <b>100–115%</b>{me >= 0 ? " · INTEL PRIVATE" : ""}
          </div>
        </div>
      </div>
    </div>
  );
}
