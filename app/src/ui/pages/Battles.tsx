import { EndReason, OBJECTS, stakeLabel, type MatchView } from "../../lib/siege";
import { useGame } from "../../state/store";
import { useSiege } from "../../web3/SiegeProvider";
import { short } from "../common";
import { Emblem, type EmblemKind } from "../Emblem";
import { useLobbyLists } from "../lobbyData";

const ZERO = "0x0000000000000000000000000000000000000000";

const OUTCOME: Record<number, { label: string; icon: EmblemKind; tone: string }> = {
  [EndReason.Destroyed]: { label: "Destroyed", icon: "boom", tone: "win" },
  [EndReason.Points]: { label: "Won on points", icon: "trophy", tone: "hot" },
  [EndReason.Tie]: { label: "Tie", icon: "coin", tone: "cold" },
  [EndReason.Forfeit]: { label: "Forfeit", icon: "flag", tone: "warm" },
  [EndReason.Unfunded]: { label: "Unfunded", icon: "coin", tone: "none" },
  [EndReason.Withdrawn]: { label: "Withdrawn", icon: "coin", tone: "none" },
  [EndReason.Stalled]: { label: "Called off", icon: "coin", tone: "none" },
};

/** Finished battles as angled wing strips with floating hexagonal outcome medallions. */
export function BattlesPage() {
  const { account } = useSiege();
  const { loaded, done } = useLobbyLists(account);
  const openMatch = useGame((s) => s.openMatch);
  const me = account?.toLowerCase();

  const destroyedCount = done.filter((m) => m.endReason === EndReason.Destroyed).length;
  const pointsCount = done.filter((m) => m.endReason === EndReason.Points).length;

  return (
    <div className="page">
      <header className="page-banner">
        <div className="page-banner-title">
          <span className="hex-badge">
            <Emblem kind="boom" size={20} />
          </span>
          <h2>Battle Log</h2>
        </div>
        <div className="stat-pills">
          <div className="stat-pill">
            <div>
              <b>{done.length}</b>
              <span>Duels</span>
            </div>
          </div>
          <div className="stat-pill">
            <div>
              <b className="y">{destroyedCount}</b>
              <span>Destroyed</span>
            </div>
          </div>
          <div className="stat-pill">
            <div>
              <b>{pointsCount}</b>
              <span>Points</span>
            </div>
          </div>
        </div>
      </header>

      <section className="battle-strips">
        {!loaded && <div className="empty-slot">READING FINISHED BATTLES…</div>}
        {loaded && done.length === 0 && <div className="empty-slot">NO FINISHED DUELS YET — PLAY THE FIRST MATCH.</div>}
        {done.map((m) => (
          <Report key={String(m.id)} m={m} mine={m.winner !== ZERO && m.winner.toLowerCase() === me} onOpen={() => openMatch(m.id)} />
        ))}
      </section>
    </div>
  );
}

function Report({ m, mine, onOpen }: { m: MatchView; mine: boolean; onOpen: () => void }) {
  const o = OUTCOME[m.endReason] ?? { label: "Ended", icon: "flag" as EmblemKind, tone: "none" };
  const loser = m.players.find((p) => p.toLowerCase() !== m.winner.toLowerCase());
  const name = (a: string | undefined) => (!a ? "—" : m.vsBot && a.toLowerCase() === m.players[1].toLowerCase() ? "FHE Bot" : short(a));
  return (
    <div className="battle-strip-wrap">
      <div className={`battle-hex ${o.tone}`} aria-hidden="true">
        <Emblem kind={o.icon} size={19} />
      </div>
      <article className={`battle-strip ${mine ? "mine" : ""}`}>
        <span className="battle-id">#{String(m.id)}</span>
        <div className="battle-target">
          <span>{OBJECTS[m.objectType]}</span>
          {mine && <span className="mine-tag">WIN</span>}
        </div>
        <div className="battle-sub">
          {m.winner !== ZERO ? (
            <>
              <b className="mono">{name(m.winner)}</b> beat <span className="mono">{name(loser)}</span> · {o.label}
            </>
          ) : (
            o.label
          )}
        </div>
        <div className="battle-facts">
          <span>
            <Emblem kind={m.vsBot ? "bot" : "coin"} size={13} /> {m.vsBot ? "Bot" : stakeLabel(m.stake)}
          </span>
          <span>
            <Emblem kind="rocket" size={13} /> {m.shotsFired}
          </span>
          {m.truthRecorded && (
            <span>
              <Emblem kind="lock" size={13} /> {m.revealedDefense.toLocaleString()}
            </span>
          )}
        </div>
        <button className="btn sm primary skewed" onClick={onOpen}>
          <span>Truth ▶</span>
        </button>
      </article>
    </div>
  );
}
