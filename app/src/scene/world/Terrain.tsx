import { useMemo } from "react";
import * as THREE from "three";
import { PALETTE, TARGET, VILLAGE, WORLD } from "../layout";
import { mulberry32, noise2 } from "../util";
import { Grass } from "./Grass";
import { grassDetailTexture, heightAt, meadowColor, ROADS, roadTexture } from "./ground";
import { GROUND_SEGS, Landscape } from "./Landscape";

function useGround() {
  return useMemo(() => {
    const w = WORLD.xMax - WORLD.xMin;
    const d = WORLD.zMax - WORLD.zMin;
    // same border vertices as the valley's first ring, so the two meshes meet without a seam
    const g = new THREE.PlaneGeometry(w, d, GROUND_SEGS.x, GROUND_SEGS.z);
    g.rotateX(-Math.PI / 2);
    g.translate(WORLD.xMin + w / 2, 0, WORLD.zMin + d / 2);
    const pos = g.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const c = new THREE.Color();
    const dirt = new THREE.Color(PALETTE.dirt);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      pos.setY(i, heightAt(x, z));
      meadowColor(x, z, heightAt(x, z), c);
      // worn dirt around the launcher pad and the target
      const dl = Math.hypot(x, z) / 14;
      const dt = Math.hypot((x - TARGET.x) / 14, z / 12);
      const wear = Math.max(0, 1 - Math.min(dl, dt));
      c.lerp(dirt, wear * 0.55);
      colors.set([c.r, c.g, c.b], i * 3);
    }
    g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    g.computeVertexNormals();
    return g;
  }, []);
}

function Roads() {
  const roads = useMemo(() => {
    const base = roadTexture();
    return ROADS.map((r) => {
      const tex = base.clone();
      tex.repeat.set(r.len / (r.width * 3.2), 1);
      tex.needsUpdate = true;
      const mat = new THREE.MeshStandardMaterial({ map: tex, alphaTest: 0.5, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2 });
      return { r, mat };
    });
  }, []);
  return (
    <group position-y={0.025}>
      {roads.map(({ r, mat }, i) => (
        <mesh key={i} position={[r.x, 0, r.z]} rotation={[-Math.PI / 2, 0, r.axis === "z" ? Math.PI / 2 : 0]} material={mat} receiveShadow>
          <planeGeometry args={[r.len, r.width]} />
        </mesh>
      ))}
    </group>
  );
}

/** Dashed outline of the target pad + village boundary: 1 instanced draw call. */
function ZoneMarkers() {
  const mesh = useMemo(() => {
    const dashes: { x: number; z: number; sx: number; sz: number; rot: number; color: string }[] = [];
    const step = 2;
    for (let x = TARGET.xMin; x < TARGET.xMax - 0.1; x += step) {
      dashes.push({ x: x + step * 0.3, z: -TARGET.halfWidth, sx: step * 0.6, sz: 0.35, rot: 0, color: "#fff8e6" });
      dashes.push({ x: x + step * 0.3, z: TARGET.halfWidth, sx: step * 0.6, sz: 0.35, rot: 0, color: "#fff8e6" });
    }
    for (let z = -TARGET.halfWidth; z < TARGET.halfWidth - 0.1; z += step) {
      dashes.push({ x: TARGET.xMin, z: z + step * 0.3, sx: step * 0.6, sz: 0.35, rot: Math.PI / 2, color: "#fff8e6" });
      dashes.push({ x: TARGET.xMax, z: z + step * 0.3, sx: step * 0.6, sz: 0.35, rot: Math.PI / 2, color: "#fff8e6" });
    }
    for (const z of [-VILLAGE.halfWidth, VILLAGE.halfWidth]) {
      dashes.push({ x: VILLAGE.xMin + 0.5, z, sx: 1, sz: 1, rot: 0, color: "#ff6a4d" });
    }
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.72, depthWrite: false });
    const im = new THREE.InstancedMesh(geo, mat, dashes.length);
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const p = new THREE.Vector3();
    const s = new THREE.Vector3();
    const c = new THREE.Color();
    dashes.forEach((d, i) => {
      q.setFromEuler(e.set(0, d.rot, 0));
      m4.compose(p.set(d.x, 0.06, d.z), q, s.set(d.sx, 1, d.sz));
      im.setMatrixAt(i, m4);
      im.setColorAt(i, c.set(d.color));
    });
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    return im;
  }, []);
  return <primitive object={mesh} />;
}

/** Instanced low-poly trees, bushes and rocks scattered off the play lane. */
function Flora() {
  const data = useMemo(() => {
    const r = mulberry32(42);
    const trees: { x: number; z: number; s: number; y: number; tint: number }[] = [];
    const rocks: { x: number; z: number; s: number; y: number; rot: number }[] = [];
    const avoid = (x: number, z: number) =>
      (Math.abs(z) < 31 && x > -24 && x < 184) || // play lane + village
      Math.hypot(x, z) < 18;
    for (let i = 0; i < 900 && trees.length < 230; i++) {
      const x = WORLD.xMin + 3 + r() * (WORLD.xMax - WORLD.xMin - 6);
      const z = WORLD.zMin + 3 + r() * (WORLD.zMax - WORLD.zMin - 6);
      if (avoid(x, z)) continue;
      // cluster: favour noise peaks
      if (noise2(x * 0.04 + 11, z * 0.04) < -0.15) continue;
      trees.push({ x, z, s: 0.8 + r() * 0.9, y: heightAt(x, z), tint: r() });
    }
    // a few trees framing the village edges
    for (const [x, z] of [[186, -20], [188, 6], [184, 22], [133, 30], [168, 31], [140, -31]]) trees.push({ x, z, s: 1.1, y: 0, tint: r() });
    for (let i = 0; i < 90; i++) {
      const x = WORLD.xMin + 3 + r() * (WORLD.xMax - WORLD.xMin - 6);
      const z = WORLD.zMin + 3 + r() * (WORLD.zMax - WORLD.zMin - 6);
      if (avoid(x, z) && Math.abs(z) < 24) continue;
      rocks.push({ x, z, s: 0.4 + r() * 1.3, y: heightAt(x, z), rot: r() * 6 });
    }
    return { trees, rocks };
  }, []);

  const meshes = useMemo(() => {
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const trunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.22, 0.34, 1.6, 6), new THREE.MeshStandardMaterial({ color: PALETTE.woodDark, flatShading: true }), data.trees.length);
    const crown = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1.6, 0), new THREE.MeshStandardMaterial({ flatShading: true, roughness: 0.9 }), data.trees.length);
    const crown2 = new THREE.InstancedMesh(new THREE.ConeGeometry(1.3, 2.4, 7), new THREE.MeshStandardMaterial({ flatShading: true, roughness: 0.9 }), data.trees.length);
    const rock = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(1, 0), new THREE.MeshStandardMaterial({ color: PALETTE.rock, flatShading: true }), data.rocks.length);
    const greens = ["#4f9a3e", "#3f8a3a", "#6aac45", "#2f7a3c"].map((c) => new THREE.Color(c));
    data.trees.forEach((t, i) => {
      const pine = t.tint > 0.55;
      m4.compose(new THREE.Vector3(t.x, t.y + 0.8 * t.s, t.z), q.identity(), new THREE.Vector3(t.s, t.s, t.s));
      trunk.setMatrixAt(i, m4);
      const col = greens[Math.floor(t.tint * greens.length) % greens.length];
      if (pine) {
        m4.compose(new THREE.Vector3(t.x, t.y + 2.7 * t.s, t.z), q, new THREE.Vector3(t.s, t.s * 1.3, t.s));
        crown2.setMatrixAt(i, m4);
        crown2.setColorAt(i, col);
        m4.makeScale(0, 0, 0);
        crown.setMatrixAt(i, m4);
        crown.setColorAt(i, col);
      } else {
        q.setFromEuler(new THREE.Euler(0, t.tint * 6, 0));
        m4.compose(new THREE.Vector3(t.x, t.y + 2.6 * t.s, t.z), q, new THREE.Vector3(t.s, t.s * 0.95, t.s));
        crown.setMatrixAt(i, m4);
        crown.setColorAt(i, col);
        m4.makeScale(0, 0, 0);
        crown2.setMatrixAt(i, m4);
        crown2.setColorAt(i, col);
        q.identity();
      }
    });
    data.rocks.forEach((k, i) => {
      q.setFromEuler(new THREE.Euler(k.rot, k.rot * 2, 0));
      m4.compose(new THREE.Vector3(k.x, k.y + k.s * 0.3, k.z), q, new THREE.Vector3(k.s * 1.3, k.s * 0.8, k.s));
      rock.setMatrixAt(i, m4);
    });
    for (const m of [trunk, crown, crown2, rock]) {
      m.castShadow = true;
      m.receiveShadow = true;
    }
    return { trunk, crown, crown2, rock };
  }, [data]);

  return (
    <group>
      <primitive object={meshes.trunk} />
      <primitive object={meshes.crown} />
      <primitive object={meshes.crown2} />
      <primitive object={meshes.rock} />
    </group>
  );
}

export function Terrain() {
  const ground = useGround();
  // the detail map averages ~0.7, so lift the base colour to keep the lawn's overall brightness
  const detail = useMemo(() => grassDetailTexture(), []);
  const groundMat = useMemo(() => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, map: detail, color: new THREE.Color(1.38, 1.38, 1.38) }), [detail]);
  return (
    <group>
      <mesh geometry={ground} material={groundMat} receiveShadow />
      <Landscape detailMap={detail} />
      <Roads />
      <ZoneMarkers />
      <Flora />
      <Grass />
    </group>
  );
}
