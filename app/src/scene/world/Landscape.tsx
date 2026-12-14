import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { env, glowMaterials } from "../env";
import { WORLD } from "../layout";
import { mulberry32, noise2 } from "../util";
import { onFacade, Parts, PRIM } from "./build";
import { heightAt, LAKE, lakeE, meadowColor, valleyWiden } from "./ground";
import { applyHaze, hazeColor } from "./haze";

/** Perimeter resolution of the battlefield mesh (segments along x and z); the valley's first ring reuses it. */
export const GROUND_SEGS = { x: 120, z: 60 } as const;
const RINGS = 182;
/** Size (m) of the square cells the forest is split into for frustum culling. */
const PINE_CELL = 400;
const GROWTH = 1.0175;
const CX = (WORLD.xMin + WORLD.xMax) / 2;
const CZ = (WORLD.zMin + WORLD.zMax) / 2;

const C = (h: string) => new THREE.Color(h);
const COL = {
  forest: C("#2f5f39"),
  forest2: C("#3b6e40"),
  rock: C("#8f918b"),
  rockDark: C("#73766f"),
  rockHigh: C("#a3aab3"),
  rockWarm: C("#a89a85"),
  scree: C("#a9ab92"),
  snow: C("#f3f6fa"),
  snowShade: C("#dfe7f2"),
  shore: C("#bdb5a0"),
  lakebed: C("#7f9277"),
};

type Kind = "meadow" | "forest" | "rock" | "snow" | "other";

/** Perimeter of the battlefield rectangle, walked once around (same vertices as its border). */
function perimeter() {
  const pts: [number, number][] = [];
  const { xMin, xMax, zMin, zMax } = WORLD;
  const nx = GROUND_SEGS.x;
  const nz = GROUND_SEGS.z;
  for (let i = 0; i < nx; i++) pts.push([xMin + ((xMax - xMin) * i) / nx, zMin]);
  for (let i = 0; i < nz; i++) pts.push([xMax, zMin + ((zMax - zMin) * i) / nz]);
  for (let i = 0; i < nx; i++) pts.push([xMax - ((xMax - xMin) * i) / nx, zMax]);
  for (let i = 0; i < nz; i++) pts.push([xMin, zMax - ((zMax - zMin) * i) / nz]);
  return pts;
}

function classify(x: number, z: number, h: number, ny: number, rnd: () => number, out: THREE.Color): { kind: Kind; detail: number } {
  const e = lakeE(x, z);
  const snowLine = 470 + noise2(x * 0.004, z * 0.004) * 80;
  if (h < -0.4 && e < 1) {
    out.copy(COL.lakebed);
    return { kind: "other", detail: 0 };
  }
  if (e < 1.04 && h < 1.2) {
    out.copy(COL.shore).offsetHSL(0, 0, (rnd() - 0.5) * 0.05);
    return { kind: "other", detail: 0.3 };
  }
  if (h > snowLine && ny > 0.42) {
    out.copy(ny > 0.8 ? COL.snow : COL.snowShade);
    return { kind: "snow", detail: 0 };
  }
  if (ny < 0.56) {
    // rock: banded strata, paler and bluer high up
    // limestone: strata bands, vertical weathering streaks, warmer patches; paler and bluer high up
    const band = Math.floor(h / 15) % 2 === 0 ? 0.03 : -0.03;
    const streak = noise2((x + z) * 0.07, h * 0.006) * 0.07;
    const warm = Math.max(0, noise2(x * 0.006 + 9, z * 0.006 + h * 0.002));
    out.copy(h > 380 ? COL.rockHigh : rnd() > 0.5 ? COL.rock : COL.rockDark).lerp(COL.rockWarm, warm * 0.8).offsetHSL(0, 0, band + streak + (rnd() - 0.5) * 0.03);
    return { kind: "rock", detail: 0 };
  }
  if (h > 340) {
    out.copy(COL.scree).lerp(COL.rock, Math.max(0, noise2(x * 0.02, z * 0.02)));
    return { kind: "other", detail: 0 };
  }
  const forestN = noise2(x * 0.009 + 3, z * 0.009);
  if ((h > 22 && forestN > -0.2) || (h > 8 && forestN > 0.42)) {
    out.copy(rnd() > 0.5 ? COL.forest : COL.forest2).offsetHSL(0, 0, (rnd() - 0.5) * 0.04);
    return { kind: "forest", detail: 0.25 };
  }
  return { kind: "meadow", detail: 1 };
}

/**
 * The valley: rings growing out from the battlefield's border. Meadows and forest floor get smooth
 * normals and per-vertex lawn colours (matching the battlefield); rock and snow keep crisp facets.
 */
function buildValley() {
  const per = perimeter();
  const N = per.length;
  const K = RINGS + 1;
  const P = new Float32Array(K * N * 3);
  for (let k = 0; k < K; k++) {
    const s = Math.pow(GROWTH, k);
    for (let i = 0; i < N; i++) {
      const x = CX + (per[i][0] - CX) * s;
      const z = CZ + (per[i][1] - CZ) * s;
      P.set([x, heightAt(x, z), z], (k * N + i) * 3);
    }
  }
  // smooth normals from the grid itself (central differences)
  const NRM = new Float32Array(K * N * 3);
  {
    const al = new THREE.Vector3(), ac = new THREE.Vector3(), pa = new THREE.Vector3(), pb = new THREE.Vector3(), nn = new THREE.Vector3();
    for (let k = 0; k < K; k++)
      for (let i = 0; i < N; i++) {
        al.subVectors(pa.fromArray(P, (k * N + ((i + 1) % N)) * 3), pb.fromArray(P, (k * N + ((i - 1 + N) % N)) * 3));
        ac.subVectors(pa.fromArray(P, (Math.min(K - 1, k + 1) * N + i) * 3), pb.fromArray(P, (Math.max(0, k - 1) * N + i) * 3));
        nn.crossVectors(al, ac).normalize();
        if (nn.y < 0) nn.negate();
        NRM.set([nn.x, nn.y, nn.z], (k * N + i) * 3);
      }
  }
  const tris = RINGS * N * 2;
  const pos = new Float32Array(tris * 9);
  const nor = new Float32Array(tris * 9);
  const col = new Float32Array(tris * 9);
  const uv = new Float32Array(tris * 6);
  const detail = new Float32Array(tris * 3);
  const forest: THREE.Vector3[] = [];
  const rnd = mulberry32(31);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), fn = new THREE.Vector3(), e2 = new THREE.Vector3();
  const colr = new THREE.Color(), vc = new THREE.Color();
  let t = 0;
  const tri = (ia: number, ib: number, ic: number) => {
    a.fromArray(P, ia * 3);
    b.fromArray(P, ib * 3);
    c.fromArray(P, ic * 3);
    fn.subVectors(b, a).cross(e2.subVectors(c, a)).normalize();
    if (fn.y < 0) {
      [ib, ic] = [ic, ib];
      b.fromArray(P, ib * 3);
      c.fromArray(P, ic * 3);
      fn.negate();
    }
    const cx = (a.x + b.x + c.x) / 3, cy = (a.y + b.y + c.y) / 3, cz = (a.z + b.z + c.z) / 3;
    const cls = classify(cx, cz, cy, fn.y, rnd, colr);
    const faceted = cls.kind === "rock" || cls.kind === "snow";
    [ia, ib, ic].forEach((vi, v) => {
      const o = t * 9 + v * 3;
      const px = P[vi * 3], py = P[vi * 3 + 1], pz = P[vi * 3 + 2];
      pos.set([px, py, pz], o);
      if (faceted) nor.set([fn.x, fn.y, fn.z], o);
      else nor.set([NRM[vi * 3], NRM[vi * 3 + 1], NRM[vi * 3 + 2]], o);
      if (cls.kind === "meadow") meadowColor(px, pz, py, vc);
      else vc.copy(colr);
      col.set([vc.r, vc.g, vc.b], o);
      // same tiling phase as the battlefield's grass detail map
      uv.set([(px - WORLD.xMin) / 5, (WORLD.zMax - pz) / 5], t * 6 + v * 2);
      detail[t * 3 + v] = cls.detail;
    });
    if (cls.kind === "forest") forest.push(new THREE.Vector3(cx, cy, cz));
    t++;
  };
  for (let k = 0; k < RINGS; k++)
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N;
      const v00 = k * N + i, v01 = k * N + j, v10 = (k + 1) * N + i, v11 = (k + 1) * N + j;
      tri(v00, v10, v11);
      tri(v00, v11, v01);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  g.setAttribute("aDetail", new THREE.BufferAttribute(detail, 1));
  g.computeBoundingSphere();
  return { geo: g, forest };
}

/** Grass detail only on meadows (aDetail), plain colour on rock and snow. */
function valleyMaterial(map: THREE.Texture) {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, map, color: new THREE.Color(1.38, 1.38, 1.38) });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float aDetail;\nvarying float vDetail;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvDetail = aDetail;");
    sh.fragmentShader = sh.fragmentShader.replace("#include <common>", "#include <common>\nvarying float vDetail;").replace(
      "#include <map_fragment>",
      `#ifdef USE_MAP
        vec4 sampledDiffuseColor = texture2D( map, vMapUv );
        diffuseColor *= mix( vec4( vec3( 0.7 ), 1.0 ), sampledDiffuseColor, vDetail );
      #endif`,
    );
  };
  m.customProgramCacheKey = () => "valley";
  return applyHaze(m, 0.6, 300, 2600, "valley");
}

/** Low-poly spruce: trunk plus three stacked cones, vertex-coloured (60 triangles, ~6000 instances). */
function pineGeometry() {
  const p = new Parts();
  // open trunk: its top is inside the lowest cone and its foot below ground
  p.add(PRIM.cyl6Open, "#5a3a24", [0, 0.6, 0], [0.18, 1.2, 0.18]);
  p.add(PRIM.cone, "#2c5a35", [0, 0.9, 0], [1.25, 2.1, 1.25]);
  p.add(PRIM.cone, "#33663b", [0, 2.0, 0], [0.98, 1.8, 0.98]);
  p.add(PRIM.cone, "#3b7342", [0, 3.0, 0], [0.66, 1.6, 0.66]);
  return p.merge()!;
}

/** Swiss chalet: stone ground floor, dark timber upper floor, wide low roof, white trim and geraniums. */
function chaletGeometry(seed: number) {
  const r = mulberry32(seed);
  const p = new Parts();
  const glass = new Parts();
  const w = 7 + r() * 2, d = 6 + r() * 1.5;
  const stone = "#cfc6b8", wood = r() > 0.5 ? "#7a4a2a" : "#8a5531", trim = "#fbf4e4", roof = r() > 0.5 ? "#5b4a42" : "#6e3b2e";
  p.box(stone, [0, 1.0 - 1.5, 0], [w, 3.0 + 1.5 * 2, d]); // runs below ground for slopes
  p.box(wood, [0, 3.6, 0], [w + 0.2, 2.6, d + 0.2]);
  for (let y = 2.6; y < 4.9; y += 0.42) p.box("#6a3f22", [0, y, d / 2 + 0.11], [w + 0.2, 0.05, 0.04]); // plank lines
  // balcony with railing and geraniums
  p.box(wood, [0, 2.75, d / 2 + 0.75], [w * 0.8, 0.15, 1.3]);
  for (let i = 0; i <= 10; i++) p.box(trim, [-w * 0.4 + (w * 0.8 * i) / 10, 3.2, d / 2 + 1.35], [0.08, 0.8, 0.08]);
  p.box(trim, [0, 3.6, d / 2 + 1.35], [w * 0.8, 0.1, 0.1]);
  for (let i = 0; i < 8; i++) p.add(PRIM.ico, i % 3 ? "#e8304a" : "#ff6a7d", [-w * 0.36 + (w * 0.72 * i) / 7, 3.78, d / 2 + 1.35], [0.22, 0.18, 0.22]);
  // windows
  for (const u of [-w * 0.28, w * 0.28]) {
    const f = onFacade("front", w, d, u, 1.6, 0.05);
    p.box(trim, f.pos, [1.1, 1.1, 0.08], [0, f.ry, 0]);
    const g = onFacade("front", w, d, u, 1.6, 0.08);
    glass.box("#ffffff", g.pos, [0.8, 0.8, 0.05], [0, g.ry, 0]);
  }
  // upper-floor windows behind the balcony, and one on each side
  for (const u of [-w * 0.22, w * 0.22]) {
    const g = onFacade("front", w, d, u, 4.0, 0.12);
    glass.box("#ffffff", g.pos, [0.9, 0.9, 0.05], [0, g.ry, 0]);
  }
  for (const side of ["left", "right"] as const) {
    const g = onFacade(side, w, d, 0, 3.8, 0.12);
    glass.box("#ffffff", g.pos, [1.0, 0.9, 0.05], [0, g.ry, 0]);
  }
  const dr = onFacade("front", w, d, 0, 1.0, 0.06);
  p.box("#5a3a24", dr.pos, [1.0, 2.0, 0.08], [0, dr.ry, 0]);
  // roof: wide, low pitch, ridge along z so the gable faces the valley
  p.add(PRIM.gable, wood, [0, 4.9, 0], [d + 0.2, 1.6, w + 0.2], [0, Math.PI / 2, 0]);
  const a = Math.atan2(1.6, (w + 0.2) / 2);
  const L = Math.hypot(1.6, (w + 0.2) / 2) + 1.2;
  for (const s of [1, -1]) p.box(roof, [s * ((w + 0.2) / 4 + 0.45), 4.9 + 0.8 - 0.2, 0], [L, 0.25, d + 2.4], [0, 0, -s * a]);
  p.box("#3f342f", [0, 6.6, 0], [0.4, 0.3, d + 2.5]);
  p.box("#9c5a43", [w * 0.22, 6.4, -d * 0.2], [0.6, 1.4, 0.6]);
  return { body: p.merge()!, glass: glass.merge()! };
}

function waterfallMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: { uTime: { value: 0 }, uHaze: { value: new THREE.Color() }, uNight: { value: 0 } },
    vertexShader: `
      varying vec2 vUv; varying vec3 vW;
      void main() { vUv = uv; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: `
      uniform float uTime; uniform vec3 uHaze; uniform float uNight;
      varying vec2 vUv; varying vec3 vW;
      float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
      void main() {
        float edge = smoothstep(0.0, 0.22, vUv.x) * smoothstep(1.0, 0.78, vUv.x);
        float streak = n(vec2(vUv.x * 9.0, vUv.y * 5.0 - uTime * 2.2)) * 0.6 + n(vec2(vUv.x * 23.0, vUv.y * 11.0 - uTime * 3.4)) * 0.4;
        float a = edge * smoothstep(0.32, 0.62, streak) * smoothstep(0.0, 0.05, vUv.y);
        vec3 col = mix(vec3(0.86, 0.95, 1.0), vec3(1.0), streak);
        col *= mix(1.0, 0.24, uNight);
        float d = distance(vW, cameraPosition);
        col = mix(col, uHaze, 0.6 * smoothstep(300.0, 2600.0, d));
        gl_FragColor = vec4(col, a * 0.92);
      }`,
  });
}

function lakeMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSky: { value: new THREE.Color() },
      uHaze: { value: new THREE.Color() },
      uSunDir: { value: new THREE.Vector3() },
      uSunCol: { value: new THREE.Color() },
      uNight: { value: 0 },
      uLake: { value: new THREE.Vector4(LAKE.x, LAKE.z, LAKE.rx, LAKE.rz) },
    },
    vertexShader: `
      varying vec3 vW;
      void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: `
      uniform float uTime; uniform vec3 uSky; uniform vec3 uHaze; uniform vec3 uSunDir; uniform vec3 uSunCol; uniform float uNight; uniform vec4 uLake;
      varying vec3 vW;
      void main() {
        vec3 V = normalize(cameraPosition - vW);
        vec2 p = vW.xz * 0.07;
        float n1 = sin(p.x * 3.1 + uTime * 0.9) * cos(p.y * 2.3 - uTime * 0.7);
        float n2 = sin(p.x * 7.7 - uTime * 1.3 + p.y * 5.1) * cos(p.y * 6.3 + uTime);
        vec3 N = normalize(vec3(n1 * 0.06 + n2 * 0.03, 1.0, n1 * 0.04 - n2 * 0.04));
        vec2 q = (vW.xz - uLake.xy) / uLake.zw;
        float e = dot(q, q);
        // glacial turquoise, deeper blue-green in the middle
        vec3 deep = vec3(0.02, 0.33, 0.42), shallow = vec3(0.12, 0.62, 0.62);
        vec3 col = mix(deep, shallow, smoothstep(0.2, 1.0, e));
        float fres = pow(1.0 - max(dot(N, V), 0.0), 5.0);
        col = mix(col, uSky, clamp(fres, 0.0, 0.45));
        vec3 H = normalize(normalize(uSunDir) + V);
        col += uSunCol * pow(max(dot(N, H), 0.0), 220.0) * 2.5;
        col = mix(col, col * vec3(0.1, 0.14, 0.26) + uSky * 0.25, uNight);
        float d = distance(vW, cameraPosition);
        col = mix(col, uHaze, 0.6 * smoothstep(300.0, 2600.0, d));
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }`,
  });
}

/** Cascade ribbon that hugs the cliff face from the lip down to the meadow, flaring into spray at the foot. */
function waterfallGeometry(x: number, sideZ: number, width: number) {
  const s = Math.sign(sideZ);
  const hMax = (z: number) => Math.max(heightAt(x - width / 2, z), heightAt(x, z), heightAt(x + width / 2, z));
  // find the wall: where the ground leaves the meadow and where it reaches the lip
  let bottom = 150, top = 300;
  for (let bz = 150; bz < 320; bz += 0.5) if (heightAt(x, s * bz) > 40) { bottom = bz - 2; break; }
  for (let bz = bottom; bz < 340; bz += 0.5) if (heightAt(x, s * bz) > 190) { top = bz + 1; break; }
  const steps = 48;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const bz = top + (bottom - top) * f;
    const z = s * (bz - 2.2);
    const y = hMax(s * bz) + 0.6;
    const w = width * (1 + 1.4 * Math.pow(f, 6)); // spray at the bottom
    pos.push(x - w / 2, y, z, x + w / 2, y, z);
    uv.push(0, f, 1, f);
    if (i < steps) {
      const k = i * 2;
      idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return { geo: g };
}

const FALLS: [number, number, number][] = [
  [-40, 1, 9],
  [70, -1, 12],
  [210, 1, 8],
  [330, -1, 10],
  [470, 1, 14],
  [600, -1, 9],
];

export function Landscape({ detailMap }: { detailMap: THREE.Texture }) {
  const built = useMemo(() => {
    const valley = buildValley();
    const map = detailMap.clone();
    map.repeat.set(1, 1);
    map.needsUpdate = true;
    const mat = valleyMaterial(map);

    // forests: denser and bigger trees further out (they must still read from the battlefield)
    const r = mulberry32(77);
    const CAP = 6000;
    const pineMat = applyHaze(new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.95 }), 0.6, 300, 2600, "pine");
    const pineGeo = pineGeometry();
    const q = new THREE.Quaternion(), e = new THREE.Euler();
    const keep = Math.min(1, CAP / valley.forest.length);
    const trees: { m: THREE.Matrix4; shade: number }[] = [];
    for (const f of valley.forest) {
      if (trees.length >= CAP) break;
      const d = Math.hypot(f.x - CX, f.z - CZ);
      if (r() > keep) continue;
      const s = (1.3 + r() * 0.9) * (1 + d / 260);
      const m = new THREE.Matrix4().compose(new THREE.Vector3(f.x + (r() - 0.5) * 3, f.y - 0.3, f.z + (r() - 0.5) * 3), q.setFromEuler(e.set(0, r() * 6, 0)), new THREE.Vector3(s, s * (0.9 + r() * 0.5), s));
      trees.push({ m, shade: 0.8 + r() * 0.35 });
    }
    // ~6000 trees × 72 triangles were one instanced draw with one bounding sphere around the whole
    // valley, so all of them were drawn every frame. Cells of their own get frustum-culled.
    const cells = new Map<string, typeof trees>();
    for (const t of trees) {
      const k = `${Math.floor(t.m.elements[12] / PINE_CELL)},${Math.floor(t.m.elements[14] / PINE_CELL)}`;
      if (!cells.has(k)) cells.set(k, []);
      cells.get(k)!.push(t);
    }
    const tint = new THREE.Color();
    const pines = [...cells.values()].map((list) => {
      const mesh = new THREE.InstancedMesh(pineGeo, pineMat, list.length);
      list.forEach((t, i) => {
        mesh.setMatrixAt(i, t.m);
        mesh.setColorAt(i, tint.setScalar(t.shade));
      });
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      return mesh;
    });

    // chalets dotted over the meadows and shelves
    const chalets: { geo: { body: THREE.BufferGeometry; glass: THREE.BufferGeometry }; x: number; y: number; z: number; ry: number }[] = [];
    const rc = mulberry32(5150);
    for (let tries = 0; tries < 400 && chalets.length < 16; tries++) {
      const x = -320 + rc() * 1000;
      const z = (rc() > 0.5 ? 1 : -1) * (75 + rc() * 125 + valleyWiden(x));
      if (x > WORLD.xMin - 25 && x < WORLD.xMax + 25 && Math.abs(z) < WORLD.zMax + 25) continue;
      if (lakeE(x, z) < 1.5) continue;
      const hs = [heightAt(x - 4, z - 4), heightAt(x + 4, z - 4), heightAt(x - 4, z + 4), heightAt(x + 4, z + 4)];
      if (Math.max(...hs) - Math.min(...hs) > 4 || Math.max(...hs) > 40 || Math.min(...hs) < 0.3) continue;
      if (chalets.some((c) => Math.hypot(c.x - x, c.z - z) < 40)) continue;
      // face the valley axis
      chalets.push({ geo: chaletGeometry(tries + 1), x, y: Math.min(...hs), z, ry: z > 0 ? Math.PI : 0 });
    }

    const fallMat = waterfallMaterial();
    const falls = FALLS.map(([x, s, w]) => waterfallGeometry(x, s, w));
    const lakeMat = lakeMaterial();
    return { valley, mat, pines, pineGeo, pineMat, chalets, fallMat, falls, lakeMat };
  }, [detailMap]);

  const chaletMat = useMemo(() => applyHaze(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }), 0.6, 300, 2600, "chalet"), []);

  useEffect(
    () => () => {
      built.valley.geo.dispose();
      built.mat.map?.dispose();
      built.mat.dispose();
      built.pineGeo.dispose();
      built.pineMat.dispose();
      built.pines.forEach((p) => p.dispose());
      built.chalets.forEach((c) => {
        c.geo.body.dispose();
        c.geo.glass.dispose();
      });
      built.falls.forEach((f) => f.geo.dispose());
      built.fallMat.dispose();
      built.lakeMat.dispose();
      chaletMat.dispose();
    },
    [built, chaletMat],
  );
  useFrame((state) => {
    const t = state.clock.elapsedTime;
    const fu = built.fallMat.uniforms;
    fu.uTime.value = t;
    fu.uHaze.value.copy(hazeColor);
    fu.uNight.value = env.t;
    const lu = built.lakeMat.uniforms;
    lu.uTime.value = t;
    lu.uSky.value.copy(env.skyTop).lerp(env.skyHorizon, 0.35);
    lu.uHaze.value.copy(hazeColor);
    lu.uSunDir.value.copy(env.keyDir);
    lu.uSunCol.value.copy(env.keyColor).multiplyScalar(1 - 0.5 * env.t);
    lu.uNight.value = env.t;
  });

  return (
    <group>
      <mesh name="valley" geometry={built.valley.geo} material={built.mat} receiveShadow />
      <group name="pines">
        {built.pines.map((p, i) => (
          <primitive key={i} object={p} />
        ))}
      </group>
      {built.chalets.map((c, i) => (
        <group key={i} position={[c.x, c.y, c.z]} rotation-y={c.ry}>
          <mesh geometry={c.geo.body} material={chaletMat} receiveShadow />
          <mesh geometry={c.geo.glass} material={glowMaterials.window} />
        </group>
      ))}
      {built.falls.map((f, i) => (
        <mesh key={i} name="waterfall" geometry={f.geo} material={built.fallMat} renderOrder={2} />
      ))}
      <mesh name="lake" material={built.lakeMat} position={[LAKE.x, LAKE.level, LAKE.z]} rotation-x={-Math.PI / 2} scale={[LAKE.rx * 1.15, (LAKE.rz + 60) * 1.15, 1]}>
        <circleGeometry args={[1, 96]} />
      </mesh>
    </group>
  );
}
