import * as THREE from "three";
import { env } from "../env";

/** Colour distant terrain fades into: a cool blend of horizon and zenith (updated by updateHaze). */
export const hazeColor = new THREE.Color();

export function updateHaze() {
  hazeColor.copy(env.skyHorizon).lerp(env.skyTop, 0.42);
}

/**
 * Aerial perspective for the landscape, instead of the warm scene fog (which washes mountains
 * into the horizon colour). Fades with distance from the camera, so the far ranges read as layers
 * of blue. Works on plain and instanced meshes.
 */
export function applyHaze<T extends THREE.Material>(m: T, amount: number, near: number, far: number, key: string): T {
  (m as unknown as { fog: boolean }).fog = false;
  const prev = m.onBeforeCompile.bind(m);
  m.onBeforeCompile = (sh, r) => {
    prev(sh, r);
    sh.uniforms.uHaze = { value: hazeColor };
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vHazeW;")
      .replace(
        "#include <project_vertex>",
        `#include <project_vertex>
        #ifdef USE_INSTANCING
          vHazeW = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
        #else
          vHazeW = (modelMatrix * vec4(transformed, 1.0)).xyz;
        #endif`,
      );
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform vec3 uHaze;\nvarying vec3 vHazeW;")
      .replace(
        "#include <opaque_fragment>",
        `#include <opaque_fragment>
        float hzK = ${amount.toFixed(3)} * smoothstep(${near.toFixed(1)}, ${far.toFixed(1)}, distance(vHazeW, cameraPosition));
        gl_FragColor.rgb = mix(gl_FragColor.rgb, uHaze, hzK);`,
      );
  };
  const prevKey = m.customProgramCacheKey.bind(m);
  m.customProgramCacheKey = () => prevKey() + "|haze:" + key;
  return m;
}
