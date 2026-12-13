import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { simClock } from "../clock";
import { env } from "../env";

/**
 * The rocket's smoke trail as one continuous, soft, camera-facing ribbon that widens, rises and
 * fades as it ages. Puffs and sprites alone read as a string of balls (a firecracker); a real
 * motor leaves a column.
 */
const MAX = 400;
/** Seconds a point of trail lives (sim time). */
const LIFE = 5.5;

interface Sample {
  x: number;
  y: number;
  z: number;
  t: number;
  seg: number;
}

const samples: Sample[] = [];
let seg = 0;

export const contrail = {
  /** Record the nozzle position this frame. */
  add(p: THREE.Vector3Like) {
    const last = samples[samples.length - 1];
    // skip near-duplicates (slow motion), keep the ribbon light
    if (last && last.seg === seg && (last.x - p.x) ** 2 + (last.y - p.y) ** 2 + (last.z - p.z) ** 2 < 0.09) return;
    samples.push({ x: p.x, y: p.y, z: p.z, t: simClock.now, seg });
    if (samples.length > MAX) samples.shift();
  },
  /** Start a new, unconnected trail (next rocket). */
  cut() {
    seg++;
  },
  clear() {
    samples.length = 0;
  },
};

const vert = /* glsl */ `
attribute float aAge;
attribute float aSide;
varying float vAge;
varying float vSide;
varying vec3 vWorld;
void main() {
  vAge = aAge;
  vSide = aSide;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const frag = /* glsl */ `
uniform vec3 uColor;
uniform float uTime;
varying float vAge;
varying float vSide;
varying vec3 vWorld;
void main() {
  // billowing density: a few drifting sine layers, cheap and smooth
  float n = sin(vWorld.x * 0.55 + uTime * 0.6) * sin(vWorld.y * 0.9 - uTime * 0.4 + vWorld.z * 0.3)
          + 0.5 * sin(vWorld.x * 1.7 - vWorld.z * 1.1 + uTime * 0.9);
  float edge = 1.0 - pow(abs(vSide), 1.6 + 0.6 * n);
  float a = edge * pow(1.0 - vAge, 1.15) * smoothstep(0.0, 0.015, vAge) * (0.82 + 0.18 * n);
  if (a < 0.004) discard;
  vec3 col = uColor * (0.8 + 0.2 * edge + 0.06 * n);
  gl_FragColor = vec4(col, a * 0.92);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const DAY = new THREE.Color("#ece9e4");
const NIGHT = new THREE.Color("#4a5168");

export function Contrail() {
  const camera = useThree((s) => s.camera);
  const { geo, mat, pos, age, side } = useMemo(() => {
    const g = new THREE.BufferGeometry();
    const pos = new Float32Array(MAX * 2 * 3);
    const age = new Float32Array(MAX * 2);
    const side = new Float32Array(MAX * 2);
    const idx = new Uint16Array((MAX - 1) * 6);
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute("aAge", new THREE.BufferAttribute(age, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute("aSide", new THREE.BufferAttribute(side, 1).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(new THREE.BufferAttribute(idx, 1).setUsage(THREE.DynamicDrawUsage));
    g.setDrawRange(0, 0);
    const m = new THREE.ShaderMaterial({
      vertexShader: vert,
      fragmentShader: frag,
      uniforms: { uColor: { value: DAY.clone() }, uTime: { value: 0 } },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    return { geo: g, mat: m, pos, age, side };
  }, []);

  useEffect(
    () => () => {
      contrail.clear();
      geo.dispose();
      mat.dispose();
    },
    [geo, mat],
  );

  const tan = useMemo(() => new THREE.Vector3(), []);
  const view = useMemo(() => new THREE.Vector3(), []);
  const s = useMemo(() => new THREE.Vector3(), []);
  const p = useMemo(() => new THREE.Vector3(), []);

  useFrame(() => {
    const now = simClock.now;
    while (samples.length && now - samples[0].t > LIFE) samples.shift();
    const n = samples.length;
    const night = env.t * env.t * (3 - 2 * env.t);
    (mat.uniforms.uColor.value as THREE.Color).copy(DAY).lerp(NIGHT, night);
    mat.uniforms.uTime.value = now;
    const index = geo.index!.array as Uint16Array;
    let tris = 0;
    for (let i = 0; i < n; i++) {
      const c = samples[i];
      const a = Math.min(1, (now - c.t) / LIFE);
      // neighbours on the same trail give the direction along it
      const prev = i > 0 && samples[i - 1].seg === c.seg ? samples[i - 1] : c;
      const next = i < n - 1 && samples[i + 1].seg === c.seg ? samples[i + 1] : c;
      tan.set(next.x - prev.x, next.y - prev.y, next.z - prev.z);
      if (tan.lengthSq() < 1e-8) tan.set(1, 0, 0);
      // older smoke has risen a little and spread out
      p.set(c.x, c.y + a * LIFE * 0.28, c.z);
      view.copy(camera.position).sub(p);
      s.crossVectors(tan, view).normalize();
      const w = 0.55 + 3.4 * Math.sqrt(a);
      const b = i * 6;
      pos[b] = p.x + s.x * w;
      pos[b + 1] = p.y + s.y * w;
      pos[b + 2] = p.z + s.z * w;
      pos[b + 3] = p.x - s.x * w;
      pos[b + 4] = p.y - s.y * w;
      pos[b + 5] = p.z - s.z * w;
      age[i * 2] = age[i * 2 + 1] = a;
      side[i * 2] = 1;
      side[i * 2 + 1] = -1;
      if (i > 0 && samples[i - 1].seg === c.seg) {
        const v0 = (i - 1) * 2;
        const v1 = i * 2;
        index.set([v0, v0 + 1, v1, v0 + 1, v1 + 1, v1], tris * 6);
        tris++;
      }
    }
    geo.setDrawRange(0, tris * 6);
    if (n) {
      geo.attributes.position.needsUpdate = true;
      geo.attributes.aAge.needsUpdate = true;
      geo.attributes.aSide.needsUpdate = true;
      geo.index!.needsUpdate = true;
    }
  });

  return <mesh geometry={geo} material={mat} frustumCulled={false} renderOrder={3} />;
}
