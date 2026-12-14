import { useFrame } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { Contrail, contrail } from "./Contrail";
import { flip } from "./flipbook";
import { CAP, fx, type Layer } from "./particles";
import { simClock } from "../clock";

/** Transient effects that are not particles: shockwave rings + flash lights. */
interface Ring {
  x: number;
  y: number;
  z: number;
  start: number;
  life: number;
  radius: number;
}
interface Flash {
  x: number;
  y: number;
  z: number;
  start: number;
  life: number;
  power: number;
}
export const transient = { rings: [] as Ring[], flashes: [] as Flash[] };

/**
 * The flying rocket's exhaust glow, written by the Launcher each frame. It shares FxLayer's one
 * point light with the flashes: a light that appears or disappears changes the scene's light count,
 * which makes three.js recompile every lit material (a multi-second freeze on the first shot).
 */
export const rocketGlow = { on: false, x: 0, y: 0, z: 0 };

export function shockwave(at: THREE.Vector3Like, radius = 18, life = 0.9) {
  transient.rings.push({ x: at.x, y: Math.max(0.15, at.y * 0.05), z: at.z, start: simClock.now, life, radius });
}
export function flash(at: THREE.Vector3Like, power = 1, life = 0.35) {
  transient.flashes.push({ x: at.x, y: at.y + 1.5, z: at.z, start: simClock.now, life, power });
}

const RING_MAX = 6;

export function FxLayer() {
  const geos = useMemo(
    () => ({
      puff: new THREE.IcosahedronGeometry(1, 2),
      glow: new THREE.IcosahedronGeometry(1, 1),
      spark: new THREE.BoxGeometry(1, 1, 1),
      debris: new THREE.BoxGeometry(1, 1, 1),
    }),
    [],
  );
  const mats = useMemo(
    () => ({
      // smooth + a little self-light: reads as soft cartoon smoke, not faceted rock
      puff: new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0, emissive: new THREE.Color("#3a3632"), emissiveIntensity: 0.5 }),
      glow: new THREE.MeshBasicMaterial({ toneMapped: false }),
      spark: new THREE.MeshBasicMaterial({ toneMapped: false }),
      debris: new THREE.MeshStandardMaterial({ roughness: 0.9, flatShading: true }),
    }),
    [],
  );
  const refs = {
    puff: useRef<THREE.InstancedMesh>(null),
    glow: useRef<THREE.InstancedMesh>(null),
    spark: useRef<THREE.InstancedMesh>(null),
    debris: useRef<THREE.InstancedMesh>(null),
  };

  useLayoutEffect(() => {
    (Object.keys(refs) as Layer[]).forEach((k) => {
      const m = refs[k].current!;
      // instanceColor must exist before first setColorAt
      m.setColorAt(0, new THREE.Color("white"));
      m.count = 0;
      m.frustumCulled = false;
      fx.meshes[k] = m;
    });
    void flip.load(import.meta.env.BASE_URL);
    // dev aid: trigger effects from the console (e.g. __fx.flip.emit({kind: "smoke", …}))
    if (import.meta.env.DEV) (window as unknown as { __fx: unknown }).__fx = { flip, fx, contrail };
    return () => {
      fx.meshes = {};
      fx.clear();
      flip.clear();
      transient.rings.length = 0;
      transient.flashes.length = 0;
      Object.values(geos).forEach((g) => g.dispose());
      Object.values(mats).forEach((m) => m.dispose());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const ringRefs = useRef<(THREE.Mesh | null)[]>([]);
  const lightRef = useRef<THREE.PointLight>(null);

  useFrame((_, delta) => {
    const dt = Math.min(delta, 1 / 20);
    // simClock is advanced by <SimClock/>; particles use the same scaled dt
    fx.update(dt * simClock.scale);
    flip.update(dt * simClock.scale);

    // rings
    const now = simClock.now;
    transient.rings = transient.rings.filter((r) => now - r.start < r.life);
    for (let i = 0; i < RING_MAX; i++) {
      const mesh = ringRefs.current[i];
      if (!mesh) continue;
      const r = transient.rings[i];
      if (!r) {
        mesh.visible = false;
        continue;
      }
      const t = (now - r.start) / r.life;
      const ease = 1 - Math.pow(1 - t, 3);
      mesh.visible = true;
      mesh.position.set(r.x, r.y, r.z);
      mesh.scale.setScalar(0.5 + ease * r.radius);
      (mesh.material as THREE.MeshBasicMaterial).opacity = 0.5 * Math.pow(1 - t, 1.6);
    }

    // flash light (latest active flash), else the rocket's exhaust glow; always in the scene
    transient.flashes = transient.flashes.filter((f) => now - f.start < f.life);
    const light = lightRef.current!;
    const f = transient.flashes[transient.flashes.length - 1];
    if (f) {
      const t = (now - f.start) / f.life;
      light.position.set(f.x, f.y, f.z);
      light.intensity = 9000 * f.power * Math.pow(1 - t, 2);
      light.distance = 70;
    } else if (rocketGlow.on) {
      light.position.set(rocketGlow.x, rocketGlow.y, rocketGlow.z);
      light.intensity = 60;
      light.distance = 18;
    } else light.intensity = 0;
  });

  return (
    <group>
      <instancedMesh ref={refs.puff} args={[geos.puff, mats.puff, CAP.puff]} castShadow />
      <instancedMesh ref={refs.glow} args={[geos.glow, mats.glow, CAP.glow]} />
      <instancedMesh ref={refs.spark} args={[geos.spark, mats.spark, CAP.spark]} />
      <instancedMesh ref={refs.debris} args={[geos.debris, mats.debris, CAP.debris]} castShadow />
      <Contrail />
      <primitive object={flip.group} />
      {Array.from({ length: RING_MAX }, (_, i) => (
        <mesh key={i} ref={(m) => (ringRefs.current[i] = m)} rotation-x={-Math.PI / 2} visible={false}>
          <ringGeometry args={[0.94, 1, 72]} />
          <meshBasicMaterial color="#fff5e0" transparent opacity={0.8} depthWrite={false} toneMapped={false} side={THREE.DoubleSide} />
        </mesh>
      ))}
      <pointLight ref={lightRef} color="#ffb361" intensity={0} distance={70} decay={2} />
    </group>
  );
}
