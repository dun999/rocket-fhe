import { useThree } from "@react-three/fiber";
import { useEffect } from "react";
import * as THREE from "three";
import { useGame } from "../state/store";
import { flip } from "./fx/flipbook";
import { geometryFor, materialFor } from "./world/chunkGeo";
import { surfaceTexture } from "./world/surface";
import { TARGETS } from "./world/targets";

/** Resolve in an idle moment (or after a short timeout), so warm-up work never stacks into one frame. */
const idle = () =>
  new Promise<void>((resolve) => {
    if (typeof requestIdleCallback === "function") requestIdleCallback(() => resolve(), { timeout: 300 });
    else setTimeout(resolve, 30);
  });

/** One mesh per distinct chunk material of every target: the lobby only shows one target at a time. */
function allTargetMaterials() {
  const group = new THREE.Group();
  const seen = new Set<THREE.Material>();
  for (const t of TARGETS)
    for (const c of t.chunks) {
      const m = materialFor(c.c, c.m);
      if (seen.has(m)) continue;
      seen.add(m);
      group.add(new THREE.Mesh(geometryFor(c), m));
    }
  return group;
}

/**
 * Does the GPU's one-time work while the player is still in the lobby, instead of inside a frame of
 * the match: compiles every material in parallel (KHR_parallel_shader_compile), including the ones
 * hidden until a shot (shockwave rings, scorch) and every target's, uploads the surface and flipbook
 * atlases one per idle slice (they are decoded off-thread), and, when the title video hides the
 * canvas, draws one frame so post-processing and shadow programs exist too. Without it, opening a
 * match decoded and uploaded ~10 large atlases in one frame, and the first impact compiled what it
 * showed.
 */
export function Warmup() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const advance = useThree((s) => s.advance);

  useEffect(() => {
    let alive = true;
    // Shader variants depend on the render target: with post-processing on, the scene is drawn into
    // the composer's buffer (no tone mapping, linear output), so compile against an off-screen target.
    const compile = (what: THREE.Object3D = scene) => {
      const offscreen = useGame.getState().gfx !== "lite" ? new THREE.WebGLRenderTarget(1, 1) : null;
      const prev = gl.getRenderTarget();
      gl.setRenderTarget(offscreen);
      const ready = gl.compileAsync(what, camera, scene);
      gl.setRenderTarget(prev);
      return ready.finally(() => offscreen?.dispose());
    };
    void (async () => {
      await idle();
      if (!alive) return;
      await compile();
      await compile(allTargetMaterials());
      await flip.load(import.meta.env.BASE_URL);
      for (const tex of [await surfaceTexture(), ...flip.textures()]) {
        await idle();
        if (!alive) return;
        gl.initTexture(tex);
      }
      await idle();
      if (!alive) return;
      await compile();
      // the title video covers the canvas and the frame loop is off: one hidden frame builds the rest
      await idle();
      if (alive && useGame.getState().attract) advance(performance.now());
    })().catch((e) => console.warn("[warmup]", e));
    return () => {
      alive = false;
    };
  }, [gl, scene, camera, advance]);

  return null;
}
