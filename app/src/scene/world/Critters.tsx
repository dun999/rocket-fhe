import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { env } from "../env";
import { mulberry32, noise2 } from "../util";
import { heightAt, keepClear } from "./ground";

const time = { value: 0 };

/**
 * Low-poly gull: a slim body plus two wings split into inner and outer panels. `aWing` is 0 on
 * the body, 0.4 at the elbow and 1 at the tip, and drives the flap in the vertex shader.
 */
function gullGeometry() {
  const P: number[] = [];
  const C: number[] = [];
  const W: number[] = [];
  const white = new THREE.Color("#f6f4ef");
  const grey = new THREE.Color("#b9c0c8");
  const dark = new THREE.Color("#33373d");
  const beak = new THREE.Color("#f0b03a");
  const tri = (a: number[], b: number[], c: number[], col: THREE.Color[], w: number[]) => {
    P.push(...a, ...b, ...c);
    for (const k of col) C.push(k.r, k.g, k.b);
    W.push(...w);
  };
  // body (nose along +z)
  const nose = [0, 0, 0.75], tail = [0, 0.02, -0.7], top = [0, 0.16, 0.05], l = [-0.13, 0, 0.05], r = [0.13, 0, 0.05], belly = [0, -0.1, 0.05];
  for (const [a, b] of [[l, top], [top, r], [r, belly], [belly, l]] as const) {
    tri(nose, a, b, [white, white, white], [0, 0, 0]);
    tri(tail, b, a, [white, white, white], [0, 0, 0]);
  }
  tri([0, 0.02, 0.75], [0.04, 0, 0.9], [-0.04, 0, 0.9], [beak, beak, beak], [0, 0, 0]);
  // wings: inner panel (body → elbow) and outer panel (elbow → tip), both sides
  for (const s of [1, -1]) {
    const root0 = [s * 0.1, 0.04, 0.22], root1 = [s * 0.1, 0.04, -0.12];
    const elb0 = [s * 0.75, 0.06, 0.12], elb1 = [s * 0.75, 0.06, -0.16];
    const tip = [s * 1.45, 0.02, -0.18];
    tri(root0, elb0, root1, [grey, grey, grey], [0, 0.4, 0]);
    tri(root1, elb0, elb1, [grey, grey, grey], [0, 0.4, 0.4]);
    tri(elb0, tip, elb1, [grey, dark, grey], [0.4, 1, 0.4]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(C, 3));
  g.setAttribute("aWing", new THREE.Float32BufferAttribute(W, 1));
  g.computeVertexNormals();
  return g;
}

function gullMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide, flatShading: true });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = time;
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nuniform float uTime;\nattribute float aWing;")
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        // per-bird phase from its position; glide (wings level) part of the cycle like real gulls
        vec3 bp = vec3(instanceMatrix[3]);
        float ph = uTime * 7.5 + bp.x * 0.37 + bp.z * 0.23;
        float glide = smoothstep(0.2, 0.7, sin(uTime * 0.6 + bp.x * 0.11));
        float flap = sin(ph) * (1.0 - glide * 0.85);
        transformed.y += flap * aWing * 0.75 - aWing * aWing * 0.08;
        transformed.x *= 1.0 - abs(flap) * aWing * 0.12;`,
      );
  };
  m.customProgramCacheKey = () => "gull";
  return m;
}

interface Flock {
  cx: number;
  cz: number;
  y: number;
  radius: number;
  speed: number;
  phase: number;
  birds: { side: number; back: number; up: number; jitter: number }[];
}

function makeFlocks(): Flock[] {
  const r = mulberry32(808);
  const spots = [
    // over the field and the village: close enough to read in gameplay shots
    [60, -40, 32, 46, 0.11, 5],
    [150, 30, 38, 34, -0.13, 4],
    [100, 45, 28, 52, 0.09, 3],
    // distant flocks drifting in front of the mountains
    [-60, -220, 70, 160, 0.05, 7],
    [260, 140, 85, 190, -0.04, 6],
  ] as const;
  return spots.map(([cx, cz, y, radius, speed, n]) => ({
    cx,
    cz,
    y,
    radius,
    speed,
    phase: r() * Math.PI * 2,
    // loose V formation
    birds: Array.from({ length: n }, (_, i) => ({ side: i === 0 ? 0 : (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 2.4, back: Math.ceil(i / 2) * 2.2, up: (r() - 0.5) * 1.2, jitter: r() * 10 })),
  }));
}

function Birds() {
  const flocks = useMemo(() => makeFlocks(), []);
  const count = flocks.reduce((n, f) => n + f.birds.length, 0);
  const mesh = useMemo(() => {
    const im = new THREE.InstancedMesh(gullGeometry(), gullMaterial(), count);
    im.name = "gulls";
    im.frustumCulled = false;
    im.castShadow = true;
    return im;
  }, [count]);
  useEffect(
    () => () => {
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
      mesh.dispose();
    },
    [mesh],
  );
  const tmp = useMemo(() => ({ m: new THREE.Matrix4(), q: new THREE.Quaternion(), e: new THREE.Euler(0, 0, 0, "YXZ"), p: new THREE.Vector3(), s: new THREE.Vector3() }), []);

  useFrame((state) => {
    const t = state.clock.elapsedTime;
    time.value = t;
    // birds head home at dusk: shrink away over the sunset, gone by night
    const present = 1 - THREE.MathUtils.smoothstep(env.t, 0.25, 0.55);
    let k = 0;
    for (const f of flocks) {
      const a = f.phase + t * f.speed;
      const dir = Math.sign(f.speed);
      // centre of the flock walks a wobbly circle
      const wob = 1 + 0.18 * Math.sin(t * 0.13 + f.phase);
      const cx = f.cx + Math.cos(a) * f.radius * wob;
      const cz = f.cz + Math.sin(a) * f.radius * wob;
      const heading = Math.atan2(-Math.sin(a) * dir, Math.cos(a) * dir); // yaw whose forward (sinθ, cosθ) is the tangent
      const bank = -dir * 0.35;
      for (const b of f.birds) {
        const sx = Math.cos(heading), sz = -Math.sin(heading); // local right
        const fx = Math.sin(heading), fz = Math.cos(heading); // local forward
        const jx = noise2(t * 0.3 + b.jitter, 1) * 0.8;
        const jy = noise2(t * 0.25, b.jitter) * 0.9;
        tmp.p.set(cx + sx * (b.side + jx) - fx * b.back, f.y + b.up + jy + Math.sin(t * 0.4 + f.phase) * 2, cz + sz * (b.side + jx) - fz * b.back);
        tmp.e.set(-jy * 0.08, heading, bank + jx * 0.1);
        tmp.q.setFromEuler(tmp.e);
        const sc = (f.radius > 100 ? 2.4 : 1.25) * present;
        tmp.m.compose(tmp.p, tmp.q, tmp.s.setScalar(sc));
        mesh.setMatrixAt(k++, tmp.m);
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.visible = present > 0.001;
  });

  return <primitive object={mesh} />;
}

const FIREFLIES = 170;

/** Night only: little HDR sparks drifting over the meadows, blinking out of sync. */
function Fireflies() {
  const data = useMemo(() => {
    const r = mulberry32(55);
    const out: { x: number; z: number; y: number; seed: number; rate: number }[] = [];
    // clustered near the tree lines and village fences, where the camera often looks
    const homes = [[30, -34], [70, 34], [100, -36], [135, 28], [170, -29], [182, 10], [-10, 26], [45, 40]];
    while (out.length < FIREFLIES) {
      const [hx, hz] = homes[Math.floor(r() * homes.length)];
      const x = hx + (r() - 0.5) * 26;
      const z = hz + (r() - 0.5) * 12;
      if (keepClear(x, z)) continue;
      out.push({ x, z, y: heightAt(x, z) + 0.6 + r() * 2.4, seed: r() * 100, rate: 0.6 + r() * 0.9 });
    }
    return out;
  }, []);
  const mesh = useMemo(() => {
    const im = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.07, 0), new THREE.MeshBasicMaterial({ color: new THREE.Color(2.6, 3.2, 0.9), toneMapped: false }), FIREFLIES);
    im.name = "fireflies";
    im.frustumCulled = false;
    return im;
  }, []);
  useEffect(
    () => () => {
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
      mesh.dispose();
    },
    [mesh],
  );
  const tmp = useMemo(() => ({ m: new THREE.Matrix4(), q: new THREE.Quaternion(), p: new THREE.Vector3(), s: new THREE.Vector3() }), []);
  useFrame((state) => {
    const night = THREE.MathUtils.smoothstep(env.glow, 0.5, 0.95);
    mesh.visible = night > 0.001;
    if (!mesh.visible) return;
    const t = state.clock.elapsedTime;
    data.forEach((f, i) => {
      const wx = noise2(t * 0.12 * f.rate + f.seed, 0.5) * 3;
      const wz = noise2(0.5, t * 0.12 * f.rate + f.seed) * 3;
      const wy = Math.sin(t * 0.7 * f.rate + f.seed) * 0.5;
      // slow pulse with long dark gaps
      const blink = Math.pow(Math.max(0, Math.sin(t * f.rate * 1.3 + f.seed)), 6);
      tmp.p.set(f.x + wx, f.y + wy, f.z + wz);
      tmp.m.compose(tmp.p, tmp.q, tmp.s.setScalar((0.35 + blink * 1.4) * night));
      mesh.setMatrixAt(i, tmp.m);
    });
    mesh.instanceMatrix.needsUpdate = true;
  });
  return <primitive object={mesh} />;
}

export function Critters() {
  return (
    <group>
      <Birds />
      <Fireflies />
    </group>
  );
}
