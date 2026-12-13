import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { WORLD } from "../layout";
import { mulberry32, noise2 } from "../util";
import { heightAt, keepClear } from "./ground";
import { HOUSES } from "./Village";

/** Inside a house footprint (rotated), its doorstep, the church tower, windmill or market. */
function built(x: number, z: number) {
  for (const h of HOUSES) {
    const dx = x - h.x;
    const dz = z - h.z;
    const c = Math.cos(-h.rot);
    const s = Math.sin(-h.rot);
    const lx = dx * c + dz * s;
    const lz = -dx * s + dz * c;
    const back = h.church ? h.d / 2 + 3.4 : h.d / 2 + 0.9;
    if (Math.abs(lx) < h.w / 2 + 0.9 && lz > -back && lz < h.d / 2 + 1.4) return true;
  }
  if (Math.hypot(x - 176, z + 22) < 3.6) return true; // windmill
  if (Math.hypot(x - 164, z + 13.5) < 2) return true; // well
  return Math.abs(x - 160.5) < 2 && Math.abs(z + 19.5) < 1.6; // market stall
}

/**
 * One tuft: seven tapered blades fanned around the centre, darker at the root, bright at the tip.
 * Each blade is emitted twice (both windings) with up-facing normals, so it is lit like the lawn
 * from either side without DoubleSide's flipped back-face normals.
 */
function tuftGeometry() {
  const pos: number[] = [];
  const col: number[] = [];
  const root = new THREE.Color("#5c9a40");
  const tip = new THREE.Color("#c9ec8c");
  const r = mulberry32(4);
  const B = 6;
  for (let b = 0; b < B; b++) {
    const a = (b / B) * Math.PI * 2 + r() * 0.5;
    const h = 0.3 + r() * 0.28;
    const lean = 0.1 + r() * 0.14;
    const ox = Math.cos(a) * 0.07;
    const oz = Math.sin(a) * 0.07;
    const px = -Math.sin(a) * 0.075;
    const pz = Math.cos(a) * 0.075;
    const A = [ox - px, 0, oz - pz];
    const Bv = [ox + px, 0, oz + pz];
    const T = [ox + Math.cos(a) * lean, h, oz + Math.sin(a) * lean];
    pos.push(...A, ...Bv, ...T, ...Bv, ...A, ...T);
    for (let k = 0; k < 2; k++) col.push(root.r, root.g, root.b, root.r, root.g, root.b, tip.r, tip.g, tip.b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  return g;
}

const sway = { value: 0 };
const FADE_NEAR = 55;
const FADE_FAR = 92;

/** Grass sway in the vertex shader, phase-shifted by each instance's world position. */
function swayMaterial(params: THREE.MeshStandardMaterialParameters, amount: number, whole = false) {
  const m = new THREE.MeshStandardMaterial(params);
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = sway;
    sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\nuniform float uTime;").replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
      vec3 iw = vec3(instanceMatrix[3]);
      float sw = sin(uTime * 1.7 + iw.x * 0.31 + iw.z * 0.17) * 0.6 + sin(uTime * 2.9 + iw.x * 0.83) * 0.25;
      // shrink away with camera distance: far tufts would be sub-pixel overdraw, the lawn texture carries it
      transformed *= 1.0 - smoothstep(${FADE_NEAR.toFixed(1)}, ${FADE_FAR.toFixed(1)}, distance(iw, cameraPosition));
      float lev = ${whole ? "1.0" : "position.y"};
      transformed.x += sw * lev * ${amount.toFixed(3)};
      transformed.z += sw * lev * ${(amount * 0.45).toFixed(3)};`,
    );
  };
  m.customProgramCacheKey = () => `sway-${amount}-${whole}`;
  return m;
}

const WARM = new THREE.Color(1.08, 1.0, 0.72);
const COOL = new THREE.Color(0.85, 1.0, 0.95);
const FLOWER_COLORS = ["#ffffff", "#ffd84d", "#f48fb1", "#b39ddb", "#ff8a65", "#fff3b0"].map((c) => new THREE.Color(c));

export function Grass() {
  const meshes = useMemo(() => {
    const r = mulberry32(1234);
    const tufts: THREE.Matrix4[] = [];
    const tints: THREE.Color[] = [];
    const flowers: THREE.Matrix4[] = [];
    const petals: THREE.Color[] = [];
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const w = WORLD.xMax - WORLD.xMin;
    const d = WORLD.zMax - WORLD.zMin;
    for (let i = 0; i < 20000 && tufts.length < 5500; i++) {
      const x = WORLD.xMin + r() * w;
      const z = WORLD.zMin + r() * d;
      // clumpy: denser in noise highs, sparse in lows
      const n = noise2(x * 0.06 + 3, z * 0.06);
      if (r() > 0.25 + (n + 1) * 0.5) continue;
      if (keepClear(x, z) || built(x, z)) continue;
      const s = 0.9 + r() * 0.75;
      m.compose(new THREE.Vector3(x, heightAt(x, z), z), q.setFromEuler(e.set(0, r() * 6.28, 0)), new THREE.Vector3(s, s * (0.8 + r() * 0.5), s));
      tufts.push(m.clone());
      // near-grey multiplier with a little warm/cool drift, so tufts sit on the lawn instead of glowing
      tints.push(new THREE.Color(1, 1, 1).lerp(r() > 0.5 ? WARM : COOL, r() * 0.5).multiplyScalar(0.78 + r() * 0.3));
    }
    // flowers grow in little patches
    for (let p = 0; p < 110; p++) {
      const cx = WORLD.xMin + r() * w;
      const cz = WORLD.zMin + r() * d;
      const col = FLOWER_COLORS[Math.floor(r() * FLOWER_COLORS.length)];
      const count = 4 + Math.floor(r() * 7);
      for (let k = 0; k < count; k++) {
        const x = cx + (r() - 0.5) * 3.5;
        const z = cz + (r() - 0.5) * 3.5;
        if (keepClear(x, z) || built(x, z)) continue;
        const s = 0.09 + r() * 0.07;
        m.compose(new THREE.Vector3(x, heightAt(x, z) + 0.32 + r() * 0.2, z), q.setFromEuler(e.set(r(), r() * 6, 0)), new THREE.Vector3(s, s * 0.7, s));
        flowers.push(m.clone());
        petals.push(col);
      }
    }
    const tuftMesh = new THREE.InstancedMesh(tuftGeometry(), swayMaterial({ vertexColors: true, roughness: 1 }, 0.3), tufts.length);
    tuftMesh.name = "grass";
    tufts.forEach((mm, i) => {
      tuftMesh.setMatrixAt(i, mm);
      tuftMesh.setColorAt(i, tints[i]);
    });
    // ground mesh underneath already receives crisp shadows — skipping per-blade shadow sampling cuts ~66k shadow tris
    tuftMesh.receiveShadow = false;
    const flowerMesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), swayMaterial({ roughness: 0.7, flatShading: true }, 0.9, true), flowers.length);
    flowerMesh.name = "flowers";
    flowers.forEach((mm, i) => {
      flowerMesh.setMatrixAt(i, mm);
      flowerMesh.setColorAt(i, petals[i]);
    });
    flowerMesh.receiveShadow = false;
    for (const im of [tuftMesh, flowerMesh]) {
      im.computeBoundingSphere();
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }
    return { tuftMesh, flowerMesh };
  }, []);

  useEffect(
    () => () => {
      for (const im of [meshes.tuftMesh, meshes.flowerMesh]) {
        im.geometry.dispose();
        (im.material as THREE.Material).dispose();
        im.dispose();
      }
    },
    [meshes],
  );

  useFrame((state) => {
    sway.value = state.clock.elapsedTime;
  });

  return (
    <group>
      <primitive object={meshes.tuftMesh} />
      <primitive object={meshes.flowerMesh} />
    </group>
  );
}
