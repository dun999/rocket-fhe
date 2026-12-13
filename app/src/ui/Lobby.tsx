import { useGame } from "../state/store";
import { BattlesPage } from "./pages/Battles";
import { ChallengesPage } from "./pages/Challenges";
import { HowToPage } from "./pages/HowTo";
import { PlayPage } from "./pages/Play";
import { HoodBody } from "./UnderTheHood";

/** Lobby: one page at a time, picked from the top rail. */
export function Lobby() {
  const page = useGame((s) => s.page);
  return (
    <div className={`lobby page-${page}`} key={page}>
      {page === "play" && <PlayPage />}
      {page === "challenges" && <ChallengesPage />}
      {page === "battles" && <BattlesPage />}
      {page === "howto" && <HowToPage />}
      {page === "hood" && (
        <div className="page">
          <HoodBody />
        </div>
      )}
    </div>
  );
}
