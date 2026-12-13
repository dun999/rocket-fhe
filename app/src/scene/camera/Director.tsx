import { useFrame, useThree } from "@react-three/fiber";
import { useRef } from "react";
import * as THREE from "three";
import { seatOf, Status } from "../../lib/siege";
import { useGame } from "../../state/store";
import { simClock } from "../clock";
import { LAUNCHER, TARGET } from "../layout";
import { active, aimForShot, overshootArcAt, pathAt } from "../shotPlan";
import { damp, noise2 } from "../util";
import { HOUSES } from "../world/Village";

type Shot = { key: string; pos: THREE.Vector3; look: THREE.Vector3; fov: number; cut?: boolean; lambda?: number };

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const yawRot = (yaw: number) => new THREE.Quaternion().setFromAxisAngle(V(0, 1, 0), (-yaw / 10) * (Math.PI / 180));

/**
 * Cinematic camera with organic handheld drift and dynamic overshoot tracking.
 * Each frame computes the framing for the current game phase and glides there with
 * framerate-independent exponential damping + smooth trauma shake.
 */
export function Director() {
  const { camera } = useThree() as { camera: THREE.PerspectiveCamera };
  const account = useGame((s) => s.viewer);
  const cur = useRef({ pos: V(150, 80, 160), look: V(80, 0, 0), fov: 40, key: "" });
  const tmp = useRef({ p: V(), q: V(), d: V() });
  const orbit = useRef(0);

  function pick(t: number, dt: number): Shot {
    const pin = import.meta.env.DEV ? (window as any).__cam : undefined;
    if (pin) return { key: "pin" + JSON.stringify(pin), pos: V(...(pin.pos as [number, number, number])), look: V(...(pin.look as [number, number, number])), fov: pin.fov ?? 40, cut: true };
    const s = useGame.getState();
    const m = s.match;
    if (s.screen === "lobby" || !m) {
      const a = t * 0.045;
      return { key: "lobby", pos: V(78 + Math.cos(a) * 150, 66, Math.sin(a) * 150), look: V(78, 2, 0), fov: 38, lambda: 1.2 };
    }

    const plan = active.plan;
    const arc = active.overshootArc;
    const phase = s.phase;

    // ── live overshoot: follow the rocket / streak over the wall into the burning village house ──
    if (phase === "overshoot") {
      if (arc && !arc.impacted) {
        const tf = simClock.now - arc.simStart;
        overshootArcAt(arc, tf, tmp.current.p);
        const h = HOUSES[arc.houseIndex];
        return {
          key: `over-arc-${arc.houseIndex}`,
          pos: V(TARGET.x + 12, 22, (h.z >= 0 ? -1 : 1) * 34),
          look: tmp.current.p.clone().lerp(V(h.x, h.h * 0.7, h.z), 0.35),
          fov: 46,
          lambda: 4.5,
        };
      }
      const hi = s.overshootHouse ?? plan?.houseIndex;
      if (hi !== undefined) {
        orbit.current += dt * 0.16;
        const h = HOUSES[hi % HOUSES.length];
        const side = h.z >= 0 ? -1 : 1;
        return {
          key: `over-house-${hi}`,
          pos: V(h.x - 24 + Math.sin(orbit.current) * 6, 15, h.z + side * 26),
          look: V(h.x, Math.max(2.5, h.h * 0.65), h.z),
          fov: 42,
          lambda: 2.2,
        };
      }
    }

    if (plan && (phase === "flight" || phase === "impact")) {
      const tf = simClock.now - plan.simStart;
      const toImpact = plan.stopAt - tf;
      // impact camera: side-on, near the impact, gliding in smoothly
      if (toImpact < 0.68 || phase === "impact") {
        const base = plan.impact.clone();
        const side = plan.mode === "overshoot" ? (base.z >= 0 ? -1 : 1) : 1;
        const push = phase === "impact" ? Math.min(1, (simClock.now - plan.simStart - plan.stopAt) * 0.25) : 0;
        return {
          key: `impact-${plan.index}`,
          pos: V(base.x - 10 + push * 3, Math.max(5, base.y + 5), base.z + side * (28 - push * 6)),
          look: V(base.x - 2, Math.max(3, base.y), base.z),
          fov: 44,
          cut: plan.mode !== "overshoot",
          lambda: plan.mode === "overshoot" ? 3.5 : 1.8,
        };
      }
      // organic chase camera
      pathAt(plan, Math.max(0, tf), tmp.current.p);
      pathAt(plan, Math.min(plan.stopAt, tf + 0.25), tmp.current.q);
      const dir = tmp.current.d.copy(tmp.current.q).sub(tmp.current.p);
      const horiz = V(dir.x, 0, dir.z).normalize();
      if (!isFinite(horiz.x)) horiz.set(1, 0, 0);
      const early = Math.min(1, tf / 0.8);
      const sideBias = plan.index % 2 === 0 ? 4.5 : -4.5;
      const p = tmp.current.p.clone().addScaledVector(horiz, -13 - 6 * (1 - early)).add(V(0, 4.5 + 3 * (1 - early), sideBias));
      const look = tmp.current.p.clone().addScaledVector(horiz, 26);
      look.y = Math.max(0, look.y * 0.7);
      return { key: `chase-${plan.index}`, pos: p, look, fov: 52, lambda: tf < 0.3 ? 6 : 9 };
    }

    if (phase === "verdict" || phase === "standing" || phase === "breach") {
      // a breach (the opener destroyed it, the reply is still to come) keeps the tight verdict framing
      orbit.current += dt * 0.11;
      const a = -0.75 + orbit.current;
      const r = phase === "standing" ? 37 : 31;
      return {
        key: "verdict",
        pos: V(TARGET.x + Math.cos(Math.PI + a) * r, 11.5 + Math.sin(t * 0.6) * 0.5, Math.sin(Math.PI + a) * r),
        look: V(TARGET.x, 4, 0),
        fov: phase === "standing" ? 40 : 35,
        lambda: 1.2,
      };
    }

    if (phase === "destroyed") {
      orbit.current += dt * 0.24;
      const a = 0.6 + orbit.current;
      return { key: "destroyed", pos: V(TARGET.x - Math.cos(a) * 58, 24, Math.sin(a) * 58), look: V(TARGET.x, 3, 0), fov: 44, lambda: 1.6 };
    }

    if (phase === "over") {
      const a = -0.9 + t * 0.025;
      const pos = V(TARGET.x + 20 + Math.cos(a) * 88, 32, Math.sin(a) * 88);
      const look = V(TARGET.x + 14, 0, 0);
      const right = look.clone().sub(pos).cross(V(0, 1, 0)).normalize();
      look.addScaledVector(right, 26);
      return { key: "over", pos, look, fov: 40, lambda: 0.9 };
    }

    // aiming (my turn) / arming — gentle handheld breath so the view feels alive
    const mine = m.status === Status.Active && seatOf(m, account) === m.current;
    if (mine || phase === "arming") {
      const q = yawRot(aimForShot(m.shotsFired, m.objectType).yaw);
      const close = phase === "arming";
      const bx = noise2(t * 0.25, 3) * 0.6;
      const by = noise2(t * 0.22, 9) * 0.4;
      const offset = (close ? V(-9, 5, 4.5) : V(-16 + bx, 8 + by, -14)).applyQuaternion(q);
      const look = V(close ? 40 : 100, close ? 6 : 0, 0).applyQuaternion(q);
      return {
        key: close ? "arming" : "aim",
        pos: V(LAUNCHER.x, 0, LAUNCHER.z).add(offset),
        look: V(LAUNCHER.x, 0, LAUNCHER.z).add(look),
        fov: close ? 46 : 40,
        lambda: close ? 2 : 3.5,
      };
    }

    // waiting: wide establishing view with a slow drift
    const sway = Math.sin(t * 0.1);
    return { key: "wait", pos: V(-34 + sway * 4, 34, 40 + sway * 10), look: V(92, 0, -6), fov: 40, lambda: 1.2 };
  }

  useFrame((state, delta) => {
    const dt = Math.min(delta, 1 / 20);
    const t = state.clock.elapsedTime;
    const shot = pick(t, dt);
    const c = cur.current;
    if (shot.cut && c.key !== shot.key) {
      c.pos.copy(shot.pos);
      c.look.copy(shot.look);
      c.fov = shot.fov;
    } else {
      const k = damp(shot.lambda ?? 2.5, dt);
      c.pos.lerp(shot.pos, k);
      c.look.lerp(shot.look, k);
      c.fov += (shot.fov - c.fov) * k;
    }
    c.key = shot.key;

    // trauma shake
    const g = useGame.getState();
    const trauma = g.trauma;
    if (trauma > 0) useGame.setState({ trauma: Math.max(0, trauma - dt * 1.4) });
    const sh = trauma * trauma;
    camera.position.set(c.pos.x + noise2(t * 22, 1) * sh * 1.4, c.pos.y + noise2(t * 22, 7) * sh * 1.1, c.pos.z + noise2(t * 22, 13) * sh * 1.4);
    camera.lookAt(c.look);
    camera.rotateZ(noise2(t * 18, 21) * sh * 0.05);
    if (Math.abs(camera.fov - c.fov) > 0.01) {
      camera.fov = c.fov;
      camera.updateProjectionMatrix();
    }
  });

  return null;
}
