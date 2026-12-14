import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { seatOf, Status } from "../../lib/siege";
import { onOvershootImpact, onRocketImpact } from "../../state/director";
import { useGame } from "../../state/store";
import { simClock } from "../clock";
import { rocketGlow } from "../fx/FxLayer";
import { exhaust, fx, launchBlast } from "../fx/particles";
import { LAUNCHER, PALETTE, PIVOT_HEIGHT, RAIL_LENGTH } from "../layout";
import { active, aimForShot, overshootArcAt, pathAt, type ShotPlan } from "../shotPlan";
import { damp } from "../util";

const X_AXIS = new THREE.Vector3(1, 0, 0);

/** Rocket model pointing along local +x. */
export function RocketModel({ scale = 1 }: { scale?: number }) {
  return (
    <group scale={scale}>
      <mesh rotation-z={-Math.PI / 2} castShadow>
        <cylinderGeometry args={[0.3, 0.3, 2.6, 16]} />
        <meshStandardMaterial color={PALETTE.rocketWhite} roughness={0.4} />
      </mesh>
      <mesh position-x={0.55} rotation-z={-Math.PI / 2}>
        <cylinderGeometry args={[0.305, 0.305, 0.35, 16]} />
        <meshStandardMaterial color={PALETTE.rocketRed} roughness={0.5} />
      </mesh>
      <mesh position-x={1.65} rotation-z={-Math.PI / 2} castShadow>
        <coneGeometry args={[0.3, 0.75, 16]} />
        <meshStandardMaterial color={PALETTE.rocketRed} roughness={0.45} />
      </mesh>
      <mesh position-x={-1.38} rotation-z={-Math.PI / 2}>
        <cylinderGeometry args={[0.22, 0.27, 0.22, 12]} />
        <meshStandardMaterial color="#2c2c2c" metalness={0.6} roughness={0.4} />
      </mesh>
      {[0, 1, 2, 3].map((i) => (
        <mesh key={i} position-x={-1.0} rotation-x={(i * Math.PI) / 2} castShadow>
          <boxGeometry args={[0.6, 0.05, 1.15]} />
          <meshStandardMaterial color={PALETTE.rocketRed} roughness={0.5} />
        </mesh>
      ))}
    </group>
  );
}

const REST = { yaw: 0, pitch: 150 };

/** Show the flying rocket at `p` heading along unit `d`, its exhaust glow just behind the nozzle. */
function showFlyer(fl: THREE.Group, p: THREE.Vector3, d: THREE.Vector3) {
  fl.visible = true;
  fl.position.copy(p);
  fl.quaternion.setFromUnitVectors(X_AXIS, d);
  rocketGlow.on = true;
  rocketGlow.x = p.x - d.x * 1.8;
  rocketGlow.y = p.y - d.y * 1.8;
  rocketGlow.z = p.z - d.z * 1.8;
}

/** Which aim the launcher should show right now. */
function useLauncherPose() {
  const account = useGame((s) => s.viewer);
  return () => {
    const s = useGame.getState();
    const m = s.match;
    if (active.plan) return { yaw: active.plan.yaw, pitch: active.plan.pitch };
    if (s.playing && m) return aimForShot(s.playing.index, m.objectType);
    // my turn: the launcher already lines up the next (fixed, public) shot
    if (m && m.status === Status.Active && seatOf(m, account) === m.current) return aimForShot(m.shotsFired, m.objectType);
    return REST;
  };
}

export function Launcher() {
  const turret = useRef<THREE.Group>(null);
  const cradle = useRef<THREE.Group>(null);
  const slide = useRef<THREE.Group>(null);
  const railRocket = useRef<THREE.Group>(null);
  const flyer = useRef<THREE.Group>(null);
  const spinGroup = useRef<THREE.Group>(null);
  const pose = useLauncherPose();
  const state = useRef({
    yaw: 0,
    pitch: 150,
    recoil: 0,
    reload: 1,
    roll: 0,
    launchedPlan: null as ShotPlan | null,
    impactedPlan: null as ShotPlan | null,
    slowedPlan: null as ShotPlan | null,
  });
  const tmp = useMemo(() => ({ p: new THREE.Vector3(), q: new THREE.Vector3(), d: new THREE.Vector3() }), []);

  useFrame((_, delta) => {
    const dt = Math.min(delta, 1 / 20);
    const st = state.current;
    const target = pose();
    const k = damp(useGame.getState().playing ? 14 : 7, dt);
    st.yaw += (target.yaw - st.yaw) * k;
    st.pitch += (target.pitch - st.pitch) * k;
    turret.current!.rotation.y = (-st.yaw / 10) * (Math.PI / 180);
    cradle.current!.rotation.z = (st.pitch / 10) * (Math.PI / 180);

    // recoil + reload
    st.recoil *= Math.exp(-dt * 6);
    slide.current!.position.x = -st.recoil * 0.9;
    const plan = active.plan;
    const arc = active.overshootArc;
    const phase = useGame.getState().phase;
    const flying = (plan && phase === "flight") || (arc && !arc.impacted && phase === "overshoot");
    st.reload = flying ? 0 : Math.min(1, st.reload + dt * 0.8);
    const rs = st.reload < 0.6 ? 0 : (st.reload - 0.6) / 0.4;
    railRocket.current!.scale.setScalar(Math.max(0.001, rs));

    const fl = flyer.current!;
    rocketGlow.on = false;

    // ── verdict-resolved overshoot follow-through: fiery rocket streaking over the wall into a village house ──
    if (arc && phase === "overshoot") {
      const t = simClock.now - arc.simStart;
      if (t >= arc.duration) {
        fl.visible = false;
        if (!arc.impacted) {
          arc.impacted = true;
          onOvershootImpact();
        }
        return;
      }
      overshootArcAt(arc, t, tmp.p);
      overshootArcAt(arc, Math.min(arc.duration, t + 0.02), tmp.q);
      tmp.d.copy(tmp.q).sub(tmp.p);
      if (tmp.d.lengthSq() < 1e-8) tmp.d.set(1, 0, 0);
      tmp.d.normalize();
      showFlyer(fl, tmp.p, tmp.d);
      st.roll += simClock.dt * 7.5;
      if (spinGroup.current) spinGroup.current.rotation.x = st.roll;
      exhaust({ x: tmp.p.x - tmp.d.x * 1.5, y: tmp.p.y - tmp.d.y * 1.5, z: tmp.p.z - tmp.d.z * 1.5 }, tmp.d, simClock.dt);
      // extra hot sparks trailing an overshot rocket
      if (Math.random() < 0.7) {
        fx.emit({
          layer: "spark",
          pos: { x: tmp.p.x - tmp.d.x * 1.4, y: tmp.p.y - tmp.d.y * 1.4, z: tmp.p.z - tmp.d.z * 1.4 },
          vel: { x: -tmp.d.x * 8 + (Math.random() - 0.5) * 4, y: (Math.random() - 0.5) * 4, z: -tmp.d.z * 8 + (Math.random() - 0.5) * 4 },
          life: 0.35,
          size: 0.9,
          color: "#ffbe55",
          intensity: 7,
          gravity: 12,
        });
      }
      return;
    }

    // ── primary rocket in flight ──
    if (!plan || (phase !== "flight" && phase !== "impact")) {
      fl.visible = false;
      return;
    }
    if (st.launchedPlan !== plan) {
      st.launchedPlan = plan;
      st.recoil = 1;
      st.roll = 0;
      tmp.d.copy(plan.muzzle).sub({ x: LAUNCHER.x, y: PIVOT_HEIGHT, z: LAUNCHER.z } as THREE.Vector3).normalize();
      launchBlast(plan.muzzle, tmp.d);
      useGame.getState().shake(0.25);
    }
    const t = simClock.now - plan.simStart;
    if (phase === "impact" || t >= plan.stopAt) {
      fl.visible = false;
      if (st.impactedPlan !== plan) {
        st.impactedPlan = plan;
        onRocketImpact();
      }
      return;
    }
    // slow motion for the last moments before impact
    if (plan.stopAt - t < 0.32 && st.slowedPlan !== plan) {
      st.slowedPlan = plan;
      useGame.setState({ timeScale: 0.3 });
    }
    pathAt(plan, t, tmp.p);
    pathAt(plan, Math.min(plan.stopAt, t + 0.02), tmp.q);
    tmp.d.copy(tmp.q).sub(tmp.p);
    if (tmp.d.lengthSq() < 1e-8) tmp.d.set(1, 0, 0);
    tmp.d.normalize();
    showFlyer(fl, tmp.p, tmp.d);
    st.roll += simClock.dt * plan.spinRate;
    if (spinGroup.current) spinGroup.current.rotation.x = st.roll;
    exhaust({ x: tmp.p.x - tmp.d.x * 1.5, y: tmp.p.y - tmp.d.y * 1.5, z: tmp.p.z - tmp.d.z * 1.5 }, tmp.d, simClock.dt);
  });

  return (
    <group>
      <group position={[LAUNCHER.x, 0, LAUNCHER.z]}>
        {/* concrete pad + sandbags */}
        <mesh position-y={0.25} receiveShadow castShadow>
          <cylinderGeometry args={[4.6, 4.9, 0.5, 8]} />
          <meshStandardMaterial color={PALETTE.concrete} roughness={0.95} flatShading />
        </mesh>
        {Array.from({ length: 13 }, (_, i) => {
          const a = Math.PI * 0.55 + (i / 12) * Math.PI * 0.9;
          return (
            <mesh key={i} position={[Math.cos(a) * 5.6, 0.35, Math.sin(a) * 5.6]} rotation-y={-a} castShadow>
              <boxGeometry args={[0.8, 0.6, 1.35]} />
              <meshStandardMaterial color={i % 2 ? PALETTE.sand : "#cdb27a"} roughness={1} />
            </mesh>
          );
        })}
        {/* ammo crates */}
        {[[-3.2, 2.6], [-3.9, 1.6], [-2.6, 3.6]].map(([x, z], i) => (
          <mesh key={i} position={[x, 0.95, z]} rotation-y={i * 0.4} castShadow>
            <boxGeometry args={[1.1, 0.9, 0.8]} />
            <meshStandardMaterial color={PALETTE.olive} roughness={0.8} />
          </mesh>
        ))}
        {/* turret */}
        <group ref={turret} position-y={0.5}>
          <mesh position-y={0.7} castShadow>
            <cylinderGeometry args={[1.7, 1.9, 1.4, 12]} />
            <meshStandardMaterial color={PALETTE.oliveDark} roughness={0.7} flatShading />
          </mesh>
          {[-1, 1].map((s) => (
            <mesh key={s} position={[0, 1.75, s * 0.95]} castShadow>
              <boxGeometry args={[1.2, 1.6, 0.3]} />
              <meshStandardMaterial color={PALETTE.olive} roughness={0.7} />
            </mesh>
          ))}
          <group ref={cradle} position-y={PIVOT_HEIGHT - 0.5}>
            <group ref={slide}>
              <mesh position-x={RAIL_LENGTH / 2 - 1.2} position-y={-0.42} castShadow>
                <boxGeometry args={[RAIL_LENGTH, 0.24, 0.9]} />
                <meshStandardMaterial color={PALETTE.steel} metalness={0.4} roughness={0.5} />
              </mesh>
              {[-1, 1].map((s) => (
                <mesh key={s} position={[RAIL_LENGTH / 2 - 1.2, -0.15, s * 0.42]} castShadow>
                  <boxGeometry args={[RAIL_LENGTH, 0.3, 0.08]} />
                  <meshStandardMaterial color="#454d55" metalness={0.5} roughness={0.5} />
                </mesh>
              ))}
              <mesh rotation-x={Math.PI / 2}>
                <cylinderGeometry args={[0.35, 0.35, 1.7, 12]} />
                <meshStandardMaterial color="#3a4046" metalness={0.5} roughness={0.5} />
              </mesh>
              <group ref={railRocket} name="railRocket" position={[RAIL_LENGTH / 2 - 0.8, 0.05, 0]}>
                <RocketModel />
              </group>
            </group>
          </group>
        </group>
      </group>
      {/* its exhaust light is FxLayer's shared point light (see rocketGlow) */}
      <group ref={flyer} visible={false}>
        <group ref={spinGroup}>
          <RocketModel />
        </group>
      </group>
    </group>
  );
}
