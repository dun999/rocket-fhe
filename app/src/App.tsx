import { useEffect } from "react";
import { Stage } from "./scene/Stage";
import { useGame } from "./state/store";
import { AttractBackground } from "./ui/AttractBackground";
import { Lobby } from "./ui/Lobby";
import { LobbyPoller } from "./ui/lobbyData";
import { MatchScreen } from "./ui/Match";
import { Toasts } from "./ui/Toasts";
import { TopBar } from "./ui/TopBar";
import { useSiege } from "./web3/SiegeProvider";

export default function App() {
  const screen = useGame((s) => s.screen);
  const page = useGame((s) => s.page);
  const { error } = useSiege();

  // deep link: ?match=ID
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("match");
    if (id && /^\d+$/.test(id)) useGame.getState().openMatch(BigInt(id));
  }, []);

  return (
    <>
      <div className={`stage ${screen === "lobby" ? `lobby-bg ${page === "play" ? "" : "dim"}` : ""}`}>
        <Stage />
      </div>
      <AttractBackground />
      <LobbyPoller />
      <div className="overlay">
        <TopBar />
        {screen === "lobby" ? <Lobby /> : <MatchScreen />}
        {error && <div className="fatal">{error}</div>}
        <Toasts />
      </div>
    </>
  );
}
