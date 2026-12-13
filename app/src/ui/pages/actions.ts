import { useState } from "react";
import { sfx } from "../../audio/sfx";
import { Status, type MatchView } from "../../lib/siege";
import { useGame } from "../../state/store";
import { formatEthShort } from "../../web3/session";
import { useSiege } from "../../web3/SiegeProvider";
import { errText } from "../common";
import { requestBalanceRefresh } from "../TopBar";

/** Create / join / quick-match with one busy flag, shared by the Play and Challenges pages. */
export function useMatchActions() {
  const { client, account, session } = useSiege();
  const openMatch = useGame((s) => s.openMatch);
  const toast = useGame((s) => s.toast);
  const [busy, setBusy] = useState<string | undefined>();

  async function firstTimeNote(stake: bigint) {
    if (stake > 0n && client && account && !(await client.isOperator(account))) {
      toast("info", "First time: authorising the game to escrow your stake (one transaction)…");
    }
  }

  async function run(key: string, fn: () => Promise<void>) {
    if (!client || busy) return;
    sfx.unlock();
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      toast("error", errText(e));
    } finally {
      setBusy(undefined);
    }
  }

  const create = (tier: number, stake: bigint) =>
    run("create", async () => {
      await firstTimeNote(stake);
      const ses = await session.prepareForMatch();
      let id: bigint;
      if (ses) {
        id = await client!.createMatchWithSession(tier, ses, stake);
        await session.refresh();
        toast("success", `1-Click Play enabled · challenge #${id} is open.`);
      } else {
        id = await client!.createMatch(tier, stake);
        toast("success", `Challenge #${id} is open — share the invite link.`);
      }
      requestBalanceRefresh();
      openMatch(id);
    });

  const join = (id: bigint, stake: bigint) =>
    run(`join${id}`, async () => {
      await firstTimeNote(stake);
      const ses = await session.prepareForMatch();
      const call = useGame.getState().coinCall;
      if (ses) {
        await client!.joinMatchWithSession(id, call, ses, stake);
        await session.refresh();
        toast("success", `1-Click Play enabled · joined match #${id}.`);
      } else {
        await client!.joinMatch(id, call, stake);
      }
      requestBalanceRefresh();
      openMatch(id);
    });

  /**
   * Join the oldest open challenge at this stake; if someone beats us to it, try the next one.
   * Nobody waiting → open a challenge and land in its waiting room with the invite link.
   */
  const quick = (tier: number, stake: bigint, open: MatchView[]) =>
    run("quick", async () => {
      await firstTimeNote(stake);
      const ses = await session.prepareForMatch();
      const waiting = open.filter((m) => m.stake === stake).sort((a, b) => (a.id < b.id ? -1 : 1));
      for (const m of waiting) {
        try {
          const call = useGame.getState().coinCall;
          if (ses) {
            await client!.joinMatchWithSession(m.id, call, ses, stake);
            await session.refresh();
          } else {
            await client!.joinMatch(m.id, call, stake);
          }
          requestBalanceRefresh();
          toast("success", ses ? `1-Click Play enabled · matched into #${m.id}!` : `Matched! You joined challenge #${m.id}.`);
          openMatch(m.id);
          return;
        } catch (e) {
          // only move on if the challenge was taken meanwhile; anything else is a real error
          const now = await client!.getMatch(m.id).catch(() => undefined);
          if (now && now.status !== Status.Open) continue;
          throw e;
        }
      }
      let id: bigint;
      if (ses) {
        id = await client!.createMatchWithSession(tier, ses, stake);
        await session.refresh();
        toast("success", `1-Click Play enabled · challenge #${id} is open.`);
      } else {
        id = await client!.createMatch(tier, stake);
        toast("success", `No one waiting at this stake — challenge #${id} is open. Share the invite link!`);
      }
      requestBalanceRefresh();
      openMatch(id);
    });

  /** A free match against the contract's FHE bot: 1 tx on first play (enables 1-Click), 0 popups after. */
  const bot = () =>
    run("bot", async () => {
      const ses = await session.prepareForMatch();
      let id: bigint;
      if (ses) {
        id = await client!.createBotMatchWithSession(ses);
        await session.refresh();
        const funded = ses.value > 0n ? ` (${formatEthShort(ses.value)} ETH gas key)` : "";
        toast("success", `1-Click Play active${funded} · Match #${id} started — zero wallet popups from here!`);
      } else {
        id = await client!.createBotMatch();
        toast("success", `Match #${id} vs the bot — it only knows its own encrypted hints.`);
      }
      openMatch(id);
    });

  return { busy, create, join, quick, bot, ready: !!client && !!account };
}
