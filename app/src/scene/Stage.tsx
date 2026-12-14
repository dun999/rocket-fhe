import { AdaptiveDpr, PerformanceMonitor } from "@react-three/drei";
import { Canvas, useFrame } from "@react-three/fiber";
import { Bloom, EffectComposer, N8AO, SMAA, TiltShift2, ToneMapping, Vignette } from "@react-three/postprocessing";
import { ToneMappingMode } from "postprocessing";
import { Suspense, useState } from "react";
import * as THREE from "three";
import { useGame, type GfxQuality } from "../state/store";
import { Director } from "./camera/Director";
import { simClock } from "./clock";
import { FxLayer } from "./fx/FxLayer";
import { PALETTE } from "./layout";
import { Warmup } from "./Warmup";
import { Critters } from "./world/Critters";
import { Launcher } from "./world/Launcher";
import { Backdrop, Clouds, DayNight, Lights, SkyDome } from "./world/Sky";
import { Target } from "./world/Target";
import { Terrain } from "./world/Terrain";
import { Village } from "./world/Village";
import { WindFlags } from "./world/Wind";

/** Advances the simulation clock, easing the time scale for smooth slow-motion. */
function SimClock() {
  useFrame((_, delta) => {
    // dev aid for the browser e2e: headless Chromium renders a few frames a second, so a test can
    // let the clock take bigger steps (window.__simMaxDt) and keep the cinematics in real time
    const maxDt = import.meta.env.DEV ? ((window as { __simMaxDt?: number }).__simMaxDt ?? 1 / 20) : 1 / 20;
    const dt = Math.min(delta, maxDt);
    const target = useGame.getState().timeScale;
    simClock.scale += (target - simClock.scale) * Math.min(1, dt * (target < simClock.scale ? 14 : 3));
    simClock.dt = dt * simClock.scale;
    simClock.now += simClock.dt;
  }, -10);
  return null;
}

const AO_COLOR = new THREE.Color("#1f1712");

function Effects({ gfx }: { gfx: GfxQuality }) {
  if (gfx === "lite") return null;
  if (gfx === "high")
    return (
      <EffectComposer multisampling={0} enableNormalPass={false}>
        <N8AO aoRadius={2.2} intensity={2.4} distanceFalloff={1.2} halfRes color={AO_COLOR} />
        <Bloom mipmapBlur luminanceThreshold={1.05} luminanceSmoothing={0.2} intensity={0.85} radius={0.7} />
        <TiltShift2 blur={0.09} taper={0.6} start={[0.5, 0.0]} end={[0.5, 1.0]} />
        <ToneMapping mode={ToneMappingMode.NEUTRAL} />
        <Vignette offset={0.32} darkness={0.42} />
        <SMAA />
      </EffectComposer>
    );
  // Balanced (default): skips heavy N8AO + TiltShift2 + SMAA passes (~60% lighter fragment cost) while keeping crisp bloom & grading
  return (
    <EffectComposer multisampling={0} enableNormalPass={false}>
      <Bloom mipmapBlur luminanceThreshold={1.1} luminanceSmoothing={0.25} intensity={0.75} radius={0.6} />
      <ToneMapping mode={ToneMappingMode.NEUTRAL} />
      <Vignette offset={0.35} darkness={0.38} />
    </EffectComposer>
  );
}

export function Stage() {
  const gfx = useGame((s) => s.gfx);
  const setGfx = useGame((s) => s.setGfx);
  // the pre-rendered cinematic covers the title screen: stop drawing underneath it
  const idle = useGame((s) => s.attract);
  const dpr: [number, number] = gfx === "high" ? [1, 1.75] : gfx === "balanced" ? [1, 1.35] : [1, 1];
  // MSAA on the canvas only helps "lite": with post-processing the scene is drawn into the composer's
  // buffer and the canvas just receives one full-screen quad, so its multisampled buffers (~100 MB at
  // 1080p) would be pure cost. Fixed when the context is created.
  const [antialias] = useState(() => useGame.getState().gfx === "lite");
  return (
    <Canvas
      frameloop={idle ? "never" : "always"}
      shadows
      flat={gfx !== "lite"}
      dpr={dpr}
      gl={{ antialias, powerPreference: "high-performance", stencil: false }}
      camera={{ position: [150, 80, 160], fov: 40, near: 0.5, far: 6500 }}
      onCreated={({ gl, scene }) => {
        gl.shadowMap.type = THREE.PCFShadowMap;
        gl.toneMapping = THREE.NeutralToneMapping;
        // linear fog tuned to match the landscape's aerial haze (0.6 at 2.6 km)
        scene.fog = new THREE.Fog(PALETTE.skyHorizon, 300, 4130);
        if (import.meta.env.DEV) (window as any).__r3f = { scene, gl };
      }}
    >
      <PerformanceMonitor
        onDecline={() => {
          if (gfx === "high") setGfx("balanced");
          else if (gfx === "balanced") setGfx("lite");
        }}
      />
      <AdaptiveDpr pixelated={false} />
      <SimClock />
      <DayNight />
      <SkyDome />
      <Backdrop />
      <Clouds />
      <Lights />
      <Suspense fallback={null}>
        <Terrain />
        <Village />
        <Critters />
        <Target />
        <Launcher />
        <WindFlags />
        <FxLayer />
        <Warmup />
      </Suspense>
      <Director />
      <Effects gfx={gfx} />
    </Canvas>
  );
}
