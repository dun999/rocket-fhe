import * as THREE from "three";
import { env } from "../env";
import { uploadFirst } from "../util";
import { currentWind } from "../world/Wind";

/**
 * Volumetric flipbook particles: Mantaflow smoke/fire sims pre-rendered in Blender
 * (tools/render/fx.py → pack_atlas.py) and played back as camera-facing sprites.
 * Each atlas gets one instanced mesh; frames are cross-faded for smooth slow motion.
 * If the atlases haven't loaded (or failed to), emit() returns false and callers fall back
 * to the procedural puffs.
 */
export type FlipKind = "explosion" | "smoke" | "dust" | "fire";

interface Entry {
  file: string;
  cols: number;
  rows: number;
  frames: number;
  /** Source point offset from the frame centre, in frame heights. */
  anchor: number;
}

export interface FlipOpts {
  kind: FlipKind;
  pos: THREE.Vector3Like;
  /** Sprite height in metres. */
  size: number;
  /** Seconds to play the whole flipbook. */
  life: number;
  vel?: THREE.Vector3Like;
  /** Seconds before it appears. */
  delay?: number;
  drag?: number;
  /** Peak opacity. */
  alpha?: number;
  /** Max random roll (radians). */
  roll?: number;
  /** Colour multiplier (e.g. >1 turns the charcoal battle smoke into pale chimney smoke). */
  bright?: number;
  /** Start part-way through the flipbook (0–1), already billowed out. */
  from?: number;
}

/** Sprites per atlas. Smoke is shared by chimneys, burning houses, rocket trails and blasts. */
const CAPS: Record<FlipKind, number> = { explosion: 48, smoke: 160, dust: 64, fire: 96 };
/** How strongly the pre-lit fire frames are pushed into bloom, per effect. */
const GLOW: Record<FlipKind, number> = { explosion: 1.6, smoke: 0, dust: 0, fire: 2.0 };
/** Optical depth multiplier: alpha → 1 − (1 − a)^k, as if the volume were k times as thick. */
const DENSITY: Record<FlipKind, number> = { explosion: 1, smoke: 2.2, dust: 1.5, fire: 1.35 };
/** Fraction of the flipbook that is self-lit fire (not dimmed at night). */
const FIRE_UNTIL: Record<FlipKind, number> = { explosion: 0.3, smoke: 0, dust: 0, fire: 0.92 };

const vert = /* glsl */ `
attribute float iProg;
attribute float iAlpha;
attribute float iRot;
attribute float iBright;
uniform float uAnchor;
varying vec2 vUv;
varying float vProg;
varying float vAlpha;
varying float vBright;
void main() {
  vUv = uv;
  vProg = iProg;
  vAlpha = iAlpha;
  vBright = iBright;
  vec3 center = instanceMatrix[3].xyz;
  float s = length(instanceMatrix[0].xyz);
  vec4 mv = modelViewMatrix * vec4(center, 1.0);
  vec2 p = position.xy;
  p.y -= uAnchor; // put the sim's source point on the emit position
  float c = cos(iRot), sn = sin(iRot);
  mv.xy += vec2(c * p.x - sn * p.y, sn * p.x + c * p.y) * s;
  gl_Position = projectionMatrix * mv;
}`;

const frag = /* glsl */ `
uniform sampler2D map;
uniform vec2 grid;
uniform float frames;
uniform vec3 uTint;
uniform float uGlow;
uniform float uFireUntil;
uniform float uDensity;
varying vec2 vUv;
varying float vProg;
varying float vAlpha;
varying float vBright;
// the atlas is uploaded unflipped (row 0 = frame 0 at v = 0), so each cell is read upside down
vec2 cellUv(float f) {
  vec2 cell = vec2(mod(f, grid.x), floor(f / grid.x));
  return (cell + vec2(vUv.x, 1.0 - vUv.y)) / grid;
}
void main() {
  float f = vProg * (frames - 1.0);
  float f0 = floor(f);
  float f1 = min(f0 + 1.0, frames - 1.0);
  vec4 c = mix(texture2D(map, cellUv(f0)), texture2D(map, cellUv(f1)), f - f0);
  c.a = 1.0 - pow(1.0 - c.a, uDensity);
  if (c.a * vAlpha < 0.004) discard;
  float fire = uFireUntil > 0.0 ? 1.0 - smoothstep(uFireUntil * 0.6, uFireUntil, vProg) : 0.0;
  vec3 col = min(c.rgb * vBright, vec3(1.0)) * mix(uTint, vec3(1.0), fire) * (1.0 + uGlow * fire);
  gl_FragColor = vec4(col, c.a * vAlpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

class Book {
  readonly kind: FlipKind;
  readonly mesh: THREE.InstancedMesh;
  readonly mat: THREE.ShaderMaterial;
  readonly cap: number;
  count = 0;
  pos: Float32Array;
  vel: Float32Array;
  age: Float32Array;
  life: Float32Array;
  size: Float32Array;
  drag: Float32Array;
  alpha: Float32Array;
  prog: THREE.InstancedBufferAttribute;
  fade: THREE.InstancedBufferAttribute;
  rot: THREE.InstancedBufferAttribute;
  bright: THREE.InstancedBufferAttribute;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private p = new THREE.Vector3();
  private s = new THREE.Vector3();

  constructor(kind: FlipKind, e: Entry, tex: THREE.Texture) {
    this.kind = kind;
    const CAP = (this.cap = CAPS[kind]);
    this.pos = new Float32Array(CAP * 3);
    this.vel = new Float32Array(CAP * 3);
    this.age = new Float32Array(CAP);
    this.life = new Float32Array(CAP);
    this.size = new Float32Array(CAP);
    this.drag = new Float32Array(CAP);
    this.alpha = new Float32Array(CAP);
    const geo = new THREE.PlaneGeometry(1, 1);
    this.prog = new THREE.InstancedBufferAttribute(new Float32Array(CAP), 1);
    this.fade = new THREE.InstancedBufferAttribute(new Float32Array(CAP), 1);
    this.rot = new THREE.InstancedBufferAttribute(new Float32Array(CAP), 1);
    this.bright = new THREE.InstancedBufferAttribute(new Float32Array(CAP).fill(1), 1);
    [this.prog, this.fade, this.rot, this.bright].forEach((a) => a.setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute("iProg", this.prog);
    geo.setAttribute("iAlpha", this.fade);
    geo.setAttribute("iRot", this.rot);
    geo.setAttribute("iBright", this.bright);
    this.mat = new THREE.ShaderMaterial({
      vertexShader: vert,
      fragmentShader: frag,
      uniforms: {
        map: { value: tex },
        grid: { value: new THREE.Vector2(e.cols, e.rows) },
        frames: { value: e.frames },
        uAnchor: { value: e.anchor },
        uTint: { value: new THREE.Color(1, 1, 1) },
        uGlow: { value: GLOW[kind] },
        uFireUntil: { value: FIRE_UNTIL[kind] },
        uDensity: { value: DENSITY[kind] },
      },
      transparent: true,
      depthWrite: false,
    });
    this.mesh = new THREE.InstancedMesh(geo, this.mat, CAP);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 4;
  }

  emit(o: FlipOpts) {
    let i: number;
    if (this.count < this.cap) i = this.count++;
    else {
      // full: replace the sprite closest to the end of its life rather than drop a new effect
      i = 0;
      let most = -Infinity;
      for (let k = 0; k < this.count; k++) {
        const done = this.age[k] / this.life[k];
        if (done > most) {
          most = done;
          i = k;
        }
      }
    }
    this.pos.set([o.pos.x, o.pos.y, o.pos.z], i * 3);
    this.vel.set([o.vel?.x ?? 0, o.vel?.y ?? 0, o.vel?.z ?? 0], i * 3);
    this.life[i] = o.life;
    this.age[i] = o.delay ? -o.delay : (o.from ?? 0) * o.life;
    this.size[i] = o.size;
    this.drag[i] = o.drag ?? 1.5;
    this.alpha[i] = o.alpha ?? 1;
    this.rot.setX(i, (Math.random() * 2 - 1) * (o.roll ?? 0.3));
    this.bright.setX(i, o.bright ?? 1);
  }

  private kill(i: number) {
    const j = --this.count;
    if (i === j) return;
    for (let k = 0; k < 3; k++) {
      this.pos[i * 3 + k] = this.pos[j * 3 + k];
      this.vel[i * 3 + k] = this.vel[j * 3 + k];
    }
    this.age[i] = this.age[j];
    this.life[i] = this.life[j];
    this.size[i] = this.size[j];
    this.drag[i] = this.drag[j];
    this.alpha[i] = this.alpha[j];
    this.rot.setX(i, this.rot.getX(j));
    this.bright.setX(i, this.bright.getX(j));
  }

  update(dt: number, tint: THREE.Color, windX = 0, windZ = 0) {
    for (let i = this.count - 1; i >= 0; i--) {
      this.age[i] += dt;
      if (this.age[i] >= this.life[i]) this.kill(i);
    }
    const windFactor = this.kind === "smoke" ? 0.55 : this.kind === "dust" ? 0.3 : this.kind === "fire" ? 0.12 : 0.18;
    for (let i = 0; i < this.count; i++) {
      const age = this.age[i];
      if (age > 0) {
        const k = Math.exp(-this.drag[i] * dt);
        this.pos[i * 3] += (this.vel[i * 3] + windX * windFactor) * dt;
        this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
        this.pos[i * 3 + 2] += (this.vel[i * 3 + 2] + windZ * windFactor) * dt;
        for (let a = 0; a < 3; a++) this.vel[i * 3 + a] *= k;
      }
      const t = Math.max(0, age) / this.life[i];
      // fade in over the first few frames, out over the last quarter
      const a = age < 0 ? 0 : Math.min(1, t / 0.04) * Math.min(1, (1 - t) / 0.25) * this.alpha[i];
      this.prog.setX(i, t);
      this.fade.setX(i, a);
      this.p.set(this.pos[i * 3], this.pos[i * 3 + 1], this.pos[i * 3 + 2]);
      this.s.setScalar(this.size[i]);
      this.m.compose(this.p, this.q, this.s);
      this.mesh.setMatrixAt(i, this.m);
    }
    this.mesh.count = this.count;
    if (this.count) for (const a of [this.mesh.instanceMatrix, this.prog, this.fade, this.rot, this.bright]) uploadFirst(a, this.count);
    (this.mat.uniforms.uTint.value as THREE.Color).copy(tint);
  }

  clear() {
    this.count = 0;
    this.mesh.count = 0;
  }
}

/**
 * Decode an atlas off the main thread (an ImageBitmap) where the browser can: a 2048² image decoded
 * by the WebGL upload instead blocks a frame for ~70 ms, and there are ten of them. Uploaded as
 * stored (no flip), which the shader accounts for, so both paths give the same orientation.
 */
async function loadAtlas(url: string): Promise<THREE.Texture> {
  if (typeof createImageBitmap === "undefined") {
    const tex = await new THREE.TextureLoader().loadAsync(url);
    tex.flipY = false;
    return tex;
  }
  const bmp = await new THREE.ImageBitmapLoader().setOptions({ premultiplyAlpha: "none" }).loadAsync(url);
  const tex = new THREE.Texture(bmp);
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}

const NIGHT_TINT = new THREE.Color(0.3, 0.34, 0.48);
const DAY_TINT = new THREE.Color(1, 1, 1);

class FlipbookEngine {
  books: Book[] = [];
  readonly group = new THREE.Group();
  private tint = new THREE.Color();
  private loading: Promise<void> | null = null;

  /** Load the atlases listed in public/fx/manifest.json (once). */
  load(base: string) {
    if (this.loading) return this.loading;
    this.loading = (async () => {
      try {
        const res = await fetch(`${base}fx/manifest.json`);
        if (!res.ok || !(res.headers.get("content-type") ?? "").includes("json")) return;
        const manifest = (await res.json()) as Partial<Record<FlipKind, Entry[]>>;
        await Promise.all(
          (Object.entries(manifest) as [FlipKind, Entry[]][]).flatMap(([kind, list]) =>
            list.map(async (e) => {
              const tex = await loadAtlas(`${base}fx/${e.file}`);
              tex.colorSpace = THREE.SRGBColorSpace;
              const book = new Book(kind, e, tex);
              this.books.push(book);
              this.group.add(book.mesh);
            }),
          ),
        );
      } catch (err) {
        console.warn("[fx] flipbooks unavailable", err);
      }
    })();
    return this.loading;
  }

  /** The loaded atlases, for uploading them to the GPU ahead of their first use. */
  textures(): THREE.Texture[] {
    return this.books.map((b) => b.mat.uniforms.map.value as THREE.Texture);
  }

  has(kind: FlipKind) {
    return this.books.some((b) => b.kind === kind);
  }

  /** Emit one flipbook sprite (a random variant). Returns false when none is loaded. */
  emit(o: FlipOpts): boolean {
    const list = this.books.filter((b) => b.kind === o.kind);
    if (!list.length) return false;
    list[Math.floor(Math.random() * list.length)].emit(o);
    return true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const night = env.t * env.t * (3 - 2 * env.t);
    this.tint.copy(DAY_TINT).lerp(NIGHT_TINT, night);
    const w = currentWind();
    const wx = Math.tanh(w.x / 4000) * 1.4;
    const wz = Math.tanh(w.z / 4000) * 1.4;
    for (const b of this.books) b.update(dt, this.tint, wx, wz);
  }

  clear() {
    for (const b of this.books) b.clear();
  }
}

export const flip = new FlipbookEngine();
