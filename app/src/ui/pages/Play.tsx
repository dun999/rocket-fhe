import { useEffect, useRef, useState } from "react";
import { sfx } from "../../audio/sfx";
import { formatToken, stakeLabel, TOKEN } from "../../lib/siege";
import { useGame } from "../../state/store";
import { formatEthShort } from "../../web3/session";
import { useSiege } from "../../web3/SiegeProvider";
import { Lock } from "../common";
import { Emblem } from "../Emblem";
import { DEFAULT_TIERS, useLobbyData, useLobbyLists } from "../lobbyData";
import { ConnectButton } from "../TopBar";
import { useMatchActions } from "./actions";

/** Clean, uncluttered title screen over the full-bleed 3D battlefield. */
export function PlayPage() {
  const { account } = useSiege();
  const { mine } = useLobbyLists(account);
  const setQuick = (quick: boolean) => useGame.setState({ quick });
  const quick = useGame((s) => s.quick);
  const openMatch = useGame((s) => s.openMatch);

  return (
    <div className="play-stage">
      <section className="title-lockup">
        <div className="title-ribbon">
          <Lock size={11} />
          Zama FHEVM · Confidential Duel
        </div>

        <h1 className="title-wordmark">
          ROCKET<span>!</span>
        </h1>

        <p className="title-sub">
          Hidden defense. Sealed shot power. Bring it down before your rival does.
        </p>

        <div className="title-cta-row">
          <button
            className="play-trigger"
            onClick={() => {
              sfx.unlock();
              sfx.click();
              setQuick(true);
            }}
          >
            <span className="play-trigger-in">
              <span className="play-trigger-badge">
                <Emblem kind="rocket" size={18} />
              </span>
              <span className="play-trigger-label">Play Now</span>
              <span className="play-trigger-arrow">▶</span>
            </span>
          </button>

          {account && mine.length > 0 && (
            <div className="title-resume">
              {mine.slice(0, 3).map((m) => (
                <button key={String(m.id)} className="linkish" onClick={() => openMatch(m.id)}>
                  RESUME #{String(m.id)}
                </button>
              ))}
            </div>
          )}
        </div>

        <p className="title-disclaimer">
          This project is not audited, endorsed or operated by Zama. Use at your own risk.
        </p>
      </section>

      {quick && <QuickMatch onClose={() => setQuick(false)} />}
    </div>
  );
}

function QuickMatch({ onClose }: { onClose: () => void }) {
  const { account, devIndex, wrongChain, session } = useSiege();
  const tiers = useLobbyData((s) => s.tiers);
  const { open, mine } = useLobbyLists(account);
  const [mode, setMode] = useState<"bot" | "pvp">("bot");
  const [tier, setTier] = useState(0);
  const { busy, create, quick, bot, ready } = useMatchActions();
  const openMatch = useGame((s) => s.openMatch);
  const ref = useRef<HTMLDivElement>(null);
  const list = tiers.length ? tiers : DEFAULT_TIERS;
  const stake = list[tier];
  const waiting = open.filter((m) => m.stake === stake).length;
  const at = stake === 0n ? "for a free match" : `at ${stakeLabel(stake)}`;

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const key = (e: KeyboardEvent) => e.key === "Escape" && !busy && onClose();
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      prev?.focus?.();
    };
  }, [onClose, busy]);

  return (
    <div className="sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="deploy-pod" role="dialog" aria-modal="true" aria-labelledby="qm-title" tabIndex={-1} ref={ref}>
        <div className="deploy-crown-hex" aria-hidden="true">
          <Emblem kind="rocket" size={22} />
        </div>
        <div className="deploy-crown">
          <h3 id="qm-title">Deploy Match</h3>
          <button className="sheet-x" onClick={onClose} aria-label="Close" disabled={!!busy}>
            ×
          </button>
        </div>

        <div className="deploy-hull">
          <div className="qm-modes" role="tablist" aria-label="Opponent">
            <button role="tab" aria-selected={mode === "bot"} className="qm-mode" onClick={() => (sfx.click(), setMode("bot"))}>
              <span className="qm-mode-icon">
                <Emblem kind="bot" size={20} />
              </span>
              <span className="qm-mode-txt">
                <b>vs FHE Bot</b>
                <span>free · instant</span>
              </span>
            </button>
            <button role="tab" aria-selected={mode === "pvp"} className="qm-mode" onClick={() => (sfx.click(), setMode("pvp"))}>
              <span className="qm-mode-icon">
                <Emblem kind="flag" size={20} />
              </span>
              <span className="qm-mode-txt">
                <b>vs Player</b>
                <span>free or staked</span>
              </span>
            </button>
          </div>

          {!account ? (
            <div className="qm-connect">
              <p>
                {wrongChain
                  ? "Your wallet is on another network. Switch to the game network to deploy."
                  : "Connect a wallet to launch. Bot and free matches need no tokens, just a little Sepolia ETH for gas. For staked matches, get 1,000 cUSDC (Zama's confidential USDC) from the top bar."}
              </p>
              <div className="qm-actions">
                <ConnectButton big />
              </div>
            </div>
          ) : mode === "bot" ? (
            <>
              <div className="qm-status">
                <Emblem kind="lock" size={15} />
                <span>
                  Your rival is the smart contract itself — it aims using only its own <b>encrypted</b> hints, so even the bot never
                  reads a plaintext number. 3 shots each, free to play.
                </span>
              </div>
              <div className="qm-actions">
                <button className="btn primary skewed big" disabled={!ready || !!busy} onClick={bot}>
                  <span>{busy === "bot" ? "Preparing range…" : "Launch vs FHE Bot ▶"}</span>
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="qm-label">Stake Tier · Winner takes pot</div>
              <div className="stake-strip" role="radiogroup" aria-label="Stake">
                {list.map((t, i) => {
                  const n = open.filter((m) => m.stake === t).length;
                  return (
                    <button key={i} role="radio" aria-checked={tier === i} className={`stake-tier${t === 0n ? " free" : ""}`} onClick={() => (sfx.click(), setTier(i))}>
                      <b>{t === 0n ? "FREE" : formatToken(t)}</b>
                      <span>{t === 0n ? `0 ${TOKEN}` : TOKEN}</span>
                      {n > 0 && <i className="stake-badge">{n}</i>}
                    </button>
                  );
                })}
              </div>
              <div className="qm-status">
                {waiting > 0 ? (
                  <>
                    <Emblem kind="flag" size={15} />
                    <span>
                      {waiting} challenger{waiting > 1 ? "s" : ""} waiting {at} — instant match.
                    </span>
                  </>
                ) : (
                  <>
                    <Emblem kind="scroll" size={15} />
                    <span>Nobody waiting {at} yet. Opens a challenge with a direct invite link.</span>
                  </>
                )}
              </div>
              <div className="qm-actions">
                <button className="btn primary skewed big" disabled={!ready || !!busy} onClick={() => quick(tier, stake, open)}>
                  <span>{busy === "quick" ? "Matching…" : "Find Rival ▶"}</span>
                </button>
                <button className="btn big ghost" disabled={!ready || !!busy} onClick={() => create(tier, stake)}>
                  Invite Link
                </button>
              </div>
              <p className="qm-note">
                {stake === 0n
                  ? "FREE DUEL · NO TOKENS ESCROWED"
                  : "ENCRYPTED ESCROW · FIRST STAKED MATCH AUTHORIZES OPERATOR"}
              </p>
            </>
          )}

          {account && devIndex === undefined && (
            <div className={`oneclick-bar ${session.active ? "is-on" : ""}`}>
              {session.active ? (
                <span>
                  <b>⚡ 1-Click Session Active</b> · {formatEthShort(session.balance)} ETH gas key · zero wallet popups
                </span>
              ) : (
                <label className="oneclick-toggle">
                  <input type="checkbox" checked={session.want} onChange={(e) => session.setWant(e.target.checked)} disabled={!!busy} />
                  <span>
                    <b>⚡ Enable 1-Click Play</b> — zero popups during the match
                    <small>Bundles a 24 h session key (+0.005 ETH refundable gas) in one tx. Stakes always use your main wallet.</small>
                  </span>
                </label>
              )}
            </div>
          )}

          {account && mine.length > 0 && (
            <div className="qm-resume">
              <span>UNFINISHED:</span>
              {mine.slice(0, 3).map((m) => (
                <button key={String(m.id)} className="linkish" onClick={() => openMatch(m.id)}>
                  #{String(m.id)}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
