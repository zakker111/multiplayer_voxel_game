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
    /const LOCAL_SPEND_ORDER: LocalPurchase\[\] = \['mgNest', 'cannon', 'mortar', 'spottingPost', 'jeep', 'supplyCrate'\]/,
    'the shop funds the guns and the spotting post, not only nests and crates',
  );

  const turn = methodBody(game, 'private localHardwareKind(');
  assert.match(turn, /this\.skipUnusableLocalSpendTurns\(team\)/, 'a capped or stuck kind is skipped');
  assert.match(turn, /turn === 'jeep' \|\| turn === 'supplyCrate'/, 'jeep and crate turns are not hardware');

  const nest = methodBody(game, 'private updateBotNest(');
  assert.match(nest, /MANNED_EMPLACEMENTS\.includes\(e\.kind\)/, 'a bot takes any free manned gun, not just a nest');
  assert.match(nest, /this\.localHardwareKind\(bot\.team\)/, 'the build follows the shop turn');
  assert.match(nest, /const verdict = this\.localEmplacementSpot\(kind,/, 'the shared ghost rules judge the site');
  assert.match(nest, /MANNED_EMPLACEMENTS\.includes\(kind\)/, 'the builder takes the seat of a gun it just built');
  assert.match(nest, /EMPLACEMENT_LABELS\[kind\]/, 'the build tag names the kind');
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
