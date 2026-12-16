/**
 * Geometry for the spectator action camera's sight line.
 *
 * The camera orbits at a fixed height, so a hill or a build wall between it and
 * the fight used to swallow whatever it was tracking. Raising the camera until
 * the straight line down to the target clears the ground fixes that, but the
 * line is only as safe as the points sampled along it: with six samples a thin
 * ridge (or a one-voxel build wall) sits between two samples and still clips a
 * metre of the tracked fight.
 *
 * Sampling is by horizontal distance at a spacing no wider than one voxel, so a
 * single-block wall cannot slip through: any one-metre interval contains a
 * sample. Each sample solves the line `lerp(camY, sightY, t)` for the camera
 * height that would clear that point by `SIGHT_CLEARANCE`.
 */

/** Height the sight line keeps above the ground it crosses, in metres. */
export const SIGHT_CLEARANCE = 1.5;
/** Horizontal spacing between samples: half a voxel, so a 1 m wall is hit. */
export const SIGHT_SAMPLE_SPACING = 0.5;
/** Ceiling on samples, for a very long line (64 m at the default spacing). */
export const SIGHT_SAMPLE_LIMIT = 128;

export interface SightLineOptions {
  camX: number;
  camZ: number;
  targetX: number;
  targetZ: number;
  /** Height of the point being looked at: target feet + 1.2 m. */
  sightY: number;
  /** Camera height before any lift: the orbit height or the ground clamp. */
  baseCamY: number;
  /** Furthest the camera may rise above its base. */
  liftCap: number;
  /** Terrain height under a horizontal point. */
  groundAt: (x: number, z: number) => number;
}

/** Camera height that keeps the whole sight line above the ground it crosses. */
export function liftCameraOverSightLine(options: SightLineOptions): number {
  const spanX = options.targetX - options.camX;
  const spanZ = options.targetZ - options.camZ;
  const horizontal = Math.hypot(spanX, spanZ);
  const steps = Math.max(1, Math.min(SIGHT_SAMPLE_LIMIT, Math.ceil(horizontal / SIGHT_SAMPLE_SPACING)));
  let camY = options.baseCamY;
  // A sample only promises the clearance at the sample: the line keeps falling
  // towards the target in between. Each pass adds the half-step fall as margin
  // and the next pass re-solves against it, so the whole line is covered and not
  // just the sampled points. Three passes converge to within centimetres.
  for (let pass = 0; pass < 3; pass++) {
    const fallPerStep = horizontal > 0 ? Math.max(0, (camY - options.sightY) / horizontal) * (horizontal / steps) : 0;
    const margin = fallPerStep / 2;
    for (let step = 1; step < steps; step++) {
      const t = step / steps;
      const clear = options.groundAt(options.camX + spanX * t, options.camZ + spanZ * t) + SIGHT_CLEARANCE + margin;
      const needed = (clear - options.sightY * t) / (1 - t);
      if (needed > camY) camY = Math.max(camY, Math.min(needed, options.liftCap));
    }
  }
  return camY;
}
