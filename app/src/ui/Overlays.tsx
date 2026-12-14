import { useEffect, useState } from "react";
import { sfx } from "../audio/sfx";
import { EndReason, EndReasonName, formatToken, HINT_INFO, seatOf, Status, TOKEN } from "../lib/siege";
import { fmtN } from "../lib/intel";
import { useGame } from "../state/store";
import { syncNow } from "../state/sync";
import { useSiege } from "../web3/SiegeProvider";
import { EXPLORER, NETWORK } from "../config";
import { CoinCall, errText, Lock, seatLabel, short, useNow } from "./common";
import { requestBalanceRefresh } from "./TopBar";

export function VerdictOverlay() {
  const { account } = useSiege();
  const m = useGame((s) => s.match);
  const phase = useGame((s) => s.phase);
  const playing = useGame((s) => s.playing);
  const shots = useGame((s) => s.shots);
  if (!m || !playing) return null;
  const seat = seatOf(m, playing.shot.shooter);
  const who = seat >= 0 ? seatLabel(m, seat as 0 | 1, account) : "";
  const replier = seat >= 0 ? seatLabel(m, (1 - seat) as 0 | 1, account) : "";

  let big: { text: string; cls?: string } | null = null;
  let small: { text: string; spin?: boolean } | null = null;
  if (phase === "impact") {
    big = { text: "IMPACT" };
  } else if (phase === "verdict") {
    if (NETWORK === "sepolia") return <VerdictWait key={playing.index} />;
    small = { text: "Decrypting the public verdict (destroyed / overshot)", spin: true };
  } else if (phase === "standing") {
    big = { text: "TARGET HELD" };
    small = { text: "Power was below the hidden defense" };
  } else if (phase === "overshoot") {
    big = { text: "OVERSHOT!", cls: "bad" };
    small = { text: "Village collateral · score cut by 25%–50%" };
  } else if (phase === "breach") {
    big = { text: "BREACHED!", cls: "win" };
    small = { text: `${replier === "You" ? "You get" : `${replier} gets`} one reply shot · a closer destroy wins` };
  } else if (phase === "destroyed") {
    big = { text: "DESTROYED!", cls: "win" };
    if (playing.index % 2 === 1 && shots[playing.index - 1]?.destroyed) small = { text: "Both broke it · the shot closer to the defense wins" };
    else if (m.stake > 0n) small = { text: `${who === "You" ? "You take" : `${who} takes`} ${formatToken(m.stake * 2n)} ${TOKEN}` };
    else if (m.vsBot) small = { text: who === "You" ? "You beat the FHE bot!" : "Bot found the window first." };
  }
  if (!big && !small) return null;
  return (
    <div className="verdict" key={`${playing.index}-${phase}`} aria-live="assertive">
      {big && <div className={`big ${big.cls ?? ""}`}>{big.text}</div>}
      {small && (
        <div className="small">
          {small.spin && <span className="spin" />}
          {small.text}
        </div>
      )}
    </div>
  );
}

function VerdictWait() {
  const [start] = useState(() => Date.now());
  const now = useNow(250);
  const optimisticTx = useGame((s) => s.optimisticTx);
  const playing = useGame((s) => s.playing);
  const secs = Math.max(0, (now - start) / 1000);
  const txConfirmed = !playing?.optimistic || optimisticTx?.stage === "confirmed";
  const stage = !txConfirmed ? 0 : secs < 12 ? 1 : secs < 24 ? 2 : 3;
  const steps = [
    txConfirmed
      ? "Shot confirmed on Sepolia"
      : optimisticTx?.stage === "encrypting"
        ? "Encrypting power with Zama FHE"
        : optimisticTx?.stage === "signing"
          ? "Signing shot via 1-Click session"
          : "Confirming shot tx on Sepolia",
    "Zama coprocessors evaluating encrypted shot",
    "KMS threshold-decrypting verdict",
    "Verifying KMS proof on-chain",
  ];
  return (
    <div className="verdict" aria-live="polite">
      <div className="small verdict-wait">
        <span className="spin" />
        <div>
          <div>
            {txConfirmed ? "Decrypting verdict" : "Finalizing launch on-chain"} <span className="muted">{Math.floor(secs)}s</span>
            {optimisticTx?.txHash && EXPLORER && (
              <>
                {" · "}
                <a
                  href={`${EXPLORER}/tx/${optimisticTx.txHash}`}
                  target="_blank"
                  rel="noreferrer"
                  style={{ pointerEvents: "auto", color: "var(--yellow)", textDecoration: "underline" }}
                >
                  tx {short(optimisticTx.txHash, 3)} ↗
                </a>
              </>
            )}
          </div>
          <ol>
            {steps.map((text, i) => (
              <li key={i} className={i < stage ? "done" : i === stage ? "now" : ""}>
                {text}
              </li>
            ))}
          </ol>
          <div className="muted" style={{ fontSize: 10.5 }}>
            <Lock size={10} /> Power, short hints &amp; scores stay sealed
          </div>
        </div>
      </div>
    </div>
  );
}

/** Sculpted chalk intel crest with floating hex lock medallion breaking the top edge. */
export function HintStamp() {
  const { account } = useSiege();
  const m = useGame((s) => s.match);
  const stamp = useGame((s) => s.stamp);
  const shots = useGame((s) => s.shots);
  const hints = useGame((s) => s.hints);
  const powers = useGame((s) => s.myPowers);
  useEffect(() => {
    if (stamp !== undefined) sfx.stamp();
  }, [stamp]);
  if (!m || stamp === undefined) return null;
  const shot = shots[stamp];
  if (!shot) return null;
  const mine = !!account && shot.shooter.toLowerCase() === account.toLowerCase();
  const me = seatOf(m, account);
  if (mine) {
    const h = hints[stamp];
    return (
      <div className="stamp" aria-live="polite">
        <span className="stamp-hex" aria-hidden="true">
          <Lock size={16} />
        </span>
        <div className="inner">
          <span className="eyebrow">{shot.overshot ? "Village Hit · Power Sealed" : "Private Intel · Only You"}</span>
          {h === undefined && !shot.overshot ? (
            <>
              <div className="word" style={{ fontSize: 28 }}>
                DECRYPTING…
              </div>
              <p>Fetching your private hint</p>
            </>
          ) : (
            <>
              <div className={`word ${HINT_INFO[h ?? 3].tone}`}>{HINT_INFO[h ?? 3].label}</div>
              <p>
                Shot {powers[stamp] !== undefined ? <b className="mono">{fmtN(powers[stamp])}</b> : ""} was {HINT_INFO[h ?? 3].range}.
              </p>
            </>
          )}
        </div>
      </div>
    );
  }
  if (shot.overshot) {
    return (
      <div className="stamp" aria-live="polite">
        <span className="stamp-hex sealed-h" aria-hidden="true">
          <Lock size={16} />
        </span>
        <div className="inner sealed-stamp">
          <span className="eyebrow">{me === -1 ? "Village Collateral" : "Rival Overshot"}</span>
          <div className="word bad">VILLAGE HIT</div>
          <p>Over 115% of defense — score cut by 25%–50%, exact power stays sealed.</p>
        </div>
      </div>
    );
  }
  return (
    <div className="stamp" aria-live="polite">
      <span className="stamp-hex sealed-h" aria-hidden="true">
        <Lock size={16} />
      </span>
      <div className="inner sealed-stamp">
        <span className="eyebrow">{me === -1 ? "Shooter Intel" : "Rival Intel"}</span>
        <div className="word">CLASSIFIED</div>
        <p>{me === -1 ? "Only the shooter decrypted how close that hit was." : "They privately learned how close that was. You didn't."}</p>
      </div>
    </div>
  );
}

export function WaitingRoom() {
  const { client, account, wrongChain, session } = useSiege();
  const m = useGame((s) => s.match);
  const matchId = useGame((s) => s.matchId);
  const pendingPrompt = useGame((s) => s.pendingPrompt);
  const leave = useGame((s) => s.leaveMatch);
  const toast = useGame((s) => s.toast);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  if (!m)
    return (
      <div className="center">
        <div className="room">
          <div className="room-crown">Loading Match #{String(matchId)}</div>
          <div className="room-body">
            <p>Syncing encrypted match state from the chain…</p>
          </div>
        </div>
      </div>
    );

  const link = `${window.location.origin}${window.location.pathname}?match=${m.id}`;
  const me = seatOf(m, account);

  if (m.status === Status.Open) {
    const isCreator = me === 0;
    return (
      <div className="center">
        <div className="room">
          <div className="room-crown">{isCreator ? `Match #${m.id} · Awaiting Rival` : `Challenge #${m.id}`}</div>
          <div className="room-body">
            <p>
              {m.stake === 0n ? (
                <>
                  <b>Free duel</b> · no stake, pure skill
                </>
              ) : (
                <>
                  Stake <b>{formatToken(m.stake)} {TOKEN}</b> each · winner takes <b>{formatToken(m.stake * 2n)} {TOKEN}</b>
                </>
              )}
            </p>
            {isCreator ? (
              <>
                <div className="share">
                  <input className="input" readOnly value={link} onFocus={(e) => e.target.select()} aria-label="Share link" />
                  <button
                    className="btn sm primary"
                    onClick={() => {
                      navigator.clipboard?.writeText(link).then(
                        () => {
                          setCopied(true);
                          setTimeout(() => setCopied(false), 1500);
                        },
                        () => toast("error", "Couldn't copy link — select and copy it manually."),
                      );
                    }}
                  >
                    {copied ? "Copied" : "Copy Link"}
                  </button>
                </div>
                <button
                  className="btn sm ghost"
                  disabled={busy}
                  onClick={async () => {
                    if (!client) return;
                    setBusy(true);
                    try {
                      await client.cancelOpen(m.id);
                      toast("info", m.stake > 0n ? "Match cancelled: your stake was refunded." : "Match cancelled.");
                      requestBalanceRefresh();
                      leave();
                    } catch (e) {
                      toast("error", errText(e));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  {busy ? "Cancelling…" : m.stake > 0n ? "Cancel & Refund" : "Cancel"}
                </button>
              </>
            ) : (
              <>
              {account && <CoinCall />}
              <button
                className="btn primary skewed big"
                style={{ width: "100%" }}
                disabled={!account || busy}
                onClick={async () => {
                  if (!client) return;
                  sfx.unlock();
                  setBusy(true);
                  try {
                    const ses = await session.prepareForMatch();
                    const call = useGame.getState().coinCall;
                    if (ses) {
                      await client.joinMatchWithSession(m.id, call, ses, m.stake);
                      await session.refresh();
                    } else {
                      await client.joinMatch(m.id, call, m.stake);
                    }
                    requestBalanceRefresh();
                    syncNow.current();
                  } catch (e) {
                    toast("error", errText(e));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <span>
                  {!account ? (wrongChain ? "Switch Network" : "Connect Wallet") : busy ? "Joining…" : m.stake === 0n ? "Accept Free Duel ▶" : `Stake ${formatToken(m.stake)} ${TOKEN} & Join ▶`}
                </span>
              </button>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (m.status === Status.Funding)
    return (
      <div className="center">
        <div className="room">
          <div className="room-crown">{m.stake > 0n ? "Verifying Escrow · Flipping the Coin" : "Flipping the Coin"}</div>
          <div className="room-body">
            <p>
              {m.stake > 0n && "Both ERC-7984 transfers are encrypted; the contract checks under FHE that each stake cleared. "}A Zama
              coin, drawn encrypted on-chain after the joiner called {m.calledHeads ? "heads" : "tails"}, decides who opens. Nobody can
              read it until Zama's key service decrypts it, with a signature the contract checks.
            </p>
            {pendingPrompt ? (
              <button className="btn primary" onClick={pendingPrompt.retry}>
                {pendingPrompt.label}
              </button>
            ) : (
              <div className="verdict" style={{ position: "static", transform: "none" }}>
                <div className="small">
                  <span className="spin" />
                  {m.stake > 0n ? "Decrypting the escrow check and the coin…" : "Decrypting the coin…"}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    );

  if (m.status === Status.Cancelled)
    return (
      <div className="center">
        <div className="room">
          <div className="room-crown">Match Cancelled</div>
          <div className="room-body">
            <p>
              {m.endReason === EndReason.Unfunded
                ? "A stake didn't clear (insufficient encrypted balance). Any escrowed funds were refunded."
                : m.endReason === EndReason.Stalled
                  ? "Zama's network didn't return a public result for a full day, so the match was called off. Both stakes went back, and every sealed value of the match is now public."
                  : `Reason: ${EndReasonName[m.endReason]}.`}
            </p>
            <button className="btn primary" onClick={leave}>
              Back to Lobby
            </button>
          </div>
        </div>
      </div>
    );
  return null;
}

/**
 * Shown only if a public result has been missing for longer than RELAY_TIMEOUT (Zama's relayer or key
 * service down): anyone may then call the match off on-chain, which refunds both stakes.
 */
export function StalledNotice() {
  const { client } = useSiege();
  const m = useGame((s) => s.match);
  const toast = useGame((s) => s.toast);
  const [busy, setBusy] = useState(false);
  const now = useNow(30_000) / 1000;
  const waiting = m && (m.status === Status.Funding || m.status === Status.AwaitingReveal || m.status === Status.Finalizing);
  if (!m || !waiting || m.relayDeadline === 0n || now <= Number(m.relayDeadline)) return null;
  return (
    <div className="prompt-float">
      <span>Zama's network hasn't returned this result for over a day.</span>{" "}
      <button
        className="btn sm"
        disabled={busy || !client}
        onClick={async () => {
          if (!client) return;
          setBusy(true);
          try {
            await client.abortStuck(m.id);
            toast("success", "Match called off. Both stakes were refunded.");
          } catch (e) {
            toast("error", errText(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Calling off…" : "Call off & refund"}
      </button>
    </div>
  );
}
