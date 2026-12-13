import { useFrame, useThree } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { useGame } from "../../state/store";
import { applyTime, env, updateGlowMaterials } from "../env";
import { TARGET } from "../layout";
import { mulberry32, noise2 } from "../util";
import { hazeColor, updateHaze } from "./haze";

/** Eases env.t towards the store's night flag (≈4 s sunset / sunrise) and updates everything derived from it. */
export function DayNight() {
  const scene = useThree((s) => s.scene);
  const first = useRef(true);
  useFrame((_, delta) => {
    const target = useGame.getState().night ? 1 : 0;
    let t = env.t;
    if (first.current) {
      t = target; // no animation on page load
      first.current = false;
    } else if (t !== target) {
      const step = Math.min(delta, 1 / 20) / 4.2;
      t = target > t ? Math.min(target, t + step) : Math.max(target, t - step);
    }
    applyTime(t);
    updateGlowMaterials();
    updateHaze();
    if (scene.fog) (scene.fog as THREE.Fog).color.copy(hazeColor);
  }, -9);
  return null;
}

const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww; // always at the far plane
}`;

const SKY_FRAG = /* glsl */ `
uniform vec3 top; uniform vec3 horizon; uniform vec3 bottom;
uniform vec3 sunDir; uniform vec3 moonDir; uniform float night; uniform float time;
varying vec3 vDir;
float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
void main() {
  vec3 d = normalize(vDir);
  float h = d.y;
  vec3 c = h > 0.0 ? mix(horizon, top, pow(clamp(h, 0.0, 1.0), 0.55)) : mix(horizon, bottom, clamp(-h * 2.5, 0.0, 1.0));

  // sun: disc + two-stage glow, warmer near the horizon
  float s = max(dot(d, sunDir), 0.0);
  float sunUp = smoothstep(-0.12, 0.05, sunDir.y);
  vec3 sunCol = mix(vec3(1.0, 0.55, 0.25), vec3(1.0, 0.92, 0.75), smoothstep(0.0, 0.45, sunDir.y));
  c += sunCol * (pow(s, 900.0) * 6.0 + pow(s, 60.0) * 0.35 + pow(s, 6.0) * 0.12) * sunUp;

  // stars (above the horizon, twinkling), faded in at night
  if (h > 0.0 && night > 0.01) {
    vec3 q = floor(d * 260.0);
    float st = hash(q);
    float tw = 0.65 + 0.35 * sin(time * (1.5 + st * 3.0) + st * 40.0);
    c += vec3(0.9, 0.95, 1.0) * step(0.9975, st) * tw * night * smoothstep(0.0, 0.25, h) * 1.6;
  }

  // moon: crisp disc with soft craters and a halo
  float m = dot(d, moonDir);
  float moonUp = smoothstep(-0.1, 0.05, moonDir.y);
  float disc = smoothstep(0.99935, 0.99955, m);
  float crater = hash(floor(d * 900.0)) * 0.18;
  c = mix(c, vec3(0.96, 0.95, 0.9) * (1.15 - crater), disc * moonUp);
  c += vec3(0.6, 0.7, 1.0) * pow(max(m, 0.0), 120.0) * 0.35 * moonUp;

  gl_FragColor = vec4(c, 1.0);
}`;

export function SkyDome() {
  const mat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        uniforms: {
          top: { value: new THREE.Color() },
          horizon: { value: new THREE.Color() },
          bottom: { value: new THREE.Color() },
          sunDir: { value: new THREE.Vector3() },
          moonDir: { value: new THREE.Vector3() },
          night: { value: 0 },
          time: { value: 0 },
        },
        vertexShader: SKY_VERT,
        fragmentShader: SKY_FRAG,
      }),
    [],
  );
  const mesh = useRef<THREE.Mesh>(null);
  useFrame(({ camera, clock }) => {
    const u = mat.uniforms;
    u.top.value.copy(env.skyTop);
    u.horizon.value.copy(env.skyHorizon);
    u.bottom.value.copy(env.skyBottom);
    u.sunDir.value.copy(env.sunDir);
    u.moonDir.value.copy(env.moonDir);
    u.night.value = THREE.MathUtils.clamp((env.t - 0.45) / 0.45, 0, 1);
    u.time.value = clock.elapsedTime;
    mesh.current?.position.copy(camera.position);
  });
  return (
    <mesh ref={mesh} material={mat} renderOrder={-2} frustumCulled={false}>
      <sphereGeometry args={[1500, 48, 24]} />
    </mesh>
  );
}

/** Soft cumulus that blush at sunset and turn slate-blue at night — 1 instanced draw call for all puffs. */
export function Clouds() {
  const mat = useMemo(() => new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 1, flatShading: true, emissive: new THREE.Color("#fff6ee"), emissiveIntensity: 0.7, fog: false }), []);
  const geo = useMemo(() => new THREE.IcosahedronGeometry(1, 1), []);
  const { clouds, total } = useMemo(() => {
    const r = mulberry32(5);
    const list = Array.from({ length: 14 }, (_, i) => ({
      x: -500 + r() * 1500,
      y: 250 + r() * 130,
      z: (r() > 0.5 ? 1 : -1) * (140 + r() * 320),
      s: 14 + r() * 12,
      speed: 2 + (i % 3) * 0.9,
      puffs: Array.from({ length: 5 + Math.floor(r() * 4) }, () => [(r() - 0.5) * 3.2, r() * 0.8, (r() - 0.5) * 1.6, 0.7 + r() * 0.6] as const),
    }));
    return { clouds: list, total: list.reduce((acc, c) => acc + c.puffs.length, 0) };
  }, []);
  const mesh = useMemo(() => {
    const im = new THREE.InstancedMesh(geo, mat, total);
    im.frustumCulled = false;
    return im;
  }, [geo, mat, total]);
  const tmp = useMemo(() => ({ m: new THREE.Matrix4(), q: new THREE.Quaternion(), p: new THREE.Vector3(), s: new THREE.Vector3() }), []);
  const dusk = useMemo(() => new THREE.Color("#ffc2a3"), []);
  const nightC = useMemo(() => new THREE.Color("#3c4a78"), []);
  const white = useMemo(() => new THREE.Color("#fff6ee"), []);
  useFrame((_, dt) => {
    let idx = 0;
    for (const c of clouds) {
      c.x += dt * c.speed;
      if (c.x > 1000) c.x = -520;
      for (const [px, py, pz, ps] of c.puffs) {
        tmp.p.set(c.x + px * c.s, c.y + py * c.s, c.z + pz * c.s);
        tmp.m.compose(tmp.p, tmp.q, tmp.s.setScalar(ps * c.s));
        mesh.setMatrixAt(idx++, tmp.m);
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    const t = env.t;
    mat.emissive.copy(white).lerp(dusk, Math.min(1, t * 2) * (t < 0.5 ? 1 : 2 - t * 2)).lerp(nightC, Math.max(0, t * 2 - 1));
    mat.emissiveIntensity = 0.7 - 0.45 * t;
    mat.color.setScalar(1 - 0.55 * t);
  });
  return <primitive object={mesh} />;
}

/** Sun/moon key light with shadows, a sky/ground fill and a cool rim — all driven by env. */
export function Lights() {
  const gfx = useGame((s) => s.gfx);
  const shadowSize: [number, number] = gfx === "lite" ? [1024, 1024] : [2048, 2048];
  const key = useRef<THREE.DirectionalLight>(null);
  const hemi = useRef<THREE.HemisphereLight>(null);
  const rim = useRef<THREE.DirectionalLight>(null);
  const flood = useRef<THREE.SpotLight>(null);
  const focus = useMemo(() => {
    const o = new THREE.Object3D();
    o.position.set(78, 0, 0);
    return o;
  }, []);
  const targetFocus = useMemo(() => {
    const o = new THREE.Object3D();
    o.position.set(TARGET.x, 2, 0);
    return o;
  }, []);
  const hemiDay = useMemo(() => ({ sky: new THREE.Color("#cfe8ff"), ground: new THREE.Color("#7a6a4f") }), []);
  const hemiNight = useMemo(() => ({ sky: new THREE.Color("#6b80b8"), ground: new THREE.Color("#2b2a38") }), []);
  useFrame(() => {
    const t = env.t;
    if (key.current) {
      key.current.position.copy(focus.position).addScaledVector(env.keyDir, 200);
      key.current.color.copy(env.keyColor);
      key.current.intensity = env.keyIntensity;
    }
    if (hemi.current) {
      hemi.current.color.copy(hemiDay.sky).lerp(hemiNight.sky, t);
      hemi.current.groundColor.copy(hemiDay.ground).lerp(hemiNight.ground, t);
      hemi.current.intensity = 0.85 - 0.35 * t;
    }
    if (rim.current) rim.current.intensity = 0.55 - 0.2 * t;
    // at night a soft flood keeps the target readable — the game must stay playable in the dark
    if (flood.current) flood.current.intensity = env.glow * 2600;
  });
  return (
    <>
      <hemisphereLight ref={hemi} args={["#cfe8ff", "#7a6a4f", 0.85]} />
      <ambientLight intensity={0.12} />
      <primitive object={focus} />
      <primitive object={targetFocus} />
      <directionalLight
        key={`shadow-${shadowSize[0]}`}
        ref={key}
        position={[-10, 120, 85]}
        target={focus}
        intensity={2.6}
        color="#fff1dc"
        castShadow
        shadow-mapSize={shadowSize}
        shadow-bias={-0.0005}
        shadow-normalBias={0.05}
        shadow-camera-left={-120}
        shadow-camera-right={120}
        shadow-camera-top={68}
        shadow-camera-bottom={-68}
        shadow-camera-near={15}
        shadow-camera-far={380}
      />
      <directionalLight ref={rim} position={[200, 40, -120]} intensity={0.55} color="#b9d4ff" />
      <spotLight ref={flood} position={[TARGET.x - 30, 34, 26]} target={targetFocus} angle={0.42} penumbra={0.8} decay={1.6} distance={160} color="#ffd9a8" intensity={0} />
    </>
  );
}

/** One ring of faceted low-poly mountains with snow caps, rising out of the cloud sea. */
function mountainRing(opts: { r0: number; r1: number; base: number; peak: number; seed: number; snow: number; low: string; mid: string; segs: number }) {
  const R = 9;
  const S = opts.segs;
  const pos: number[] = [];
  const grid: THREE.Vector3[][] = [];
  for (let i = 0; i < R; i++) {
    const row: THREE.Vector3[] = [];
    const u = i / (R - 1);
    const r = opts.r0 + (opts.r1 - opts.r0) * u;
    for (let j = 0; j <= S; j++) {
      const a = (j / S) * Math.PI * 2;
      const cx = Math.cos(a);
      const sz = Math.sin(a);
      // ridged noise along the ring for jagged peaks; zero at the inner/outer edges
      const ridge = 1 - Math.abs(noise2(cx * 3.1 + opts.seed, sz * 3.1));
      const big = 0.5 + 0.5 * noise2(cx * 1.3 + opts.seed * 2, sz * 1.3);
      const detail = noise2(cx * 11 + opts.seed, sz * 11 + u * 3) * 0.12;
      const prof = Math.pow(Math.sin(Math.PI * u), 0.9);
      const hgt = i === 0 || i === R - 1 ? -30 : opts.peak * prof * (0.25 + 0.75 * Math.pow(ridge, 1.6) * (0.55 + 0.45 * big) + detail);
      row.push(new THREE.Vector3(75 + cx * r, opts.base + hgt, sz * r));
    }
    grid.push(row);
  }
  for (let i = 0; i < R - 1; i++)
    for (let j = 0; j < S; j++) {
      const a = grid[i][j], b = grid[i + 1][j], c = grid[i + 1][j + 1], d = grid[i][j + 1];
      // counter-clockwise seen from above/outside, so faces point up and the lit slopes are the visible ones
      pos.push(a.x, a.y, a.z, c.x, c.y, c.z, b.x, b.y, b.z, a.x, a.y, a.z, d.x, d.y, d.z, c.x, c.y, c.z);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  // per-face colours: forest → rock → snow by height (crisp low-poly bands)
  const col = new Float32Array(pos.length);
  const low = new THREE.Color(opts.low), mid = new THREE.Color(opts.mid), snow = new THREE.Color("#f3f6fb"), c = new THREE.Color();
  const rnd = mulberry32(opts.seed * 7 + 1);
  for (let f = 0; f < pos.length / 9; f++) {
    const y = (pos[f * 9 + 1] + pos[f * 9 + 4] + pos[f * 9 + 7]) / 3 - opts.base;
    const k = y / opts.peak;
    if (k > opts.snow + (rnd() - 0.5) * 0.08) c.copy(snow);
    else c.copy(low).lerp(mid, THREE.MathUtils.clamp(k * 1.6, 0, 1));
    c.offsetHSL(0, 0, (rnd() - 0.5) * 0.04);
    for (let v = 0; v < 3; v++) col.set([c.r, c.g, c.b], f * 9 + v * 3);
  }
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

const haze = { color: new THREE.Color() };

/**
 * Mountains get their own aerial perspective instead of scene fog: a cool haze that grows with
 * distance plus valley mist near the cloud sea, so the ranges read as layered and far away.
 */
function hazeMaterial(amount: number) {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 1, fog: false });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uHaze = { value: haze.color };
    sh.uniforms.uHazeAmt = { value: amount };
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vHazeWorld;")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvHazeWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform vec3 uHaze;\nuniform float uHazeAmt;\nvarying vec3 vHazeWorld;")
      .replace(
        "#include <opaque_fragment>",
        `#include <opaque_fragment>
        float hzD = distance(vHazeWorld, cameraPosition);
        float hz = uHazeAmt * smoothstep(1500.0, 4500.0, hzD);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, uHaze, clamp(hz, 0.0, 0.9));`,
      );
  };
  m.customProgramCacheKey = () => "mountain-haze";
  return m;
}

/** The farthest, bluest layer of peaks, seen over the valley's crests and down its ends. */
export function Backdrop() {
  const rings = useMemo(() => [{ geo: mountainRing({ r0: 3000, r1: 4300, base: 0, peak: 1500, seed: 3, snow: 0.42, low: "#5d7aa3", mid: "#93a3c2", segs: 150 }), mat: hazeMaterial(0.72) }], []);
  useFrame(() => {
    haze.color.copy(hazeColor);
  });
  return (
    <group>
      {rings.map((r, i) => (
        <mesh key={i} geometry={r.geo} material={r.mat} />
      ))}
    </group>
  );
}
