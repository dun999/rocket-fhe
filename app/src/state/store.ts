import { create } from "zustand";
import type { Address, Hex } from "viem";
import type { KmsCheck } from "../lib/kms";
import type { Hint, MatchView, ShotView, Truth } from "../lib/siege";
import { camShake } from "../scene/clock";

export type Screen = "lobby" | "match";

export const PAGES = ["play", "challenges", "battles", "howto", "hood"] as const;
export type Page = (typeof PAGES)[number];
const pageFromHash = (): Page => {
  const h = (typeof window !== "undefined" ? window.location.hash : "").replace(/^#\/?/, "");
  return (PAGES as readonly string[]).includes(h) ? (h as Page) : "play";
};

export type ShotPhase =
  | "idle"
  | "arming"
  | "flight"
  | "impact"
  | "verdict"
  | "standing"
  | "overshoot"
  | "breach" // the opener destroyed it: the target holds until the rival's reply shot
  | "destroyed"
  | "over";

export type GfxQuality = "high" | "balanced" | "lite";

export type ArmingStep = "encrypting" | "signing" | "confirming";

export interface PlayingShot {
  index: number;
  shot: ShotView;
  startedAt: number;
  /** True while the rocket launched optimistically ahead of block confirmation. */
  optimistic?: boolean;
}

/** Live concurrent status of an optimistically launched shot whose tx is still in-flight. */
export interface OptimisticTx {
  index: number;
  stage: ArmingStep | "confirmed";
  txHash?: Hex | undefined;
}

export interface Toast {
  id: number;
  kind: "info" | "error" | "success";
  text: string;
}

export interface PendingPrompt {
  key: string;
  label: string;
  retry: () => void;
}

interface State {
  /** The connected player's address (written by SiegeProvider), so the 3D scene never imports the wallet layer. */
  viewer: Address | undefined;
  screen: Screen;
  page: Page;
  quick: boolean;
  attract: boolean;
  matchId: bigint | undefined;
  match: MatchView | undefined;
  shots: ShotView[];
  animated: number;
  playing: PlayingShot | undefined;
  optimisticTx: OptimisticTx | undefined;
  phase: ShotPhase;
  arming: ArmingStep | undefined;
  hints: Record<number, Hint>;
  myPowers: Record<number, number>;
  /** A shot's public verdict as soon as Zama decrypts it, before the reveal transaction confirms. */
  verdicts: Record<number, { destroyed: boolean; overshot: boolean; kms?: KmsCheck }>;
  stamp: number | undefined;
  damagedHouses: number[];
  overshootHouse: number | undefined;
  truth: Truth | undefined;
  pendingPrompt: PendingPrompt | undefined;
  aim: { power: number };
  toasts: Toast[];
  timeScale: number;
  muted: boolean;
  night: boolean;
  gfx: GfxQuality;
  /** The player's call for the coin flip when they join a match: true = heads. */
  coinCall: boolean;
}

interface Actions {
  set: (p: Partial<State>) => void;
  openMatch: (id: bigint) => void;
  leaveMatch: () => void;
  toast: (kind: Toast["kind"], text: string) => void;
  dismissToast: (id: number) => void;
  shake: (amount: number) => void;
  setAim: (p: Partial<State["aim"]>) => void;
  setNight: (night: boolean) => void;
  setGfx: (gfx: GfxQuality) => void;
  setCoinCall: (heads: boolean) => void;
  go: (page: Page) => void;
}

const initialMatchState = {
  match: undefined,
  shots: [],
  animated: 0,
  playing: undefined,
  optimisticTx: undefined,
  phase: "idle" as ShotPhase,
  arming: undefined,
  hints: {},
  myPowers: {},
  verdicts: {},
  stamp: undefined,
  damagedHouses: [],
  overshootHouse: undefined,
  truth: undefined,
  pendingPrompt: undefined,
  timeScale: 1,
};

let toastId = 0;

const NIGHT_KEY = "rocket.night";
const GFX_KEY = "rocket.gfx";
const COIN_KEY = "rocket.coinCall";
function loadCoinCall(): boolean {
  try {
    return localStorage.getItem(COIN_KEY) !== "tails";
  } catch {
    return true;
  }
}
function loadNight(): boolean {
  try {
    return localStorage.getItem(NIGHT_KEY) === "1";
  } catch {
    return false;
  }
}
function loadGfx(): GfxQuality {
  try {
    const v = localStorage.getItem(GFX_KEY);
    if (v === "high" || v === "balanced" || v === "lite") return v;
  } catch {
    /* ignore */
  }
  return "balanced";
}

export const useGame = create<State & Actions>((set, get) => ({
  viewer: undefined,
  screen: "lobby",
  page: pageFromHash(),
  quick: false,
  attract: false,
  matchId: undefined,
  ...initialMatchState,
  aim: { power: 50_000 },
  toasts: [],
  muted: false,
  night: loadNight(),
  gfx: loadGfx(),
  coinCall: loadCoinCall(),

  set: (p) => set(p),
  openMatch: (id) => {
    set({ screen: "match", matchId: id, quick: false, ...initialMatchState });
    const url = new URL(window.location.href);
    url.searchParams.set("match", id.toString());
    url.hash = "";
    window.history.replaceState(null, "", url);
  },
  leaveMatch: () => {
    set({ screen: "lobby", matchId: undefined, ...initialMatchState });
    const url = new URL(window.location.href);
    url.searchParams.delete("match");
    url.hash = get().page === "play" ? "" : get().page;
    window.history.replaceState(null, "", url);
  },
  go: (page) => {
    if (get().screen !== "lobby") get().leaveMatch();
    set({ page, quick: false });
    const url = new URL(window.location.href);
    url.hash = page === "play" ? "" : page;
    window.history.pushState(null, "", url);
  },
  toast: (kind, text) => {
    const id = ++toastId;
    set({ toasts: [...get().toasts, { id, kind, text }].slice(-4) });
    setTimeout(() => get().dismissToast(id), kind === "error" ? 9000 : 5000);
  },
  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
  shake: (amount) => {
    camShake.trauma = Math.min(1, camShake.trauma + amount);
  },
  setAim: (p) => set({ aim: { ...get().aim, ...p } }),
  setNight: (night) => {
    set({ night });
    try {
      localStorage.setItem(NIGHT_KEY, night ? "1" : "0");
    } catch {
      /* ignore */
    }
  },
  setGfx: (gfx) => {
    set({ gfx });
    try {
      localStorage.setItem(GFX_KEY, gfx);
    } catch {
      /* ignore */
    }
  },
  setCoinCall: (heads) => {
    set({ coinCall: heads });
    try {
      localStorage.setItem(COIN_KEY, heads ? "heads" : "tails");
    } catch {
      /* ignore */
    }
  },
}));

if (typeof window !== "undefined")
  window.addEventListener("popstate", () => {
    const page = pageFromHash();
    if (useGame.getState().screen === "lobby") useGame.setState({ page, quick: false });
  });
