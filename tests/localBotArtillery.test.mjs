// Offline bots field the server's hardware catalogue, not just nests: the shop
// rotation covers the guns and the spotting post, a bot crews any manned kind,
// and a cannon or mortar fires the shell path rather than a nest bullet.
//
// Source-level guards, like localBotParity: the offline AI is driven by Game's
// frame loop, so these pin the wiring a harness cannot reach without a
// renderer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');

/** The body of one private method, up to the next method at the same indent. */
function methodBody(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `${signature} must exist`);
  const rest = source.slice(start + signature.length);
  const next = rest.search(/\n  (?:private|public|protected) /);
  return next < 0 ? rest : rest.slice(0, next);
}

test('offline bots build and crew the whole emplacement catalogue', () => {
  const game = read('src/game/game.ts');
  assert.match(
    game,
    /const LOCAL_SPEND_ORDER: LocalPurchase\[\] = \['jeep', 'mgNest', 'cannon', 'mortar', 'ammoCache', 'spottingPost', 'supplyCrate'\]/,
    'the shop funds the guns, the beta cache and the spotting post, not only nests and crates',
  );

  const turn = methodBody(game, 'private localHardwareKind(');
  assert.match(turn, /this\.skipUnusableLocalSpendTurns\(team\)/, 'a capped or stuck kind is skipped');
  assert.match(turn, /turn === 'jeep' \|\| turn === 'tank' \|\| turn === 'supplyCrate' \|\| turn === 'ammoCache'/, 'jeep, tank, crate and cache turns are not generic hardware');

  const nest = methodBody(game, 'private updateBotNest(');
  assert.match(nest, /MANNED_EMPLACEMENTS\.includes\(e\.kind\)/, 'a bot takes any free manned gun, not just a nest');
  assert.match(nest, /this\.localHardwareKind\(bot\.team\)/, 'the build follows the shop turn');
  assert.match(nest, /const verdict = this\.localEmplacementSpot\(kind,/, 'the shared ghost rules judge the site');
  assert.match(nest, /MANNED_EMPLACEMENTS\.includes\(kind\)/, 'the builder takes the seat of a gun it just built');
  assert.match(nest, /EMPLACEMENT_LABELS\[kind\]/, 'the build tag names the kind');
});

// A mortar that only fires at a body it can see is scenery: its whole point is
// dropping rounds over cover. The offline gun now has an area-fire fallback, so
// bots put shells about where the enemy team is, and the round credits the
// gunner rather than the human.
test('a shell gun with nothing in sight fires at where the enemy team is', () => {
  const game = read('src/game/game.ts');
  const nest = methodBody(game, 'private updateBotNest(');
  assert.match(nest, /const sighted = this\.findNestTarget\(nest, bot\.team\)/, 'a body it can see still comes first');
  assert.match(nest, /this\.findNestAreaTarget\(nest, bot\.team\)/, 'with indirect area fire as the fallback');
  assert.match(nest, /nest\.ammo > keptPack/, 'area fire keeps the last pack for a body that shows itself');
  assert.match(nest, /sighted \? spec\.fireInterval : Math\.max\(spec\.fireInterval \* 3, BOT_AREA_FIRE_SECONDS\)/,
    'speculative rounds are slower than sighted ones');

  const area = methodBody(game, 'private findNestAreaTarget(');
  assert.match(area, /nest\.kind !== 'cannon' && nest\.kind !== 'mortar'/, 'only the shell guns fire blind');
  assert.match(area, /spec\.minRange\) && flat <= spec\.maxRange/, 'inside the gun’s band');
  assert.match(area, /\)\.length \* 1000/, 'the biggest knot of bodies is the target');
  assert.match(area, /team === 'blue' \? this\.redFlag : this\.blueFlag/, 'with the enemy flag stand as the fallback');
  assert.match(area, /nest\.kind === 'cannon' && !this\.nestLineClear\(origin, point\)/,
    'a cannon only fires at a point its flat line reaches; a mortar’s arc clears cover');
  assert.match(methodBody(game, 'private nestLineClear('), /this\.world\.raycast\(/,
    'and that line is the same terrain ray the sighted path uses');

  assert.match(methodBody(game, 'private fireLocalShell('),
    /owner: emplacement\.gunnerId && emplacement\.gunnerId !== this\.localPlayerId/,
    'the gunner rides on the round, and the human’s own seat stays the human’s row');
  const credit = methodBody(game, 'private updateLocalShells(');
  assert.match(credit, /team: shell\.team, killer: shell\.owner/, 'a shell kill credits its gunner, not the human');
  assert.match(credit, /'shell'/, 'and is reported as a shell kill');
});

test('a bot cannon and mortar fire shells and stay fed', () => {
  const game = read('src/game/game.ts');
  const nest = methodBody(game, 'private updateBotNest(');
  assert.match(nest, /this\.fireBotShell\(nest, enemy, pitch\)/, 'a cannon and mortar use the shell path');
  assert.match(nest, /this\.fireNestRound\(nest, pitch\)/, 'a nest still fires bullets');
  assert.match(nest, /this\.botLoadsShellPack\(nest\)/, 'a bot keeps its shell gun fed from team stock');

  const shell = methodBody(game, 'private fireBotShell(');
  assert.match(shell, /mortarImpactPoint\(/, 'the mortar is solved onto its target ground');
  assert.match(shell, /this\.fireLocalShell\(gun, pitch, aim\)/, 'both fire the shared player shell');

  const target = methodBody(game, 'private findNestTarget(');
  assert.match(target, /Math\.max\(1, spec\.minRange\)/, 'the cannon and mortar dead zone is respected');

  const load = methodBody(game, 'private botLoadsShellPack(');
  assert.match(load, /SHELL_PACK_ROUNDS\[gun\.kind\]/, 'only shell guns take a pack');
  assert.match(load, /emplacementAmmoCap\(gun\.kind\)/, 'a pack only loads whole');
  assert.match(load, /workshop\.stock -= SHELL_PACK_COST/, 'the team stock pays, like the bench');
});

// The beta ammo cache is the bots' own support build: a cache only pays for
// itself beside a gun that needs rounds, so the offline AI mirrors the server
// and puts it next to that gun, then refills the guns in reach.
test('offline bots place the beta ammo cache beside a low gun and refill it', () => {
  const game = read('src/game/game.ts');
  assert.match(methodBody(game, 'private localEmplacementSpot('),
    /spec\.kind === 'ammoCache' && !this\.betaRules/, 'the cache stays beta-only offline too');
  const skip = methodBody(game, 'private skipUnusableLocalSpendTurns(');
  assert.match(skip, /turn === 'ammoCache'/, 'the cache turn needs a low gun');
  assert.match(skip, /\(turn === 'supplyCrate' \|\| turn === 'spottingPost'\) && team !== this\.playerTeam/,
    'the other team does not spend on human-only builds');
  const build = methodBody(game, 'private botBuildsAmmoCache(');
  assert.match(build, /this\.localAmmoCacheTarget\(bot\.team, bot\.position\)/, 'it targets the low gun');
  assert.match(build, /this\.rearmLocalTeamGuns\(bot\.team, verdict\.spot\)/, 'the landing cache refills the guns');
  assert.match(build, /this\.localSpendTurnIs\(bot\.team, 'ammoCache'\)/, 'it follows the shop turn');
});
