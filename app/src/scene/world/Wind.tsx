import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { PALETTE } from "../layout";

const WIND_X_LIMIT = 6_000;
const WIND_Z_LIMIT = 4_000;

/**
 * A slowly wandering valley breeze (mm/s) for flags and chimney smoke. Purely cosmetic:
 * rockets always fly the same fixed arc, so the breeze never affects play.
 */
export function currentWind() {
  const t = performance.now() / 1000;
  return { x: 2_200 + Math.sin(t * 0.05) * 1_400, z: Math.sin(t * 0.031 + 1) * 1_800 };
}

function Flag({ position, color }: { position: [number, number, number]; color: string }) {
  const cloth = useRef<THREE.Mesh>(null);
  const holder = useRef<THREE.Group>(null);
  const geo = useMemo(() => new THREE.PlaneGeometry(2.6, 1.5, 14, 6).translate(1.3, 0, 0), []);
  const base = useMemo(() => Float32Array.from(geo.attributes.position.array as Float32Array), [geo]);
  const heading = useRef(0);

  useFrame((state, dt) => {
    const w = currentWind();
    const strength = Math.min(1, Math.hypot(w.x / WIND_X_LIMIT, w.z / WIND_Z_LIMIT) / 1.2);
    const target = -Math.atan2(w.z, w.x);
    let d = target - heading.current;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    heading.current += d * Math.min(1, dt * 2.5);
    holder.current!.rotation.y = heading.current;
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const t = state.clock.elapsedTime;
    const speed = 3 + strength * 9;
    for (let i = 0; i < pos.count; i++) {
      const x = base[i * 3];
      const y = base[i * 3 + 1];
      const f = x / 2.6;
      const droop = (1 - strength) * f * f * 1.1;
      pos.setXYZ(i, x * (0.85 + strength * 0.15), y - droop, Math.sin(x * 2.2 - t * speed) * f * (0.15 + strength * 0.35));
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
  });

  return (
    <group position={position}>
      <mesh position-y={3} castShadow>
        <cylinderGeometry args={[0.07, 0.09, 6, 8]} />
        <meshStandardMaterial color="#d9d4cb" metalness={0.3} roughness={0.5} />
      </mesh>
      <mesh position-y={6.05}>
        <sphereGeometry args={[0.13, 10, 8]} />
        <meshStandardMaterial color={PALETTE.team} metalness={0.6} roughness={0.3} />
      </mesh>
      <group ref={holder} position-y={5.15}>
        <mesh ref={cloth} geometry={geo} castShadow>
          <meshStandardMaterial color={color} side={THREE.DoubleSide} roughness={0.8} />
        </mesh>
      </group>
    </group>
  );
}

export function WindFlags() {
  return (
    <group>
      <Flag position={[5, 0, 10]} color="#e8463a" />
      <Flag position={[60, 0, -21]} color="#f2b632" />
      <Flag position={[108, 0, -13]} color="#e8463a" />
    </group>
  );
}
