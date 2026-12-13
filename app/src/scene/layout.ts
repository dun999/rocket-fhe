/**
 * World layout in metres. +x is downrange (launcher → target → village), +y up, +z right.
 */
export const LAUNCHER = { x: 0, y: 0, z: 0 } as const;
/** Height of the rail pivot above ground — rockets leave from the muzzle. */
export const PIVOT_HEIGHT = 2.6;
export const RAIL_LENGTH = 5.2;

export const TARGET = { x: 120, z: 0, xMin: 112, xMax: 128, halfWidth: 8 } as const;
export const VILLAGE = { xMin: 128, xMax: 176, halfWidth: 24 } as const;

/** Diorama tile bounds. */
export const WORLD = { xMin: -46, xMax: 196, zMin: -58, zMax: 58, depth: 14 } as const;

export const PALETTE = {
  skyTop: "#5fb4ff",
  skyHorizon: "#ffe3c2",
  grass: "#7cc15a",
  grassDark: "#5ea544",
  grassLight: "#9ad66b",
  dirt: "#c9a26b",
  soil: "#8a5a3b",
  soilDark: "#5e3a26",
  rock: "#7d7a78",
  stone: "#c7c0b3",
  stoneDark: "#a39a8b",
  wood: "#9a6236",
  woodDark: "#6e4325",
  olive: "#6f7d3c",
  oliveDark: "#4c5728",
  steel: "#5d6670",
  concrete: "#b9b5ad",
  sand: "#d8c08a",
  roofRed: "#d0573f",
  roofBlue: "#4f7fb8",
  roofOrange: "#e08a3c",
  wall: "#f3ead8",
  rocketWhite: "#f4f1ea",
  rocketRed: "#e23c2f",
  team: "#ffcc33",
} as const;
