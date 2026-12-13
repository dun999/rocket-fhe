/** One shared poller for the lobby lists (navbar badge + pages read the same data). */
import { useEffect } from "react";
import { create } from "zustand";
import { seatOf, Status, type MatchView } from "../lib/siege";
import { useGame } from "../state/store";
import { useSiege } from "../web3/SiegeProvider";

interface LobbyData {
  recent: MatchView[] | undefined;
  tiers: bigint[];
}

export const useLobbyData = create<LobbyData>(() => ({ recent: undefined, tiers: [] }));

export const DEFAULT_TIERS = [0n, 10_000_000n, 50_000_000n, 100_000_000n];

/** Mount once: keeps recent matches fresh while the lobby is visible (pauses during matches). */
export function LobbyPoller() {
  const { client } = useSiege();
  const inLobby = useGame((s) => s.screen === "lobby");
  useEffect(() => {
    if (!client || !inLobby) return;
    let alive = true;
    let busy = false;
    if (!useLobbyData.getState().tiers.length) {
      client.stakeTiers().then((tiers) => alive && useLobbyData.setState({ tiers }), () => {});
    }
    const load = () => {
      if (busy) return;
      busy = true;
      client
        .recentMatches(60)
        .then((recent) => alive && useLobbyData.setState({ recent }), () => {})
        .finally(() => {
          busy = false;
        });
    };
    load();
    const iv = setInterval(load, 3500);
    return () => {
      alive = false;
      clearInterval(iv);
    };
  }, [client, inLobby]);
  return null;
}

/** Recent matches split the way the lobby pages need them. */
export function useLobbyLists(account: string | undefined) {
  const recent = useLobbyData((s) => s.recent);
  const me = account?.toLowerCase();
  const all = recent ?? [];
  return {
    loaded: recent !== undefined,
    open: all.filter((m) => m.status === Status.Open && m.players[0].toLowerCase() !== me),
    mine: all.filter((m) => seatOf(m, account as `0x${string}` | undefined) >= 0 && m.status !== Status.Settled && m.status !== Status.Cancelled),
    done: all.filter((m) => m.status === Status.Settled),
  };
}
