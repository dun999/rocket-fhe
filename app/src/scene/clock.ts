/**
 * Simulation clock: advances with the global time scale (slow motion), in seconds.
 * `scale` eases toward the store's timeScale so slow-mo ramps in and out smoothly.
 */
export const simClock = { now: 0, scale: 1, dt: 0 };

/**
 * Camera shake (0–1), raised by impacts and decayed by the camera director each frame. Kept out of
 * the store: as store state it re-ran every subscriber 60 times a second while the camera shook.
 */
export const camShake = { trauma: 0 };
