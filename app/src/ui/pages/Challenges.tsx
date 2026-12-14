import { useState } from "react";
import { formatToken, OBJECTS, stakeLabel, Status, TOKEN, TOTAL_SHOTS } from "../../lib/siege";
import { useGame } from "../../state/store";
import { useSiege } from "../../web3/SiegeProvider";
import { CoinCall, short } from "../common";
import { Emblem } from "../Emblem";
import { useLobbyLists } from "../lobbyData";
import { useMatchActions } from "./actions";

/** Open challenges rendered as notched bounty tickets + sculpted side rail pods. */
export function ChallengesPage() {
  const { account, wrongChain } = useSiege();
  const { loaded, open, mine } = useLobbyLists(account);
  const openMatch = useGame((s) => s.openMatch);
  const { busy, join, ready } = useMatchActions();
  const [joinId, setJoinId] = useState("");

  return (
    <div className="page">
      <header className="page-banner">
        <div className="page-banner-title">
          <span className="hex-badge">
            <Emblem kind="flag" size={20} />
          </span>
          <h2>Challenges</h2>
        </div>
        <p>Accept an open bounty ticket, resume an active duel, or open any match ID to watch live.</p>
      </header>

      <div className="dispatch-layout">
        <section>
          <div className="ribbon-heading">
            <span>Open Bounties</span>
            <span className="sub">{loaded ? `${open.length} WAITING` : "SYNCING…"}</span>
          </div>
          {open.length > 0 && <CoinCall />}
          {open.length === 0 ? (
            <div className="empty-slot">
              {loaded ? "NO OPEN CHALLENGES YET — HIT PLAY TO POST THE FIRST BOUNTY." : "READING ON-CHAIN CHALLENGES…"}
            </div>
          ) : (
            <div className="ticket-grid">
              {open.map((m) => (
                <div className="ticket-wrap" key={String(m.id)}>
                  <article className="bounty-ticket">
                    <div className="ticket-banner">
                      <span>OPEN DUEL</span>
                      <span className="ticket-id-hex">#{String(m.id)}</span>
                    </div>
                    <div className="ticket-stake">
                      {m.stake === 0n ? "FREE" : formatToken(m.stake)}
                      {m.stake > 0n && <small>{TOKEN}</small>}
                    </div>
                    <div className="ticket-perf" />
                    <div className="ticket-meta">HOST · {short(m.players[0])}</div>
                    <button className="btn sm ink-solid" disabled={!ready || !!busy} onClick={() => join(m.id, m.stake)}>
                      {busy === `join${m.id}` ? "Joining…" : "Accept ▶"}
                    </button>
                  </article>
                </div>
              ))}
            </div>
          )}
        </section>

        <aside className="rail-col">
          <div className="plate-shell">
            <div className="plate-frame wing-r yellow-rim">
              <section className="plate-body">
                <div className="ribbon-heading" style={{ marginBottom: 12 }}>
                  <span>Your Duels</span>
                  <span className="sub">{account ? `${mine.length}` : "OFFLINE"}</span>
                </div>
                <div className="active-list">
                  {!account && <div className="empty-slot">{wrongChain ? "Switch network to see matches." : "Connect a wallet to view matches."}</div>}
                  {account && mine.length === 0 && <div className="empty-slot">No active duels</div>}
                  {mine.map((m) => (
                    <div className="active-row" key={String(m.id)}>
                      <span className="id">#{String(m.id)}</span>
                      <span className="grow">
                        {OBJECTS[m.objectType]} · {m.vsBot ? "vs Bot" : stakeLabel(m.stake)} ·{" "}
                        {m.status === Status.Open ? "waiting" : `shot ${Math.min(m.shotsFired + 1, TOTAL_SHOTS)}/${TOTAL_SHOTS}`}
                      </span>
                      <button className="btn sm primary" onClick={() => openMatch(m.id)}>
                        Resume
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          </div>

          <div className="plate-shell">
            <div className="plate-frame">
              <section className="plate-body">
                <div className="ribbon-heading" style={{ marginBottom: 12 }}>
                  <span>Spectate</span>
                  <span className="sub">BY ID</span>
                </div>
                <form
                  className="joinby"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (/^\d+$/.test(joinId)) openMatch(BigInt(joinId));
                  }}
                >
                  <input
                    className="input"
                    inputMode="numeric"
                    placeholder="Match #ID"
                    value={joinId}
                    onChange={(e) => setJoinId(e.target.value.replace(/\D/g, ""))}
                    aria-label="Match number"
                  />
                  <button className="btn sm primary" type="submit" disabled={!joinId}>
                    Open
                  </button>
                </form>
                <p className="hint-line">Anyone can watch live. Short-hit hints stay private to each shooter.</p>
              </section>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
