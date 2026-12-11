/**
 * Shell-gun resupply, shared by both bot hosts.
 *
 * A cannon holds ten rounds and a mortar six, and a gun that runs dry is dead
 * hardware until somebody loads a pack. A human buys one at the bench or beside
 * the gun; a bot has neither a pouch nor a bench trip, so it walks to the dry
 * gun, pays the same 30 blocks out of team stock and carries on. This module is
 * only the decision — which guns are worth a detour — so the client AI and the
 * server AI cannot drift apart on what "low" means.
 */
import { SHELL_PACK_ROUNDS, emplacementAmmoCap, type EmplacementKind } from './types';

/** The two kinds a shell pack fits. A nest takes belts, not packs. */
const SHELL_GUN_KINDS: ReadonlySet<string> = new Set<string>(['cannon', 'mortar']);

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

/**
 * Whether a gun's belt is low enough to be worth a pack and has room for one
 * whole pack. The whole-pack rule is the same one the bench enforces: a pack
 * that would spill rounds is not bought, so a nearly full gun is left alone and
 * a gun down to a pack's worth or less is a resupply target.
 */
export function gunWantsShellPack(kind: string, ammo: number): boolean {
  if (!SHELL_GUN_KINDS.has(kind)) return false;
  const shellKind = kind as EmplacementKind;
  const rounds = SHELL_PACK_ROUNDS[shellKind];
  if (!rounds) return false;
  return ammo <= rounds && ammo + rounds <= emplacementAmmoCap(shellKind);
}

/**
 * Whether a pack loads itself into a gun the moment the last round leaves it.
 * The crew never has to press the load key: a pack in the pouch goes straight
 * into the dry gun, and an empty belt always fits a whole pack, so no round is
 * paid for and thrown away. Both hosts ask this, so a server gun and a Dev Mode
 * gun reload on the same shot.
 */
export function gunTakesAutoPack(kind: string, ammo: number): boolean {
  if (!SHELL_GUN_KINDS.has(kind)) return false;
  const shellKind = kind as EmplacementKind;
  const rounds = SHELL_PACK_ROUNDS[shellKind];
  if (!rounds) return false;
  return ammo <= 0 && ammo + rounds <= emplacementAmmoCap(shellKind);
}
