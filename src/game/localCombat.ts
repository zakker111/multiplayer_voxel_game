// Offline (Beta) combat rules: which enemy build a ray hits, what each shooter
// deals when it lands, which footprints a walking bot must go around, and which
// manned gun a bot with nothing else in sight goes to fight.
//
// Free of THREE, the DOM and the Game class, so the exact code the client runs
// is tested headlessly (the localShells.ts precedent). The player's shot, a
// manned nest's round and a bot's round all use rayCastBuilds and the same
// damage table, so the three paths cannot disagree about what they hit or for
// how much.
import {
  EMPLACEMENT_ROUND_DAMAGE, emplacementSpec, weaponDamage,
  type Position, type WeaponStats,
} from '../shared/types';

type Team = 'red' | 'blue';

/** A placed build as offline combat reads it, as a round's target or as a bot's
 *  threat. EmplacementSnapshot fits. */
export interface CombatBuild {
  id: string;
  kind: string;
  team: Team;
  position: Position;
  yaw: number;
  wreck?: boolean;
  /** The gunner seated in it, if any: a build with one is a live gun. */
  gunnerId?: string | null;
}

export interface BuildHit<B extends CombatBuild> {
  build: B;
  distance: number;
}

/** Nearest hostile, standing build along the ray, within maxDistance. The same
 *  oriented box the server uses, so a shot that hits online hits in the Beta. */
export function rayCastBuilds<B extends CombatBuild>(
  origin: Position,
  direction: Position,
  maxDistance: number,
  shooterTeam: Team,
  builds: Iterable<B>,
): BuildHit<B> | null {
  let best: BuildHit<B> | null = null;
  for (const build of builds) {
    if (build.wreck || build.team === shooterTeam) continue;
    const spec = emplacementSpec(build.kind);
    if (!spec) continue;
    let near = 0;
    let far = maxDistance;
    const cos = Math.cos(build.yaw);
    const sin = Math.sin(build.yaw);
    const dx = origin.x - build.position.x;
    const dz = origin.z - build.position.z;
    const localX = cos * dx - sin * dz;
    const localZ = sin * dx + cos * dz;
    const localDirX = cos * direction.x - sin * direction.z;
    const localDirZ = sin * direction.x + cos * direction.z;
    const slabs: Array<[number, number, number, number]> = [
      [localX, localDirX, -spec.halfWidth, spec.halfWidth],
      [origin.y, direction.y, build.position.y, build.position.y + spec.height],
      [localZ, localDirZ, -spec.halfLength, spec.halfLength],
    ];
    let missed = false;
    for (const [o, d, low, high] of slabs) {
      if (Math.abs(d) < 1e-8) {
        if (o < low || o > high) { missed = true; break; }
        continue;
      }
      const a = (low - o) / d;
      const b = (high - o) / d;
      near = Math.max(near, Math.min(a, b));
      far = Math.min(far, Math.max(a, b));
    }
    if (missed || near > far || near > maxDistance) continue;
    if (!best || near < best.distance) best = { build, distance: near };
  }
  return best;
}

/** Range of the server's manned-nest engage bias: a bot with nothing else in
 *  sight abandons its wander for a manned enemy gun inside 40m (botUpdate's
 *  `nearestEmplacementDist < 40`). */
export const MANNED_NEST_ENGAGE_RANGE = 40;

/**
 * The manned enemy build a bot with no other target goes to fight. The server
 * tracks this separately from its body scan and without a facing test, so a gun
 * behind the bot still pulls it in; `canSee` is the same terrain ray the server
 * applies to every candidate. Neutral supply crates and spotting posts carry no
 * gunner, so only a live gun can trigger the bias.
 */
export function mannedNestEngageTarget<B extends CombatBuild>(
  origin: Position,
  shooterTeam: Team,
  builds: Iterable<B>,
  canSee: (target: Position) => boolean,
): B | null {
  let best: B | null = null;
  let bestDistance = MANNED_NEST_ENGAGE_RANGE;
  for (const build of builds) {
    if (build.wreck || build.team === shooterTeam || !build.gunnerId) continue;
    if (!canSee(build.position)) continue;
    const distance = Math.hypot(
      build.position.x - origin.x,
      build.position.y - origin.y,
      build.position.z - origin.z,
    );
    if (distance >= bestDistance) continue;
    best = build;
    bestDistance = distance;
  }
  return best;
}

/**
 * The enemy build a bot would fight, by the server's perception: any hostile
 * standing build inside the sight range with line of sight competes for the
 * target slot. serverBot's candidate loop has no facing or hearing test, which
 * is how its bots answer a gun aimed somewhere else — so a build behind a bot is
 * a target here too, not only a structure a stray round happens to cross.
 * Emplacements the client cannot hit (no spec) are not targets.
 */
export function nearestBuildTarget<B extends CombatBuild>(
  origin: Position,
  shooterTeam: Team,
  builds: Iterable<B>,
  maxDistance: number,
  canSee: (target: Position) => boolean,
): B | null {
  let best: B | null = null;
  let bestDistance = maxDistance;
  for (const build of builds) {
    if (build.wreck || build.team === shooterTeam) continue;
    if (!emplacementSpec(build.kind)) continue;
    const distance = Math.hypot(
      build.position.x - origin.x,
      build.position.y - origin.y,
      build.position.z - origin.z,
    );
    if (distance >= bestDistance) continue;
    if (!canSee(build.position)) continue;
    best = build;
    bestDistance = distance;
  }
  return best;
}

/** Clearance kept outside a build's footprint so a walking bot never clips a
 *  corner; the server's `blockedBy` pads every box by the same half metre. */
export const BOT_BUILD_STEP_PAD = 0.5;

/**
 * True when a walking bot's feet at (x, z) may not enter this build: the test
 * the server's bot context runs in `blockedBy`, so a bot goes around a structure
 * instead of grinding into it. Height is ignored, as the server ignores it — a
 * build is not steppable — and a wreck blocks until it is cleared away.
 */
export function buildBlocksStep(x: number, z: number, build: CombatBuild): boolean {
  const spec = emplacementSpec(build.kind);
  if (!spec) return false;
  const cos = Math.cos(build.yaw);
  const sin = Math.sin(build.yaw);
  const dx = x - build.position.x;
  const dz = z - build.position.z;
  const localX = cos * dx - sin * dz;
  const localZ = sin * dx + cos * dz;
  return Math.abs(localX) <= spec.halfWidth + BOT_BUILD_STEP_PAD
    && Math.abs(localZ) <= spec.halfLength + BOT_BUILD_STEP_PAD;
}

/** The three offline shooters. */
export type ShooterPath = 'playerBullet' | 'nestRound' | 'botRound';

/** Damage one round of a path deals to a build, a jeep or a body. Only a gun has
 *  stats; a nest has no gun of its own, so its row ignores them. */
type ShooterDamage = (weapon: WeaponStats | null, distance: number, headshot: boolean) => number;

function gunDamage(weapon: WeaponStats | null, distance: number, headshot: boolean): number {
  if (!weapon) throw new Error('this shooter path needs weapon stats');
  return weaponDamage(weapon, headshot, distance);
}

/**
 * Parity table: damage one round of each offline shooter path deals. The
 * server's player shot, its botShoot and its emplaced round all come from these
 * two formulas: a gun deals weaponDamage(weapon, headshot, dist), and a nest
 * deals its fixed EMPLACEMENT_ROUND_DAMAGE, 1.5x on a headshot, whatever it
 * hits. tests/localCombat.test.mjs pins every row; game.ts must send all of its
 * round damage through shooterDamage() rather than a local literal.
 */
export const SHOOTER_DAMAGE: Record<ShooterPath, ShooterDamage> = {
  playerBullet: gunDamage,
  nestRound: (_weapon, _distance, headshot) => EMPLACEMENT_ROUND_DAMAGE * (headshot ? 1.5 : 1),
  botRound: gunDamage,
};

export function shooterDamage(
  path: ShooterPath,
  weapon: WeaponStats | null,
  distance: number,
  headshot = false,
): number {
  return SHOOTER_DAMAGE[path](weapon, distance, headshot);
}

export type BotRoundTargetKind = 'build' | 'player' | 'bot';
export type BotRoundRecipient = 'build' | 'jeep' | 'player' | 'bot';

/** Where a bot round's damage lands. A player in a seat takes nothing: the round
 *  belongs to the jeep, as the server's `jeepOf` does. A bot in a seat keeps its
 *  own branch, where absorbJeepDamage routes half the hit to the bodywork. */
export function botRoundRecipient(kind: BotRoundTargetKind, playerSeated: boolean): BotRoundRecipient {
  if (kind === 'build') return 'build';
  if (kind === 'player' && playerSeated) return 'jeep';
  return kind;
}
