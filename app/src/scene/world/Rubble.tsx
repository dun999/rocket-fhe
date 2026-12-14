import { BallCollider, ConeCollider, CuboidCollider, CylinderCollider, Physics, RigidBody } from "@react-three/rapier";
import { useMemo } from "react";
import * as THREE from "three";
import { geometryFor, materialFor } from "./chunkGeo";
import type { Chunk } from "./targets";

function colliderFor(c: Chunk) {
  const [a, b, d] = c.s;
  switch (c.shape) {
    case "cyl":
      return <CylinderCollider args={[b / 2, a]} />;
    case "cone":
    case "cone4":
      return <ConeCollider args={[b / 2, a * 0.9]} />;
    case "dome":
      return <BallCollider args={[a * 0.7]} position={[0, a * 0.3, 0]} />;
    default:
      return <CuboidCollider args={[a / 2, b / 2, d / 2]} />;
  }
}

export interface Collapse {
  chunks: Chunk[];
  impact: THREE.Vector3;
  instant: boolean;
}

/**
 * The physics world for a collapse. Target mounts it (empty and paused) as soon as a match opens, so
 * Rapier's wasm is initialised before anything falls, instead of the target vanishing while it loads.
 */
export default function Rubble({ collapse }: { collapse: Collapse | null }) {
  return (
    <Physics gravity={[0, -16, 0]} timeStep="vary" paused={!collapse}>
      {collapse && <Bodies key={idOf(collapse)} {...collapse} />}
    </Physics>
  );
}

// each collapse gets fresh rigid bodies (a body keeps its own pose once created)
const ids = new WeakMap<Collapse, number>();
let lastId = 0;
function idOf(c: Collapse) {
  let id = ids.get(c);
  if (id === undefined) ids.set(c, (id = ++lastId));
  return id;
}

/** Chunks as dynamic rigid bodies, blasted away from the impact point. */
function Bodies({ chunks, impact, instant }: Collapse) {
  const bodies = useMemo(
    () =>
      chunks.map((c) => {
        const p = new THREE.Vector3(...c.p);
        const away = p.clone().sub(impact).add(new THREE.Vector3(0, 1.2, 0));
        const dist = away.length();
        away.normalize();
        // instant = a match reopened after the collapse: no blast, but the pieces still have to
        // topple into a pile (stacked blocks barely nudged would just stay standing)
        const power = (instant ? Math.max(2.5, 9 - dist * 0.45) : Math.max(3, 17 - dist * 0.9)) / Math.sqrt(c.heavy ?? 1);
        const jitter = () => (Math.random() - 0.5) * (instant ? 3 : 5);
        // reopened: also splay tall pieces outward from the target's own centre, so towers fall over
        const out = instant ? new THREE.Vector3(c.p[0], 0, c.p[2]).normalize().multiplyScalar(0.55 * c.p[1]) : new THREE.Vector3();
        return {
          c,
          lin: [away.x * power + out.x + jitter() + (instant ? 1 : 2.5), away.y * power * (instant ? 0.4 : 1) + Math.random() * (instant ? 2 : 6), away.z * power + out.z + jitter()] as [number, number, number],
          ang: [jitter() * 1.5, jitter() * 1.5, jitter() * 1.5] as [number, number, number],
        };
      }),
    [chunks, impact, instant],
  );
  return (
    <>
      <RigidBody type="fixed" colliders={false}>
        <CuboidCollider args={[80, 0.5, 80]} position={[0, -0.5, 0]} friction={1.2} />
      </RigidBody>
      {bodies.map(({ c, lin, ang }, i) => (
        <RigidBody
          key={i}
          colliders={false}
          position={c.p}
          rotation={c.r ?? [0, 0, 0]}
          linearVelocity={lin}
          angularVelocity={ang}
          linearDamping={0.15}
          angularDamping={0.4}
          mass={(c.heavy ?? 1) * c.s[0] * c.s[1] * c.s[2]}
          restitution={0.15}
          friction={0.9}
        >
          {colliderFor(c)}
          <mesh geometry={geometryFor(c)} material={materialFor(c.c, c.m)} castShadow receiveShadow />
        </RigidBody>
      ))}
    </>
  );
}

