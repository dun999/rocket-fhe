import type * as THREE from "three";

/** Fire-and-forget scene events (kept out of React state to avoid re-renders). */
export type SceneEvent =
  | { type: "hit"; at: THREE.Vector3Like; instant?: boolean }
  | { type: "destroy"; at: THREE.Vector3Like; instant?: boolean }
  | { type: "reset" };

type Listener = (e: SceneEvent) => void;
const listeners = new Set<Listener>();

export const bus = {
  emit(e: SceneEvent) {
    listeners.forEach((l) => l(e));
  },
  on(l: Listener) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
};
