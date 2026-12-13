import { useEffect } from "react";
import * as THREE from "three";
import { type Address, type Hex, zeroHash } from "viem";
import { sfx } from "../audio/sfx";
import { EndReason, Status, type ShotView } from "../lib/siege";
import { bus } from "../scene/bus";
import { simClock } from "../scene/clock";
import { flash, shockwave } from "../scene/fx/FxLayer";
import { contrail } from "../scene/fx/Contrail";
import { explosion, impactShort, villageBlast } from "../scene/fx/particles";
import { TARGET } from "../scene/layout";
import { active, pathAt, pickVillageHouse, planOvershootShot, planShot } from "../scene/shotPlan";
import { boundsOf, TARGETS } from "../scene/world/targets";
import { HOUSES } from "../scene/world/Village";
import { useSiege } from "../web3/SiegeProvider";
import { useGame } from "./store";

const timers = new Set<ReturnType<typeof setTimeout>>();
/** Whether the target has already been shattered in this match view. */
let broken = false;
/** Lowercased address of the connected account (for timing my own private hint stamp). */
let viewerAccount: string | undefined;

function later(ms: number, fn: () => void) {
  const t = setTimeout(() => {
    timers.delete(t);
    fn();
  }, ms);
  timers.add(t);
}

let beat: ReturnType<typeof setInterval> | undefined;
function startTension() {
  stopTension();
  sfx.heartbeat();
  beat = setInterval(() => sfx.heartbeat(), 900);
}
function stopTension() {
  if (beat) clearInterval(beat);
  beat = undefined;
}

export function cancelDirector() {
  stopTension();
  timers.forEach(clearTimeout);
  timers.clear();
  active.plan = null;
  active.overshootArc = null;
  broken = false;
}

type GameState = ReturnType<typeof useGame.getState>;

/** A shot's public verdict: from the chain once revealed, or from Zama's public decryption as soon
 *  as it is known (sync peeks at it), which is a block or more earlier. */
function verdictOf(s: GameState, index: number): { destroyed: boolean; overshot: boolean } | undefined {
  const shot = s.shots[index];
  if (!s.match || !shot) return undefined;
  if (s.match.status !== Status.AwaitingReveal || s.match.shotsFired > index + 1) return shot;
  return s.verdicts[index];
}


/**
 * Optimistically ignite and launch the 3D rocket immediately while the on-chain tx, block mining,
 * and FHE/KMS evaluation run concurrently in the background.
 */
export function launchOptimisticShot(
  index: number,
  shooter: Address,
  objectType: number,
  stage: "encrypting" | "signing" | "confirming",
  txHash?: Hex,
) {
  const s = useGame.getState();
  if (s.playing) return;
  const plan = planShot(index, objectType);
  plan.simStart = simClock.now;
  active.plan = plan;
  active.overshootArc = null;
  const syntheticShot: ShotView = {
    shooter,
    timedOut: false,
    destroyed: false,
    overshot: false,
    powerRevealed: false,
    revealedPower: 0,
    power: zeroHash,
    hint: zeroHash,
    hit: zeroHash,
    over: zeroHash,
  };
  useGame.setState({
    playing: { index, shot: syntheticShot, startedAt: performance.now(), optimistic: true },
    optimisticTx: { index, stage, txHash },
    phase: "flight",
    arming: undefined,
    stamp: undefined,
    overshootHouse: undefined,
  });
  sfx.launch();
}

/** Roll back an optimistically launched shot if the background tx rejected, reverted, or timed out. */
export function abortOptimisticShot(index: number) {
  const s = useGame.getState();
  if (s.playing?.index !== index || !s.playing.optimistic) {
    if (s.optimisticTx?.index === index) useGame.setState({ optimisticTx: undefined });
    return;
  }
  stopTension();
  timers.forEach(clearTimeout);
  timers.clear();
  active.plan = null;
  active.overshootArc = null;
  useGame.setState({
    playing: undefined,
    optimisticTx: undefined,
    phase: "idle",
    arming: undefined,
    stamp: undefined,
    overshootHouse: undefined,
    timeScale: 1,
  });
}

/** Upgrade an active optimistic shot seamlessly once the real ShotView lands from on-chain sync. */
function reconcileOptimistic() {
  const s = useGame.getState();
  if (!s.playing?.optimistic) return;
  const realShot = s.shots[s.playing.index];
  if (!realShot) return;
  useGame.setState({
    playing: { ...s.playing, shot: realShot, optimistic: false },
    optimisticTx: s.optimisticTx?.index === s.playing.index ? { ...s.optimisticTx, stage: "confirmed" } : s.optimisticTx,
  });
}

function beginNextShot() {
  const s = useGame.getState();
  if (s.playing || !s.match) return;
  if (s.phase !== "idle" && s.phase !== "arming") return;
  if (s.shots.length <= s.animated) return;
  const index = s.animated;
  const shot = s.shots[index];
  if (shot.timedOut) {
    useGame.setState({ animated: index + 1 });
    useGame.getState().toast("info", "A turn timed out and was skipped.");
    return;
  }
  const plan =
    verdictOf(s, index)?.overshot
      ? planOvershootShot(index, s.match.objectType, pickVillageHouse(index, s.damagedHouses))
      : planShot(index, s.match.objectType);
  plan.simStart = simClock.now;
  active.plan = plan;
  active.overshootArc = null;
  useGame.setState({
    playing: { index, shot, startedAt: performance.now() },
    phase: "flight",
    arming: undefined,
    stamp: undefined,
    overshootHouse: plan.houseIndex,
  });
  sfx.launch();
}

/** Called by the rocket when it reaches its stop point. */
export function onRocketImpact() {
  const plan = active.plan;
  const s = useGame.getState();
  if (!plan || !s.playing || !s.match) return;

  // Direct overshoot arc: sailed cleanly OVER the target and slammed straight into a village house!
  if (plan.mode === "overshoot" && plan.houseIndex !== undefined) {
    const h = HOUSES[plan.houseIndex];
    const at = new THREE.Vector3(h.x, Math.max(1.5, h.h * 0.72), h.z);
    villageBlast(at);
    shockwave(at, 18, 0.9);
    flash(at, 1.35);
    s.shake(0.75);
    sfx.boom(1.1);
    const damagedHouses = s.damagedHouses.includes(plan.houseIndex) ? s.damagedHouses : [...s.damagedHouses, plan.houseIndex];
    useGame.setState({ phase: "overshoot", timeScale: 1, damagedHouses, overshootHouse: plan.houseIndex });
    const shot = s.shots[s.playing.index];
    const mine = !!shot && (s.hints[s.playing.index] !== undefined || (!!viewerAccount && shot.shooter.toLowerCase() === viewerAccount));
    later(700, () => {
      if (useGame.getState().playing?.index === s.playing!.index) useGame.setState({ stamp: s.playing!.index });
    });
    later(mine ? 4000 : 3000, finishShot);
    return;
  }

  // Standard shot reaching the target: the same warhead blast for every hit (it must not hint at
  // the power) until KMS returns the verdict
  useGame.setState({ phase: "impact", timeScale: 1 });
  const at = plan.impact;
  // the direction the rocket came from, so the fireball blooms in front of the face, not inside it
  const back = pathAt(plan, Math.max(0, plan.stopAt - 0.06)).sub(at);
  back.y = Math.max(0, back.y);
  if (back.lengthSq() < 1e-6) back.set(-1, 0, 0);
  back.normalize();
  const verdict = verdictOf(s, s.playing.index);
  const resolved = verdict !== undefined;
  if (verdict?.destroyed) {
    explosion(at, 1.25, "#9a9187", back);
  } else {
    impactShort(at, "#9a9187", back);
  }
  shockwave(at, 22, 0.85);
  flash(at, 0.45, 0.28);
  s.shake(0.8);
  sfx.boom(1);
  later(resolved ? 850 : 1200, afterImpact);
}

function afterImpact() {
  const s = useGame.getState();
  const plan = active.plan;
  if (!plan || !s.playing) return;
  useGame.setState({ phase: "verdict" });
  startTension();
  checkVerdict();
}

/** Called when a verdict-resolved overshoot streak reaches its village house. */
export function onOvershootImpact() {
  const arc = active.overshootArc;
  const s = useGame.getState();
  if (!arc || !s.playing) return;
  const h = HOUSES[arc.houseIndex];
  const at = new THREE.Vector3(h.x, Math.max(1.5, h.h * 0.72), h.z);
  villageBlast(at);
  shockwave(at, 18, 0.9);
  flash(at, 1.35);
  s.shake(0.75);
  sfx.boom(1.1);
  const damagedHouses = s.damagedHouses.includes(arc.houseIndex) ? s.damagedHouses : [...s.damagedHouses, arc.houseIndex];
  useGame.setState({ damagedHouses, overshootHouse: arc.houseIndex });
  const shot = s.shots[s.playing.index];
  const mine = !!shot && (s.hints[s.playing.index] !== undefined || (!!viewerAccount && shot.shooter.toLowerCase() === viewerAccount));
  later(600, () => {
    if (useGame.getState().playing?.index === s.playing!.index) useGame.setState({ stamp: s.playing!.index });
  });
  later(mine ? 3800 : 2800, finishShot);
}

/** Resolve the verdict once the chain has the public (destroyed, overshot) bits. */
export function checkVerdict() {
  const s = useGame.getState();
  if (s.phase !== "verdict" || !s.playing || !s.match) return;
  const shot = s.shots[s.playing.index];
  const verdict = verdictOf(s, s.playing.index);
  if (!verdict) return;
  stopTension();
  const at = active.plan?.impact ?? new THREE.Vector3(TARGET.x, 3, 0);

  if (verdict.destroyed && s.playing.index % 2 === 0) {
    // The opener destroyed it, but the rival still has the reply shot of this round: the target
    // is breached and holds until the reply lands (it collapses once the match is decided).
    useGame.setState({ phase: "breach", timeScale: 0.5 });
    bus.emit({ type: "hit", at });
    s.shake(0.9);
    sfx.boom(1.2);
    later(900, () => useGame.setState({ timeScale: 1 }));
    later(4200, finishShot);
  } else if (verdict.destroyed) {
    useGame.setState({ phase: "destroyed", timeScale: 0.35 });
    bus.emit({ type: "destroy", at });
    broken = true;
    s.shake(1);
    sfx.collapse();
    later(1400, () => useGame.setState({ timeScale: 1 }));
    later(6800, finishShot);
  } else if (verdict.overshot) {
    const houseIndex = pickVillageHouse(s.playing.index, s.damagedHouses);
    const h = HOUSES[houseIndex];
    const b = boundsOf(TARGETS[s.match.objectType % TARGETS.length], TARGET.x, TARGET.z);
    const start = new THREE.Vector3(TARGET.x + 1.5, Math.max(at.y + 1.5, b.max.y + 1.5), at.z);
    const end = new THREE.Vector3(h.x, Math.max(1.5, h.h * 0.72), h.z);
    active.overshootArc = {
      start,
      end,
      apexY: Math.max(start.y, end.y) + 9,
      duration: 0.72,
      simStart: simClock.now,
      houseIndex,
      impacted: false,
    };
    contrail.cut();
    useGame.setState({ phase: "overshoot", overshootHouse: houseIndex, timeScale: 1 });
    sfx.launch();
  } else {
    bus.emit({ type: "hit", at });
    useGame.setState({ phase: "standing" });
    sfx.standing();
    const mine = !!shot && (s.hints[s.playing.index] !== undefined || (!!viewerAccount && shot.shooter.toLowerCase() === viewerAccount));
    later(800, () => {
      if (useGame.getState().playing?.index === s.playing!.index) useGame.setState({ stamp: s.playing!.index });
    });
    later(mine ? 4000 : 2500, finishShot);
  }
}

function finishShot() {
  const s = useGame.getState();
  if (!s.playing) return;
  active.plan = null;
  active.overshootArc = null;
  useGame.setState({
    animated: Math.max(s.animated, s.playing.index + 1),
    playing: undefined,
    optimisticTx: s.optimisticTx?.index === s.playing.index ? undefined : s.optimisticTx,
    phase: "idle",
    stamp: undefined,
    overshootHouse: undefined,
    timeScale: 1,
  });
  maybeGameOver();
  beginNextShot();
}

function maybeGameOver() {
  const s = useGame.getState();
  if (!s.match || s.playing) return;
  if (s.match.status !== Status.Settled || s.animated < s.shots.length) return;
  if (s.phase !== "over") useGame.setState({ phase: "over" });
  const wrecked = s.match.endReason === EndReason.Destroyed || s.shots.some((sh) => sh.destroyed);
  if (wrecked && s.match.endReason !== EndReason.Stalled && !broken) {
    broken = true;
    bus.emit({ type: "destroy", at: { x: TARGET.x, y: 3, z: 0 }, instant: true });
  }
  // Replay the house picks from scratch (the same order the live shots used). Picking on top of
  // the current list always found a fresh house, so every store update burned two more of them.
  const expected: number[] = [];
  s.shots.forEach((sh, i) => {
    if (!sh.timedOut && sh.overshot && i < s.animated) {
      const idx = pickVillageHouse(i, expected);
      if (!expected.includes(idx)) expected.push(idx);
    }
  });
  const same = expected.length === s.damagedHouses.length && expected.every((h) => s.damagedHouses.includes(h));
  if (!same) useGame.setState({ damagedHouses: expected });
}

/** Mount once inside the match screen: drives shot cinematics from store changes. */
export function useShotDirector() {
  const { account } = useSiege();
  const matchId = useGame((s) => s.matchId);
  useEffect(() => {
    viewerAccount = account?.toLowerCase();
  }, [account]);
  useEffect(() => {
    bus.emit({ type: "reset" });
    const unsub = useGame.subscribe((s, prev) => {
      if (s.match?.id !== prev.match?.id) {
        cancelDirector();
        bus.emit({ type: "reset" });
        if (s.match && s.animated > 0) {
          const burned: number[] = [];
          for (let i = 0; i < Math.min(s.animated, s.shots.length); i++) {
            const sh = s.shots[i];
            if (sh.timedOut) continue;
            if (sh.overshot) {
              const idx = pickVillageHouse(i, burned);
              if (!burned.includes(idx)) burned.push(idx);
            } else if (!sh.destroyed || i % 2 === 0) {
              // a short hit, or the opener's breach (the target held for the reply)
              bus.emit({ type: "hit", at: { x: TARGET.x, y: 3, z: 0 } });
            }
          }
          if (burned.length) useGame.setState({ damagedHouses: burned });
        }
      }
      reconcileOptimistic();
      beginNextShot();
      checkVerdict();
      maybeGameOver();
    });
    reconcileOptimistic();
    beginNextShot();
    checkVerdict();
    maybeGameOver();
    return () => {
      unsub();
      cancelDirector();
      bus.emit({ type: "reset" });
    };
  }, [matchId]);
}
