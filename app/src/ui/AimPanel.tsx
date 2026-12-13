import { useEffect, useRef, useState } from "react";
import { sfx } from "../audio/sfx";
import { deduce, POWER_CAP, fmtN } from "../lib/intel";
import { seatOf, Status, type Hint } from "../lib/siege";
import { abortOptimisticShot, launchOptimisticShot } from "../state/director";
import { useGame, type ArmingStep } from "../state/store";
import { syncNow } from "../state/sync";
import { useSiege } from "../web3/SiegeProvider";
import { errText, Lock } from "./common";
import { Emblem } from "./Emblem";

const POWER_MIN = 1_000;
const clampInt = (v: number, lo: number, hi: number) => Math.round(Math.min(hi, Math.max(lo, v)));

function Arming({ step, oneClick }: { step: ArmingStep | undefined; oneClick: boolean }) {
  const order: ArmingStep[] = ["encrypting", "signing", "confirming"];
  const labels: Record<ArmingStep, string> = {
    encrypting: "Encrypting power with FHE",
    signing: oneClick ? "Signing via 1-Click session" : "Sign in your wallet — rocket launches immediately",
    confirming: "Broadcasting to chain",
  };
  const at = step ? order.indexOf(step) : 0;
  return (
    <div className="steps" aria-live="polite">
      {order.map((s, i) => (
        <div key={s} className={`step ${i < at ? "done" : i === at ? "now" : ""}`}>
          <i>{i < at ? "✓" : ""}</i>
          {labels[s]}
        </div>
      ))}
    </div>
  );
}

/** Flush-to-bottom sculpted trapezoid cockpit Fire Dock with concurrent optimistic launch. */
export function AimPanel() {
  const { client, account, session } = useSiege();
  const m = useGame((s) => s.match);
  const aim = useGame((s) => s.aim);
  const setAim = useGame((s) => s.setAim);
  const phase = useGame((s) => s.phase);
  const arming = useGame((s) => s.arming);
  const hints = useGame((s) => s.hints);
  const powers = useGame((s) => s.myPowers);
  const [text, setText] = useState(() => fmtN(aim.power));
  const inputRef = useRef<HTMLInputElement>(null);

  const known = Object.keys(hints)
    .map(Number)
    .filter((i) => powers[i] !== undefined)
    .map((i) => ({ power: powers[i], hint: hints[i] as Hint }));
  const b = deduce(known);

  useEffect(() => {
    if (document.activeElement !== inputRef.current) setText(fmtN(aim.power));
  }, [aim.power]);

  // Encrypt the power the player settles on while they still aim, so Fire skips the wait for the
  // encryption and Zama's input proof (seconds on Sepolia). Only the last settled value is kept.
  const canPrepare = !!client && !!m && m.status === Status.Active && seatOf(m, account) >= 0;
  useEffect(() => {
    if (!canPrepare || !client) return;
    const t = setTimeout(() => {
      try {
        client.preEncrypt(aim.power);
      } catch {
        /* no wallet yet: fire() encrypts as usual */
      }
    }, 700);
    return () => clearTimeout(t);
  }, [aim.power, canPrepare, client]);

  const commit = (v: number) => {
    const p = clampInt(v, POWER_MIN, POWER_CAP);
    setAim({ power: p });
    setText(fmtN(p));
    return p;
  };

  const nudge = (delta: number) => {
    sfx.tick();
    commit((Number(text.replace(/\D/g, "")) || aim.power) + delta);
  };

  async function fire() {
    const s = useGame.getState();
    if (!client || !m || !account || s.phase !== "idle") return;
    const power = commit(Number(text.replace(/\D/g, "")) || s.aim.power);
    sfx.unlock();
    sfx.click();
    const index = m.shotsFired;
    const matchId = m.id;
    const objectType = m.objectType;

    // Store our own typed power right away so private intel brackets know it immediately
    useGame.setState({ myPowers: { ...s.myPowers, [index]: power } });

    // Concurrency modeling:
    // - With 1-Click session active (zero wallet popups), ignite and launch the 3D rocket at t = 0 ms
    //   while FHE encryption, tx broadcast, block mining, and KMS run concurrently in the background!
    // - Without a session key (MetaMask must sign), wait only for wallet confirmation (`onSubmitted`),
    //   then IMMEDIATELY launch the rocket without blocking 15–30 s on Sepolia block mining!
    let launched = false;
    if (session.active) {
      launched = true;
      launchOptimisticShot(index, account, objectType, "encrypting");
    } else {
      useGame.setState({ phase: "arming", arming: "encrypting" });
    }

    try {
      await client.fire(
        matchId,
        power,
        (step) => {
          const cur = useGame.getState();
          if (cur.matchId !== matchId) return;
          if (launched) {
            useGame.setState({
              optimisticTx: cur.optimisticTx ? { ...cur.optimisticTx, stage: step } : { index, stage: step },
            });
          } else {
            useGame.setState({ arming: step });
          }
        },
        (hash) => {
          const cur = useGame.getState();
          if (cur.matchId !== matchId) return;
          if (!launched) {
            launched = true;
            launchOptimisticShot(index, account, objectType, "confirming", hash);
          } else {
            useGame.setState({
              optimisticTx: { index, stage: "confirming", txHash: hash },
            });
          }
        },
      );
      const cur = useGame.getState();
      if (cur.matchId === matchId) {
        useGame.setState({
          optimisticTx: cur.optimisticTx?.index === index ? { ...cur.optimisticTx, stage: "confirmed" } : cur.optimisticTx,
        });
        syncNow.current();
      }
    } catch (e) {
      const cur = useGame.getState();
      if (cur.matchId === matchId) {
        if (launched) {
          abortOptimisticShot(index);
        } else {
          useGame.setState({ phase: "idle", arming: undefined });
        }
        cur.toast("error", errText(e));
      }
    }
  }

  if (!m) return null;
  const armingNow = phase === "arming";

  return (
    <div className="aim">
      <div className="fire-dock-rim">
        <div className="fire-deck">
          {armingNow ? (
            <>
              <div className="ribbon-heading" style={{ marginBottom: 10 }}>
                <span>Arming · Power {fmtN(aim.power)}</span>
                <span className="sub">FHE SEALED</span>
              </div>
              <Arming step={arming} oneClick={session.active} />
            </>
          ) : (
            <form
              className="power-form"
              onSubmit={(e) => {
                e.preventDefault();
                void fire();
              }}
            >
              <label htmlFor="power" className="power-label">
                Charge
                <small>
                  <Lock size={10} /> {fmtN(POWER_MIN)}–{fmtN(POWER_CAP)}
                </small>
              </label>
              <div className="dial-group">
                <button type="button" className="dial-nudge" onClick={() => nudge(-1000)} title="Decrease by 1,000" aria-label="Decrease power by 1,000">
                  −
                </button>
                <input
                  id="power"
                  ref={inputRef}
                  className="power-input"
                  inputMode="numeric"
                  autoComplete="off"
                  spellCheck={false}
                  value={text}
                  onChange={(e) => {
                    const digits = e.target.value.replace(/\D/g, "").slice(0, 6);
                    setText(digits);
                    if (digits) setAim({ power: Math.min(POWER_CAP, Number(digits)) });
                  }}
                  onFocus={(e) => {
                    setText(String(aim.power));
                    requestAnimationFrame(() => e.target.select());
                  }}
                  onBlur={() => commit(Number(text.replace(/\D/g, "")) || aim.power)}
                  onKeyDown={(e) => {
                    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                    e.preventDefault();
                    const step = (e.shiftKey ? 100 : 1000) * (e.key === "ArrowUp" ? 1 : -1);
                    const p = clampInt((Number(text.replace(/\D/g, "")) || aim.power) + step, POWER_MIN, POWER_CAP);
                    setAim({ power: p });
                    setText(String(p));
                    sfx.tick();
                  }}
                />
                <button type="button" className="dial-nudge" onClick={() => nudge(1000)} title="Increase by 1,000" aria-label="Increase power by 1,000">
                  +
                </button>
              </div>
              <button type="submit" className="btn primary skewed fire-btn" disabled={!client}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <Emblem kind="rocket" size={18} />
                  FIRE
                </span>
              </button>
              <p className="aimnote">
                {known.length > 0 && b.lo <= b.hi ? (
                  <>
                    Private bracket <b>{fmtN(b.lo)}–{fmtN(b.hi)}</b> · hit 100–115% to destroy
                  </>
                ) : (
                  <>Defense 10k–100k · 100–115% destroys · &gt;115% hits village (-25%/-50%)</>
                )}
              </p>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

export function WaitBar() {
  const { account } = useSiege();
  const m = useGame((s) => s.match);
  const playing = useGame((s) => s.playing);
  const pendingPrompt = useGame((s) => s.pendingPrompt);
  if (pendingPrompt) {
    return (
      <div className="waitbar">
        <div className="waitbar-strip">
          <span>Wallet step paused:</span>
          <button className="btn sm primary" onClick={pendingPrompt.retry}>
            {pendingPrompt.label}
          </button>
        </div>
      </div>
    );
  }
  if (!m || playing || m.status !== Status.Active) return null;
  const me = seatOf(m, account);
  if (me === m.current) return null;
  return (
    <div className="waitbar">
      <div className="waitbar-strip">
        {me === -1
          ? "Spectating · short impacts remain sealed"
          : m.vsBot
            ? "FHE Bot is computing its encrypted shot…"
            : "Rival is choosing their encrypted power…"}
      </div>
    </div>
  );
}
