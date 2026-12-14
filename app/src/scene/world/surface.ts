import * as THREE from "three";

/**
 * Surface detail for the stylized diorama: tileable stone / plaster / wood / roof-tile / metal /
 * concrete textures (tools/render/surfaces.py) laid over the existing flat colours. Each layer
 * modulates the albedo, bumps the normal and varies the roughness; the colour palette stays.
 *
 * Mapping is a per-face dominant-axis projection in OBJECT space, so the detail sticks to a chunk
 * while it tumbles during a collapse, and stays crisp on the flat-faced, low-poly shapes.
 */
export const SURFACES = ["plaster", "stone", "wood", "tile", "metal", "concrete"] as const;
export type Surface = (typeof SURFACES)[number] | "plain";
export const SURF_ID: Record<Surface, number> = { plain: 0, plaster: 1, stone: 2, wood: 3, tile: 4, metal: 5, concrete: 6 };

/** Per surface: x = tiles per metre, y = albedo contrast, z = bump strength, w = roughness swing. */
const PARAMS: Record<Surface, [number, number, number, number]> = {
  plain: [1, 0, 0, 0],
  plaster: [0.45, 0.55, 0.45, 0.2],
  stone: [0.35, 0.6, 0.42, 0.3],
  wood: [0.9, 0.8, 0.55, 0.2],
  tile: [0.5, 0.9, 0.85, 0.2],
  metal: [0.35, 0.7, 0.3, 0.45],
  concrete: [0.35, 0.65, 0.55, 0.2],
};

const LAYERS = SURFACES.length;
// neutral 1×1 layers until the real atlas has loaded (no recompile when it swaps in)
const neutral = new THREE.DataArrayTexture(new Uint8Array(4 * LAYERS).fill(128), 1, 1, LAYERS);
neutral.needsUpdate = true;

const shared = {
  uSurfTex: { value: neutral as THREE.DataArrayTexture },
  uSurfP: { value: (Object.keys(SURF_ID) as Surface[]).sort((a, b) => SURF_ID[a] - SURF_ID[b]).map((s) => new THREE.Vector4(...PARAMS[s])) },
};

let loading: Promise<void> | null = null;
function load() {
  if (loading) return loading;
  loading = (async () => {
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}tex/surfaces.webp`);
      if (!res.ok || !(res.headers.get("content-type") ?? "").startsWith("image/")) return;
      const bmp = await createImageBitmap(await res.blob());
      // read the size before close(): a closed ImageBitmap reports 0 × 0 (the atlas never loaded)
      const { width: size, height } = bmp;
      const canvas = new OffscreenCanvas(size, height);
      const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
      ctx.drawImage(bmp, 0, 0);
      bmp.close();
      // the atlas has no alpha, so canvas premultiplication can't distort the data
      const data = new Uint8Array(ctx.getImageData(0, 0, size, height).data.buffer);
      const tex = new THREE.DataArrayTexture(data, size, size, Math.min(LAYERS, Math.floor(height / size)));
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = true;
      tex.anisotropy = 4;
      tex.needsUpdate = true;
      shared.uSurfTex.value = tex;
    } catch (e) {
      console.warn("[surface] textures unavailable", e);
    }
  })();
  return loading;
}

/** The surface atlas once loaded (or the neutral stand-in if it failed), for uploading it ahead of use. */
export async function surfaceTexture(): Promise<THREE.Texture> {
  await load();
  return shared.uSurfTex.value;
}

function hash2(s: string): [number, number] {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return [((h >>> 0) % 997) / 997, ((h >>> 10) % 991) / 991];
}

export interface SurfaceOpts {
  /** One surface for the whole material… */
  surface?: Surface;
  /** …or read a per-vertex `surf` attribute (Parts geometry). */
  perVertex?: boolean;
  /** Seed for the texture offset, so neighbouring pieces don't repeat the same pattern. */
  seed?: string;
}

/** Add surface detail to a standard material (chains any existing onBeforeCompile). */
export function applySurface<T extends THREE.MeshStandardMaterial>(m: T, o: SurfaceOpts): T {
  if (!o.perVertex && (!o.surface || o.surface === "plain")) return m;
  void load();
  const id = SURF_ID[o.surface ?? "plain"];
  const off = hash2(o.seed ?? o.surface ?? "");
  const prev = m.onBeforeCompile.bind(m);
  const prevKey = m.customProgramCacheKey.bind(m);
  m.onBeforeCompile = (sh, r) => {
    prev(sh, r);
    sh.uniforms.uSurfTex = shared.uSurfTex;
    sh.uniforms.uSurfP = shared.uSurfP;
    sh.uniforms.uSurfId = { value: id };
    sh.uniforms.uSurfOffset = { value: new THREE.Vector2(...off) };
    if (o.perVertex) sh.defines = { ...(sh.defines ?? {}), SURF_ATTR: "" };
    sh.vertexShader = sh.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
uniform float uSurfId;
uniform vec2 uSurfOffset;
uniform vec4 uSurfP[7];
varying vec2 vSurfUv;
varying vec3 vSurfT;
varying vec3 vSurfB;
flat varying float vSurfId;
#ifdef SURF_ATTR
attribute float surf;
#endif`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
#ifdef SURF_ATTR
  float sid = surf;
#else
  float sid = uSurfId;
#endif
  vSurfId = sid;
  vec3 an = abs(objectNormal);
  vec3 sT;
  vec3 sB;
  if (an.x >= an.y && an.x >= an.z) { sT = vec3(0.0, 0.0, -sign(objectNormal.x)); sB = vec3(0.0, 1.0, 0.0); }
  else if (an.y >= an.z) { sT = vec3(1.0, 0.0, 0.0); sB = vec3(0.0, 0.0, -sign(objectNormal.y)); }
  else { sT = vec3(sign(objectNormal.z), 0.0, 0.0); sB = vec3(0.0, 1.0, 0.0); }
  vSurfUv = vec2(dot(transformed, sT), dot(transformed, sB)) * uSurfP[int(sid + 0.5)].x + uSurfOffset;
  vSurfT = normalize(normalMatrix * sT);
  vSurfB = normalize(normalMatrix * sB);`,
      );
    sh.fragmentShader = sh.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
precision highp sampler2DArray;
uniform sampler2DArray uSurfTex;
uniform vec4 uSurfP[7];
varying vec2 vSurfUv;
varying vec3 vSurfT;
varying vec3 vSurfB;
flat varying float vSurfId;`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
  int surfK = int(vSurfId + 0.5);
  vec3 surfS = vec3(0.5);
  if (surfK > 0) {
    surfS = texture(uSurfTex, vec3(vSurfUv, float(surfK - 1))).rgb;
    diffuseColor.rgb *= max(0.0, 1.0 + (surfS.r - 0.5) * 2.0 * uSurfP[surfK].y);
  }`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
  if (surfK > 0) roughnessFactor = clamp(roughnessFactor + (0.5 - surfS.r) * uSurfP[surfK].w, 0.04, 1.0);`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
  if (surfK > 0) {
    vec2 nxy = (surfS.gb * 2.0 - 1.0) * uSurfP[surfK].z;
    normal = normalize(normal + vSurfT * nxy.x + vSurfB * nxy.y);
  }`,
      );
  };
  m.customProgramCacheKey = () => `${prevKey()}|surf${o.perVertex ? "V" : id}`;
  return m;
}
