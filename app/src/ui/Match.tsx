import { seatOf, Status } from "../lib/siege";
import { useShotDirector } from "../state/director";
import { useGame } from "../state/store";
import { useMatchSync } from "../state/sync";
import { useSiege } from "../web3/SiegeProvider";
import { AimPanel, WaitBar } from "./AimPanel";
import { ObjectCard, PlayersCard, TurnBanner } from "./Hud";
import { HintStamp, StalledNotice, VerdictOverlay, WaitingRoom } from "./Overlays";
import { TruthReveal } from "./TruthReveal";

export function MatchScreen() {
  useMatchSync();
  useShotDirector();
  const { account } = useSiege();
  const m = useGame((s) => s.match);
  const phase = useGame((s) => s.phase);
  const playing = useGame((s) => s.playing);
  const shots = useGame((s) => s.shots);
  const animated = useGame((s) => s.animated);
  const pendingPrompt = useGame((s) => s.pendingPrompt);

  if (!m || m.status === Status.Open || m.status === Status.Funding || m.status === Status.Cancelled || m.status === Status.None)
    return (
      <>
        <WaitingRoom />
        <StalledNotice />
      </>
    );

  const myTurn = m.status === Status.Active && seatOf(m, account) === m.current;
  const canAim = myTurn && !playing && animated >= shots.length && (phase === "idle" || phase === "arming");
  const over = phase === "over";

  return (
    <>
      <TurnBanner />
      <div className="hud-left">
        <PlayersCard />
      </div>
      {!over && (
        <div className="hud-right">
          <ObjectCard />
        </div>
      )}
      {!over && pendingPrompt && canAim && (
        <div className="prompt-float">
          <button className="btn sm primary" onClick={pendingPrompt.retry}>
            {pendingPrompt.label}
          </button>
        </div>
      )}
      {!over && (canAim ? <AimPanel /> : <WaitBar />)}
      <VerdictOverlay />
      <HintStamp />
      <StalledNotice />
      {over && <TruthReveal />}
    </>
  );
}
