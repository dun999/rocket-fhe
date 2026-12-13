import { useFrame } from "@react-three/fiber";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { sfx } from "../../audio/sfx";
import { bus } from "../bus";
import { flash, shockwave } from "../fx/FxLayer";
import { flip } from "../fx/flipbook";
import { explosion, fx } from "../fx/particles";
import { TARGET } from "../layout";
import { EndReason, Status } from "../../lib/siege";
import { useGame } from "../../state/store";
import { geometryFor, materialFor } from "./chunkGeo";
import { breakOff, type Debris } from "./damage";
import { TARGETS, type Chunk } from "./targets";

function ChunkMesh({ c }: { c: Chunk }) {
  return <mesh geometry={geometryFor(c)} material={materialFor(c.c, c.m)} position={c.p} rotation={c.r ?? [0, 0, 0]} castShadow receiveShadow />;
}

// Rapier (physics + its wasm) only loads when something is about to collapse.
const loadRubble = () => import("./Rubble");
const Rubble = lazy(loadRubble);

/** Damage taken so far, keyed by object type so a match switch never shows stale damage. */
interface Damage {
  type: number;
  hits: number;
  removed: Set<number>;
  debris: (Debris & { start: number })[];
}
const fresh = (type: number): Damage => ({ type, hits: 0, removed: new Set(), debris: [] });

/** A piece that broke off: falls from its slot to the ground, then lies there as rubble. */
function DebrisMesh({ c, d }: { c: Chunk; d: Debris & { start: number } }) {
  const ref = useRef<THREE.Mesh>(null);
  const done = useRef(false);
  const first = useRef(true);
  useFrame(() => {
    const m = ref.current;
    if (!m || done.current) return;
    const t = Math.min(1, Math.max(0, (performance.now() / 1000 - d.start - d.delay) / d.dur));
    // restored when a match is reopened: already lying there, no landing puff
    const restored = first.current && t >= 1;
    first.current = false;
    const e = t * t; // falling accelerates
    m.position.set(d.from[0] + (d.to[0] - d.from[0]) * t, d.from[1] + (d.to[1] - d.from[1]) * e, d.from[2] + (d.to[2] - d.from[2]) * t);
    m.rotation.set(
      d.rotFrom[0] + (d.rotTo[0] - d.rotFrom[0]) * t,
      d.rotFrom[1] + (d.rotTo[1] - d.rotFrom[1]) * t,
      d.rotFrom[2] + (d.rotTo[2] - d.rotFrom[2]) * t,
    );
    if (t >= 1) {
      done.current = true;
      if (restored) return;
      // a puff of dust where it lands
      if (!flip.emit({ kind: "dust", pos: { x: TARGET.x + d.to[0], y: 0.05, z: TARGET.z + d.to[2] }, size: 3.2, life: 1.8, roll: 0, alpha: 0.85 }))
        fx.emit({
        layer: "puff",
        pos: { x: TARGET.x + d.to[0], y: 0.4, z: TARGET.z + d.to[2] },
        vel: { x: 0, y: 0.8, z: 0 },
        life: 1.2,
        size: 0.9,
        grow: 1.8,
        color: "#cbb89a",
        color2: "#e9e1d4",
        drag: 1.2,
        lift: 0.3,
        spin: 0.4,
      });
    }
  });
  return <mesh ref={ref} geometry={geometryFor(c)} material={materialFor(c.c, c.m)} position={d.from} rotation={d.rotFrom} castShadow receiveShadow />;
}

/** In the lobby, showcase every target in turn. */
function useShowcase() {
  const lobby = useGame((s) => s.screen === "lobby");
  const [i, setI] = useState(0);
  useEffect(() => {
    if (!lobby) return;
    const iv = setInterval(() => setI((v) => (v + 1) % TARGETS.length), 7000);
    return () => clearInterval(iv);
  }, [lobby]);
  return i;
}

export function Target() {
  const showcase = useShowcase();
  const inMatch = useGame((s) => s.screen === "match");
  useEffect(() => {
    if (inMatch) void loadRubble();
  }, [inMatch]);
  const objectType = useGame((s) => (s.screen === "lobby" ? showcase : (s.match?.objectType ?? 0)));
  const def = TARGETS[objectType % TARGETS.length];
  const group = useRef<THREE.Group>(null);
  const wobble = useRef(0);
  // damage lives in a ref (several hits can arrive in one tick when a match is restored);
  // `bump` re-renders after each change
  const damage = useRef<Damage>(fresh(-1));
  const [, bump] = useState(0);
  const [brokenState, setBroken] = useState<{ type: number; impact: THREE.Vector3; instant: boolean; chunks: Chunk[] } | null>(null);
  /** The pieces still standing, frozen when the collapse starts. */
  const standing = (type: number) => {
    const all = TARGETS[type % TARGETS.length].chunks;
    const d = damage.current;
    return d.type === type ? all.filter((_, i) => !d.removed.has(i)) : all;
  };
  const dmg = damage.current.type === objectType ? damage.current : fresh(objectType);
  const broken = brokenState && brokenState.type === objectType ? brokenState : null;

  // a finished match whose target fell always shows rubble, even if this component remounted
  // (a destroy win, or a double destroy at identical power that ended level)
  const settledDestroyed = useGame(
    (s) =>
      s.screen === "match" &&
      s.phase === "over" &&
      s.match?.status === Status.Settled &&
      (s.match.endReason === EndReason.Destroyed || s.shots.some((sh) => sh.destroyed)),
  );
  useEffect(() => {
    if (settledDestroyed && !broken) setBroken({ type: objectType, impact: new THREE.Vector3(0, 3, 0), instant: true, chunks: standing(objectType) });
  }, [settledDestroyed, broken, objectType]);

  useEffect(() => {
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const clearTimers = () => {
      timers.forEach(clearTimeout);
      timers.clear();
    };
    const later = (ms: number, fn: () => void) => {
      const id = setTimeout(() => {
        timers.delete(id);
        fn();
      }, ms);
      timers.add(id);
    };
    const off = bus.on((e) => {
      if (e.type === "reset") {
        clearTimers();
        setBroken(null);
        damage.current = fresh(-1);
        bump((v) => v + 1);
        return;
      }
      // read the type at event time: events can arrive before this component re-renders
      const g = useGame.getState();
      const type = g.screen === "lobby" ? 0 : (g.match?.objectType ?? 0);
      const tdef = TARGETS[type % TARGETS.length];
      const local = new THREE.Vector3(e.at.x - TARGET.x, e.at.y, e.at.z - TARGET.z);
      if (e.type === "hit") {
        if (damage.current.type !== type) damage.current = fresh(type);
        const d = damage.current;
        d.hits += 1;
        const now = performance.now() / 1000 - (e.instant ? 10 : 0);
        const pieces = breakOff(tdef.chunks, d.removed, d.hits, local, type);
        pieces.forEach((p) => d.removed.add(p.i));
        d.debris = [...d.debris, ...pieces.map((p) => ({ ...p, start: now }))];
        if (!e.instant) {
          wobble.current = 1;
          const stage = d.hits;
          if (pieces.length) later(120, () => sfx.crumble(stage));
        }
        bump((v) => v + 1);
      } else if (e.type === "destroy") {
        setBroken({ type, impact: local, instant: !!e.instant, chunks: standing(type) });
        if (!e.instant) {
          const at = new THREE.Vector3(e.at.x, Math.max(1.5, e.at.y), e.at.z);
          explosion(at, 2.2, tdef.chunks[0].c);
          shockwave(at, 34, 1.2);
          flash(at, 2.2, 0.6);
          // secondary blasts ripple through the structure
          [0.25, 0.5, 0.8, 1.15].forEach((t, i) =>
            later(t * 1000, () => {
              const c = tdef.chunks[Math.floor(Math.random() * tdef.chunks.length)];
              const p = { x: TARGET.x + c.p[0], y: c.p[1] + 1, z: TARGET.z + c.p[2] };
              explosion(p, 0.9 - i * 0.1, c.c);
              flash(p, 0.8, 0.3);
            }),
          );
          // dust cloud rolling outwards (volumetric when available, then a lighter procedural layer)
          for (let i = 0; i < 6; i++) {
            const a = (i / 6) * Math.PI * 2;
            flip.emit({ kind: "dust", pos: { x: TARGET.x + Math.cos(a) * 4, y: 0.05, z: TARGET.z + Math.sin(a) * 4 }, size: 14, life: 3.2, delay: i * 0.08, vel: { x: Math.cos(a) * 3, y: 0, z: Math.sin(a) * 3 }, drag: 0.8, roll: 0 });
          }
          flip.emit({ kind: "smoke", pos: { x: TARGET.x, y: 3, z: TARGET.z }, size: 12, life: 4.5, delay: 0.4, vel: { x: 0.5, y: 1.2, z: 0 }, drag: 0.15, alpha: 0.75 });
          const n = flip.has("dust") ? 25 : 70;
          for (let i = 0; i < n; i++) {
            const a = Math.random() * Math.PI * 2;
            const r = 2 + Math.random() * 9;
            fx.emit({
              layer: "puff",
              pos: { x: TARGET.x + Math.cos(a) * r, y: 0.4 + Math.random() * 2.5, z: TARGET.z + Math.sin(a) * r },
              vel: { x: Math.cos(a) * (5 + Math.random() * 5), y: 0.5 + Math.random() * 2.5, z: Math.sin(a) * (5 + Math.random() * 5) },
              life: 1.6 + Math.random() * 2,
              size: 0.6 + Math.random() * 0.8,
              grow: 2.0,
              color: "#cbb89a",
              color2: "#e9e1d4",
              drag: 1.1,
              lift: 0.5,
              spin: 0.5,
            });
          }
        }
      }
    });
    return () => {
      off();
      clearTimers();
    };
  }, []);

  useFrame((state, dt) => {
    const g = group.current;
    if (!g) return;
    if (wobble.current > 0.001) {
      wobble.current *= Math.exp(-dt * 4.5);
      const t = state.clock.elapsedTime;
      g.rotation.z = Math.sin(t * 38) * 0.025 * wobble.current;
      g.rotation.x = Math.sin(t * 31 + 1) * 0.018 * wobble.current;
      g.position.y = Math.abs(Math.sin(t * 44)) * 0.12 * wobble.current;
    } else {
      g.rotation.set(0, 0, 0);
      g.position.y = 0;
    }
  });

  return (
    <group position={[TARGET.x, 0, TARGET.z]}>
      {broken ? (
        <Suspense fallback={null}>
          <Rubble chunks={broken.chunks} impact={broken.impact} instant={broken.instant} />
        </Suspense>
      ) : (
        <group ref={group}>
          {def.chunks.map((c, i) => (dmg.removed.has(i) ? null : <ChunkMesh key={`${objectType}-${i}`} c={c} />))}
        </group>
      )}
      {/* pieces knocked off by earlier hits */}
      {dmg.debris.map((d) => (
        <DebrisMesh key={`${objectType}-d${d.i}`} c={def.chunks[d.i]} d={d} />
      ))}
      {/* scorched ground under the target after destruction */}
      {broken && (
        <mesh rotation-x={-Math.PI / 2} position-y={0.04}>
          <circleGeometry args={[11, 40]} />
          <meshStandardMaterial color="#3d3530" transparent opacity={0.55} depthWrite={false} />
        </mesh>
      )}
    </group>
  );
}
