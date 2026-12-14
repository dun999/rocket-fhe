import { useEffect, useRef } from "react";
import { zeroHash } from "viem";
import { POLL_MS, RELAY_FALLBACK_MS } from "../config";
import { isUserRejection } from "../lib/fhe";
import { seatOf, Status, type MatchView, type SiegeClient, type ShotView } from "../lib/siege";
import { useSiege } from "../web3/SiegeProvider";
import { useGame } from "./store";

/**
 * Keeps the store in sync with the chain for the open match:
 *  - polls match + shots
 *  - decrypts my private hints (silently via session key when active, or serialized via wallet)
 *  - relays public-decryption steps (funding / destroyed? / final winner) silently via session key,
 *    or sequentially via the owner wallet with zero popup collisions and zero reject-spam loops
 *  - fetches the full truth once the match is settled
 */
/** Force an immediate poll (e.g. right after my own transaction confirms). */
export const syncNow: { current: () => void } = { current: () => {} };

function relayLabel(status: Status): string {
  if (status === Status.Funding) return "Confirm coin flip & start match";
  if (status === Status.Finalizing) return "Confirm final points reveal";
  return "Confirm shot verdict reveal";
}

function isNotEntitled(e: unknown): boolean {
  const err = e as { code?: unknown; message?: string };
  return err?.code === "NOT_ENTITLED" || /not entitled|acl/i.test(String(err?.message ?? e ?? ""));
}

export function useMatchSync() {
  const { client, account, session } = useSiege();
  const matchId = useGame((s) => s.matchId);
  const sessionBindingRef = useRef(session.binding);
  useEffect(() => {
    sessionBindingRef.current = session.binding;
  }, [session.binding]);

  useEffect(() => {
    if (!client || matchId === undefined) return;
    let alive = true;
    let busy = false;
    let pendingSync = false;
    const firstSeen = new Map<string, number>();
    const inflight = new Set<string>();
    const peeked = new Set<string>();
    const blocked = new Set<string>();
    const timers = new Set<ReturnType<typeof setTimeout>>();

    // Serialize any action that may open an external wallet popup so MetaMask never sees two at once.
    let walletChain: Promise<unknown> = Promise.resolve();
    const enqueueWallet = <T,>(fn: () => Promise<T>): Promise<T> => {
      const next = walletChain.then(fn, fn);
      walletChain = next.then(
        () => {},
        () => {},
      );
      return next;
    };

    const clearPromptIf = (key: string) => {
      const p = useGame.getState().pendingPrompt;
      if (p?.key === key) useGame.setState({ pendingPrompt: undefined });
    };

    const once = (
      key: string,
      fn: () => Promise<unknown>,
      opts?: { serialize?: boolean; rejectLabel?: string; onManualRetry?: () => void },
    ) => {
      if (inflight.has(key) || blocked.has(key)) return;
      inflight.add(key);
      const run = () => (opts?.serialize ? enqueueWallet(fn) : fn());
      run().then(
        () => {
          clearPromptIf(key);
          const t = setTimeout(() => {
            timers.delete(t);
            inflight.delete(key);
          }, 30_000);
          timers.add(t);
        },
        (e) => {
          console.warn(key, e);
          if (isUserRejection(e) || (client.hasSession && key.startsWith("intel:") && isNotEntitled(e))) {
            // Never auto-spam MetaMask every 3 s after rejection (or for pre-session shots) —
            // park the key and let the player trigger it deliberately with one click.
            blocked.add(key);
            inflight.delete(key);
            if (alive && opts?.rejectLabel) {
              useGame.setState({
                pendingPrompt: {
                  key,
                  label: opts.rejectLabel,
                  retry: () => {
                    blocked.delete(key);
                    inflight.delete(key);
                    clearPromptIf(key);
                    if (opts.onManualRetry) opts.onManualRetry();
                    else void tick();
                  },
                },
              });
            }
            return;
          }
          inflight.delete(key); // transient RPC/relayer error: allow retry on next poll
        },
      );
    };

    const decryptShot = (s: ShotView, i: number, useOwner = false) =>
      once(
        `intel:${i}`,
        async () => {
          const { hint, power } = await client.myShotIntel(s, { useOwner });
          if (!alive) return;
          const cur = useGame.getState();
          useGame.setState({
            hints: hint !== null ? { ...cur.hints, [i]: hint } : cur.hints,
            myPowers: power !== null ? { ...cur.myPowers, [i]: power } : cur.myPowers,
          });
        },
        {
          serialize: !client.hasSession || useOwner,
          rejectLabel: `Decrypt private hint (shot #${i + 1})`,
          onManualRetry: () => decryptShot(s, i, true),
        },
      );

    const tick = async () => {
      if (busy) {
        pendingSync = true;
        return;
      }
      busy = true;
      try {
        const [m, shots] = await Promise.all([client.getMatch(matchId), client.getShots(matchId)]);
        if (!alive) return;
        const st = useGame.getState();
        let animated = st.animated;
        if (!st.match || st.match.id !== m.id) {
          // Joining mid-match: don't replay history, but do replay a hit that is still awaiting its verdict.
          animated = m.status === Status.AwaitingReveal ? Math.max(0, shots.length - 1) : shots.length;
          if (m.status === Status.Settled) useGame.setState({ phase: "over" });
        }
        useGame.setState({ match: m, shots, animated });

        // Drop stale manual-retry banners once the match has moved past that step (e.g. rival/relayer finished it)
        const prompt = useGame.getState().pendingPrompt;
        if (prompt) {
          const curRelayKey = `relay:${m.status}:${m.relays}`;
          if (prompt.key.startsWith("relay:") && (prompt.key !== curRelayKey || (m.status !== Status.Funding && m.status !== Status.AwaitingReveal && m.status !== Status.Finalizing))) {
            useGame.setState({ pendingPrompt: undefined });
          } else if (prompt.key.startsWith("intel:")) {
            const idx = Number(prompt.key.slice(6));
            if (m.status === Status.Settled || useGame.getState().hints[idx] !== undefined) {
              useGame.setState({ pendingPrompt: undefined });
            }
          }
        }

        // Peek at a fired shot's verdict as soon as Zama can decrypt it (a plain public request, no
        // wallet), so the animation resolves before the reveal transaction lands. Spectators too.
        const peekKey = `${m.id}:${m.relays}`;
        if (m.status === Status.AwaitingReveal && m.pending.length >= 2 && !peeked.has(peekKey)) {
          peeked.add(peekKey);
          const index = m.shotsFired - 1;
          client
            .decryptPending(m)
            .then((r) => {
              if (!alive || useGame.getState().match?.id !== m.id) return;
              const [hit, over] = [r.clear[m.pending[0]!], r.clear[m.pending[1]!]];
              const verdicts = { ...useGame.getState().verdicts, [index]: { destroyed: Boolean(hit), overshot: Boolean(over) } };
              useGame.setState({ verdicts });
              // Then check Zama's signatures on it here, as the contract will on reveal().
              void client.checkKms(m.pending, r.abi, r.proof).then((kms) => {
                const g = useGame.getState();
                if (!kms || !alive || g.match?.id !== m.id || !g.verdicts[index]) return;
                useGame.setState({ verdicts: { ...g.verdicts, [index]: { ...g.verdicts[index], kms } } });
              });
            })
            .catch(() => peeked.delete(peekKey));
        }

        // If the browser session key is still binding (~50 ms), wait a beat rather than prompting MetaMask
        const waitingOnSessionBind = sessionBindingRef.current && !client.hasSession;

        if (!waitingOnSessionBind) {
          // Priority 1: advance public relay (uses session key silently when active; serialized on owner wallet)
          const relayingNow = relay(client, m, account, firstSeen, once);

          // Priority 2: my private intel (hint tier + power I fired).
          // When using a session key, decrypts silently in parallel; on the owner wallet, wait until no
          // relay is pending so MetaMask never gets hit by a tx + EIP-712 prompt simultaneously.
          if (account && (client.hasSession || !relayingNow)) {
            shots.forEach((s, i) => {
              if (s.shooter.toLowerCase() !== account.toLowerCase() || s.timedOut || s.power === zeroHash) return;
              const g = useGame.getState();
              if (g.myPowers[i] !== undefined && (s.hint === zeroHash || g.hints[i] !== undefined)) return;
              decryptShot(s, i, false);
            });
          }
        }

        if (m.status === Status.Settled && !useGame.getState().truth) {
          once("truth", async () => {
            const truth = await client.truth(m, shots);
            if (alive) useGame.setState({ truth });
          });
        }
      } catch (e) {
        console.warn("sync", e);
      } finally {
        busy = false;
        if (pendingSync && alive) {
          pendingSync = false;
          void tick();
        }
      }
    };

    tick();
    const iv = setInterval(tick, POLL_MS);
    syncNow.current = () => void tick();
    return () => {
      alive = false;
      clearInterval(iv);
      timers.forEach(clearTimeout);
      timers.clear();
      syncNow.current = () => {};
    };
  }, [client, matchId, account]);

  // As soon as session finishes binding, trigger an immediate sync so queued relays/hints run silently.
  useEffect(() => {
    if (session.active) syncNow.current();
  }, [session.active]);
}

function relay(
  client: SiegeClient,
  m: MatchView,
  account: string | undefined,
  firstSeen: Map<string, number>,
  once: (key: string, fn: () => Promise<unknown>, opts?: { serialize?: boolean; rejectLabel?: string }) => void,
): boolean {
  if (m.status !== Status.Funding && m.status !== Status.AwaitingReveal && m.status !== Status.Finalizing) return false;
  if (!client.account && !client.hasSession) return false; // read-only spectators never relay
  const key = `${m.status}:${m.relays}`;
  if (!firstSeen.has(key)) firstSeen.set(key, Date.now());
  const seat = seatOf(m, account as any);
  // vs the bot the human is the only one who can relay, so they relay every step straight away
  const prioritySeat = m.vsBot ? 0 : m.status === Status.Funding ? 1 : m.status === Status.AwaitingReveal ? m.current : 0;
  const wait = seat === prioritySeat ? 0 : seat >= 0 ? RELAY_FALLBACK_MS : RELAY_FALLBACK_MS * 2;
  if (Date.now() - firstSeen.get(key)! < wait) return true;
  once(`relay:${key}`, () => client.relay(m), {
    serialize: !client.hasSession,
    rejectLabel: relayLabel(m.status),
  });
  return true;
}
