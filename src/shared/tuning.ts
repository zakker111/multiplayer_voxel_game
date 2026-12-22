/**
 * GAMEPLAY TUNING
 * ===============
 * The numbers that get changed most often, in one place. Edit a value here and
 * every server bot and rule that reads it changes with no other edits.
 *
 * Not here:
 * - Weapon stats, build costs, vehicle specs, map sizes: `src/shared/types.ts`
 * - Visual models (guns, vehicles, structures, bodies): voxel tables under
 *   `src/game/models/` (see that folder's README)
 * - Bot roster, HP and block budget: environment variables in
 *   `src/server/serverBot.ts` (SERVER_BOT_COUNT, SERVER_BOT_HP, SERVER_BOT_BLOCKS)
 * - Round length and server options: `server-settings.json` or env
 * - Bot tank detail numbers: `src/server/serverGame.ts` and `src/game/game.ts`
 *   (both hosts must quote the same values; `tests/tank.test.mjs` checks this)
 */

/** How bots split between attacking and holding the base. */
export const BOT_ROLE_MIX = {
  /** Percent of bots that run for the enemy flag (0-100). The rest defend. */
  assaultPercent: 70,
  /** Random personality spreads each bot rolls when it spawns. */
  aggroMin: 0.45,
  aggroSpread: 0.35,
  campMin: 0.1,
  campSpread: 0.2,
  buildMin: 0.3,
  buildSpread: 0.35,
} as const;

/** Server bot gun accuracy and the hit check that backs it up. */
export const BOT_ACCURACY = {
  rifleHitChance: 0.92,
  smgHitChance: 0.8,
  /** Hit chance drops by 1 for every `distanceFalloffRange` past `distanceFalloffStart`. */
  distanceFalloffStart: 20,
  distanceFalloffRange: 120,
  /** A rolled miss aims this far beside the target (metres at the target). */
  missOffsetMin: 2.0,
  missOffsetSpread: 1.0,
  headshotRange: 25,
  headshotChance: 0.18,
  /** A bot shot only hurts a body when the ray passes this close to it. */
  hitRadiusPlayer: 0.75,
  hitRadiusEmplacement: 1.0,
} as const;

/** Defensive sorties: how often a support bot leaves a quiet base. */
export const BOT_SORTIE = {
  cooldownSeconds: 14,
  windowSeconds: 12,
  homeThreatRadius: 110,
  preyRadius: 70,
  /** Only sortie above this share of max HP. */
  minHpFraction: 0.55,
} as const;

/** Gun work: retry pace for a refused gun, and how much each kind is wanted. */
export const BOT_GUNS = {
  buildCooldownSeconds: 10,
  weights: {
    base: { mgNest: 2.2, spottingPost: 1.2, cannon: 1.6, mortar: 1.5, supplyCrate: 0.6 } as Record<string, number>,
    support: { mgNest: 2.4, cannon: 1.2, mortar: 1.1, spottingPost: 1.1, supplyCrate: 0.9 } as Record<string, number>,
    assault: { mgNest: 1.2, cannon: 1.5, mortar: 1.4, spottingPost: 0.7, supplyCrate: 0.8 } as Record<string, number>,
  },
};

