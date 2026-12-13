/**
 * Simulation clock: advances with the global time scale (slow motion), in seconds.
 * `scale` eases toward the store's timeScale so slow-mo ramps in and out smoothly.
 */
export const simClock = { now: 0, scale: 1, dt: 0 };
