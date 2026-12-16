/** Footstep rules shared by the server, offline bots and local boots. */

export type FootstepStance = 'crouch' | 'walk' | 'sprint';

/** Crouch wins over sprint in every host: a crouched sprinter moves slowly
 *  and quietly, exactly as the offline client has always played it. */
export function footstepStance(isCrouching: boolean, isSprinting: boolean): FootstepStance {
  return isCrouching ? 'crouch' : isSprinting ? 'sprint' : 'walk';
}

/** Seconds between steps and the world volume every other listener hears. */
export function footstepProfile(isCrouching: boolean, isSprinting: boolean): { interval: number; volume: number } {
  const stance = footstepStance(isCrouching, isSprinting);
  if (stance === 'crouch') return { interval: 0.75, volume: 0.15 };
  if (stance === 'sprint') return { interval: 0.3, volume: 0.8 };
  return { interval: 0.5, volume: 0.3 };
}

/** Own footsteps sit a little quieter in first person, under gunfire. */
export const LOCAL_FOOTSTEP_VOLUME: Record<FootstepStance, number> = {
  crouch: 0.12,
  walk: 0.3,
  sprint: 0.55,
};
