/**
 * Shell-gun resupply, shared by every host.
 *
 * A cannon holds ten rounds and a mortar six, and a gun that runs dry is dead
 * hardware until somebody loads a pack. A human buys one at the bench or beside
 * the gun; a bot has neither a pouch nor a bench trip, so it walks to the dry
 * gun, pays the same 30 blocks out of team stock and carries on. The decisions
 * live here — which guns are worth a detour, and what one carried pack does to
 * a dry gun — so the server, the client AI and the offline round cannot drift.
 */
import { MANNED_EMPLACEMENTS, SHELL_PACK_ROUNDS, emplacementAmmoCap, type EmplacementKind } from './types';

/** How far a bot will detour from its run to top up a dry gun, in metres: a
 *  gun a runner passes on its way out, not a cross-map errand. */
export const GUN_SUPPLY_RADIUS = 70;

/** Seconds after a load (or a refusal) before the same bot tries again. */
export const GUN_SUPPLY_COOLDOWN_SECONDS = 20;

/** An enemy this close is the fight, not the errand: the bot fights first and
 *  the walk to the gun resumes when the contact is gone. */
export const GUN_SUPPLY_FIGHT_RANGE = 30;

/** Give the walk up after this long, so a gun that cannot be reached does not
 *  hold a bot for the rest of the round. */
export const GUN_SUPPLY_ERRAND_SECONDS = 30;

/** Rounds one pack puts into this kind, or 0 for a build that takes no pack:
 *  the rounds table is the whitelist, so only a cannon and a mortar have one. */
function packRounds(kind: string): number {
  return SHELL_PACK_ROUNDS[kind as EmplacementKind] ?? 0;
}

/**
 * Whether a gun's belt is low enough to be worth a pack and has room for one
 * whole pack. The whole-pack rule is the same one the bench enforces: a pack
 * that would spill rounds is not bought, so a nearly full gun is left alone and
 * a gun down to a pack's worth or less is a resupply target.
 */
export function gunWantsShellPack(kind: string, ammo: number): boolean {
  const rounds = packRounds(kind);
  if (!rounds) return false;
  return ammo <= rounds && ammo + rounds <= emplacementAmmoCap(kind as EmplacementKind);
}

/**
 * Whether a gun is low enough that a beta ammo cache (100 blocks, refills every
 * friendly gun within AMMO_CACHE_RADIUS to its cap) is worth placing. A shell
 * gun needs three packs' worth of missing rounds; a nest has no pack, so half
 * its belt missing pays for the cache.
 */
export function gunNeedsAmmoCache(kind: string, ammo: number): boolean {
  if (!MANNED_EMPLACEMENTS.includes(kind as EmplacementKind)) return false;
  const cap = emplacementAmmoCap(kind as EmplacementKind);
  const missing = Math.max(0, cap - ammo);
  const rounds = packRounds(kind);
  if (rounds > 0) return missing >= rounds * 3;
  return missing >= cap * 0.5;
}

/** What one carried pack does to a dry gun, and the line the crew reads. */
export interface AutoShellPack {
  /** The gun's rounds after the load. */
  ammo: number;
  /** Packs the crew has left. */
  packs: number;
  message: string;
}

/**
 * A pack loading itself into a gun that just fired its last round. Null when
 * the gun still has a round, the pouch is empty, or the gun takes no pack, so
 * the caller changes nothing and says nothing. Both hosts apply this same
 * result, so an online gun and an offline gun reload on the same shot with the
 * same message, and a dry tank cannon takes its five rounds from the driver.
 */
export function autoShellPack(
  kind: string, ammo: number, cap: number, packs: number,
): AutoShellPack | null {
  const rounds = packRounds(kind);
  // A cap below one pack's worth would spill, so the pack stays in the pouch.
  if (!rounds || ammo > 0 || packs <= 0 || rounds > cap) return null;
  return {
    ammo: rounds,
    packs: packs - 1,
    message: `🐚 Pack auto-loaded · ${rounds}/${cap} rounds · ${packs - 1} left`,
  };
}
