import { useEffect, useState } from "react";
import type { Address, Hex } from "viem";
import { HINT_INFO, seatOf, type Hint, type MatchView, type ShotView } from "../lib/siege";
import { useGame } from "../state/store";

export const short = (a: string, n = 4) => (a ? `${a.slice(0, 2 + n)}…${a.slice(-n)}` : "");

export function Lock({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2.5" y="7" width="11" height="8" rx="2" fill="currentColor" />
      <path d="M5 7V5a3 3 0 0 1 6 0v2" stroke="currentColor" strokeWidth="2" fill="none" />
    </svg>
  );
}

/** A value that exists on-chain only as an FHE ciphertext handle. */
export function Sealed({ handle, label = "sealed" }: { handle?: Hex; label?: string }) {
  return (
    <span className="sealed" title={handle ? `Ciphertext handle ${handle}` : "Encrypted on-chain"}>
      <Lock />
      {label}

    </span>
  );
}

export function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const iv = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(iv);
  }, [intervalMs]);
  return now;
}

export const SEAT_NAMES = ["Red Battery", "Blue Battery"] as const;

export function seatLabel(m: MatchView, seat: 0 | 1, me: Address | undefined) {
  if (m.vsBot && seat === 1) return "Bot";
  const mine = seatOf(m, me);
  if (mine === -1) return SEAT_NAMES[seat];
  return mine === seat ? "You" : "Rival";
}

export function ToneTag({ hint }: { hint: Hint | undefined | null }) {
  if (hint === undefined || hint === null) return <span className="tone none">—</span>;
  const info = HINT_INFO[hint];
  return <span className={`tone ${info.tone}`}>{info.label}</span>;
}

/** Public outcome of a shot (what everyone can see). */
export function publicOutcome(s: ShotView): "burned" | "hit" | "overshot" | "kill" {
  if (s.timedOut) return "burned";
  if (s.destroyed) return "kill";
  if (s.overshot) return "overshot";
  return "hit";
}

export const OUTCOME_GLYPH = { burned: "⏱", hit: "●", overshot: "🔥", kill: "★" } as const;
export const OUTCOME_LABEL = {
  burned: "Timed out",
  hit: "Short — target held",
  overshot: "Overshot — hit the village",
  kill: "Destroyed",
} as const;

export function errText(e: unknown): string {
  const any = e as any;
  const m = any?.shortMessage ?? any?.details ?? any?.message ?? String(e);
  if (/User rejected|denied/i.test(m)) return "You rejected the request in your wallet.";
  return String(m).split("\n")[0].slice(0, 220);
}

/** The joiner's call for the Zama coin flip that picks who opens (remembered between matches). */
export function CoinCall() {
  const call = useGame((s) => s.coinCall);
  const setCall = useGame((s) => s.setCoinCall);
  return (
    <div className="coin-call" role="radiogroup" aria-label="Your call for the coin flip">
      <span title="An encrypted Zama coin decides who fires first. Call it right and you open.">Call the coin</span>
      {([true, false] as const).map((h) => (
        <button
          key={String(h)}
          type="button"
          role="radio"
          aria-checked={call === h}
          className={`btn sm ${call === h ? "ink-solid" : "ghost"}`}
          onClick={() => setCall(h)}
        >
          {h ? "Heads" : "Tails"}
        </button>
      ))}
    </div>
  );
}
