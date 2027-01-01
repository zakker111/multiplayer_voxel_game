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
  /**
   * Field jobs. Each bot gets one for life from a hash of its id, so the mix is
   * stable and costs no RNG draw. The four values sum to 100.
   *
   * - rusher: runs the enemy flag with its squad.
   * - patrol: a tank seat is its first pick; otherwise it joins the wave.
   * - holder: holds a post near the home stand and answers with rifle fire.
   * - builder: digs the forward trench line and holds what it digs.
   *
   * rusher + patrol are the assault side, holder + builder the support side,
   * so the flag-running share stays 70% and the defence 30%.
   */
  jobs: {
    rusherPercent: 56,
    patrolPercent: 14,
    holderPercent: 18,
    builderPercent: 12,
  },
  /** Random personality spreads each bot rolls when it spawns. */
  aggroMin: 0.45,
  aggroSpread: 0.35,
  campMin: 0.1,
  campSpread: 0.2,
  buildMin: 0.3,
  buildSpread: 0.35,
} as const;

/**
 * Server bot gun accuracy and the hit check that backs it up.
 *
 * Hit chance follows `1 - (range / falloffRange)^falloffPower`, so a bot is
 * deadly at a doorway and harmless across the map: the chance keeps most of
 * its base close in and falls to the minimum at the falloff range. A rifle
 * keeps its punch to about 30 m, an SMG to about 20 m.
 *
 * Stance is not a flat multiplier any more: a moving body keeps its accuracy
 * inside `stanceStartRange` (a close fight is still deadly), and a settled
 * crouch only reaches `stanceBonusCap` once the shot is long enough for a
 * wobble to matter.
 */
export const BOT_ACCURACY = {
  rifleHitChance: 0.95,
  smgHitChance: 0.88,
  /** Range where a shot stops landing by accuracy alone: the chance falls to
   *  zero there, on a curve that keeps the first half of the range deadly. */
  rifleFalloffRange: 72,
  smgFalloffRange: 48,
  /** Shape of the falloff: 1 is a straight line, 2 keeps close shots and drops
   *  the long ones fast. */
  falloffPower: 2,
  /** Stance starts to spoil a shot past this range, and counts fully past the second. */
  stanceStartRange: 6,
  stanceFullRange: 30,
  /** Most a settled crouch adds over a moving shot. */
  stanceBonusCap: 1.12,
  /** Least accuracy a moving shot keeps: a strafing bot is not helpless. */
  movingAccuracyFloor: 0.68,
  /** A shot never fully misses or fully hits by roll alone. */
  minHitChance: 0.03,
  maxHitChance: 0.95,
  /** A rolled miss aims this far beside the target (metres at the target). */
  missOffsetMin: 2.0,
  missOffsetSpread: 1.0,
  headshotRange: 25,
  headshotChance: 0.18,
  /** A bot shot only hurts a body when the ray passes this close to it. */
  hitRadiusPlayer: 0.75,
  hitRadiusEmplacement: 1.0,
} as const;

/**
 * Battlefield reactions: a job answers the match, not only the spawn hash.
 *
 * - When our flag is carried or lies on our side, holders and builders walk to
 *   a cut-off point ahead of it and dig their post there, so the trench line
 *   lands on the threat instead of at the old standing spot.
 * - When the team is behind on captures, most builders leave the spade and
 *   push the enemy flag like a rusher.
 */
export const BOT_ADAPT = {
  /** When our flag is out, a defender digs this far from our stand on the line
   *  to the carrier, so the trench is up before the carrier arrives. Closer in
   *  than that, the line collapses onto the carrier itself. */
  threatLineMetres: 100,
  /** Move the dug post only when the threat has left this radius of it, so a
   *  moving carrier cannot keep a trench unfinished. */
  postRebuildMetres: 30,
  /** Our flag further than this from our stand is not answered. */
  threatRadiusMetres: 210,
  /** Share of builders that switch to the wave when the team is behind. */
  pushBuilderShare: 0.66,
  /** Capture gap that counts as behind. */
  behindBy: 1,
  /** A holder screens a fight whose nearest enemy is this far from the stand,
   *  and not one already closer than `holderScreenInner`: a fight at the wire
   *  is met from the home post, a fight in the field is met forward. */
  holderScreenRange: 130,
  holderScreenInner: 45,
  /** The screen post never stands further out than this from the stand. */
  holderScreenMetres: 60,
  /** Move the screen post only after the fight has shifted this far from it,
   *  so a trench on the post still gets finished. */
  holderScreenRebuildMetres: 20,
} as const;

/** Trench work: how a defending squad turns separate posts into one line. */
export const BOT_TRENCH = {
  /** The home line sits this far in front of the stand. */
  homeLineMetres: 26,
  /** Trench centres on that line are spaced this far apart. A full-width wall
   *  spans `4` columns each side, so 9 m centres touch and form one line. */
  lineSpacingMetres: 9,
  /** Widest lane offset from the stand, in metres. */
  laneSpreadMetres: 22,
} as const;

/** A grab squad: a small band per team with a standing order to take the
 *  enemy stand. It crosses wide of the home line instead of walking into the
 *  wall and the open ground in front of it. */
export const BOT_GRAB = {
  /** Bots per team given the standing grab order, in two squads. */
  squadSize: 3,
  /** Lateral lane the squad keeps while crossing, out from the stand. The home
   *  line spans about 26 m each side, so 36 m clears its end. */
  laneMetres: 36,
  /** The lane turns in toward the stand inside this distance. */
  laneCloseMetres: 30,
  /** HP share at which a runner on the grab order breaks off. The squad does
   *  not give up the run for a beating, only for real danger. */
  retreatHp: 0.1,
} as const;

/** Defensive sorties: how often a support bot leaves a quiet base. */
export const BOT_SORTIE = {
  cooldownSeconds: 14,
  /** How long a ready defender keeps its run at the enemy stand. */
  attackSeconds: 30,
  homeThreatRadius: 110,
  /** Radius around the home stand a body must hold before a post holder may
   *  leave it. Much tighter than the threat ring: a teammate 100 m up the
   *  field is not guarding the stand. */
  homeGuardRadius: 25,
  preyRadius: 70,
  /** Only sortie above this share of max HP. */
  minHpFraction: 0.55,
} as const;

/** Gun work: retry pace for a refused gun, and how much each kind is wanted. */
export const BOT_GUNS = {
  buildCooldownSeconds: 10,
  weights: {
    base: { mgNest: 2.2, spottingPost: 1.2, cannon: 1.6, mortar: 1.5, supplyCrate: 0.6, ammoCache: 2 } as Record<string, number>,
    support: { mgNest: 2.4, cannon: 1.2, mortar: 1.1, spottingPost: 1.1, supplyCrate: 0.9, ammoCache: 1.5 } as Record<string, number>,
    assault: { mgNest: 1.2, cannon: 1.5, mortar: 1.4, spottingPost: 0.7, supplyCrate: 0.8, ammoCache: 1.2 } as Record<string, number>,
  },
};

