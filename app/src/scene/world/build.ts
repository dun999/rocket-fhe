/**
 * Tiny procedural-modelling kit: stamp primitives with a per-vertex colour, then merge into one
 * BufferGeometry, so a whole detailed building costs one draw call (plus one for glowing glass).
 */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { SURF_ID, type Surface } from "./surface";

/** Default surface for a colour ("#rrggbb"), so builders can tag materials once by palette. */
export const surfaceByColor = new Map<string, Surface>();

type V3 = readonly [number, number, number];

function clean(g: THREE.BufferGeometry) {
  const n = g.index ? g.toNonIndexed() : g;
  n.clearGroups();
  if (!n.attributes.uv) n.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array(n.attributes.position.count * 2), 2));
  for (const k of Object.keys(n.attributes)) if (!["position", "normal", "uv"].includes(k)) n.deleteAttribute(k);
  if (!n.attributes.normal) n.computeVertexNormals();
  return n;
}

function fromTris(tris: number[]) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(tris, 3));
  g.computeVertexNormals();
  return clean(g);
}

export const PRIM = {
  box: clean(new THREE.BoxGeometry(1, 1, 1)),
  /** Unit cylinder, centred, height 1, radius 1. */
  cyl: clean(new THREE.CylinderGeometry(1, 1, 1, 10)),
  cyl6: clean(new THREE.CylinderGeometry(1, 1, 1, 6)),
  /** cyl6 without end caps, for trunks whose ends are buried (12 triangles instead of 24). */
  cyl6Open: clean(new THREE.CylinderGeometry(1, 1, 1, 6, 1, true)),
  /** Square pyramid, base 1×1 at y=0, apex at y=1. */
  pyramid: clean(new THREE.ConeGeometry(Math.SQRT1_2, 1, 4, 1).rotateY(Math.PI / 4).translate(0, 0.5, 0)),
  cone: clean(new THREE.ConeGeometry(1, 1, 8, 1).translate(0, 0.5, 0)),
  ico: clean(new THREE.IcosahedronGeometry(1, 0)),
  /** Gable triangle prism: base 1 along z at y=0, apex at y=1, extruded 1 along x (centred). */
  gable: fromTris([
    // end caps (±x)
    0.5, 0, -0.5, 0.5, 1, 0, 0.5, 0, 0.5,
    -0.5, 0, 0.5, -0.5, 1, 0, -0.5, 0, -0.5,
    // slopes
    -0.5, 0, 0.5, 0.5, 0, 0.5, 0.5, 1, 0, -0.5, 0, 0.5, 0.5, 1, 0, -0.5, 1, 0,
    0.5, 0, -0.5, -0.5, 0, -0.5, -0.5, 1, 0, 0.5, 0, -0.5, -0.5, 1, 0, 0.5, 1, 0,
  ]),
  /** Hip roof over a 1×1 base: ridge along x of length `ridge` (0..1) at height 1. */
  hip(ridge: number) {
    const r = ridge / 2;
    const A = [-0.5, 0, -0.5], B = [0.5, 0, -0.5], C = [0.5, 0, 0.5], D = [-0.5, 0, 0.5], R1 = [-r, 1, 0], R2 = [r, 1, 0];
    const t = (...p: number[][]) => p.flat();
    return fromTris([
      ...t(D, C, R2), ...t(D, R2, R1), // front
      ...t(B, A, R1), ...t(B, R1, R2), // back
      ...t(A, D, R1), // left
      ...t(C, B, R2), // right
    ]);
  },
};

const m4 = new THREE.Matrix4();
const q = new THREE.Quaternion();
const e = new THREE.Euler();
const vp = new THREE.Vector3();
const vs = new THREE.Vector3();
const col = new THREE.Color();

export class Parts {
  list: THREE.BufferGeometry[] = [];
  /** Surface for the next parts; undefined = look the colour up in surfaceByColor. */
  surface: Surface | undefined;

  add(base: THREE.BufferGeometry, color: THREE.ColorRepresentation, pos: V3, scale: V3, rot: V3 = [0, 0, 0]) {
    const g = base.clone();
    m4.compose(vp.set(pos[0], pos[1], pos[2]), q.setFromEuler(e.set(rot[0], rot[1], rot[2])), vs.set(scale[0], scale[1], scale[2]));
    g.applyMatrix4(m4);
    col.set(color);
    const n = g.attributes.position.count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) arr.set([col.r, col.g, col.b], i * 3);
    g.setAttribute("color", new THREE.BufferAttribute(arr, 3));
    const surf = SURF_ID[this.surface ?? surfaceByColor.get(`#${col.getHexString()}`) ?? "plain"];
    g.setAttribute("surf", new THREE.BufferAttribute(new Float32Array(n).fill(surf), 1));
    this.list.push(g);
    return this;
  }
  box(color: THREE.ColorRepresentation, pos: V3, size: V3, rot?: V3) {
    return this.add(PRIM.box, color, pos, size, rot);
  }
  /** Append another Parts' geometry transformed by a world placement. */
  merge(): THREE.BufferGeometry | null {
    if (!this.list.length) return null;
    const g = mergeGeometries(this.list, false);
    this.list.forEach((x) => x.dispose());
    this.list = [];
    return g;
  }
}

/**
 * A facade frame: `u` runs along the wall (left→right when looking at it), `y` up,
 * `n` outward from the wall surface. Returns world-local position + y-rotation.
 */
export type Side = "front" | "back" | "left" | "right";
export function onFacade(side: Side, w: number, d: number, u: number, y: number, n: number): { pos: V3; ry: number } {
  switch (side) {
    case "front":
      return { pos: [u, y, d / 2 + n], ry: 0 };
    case "back":
      return { pos: [-u, y, -d / 2 - n], ry: Math.PI };
    case "right":
      return { pos: [w / 2 + n, y, -u], ry: Math.PI / 2 };
    case "left":
      return { pos: [-w / 2 - n, y, u], ry: -Math.PI / 2 };
  }
}
