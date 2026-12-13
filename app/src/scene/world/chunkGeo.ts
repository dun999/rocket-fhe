import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { applySurface, type Surface } from "./surface";
import type { Chunk } from "./targets";

const geoCache = new Map<string, THREE.BufferGeometry>();
export function geometryFor(c: Chunk): THREE.BufferGeometry {
  const key = `${c.shape ?? "box"}:${c.s.map((v) => v.toFixed(3)).join(",")}`;
  let g = geoCache.get(key);
  if (g) return g;
  const [a, b, d] = c.s;
  switch (c.shape) {
    case "cyl":
      g = new THREE.CylinderGeometry(a, a, b, 14);
      break;
    case "cone":
      g = new THREE.ConeGeometry(a, b, 14);
      break;
    case "cone4":
      g = new THREE.ConeGeometry(a, b, 4);
      break;
    case "dome":
      g = new THREE.SphereGeometry(a, 18, 9, 0, Math.PI * 2, 0, Math.PI / 2);
      break;
    default:
      g = new RoundedBoxGeometry(a, b, d, 2, Math.min(0.12, Math.min(a, b, d) / 5));
  }
  geoCache.set(key, g);
  return g;
}

const matCache = new Map<string, THREE.MeshStandardMaterial>();
/** One material per colour + surface (chunk colours are varied, so the texture offset varies too). */
export function materialFor(color: string, surface: Surface = "plain") {
  const key = `${color}|${surface}`;
  let m = matCache.get(key);
  if (!m) {
    const metal = surface === "metal";
    m = applySurface(new THREE.MeshStandardMaterial({ color, roughness: metal ? 0.66 : 0.82, metalness: metal ? 0.12 : 0.02 }), { surface, seed: key });
    matCache.set(key, m);
  }
  return m;
}


