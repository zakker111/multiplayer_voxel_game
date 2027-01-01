// Offline bot match parity guards.
//
// The client's Dev Mode bots are a separate AI from the server's, but the
// economy and the hardware they field are the same battle. These source-level
// checks pin the two places that drifted: the opening workshop stock and the
// forward supply crate the server's engineers build.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as THREE from 'three';
const require = createRequire(import.meta.url);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');

test('an offline flanker holds its wing point and keeps closing on the stand', () => {
  const { Game } = require('../dist/tests/gameRound.cjs');
  const game = Object.create(Game.prototype);
  const flag = { x: 0, z: 175 };
  const bot = {
    carryingFlag: false, laneOffset: 2, flankSide: 1, tacticalState: 'flanking',
    position: new THREE.Vector3(0, 8.5, -100),
  };
  const gapOf = (point) => Math.hypot(point.x - flag.x, point.z - flag.z);

  const first = game.botRunTarget(bot, flag, 1);
  const anchored = { ...bot.flankPoint };
  assert.ok(Math.abs(anchored.x) > 20, `the run cut a wing off the lane (x ${anchored.x.toFixed(1)})`);
  assert.deepEqual(first, { x: anchored.x, z: anchored.z });

  // Strides down the leg: the point must not turn with the body.
  for (let i = 0; i < 8; i++) bot.position.z += 3;
  assert.deepEqual(game.botRunTarget(bot, flag, 1), first, 'the leg is held while the body runs it');
  assert.deepEqual(bot.flankPoint, anchored);

  // Reaching it cuts the next leg, closer in to the stand.
  bot.position.set(anchored.x, 8.5, anchored.z);
  const second = game.botRunTarget(bot, flag, 1);
  assert.ok(gapOf(second) < gapOf(anchored), 'each leg closes on the stand');
});

test('an offline bot on the stand walks onto the flag instead of around it', () => {
  // The run's lane and its flank wing both keep their offsets down to the
  // stand, so a runner that arrived with a fight on could circle the flag it
  // came for. Inside grab range the flag itself is the target.
  const game = read('src/game/game.ts');
  assert.match(game, /const BOT_FLAG_GRAB_RANGE = 14;/, 'the grab range is one named constant');
  assert.match(
    game,
    /const enemyFlagWithinReach = [\s\S]{0,200}distToEFlag <= BOT_FLAG_GRAB_RANGE;/,
    'the reach test reads the distance to the stand',
  );
  assert.match(
    game,
    /if \(localFlagGoal === 'GRAB_STAND'\) \{\s*bot\.targetPos\.set\(eFlag\.currentPos\.x, 0, eFlag\.currentPos\.z\);/,
    'and the target becomes the flag itself',
  );
  // The priority list itself is shared with the server (src/shared/botGoals.ts):
  // the stand grab sits above the run home, so a duel or escort cannot take it.
  assert.match(
    game,
    /const localFlagGoal = chooseFlagGoal\(\{[\s\S]{0,900}?\}, LOCAL_FLAG_GOAL_RULES\);[\s\S]{0,400}?if \(localFlagGoal === 'GRAB_STAND'\) \{[\s\S]{0,500}?\} else if \(localFlagGoal === 'RETURN'\)/,
    'the shared order puts the stand grab above the run home',
  );
  assert.match(
    game,
    /from '\.\.\/shared\/botGoals'/,
    'the offline goal order comes from the shared module',
  );
});

test('the scoreboard states the scope its rows and team kills count', () => {
  // A local round's row kills sit beside the match's cumulative team kills; the
  // panel says so, and names the session instead when a server owns the rows.
  const app = read('src/App.tsx');
  assert.match(app, /Rows: \{rowsScope === 'session' \? 'this session' : 'this round'\}/,
    'the rows say whether they are the round’s or the session’s');
  assert.match(app, /team kills for the match/, 'and that the team totals run for the match');
  // One condition decides whether a server owns the match; the panel and the
  // boot path read that value, so the label cannot promise a different source
  // than the connection the boot actually waits for.
  const serverBacked = /gameMode === 'online' \|\| \(gameMode === 'beta' && !!serverUrl\?\.trim\(\)\)/g;
  assert.equal([...app.matchAll(serverBacked)].length, 1,
    'the server-backed condition is spelled out once');
  assert.match(app, /const serverBacked = /, 'and given a name there');
  assert.match(app, /rowsScope=\{serverBacked \? 'session' : 'round'\}/,
    'the scoreboard rows are the session\u2019s when a server owns the match, the round\u2019s otherwise');
  assert.match(app, /if \(serverBacked\)/, 'the boot waits on that same connection');
});

/** The body of one private method, up to the next method at the same indent. */
function methodBody(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `${signature} must exist`);
  const rest = source.slice(start + signature.length);
  const next = rest.search(/\n  (?:private|public|protected) /);
  return next < 0 ? rest : rest.slice(0, next);
}

test('bot frags are a flat throw, and the human throw is solved onto the crosshair', () => {
  const game = read('src/game/game.ts');
  const throwBot = methodBody(game, 'private throwBotGrenade(');
  assert.match(throwBot, /botGrenadeThrow\(origin, target\)/,
    'the throw is the shared flat solve; its fuse starts on the landing');
  assert.doesNotMatch(throwBot, /'high'/, 'never the mortar lob');

  const grenades = read('src/game/localGrenades.ts');
  assert.match(grenades, /ballisticVelocity\(origin, target, GRENADE_THROW_SPEED, GRENADE_GRAVITY, 'low'\)/,
    'the solve is the flat, full-speed arc');
  assert.match(grenades, /lobVelocity\(origin, target, GRENADE_THROW_SPEED, GRENADE_GRAVITY,[\s\S]{0,240}?Math\.max\(0\.3,/,
    'with a flat fallback for the close targets the low solve has no branch for');
  const lead = methodBody(game, 'private findBotGrenadeAims(');
  assert.match(lead, /\(point\) => botGrenadeThrow\(hand, /,
    'the lead is solved with the arc the throw actually flies');

  const throwPlayer = methodBody(game, 'private throwPlayerGrenade(');
  assert.match(throwPlayer, /solvePlayerThrow\(origin\)/, 'the human throw is solved, not a fixed-speed toss');
  const solve = methodBody(game, 'private solvePlayerThrow(');
  assert.match(solve, /lobVelocity\(origin, aim, GRENADE_THROW_SPEED, GRENADE_GRAVITY, flightSeconds\)/,
    'the throw is solved onto the crosshair point');
  assert.match(solve, /grenadeThrowFlightSeconds\(range\)/, 'with the shared range-scaled flight time');
  assert.match(solve, /crosshairAimPoint\(origin, 1\.5, maxRange, this\.player\.yaw\)/,
    'the throw targets the point under the crosshair, through the shared aim helper');
  const aim = methodBody(game, 'private crosshairAimPoint(');
  assert.match(aim, /getAimDirection\(\)/, 'the point comes from the camera crosshair, not the yaw');
  assert.match(aim, /this\.world\.raycast\(/, 'and is raycast onto the terrain it hits');

  const types = read('src/shared/types.ts');
  assert.match(types, /GRENADE_BOT_MAX_RANGE = 30/, 'the band still reaches the longer throw');
});

// A bot used to throw straight into the cliff it was standing against: the frag
// dropped at its own feet and only the team-immunity rule kept it harmless. The
// throw is now traced before it leaves the hand.
test('a bot traces its throw and skips or repositions one its own cover would swallow', () => {
  const game = read('src/game/game.ts');
  const throwBot = methodBody(game, 'private throwBotGrenade(');
  assert.match(throwBot, /grenadeThrowClears\(origin, solved, bot\.team, this\.world, this\.shellObstacles\(\)\)/,
    'the throw is traced against the real ground and the hardware the stepper stops on');
  assert.ok(throwBot.indexOf('botGrenadeThrow(') < throwBot.indexOf('grenadeThrowClears('),
    'the traced velocity is the solved throw, so the check cannot pass an arc the bot does not throw');
  assert.match(throwBot, /if \(!grenadeThrowClears\([\s\S]{0,80}?\)\) return false;/,
    'a refused throw never spawns a round');

  const aims = methodBody(game, 'private findBotGrenadeAims(');
  assert.match(aims, /aims\.sort\(\(a, b\) => a\.distance - b\.distance\)/,
    'bodies are ranked nearest first');
  assert.match(game, /const BOT_GRENADE_AIM_CANDIDATES = 4/,
    'one lob considers a few bodies, not the whole field');
  assert.match(game,
    /for \(const aim of this\.findBotGrenadeAims\(bot\)\) \{\s*if \(!this\.throwBotGrenade\(bot, aim\)\) continue;/,
    'a blocked throw repositions onto the next body');
  const spend = game.slice(game.indexOf('for (const aim of this.findBotGrenadeAims(bot))'));
  assert.match(spend.slice(0, 400), /bot\.grenades -= 1;[\s\S]{0,120}?GRENADE_BOT_COOLDOWN_SECONDS/,
    'only the throw that goes spends a frag and the cooldown');
  assert.doesNotMatch(spend.slice(0, 200), /bot\.grenades -= 1;\s*bot\.grenadeCooldown = [\s\S]{0,40}?continue;/,
    'a refused throw is not paid for');

  const grenades = read('src/game/localGrenades.ts');
  assert.match(grenades, /export function grenadeThrowClears\(/,
    'the trace lives with the grenade flight code, testable headlessly');
  assert.match(grenades, /maxTime: clearance \/ flatSpeed \+ 0\.1/,
    'it only flies the throw as far as the clearance: horizontal speed is constant');
  assert.match(grenades, /stopAt: \(point\) => shellStopsAt\(point, team, obstacles\)/,
    'using the same obstacle test the stepper uses');
  assert.match(read('src/shared/types.ts'), /GRENADE_BOT_MIN_THROW_CLEARANCE = 3/,
    'the clearance keeps a burst off the thrower’s feet without refusing a lob over cover');
});

// A team that files down the centre line meets the other team's line and parks
// there: five minutes of Dev Mode produced 143 kills and not one flag touch.
// Lanes now fan out, a flanker takes a wide one, and a jeep errand ends at the
// stand instead of 75 m short of it.
test('offline bots fan out to the flag and the jeep delivers them to it', () => {
  const game = read('src/game/game.ts');
  assert.match(game, /const BOT_JEEP_ARRIVE_RADIUS = 45/,
    'an errand ends inside the base, not 75 m short and not so close the jeep dies first');
  const mission = methodBody(game, 'private updateBotJeepMission(');
  assert.match(mission, /const lane = bot\.team === 'blue' \? 14 : -14/,
    'and it drives a lane beside the stand, clear of the opposing errand');

  const spawn = methodBody(game, 'private spawnTeamBots(');
  assert.match(spawn, /role === 'flanker'[\s\S]{0,80}?44 \+ Math\.random\(\) \* 8/,
    'a flanker takes a wide lane around the midfield');
  assert.match(spawn, /\(\(i % 5\) - 2\) \* 13/, 'attackers fan out across a lane band');
  assert.match(game, /bot\.role === 'flanker'[\s\S]{0,120}?40 \+ Math\.random\(\) \* 12/,
    'a stuck flanker keeps its wide lane instead of collapsing to the centre');
});

test('offline bots run the server\u2019s mining logistics and forward crates', () => {
  const game = read('src/game/game.ts');
  const nest = methodBody(game, 'private updateBotNest(');
  const crateCall = nest.indexOf('this.botBuildsSupplyCrate(bot)');
  const nestSeat = nest.indexOf('const free =');
  assert.ok(crateCall > 0, 'updateBotNest must run the crate build');
  assert.ok(crateCall < nestSeat,
    'the crate is placed before the engineer takes a nest seat, otherwise the seat always wins');

  const crate = methodBody(game, 'private botBuildsSupplyCrate(');
  assert.match(crate, /bot\.archetype !== 'engineer'/, 'only an engineer places it, like the server');
  assert.match(crate, /emplacementSpec\('supplyCrate'\)/, 'the shared crate spec sets cost, hp and limit');
  assert.match(crate, /this\.customEmplacementLimit\('supplyCrate'\)/, 'the shared cap (or custom override) is enforced');
  assert.match(crate, /localEmplacementSpot\('supplyCrate'/, 'placement goes through the shared ghost rules');
  assert.match(crate, /workshop\.stock -= spec\.cost/, 'the team stock pays for the build');
  assert.match(crate, /this\.localSpendTurnIs\(bot\.team, 'supplyCrate'\)/,
    'a crate is bought only on the team\u2019s crate turn');
  const jeep = methodBody(game, 'private assignBotJeepMissions(');
  assert.match(jeep, /this\.localSpendTurnIs\(team, 'jeep'\)/,
    'a bot jeep errand buys only on the team\u2019s jeep turn');
  assert.match(nest, /this\.localHardwareKind\(bot\.team\)/,
    'hardware is built only on a hardware turn');
  assert.match(game, /const LOCAL_SPEND_ORDER: LocalPurchase\[\] = \['jeep', 'mgNest', 'cannon', 'mortar', 'ammoCache', 'spottingPost', 'supplyCrate'\]/,
    'the rotation opens on the jeep, then fields the catalogue and ends with the crate');
  assert.match(crate, /advanceLocalSpendTurn\(bot\.team\)/, 'a crate purchase hands the turn on');
  assert.match(nest, /advanceLocalSpendTurn\(bot\.team\)/, 'a nest purchase hands the turn on');
  const mission = methodBody(game, 'private updateBotJeepMission(');
  assert.match(mission, /advanceLocalSpendTurn\(bot\.team\)/, 'a purchased jeep hands the turn on');
  assert.match(crate, /addLocalEmplacement\(spec, bot\.team/,
    'the built snapshot goes through the shared emplacement builder');

  // Offline income: the server's mining logistics, not just the HQ trickle.
  const assignLogistics = methodBody(game, 'private assignBotLogisticsTasks(');
  assert.match(assignLogistics, /BOT_LOGISTICS_PER_TEAM/, 'two miners a team, like the server');
  assert.match(assignLogistics, /this\.logisticsWatermark/, 'no trip once the shop is stocked (Dev Mode saves for a tank)');
  assert.match(game, /private logisticsWatermark\(team: Team\)[\s\S]{0,400}?vehicleSpec\('tank'\)\.cost/,
    'the watermark rises to the tank price only while the shop is saving for one');
  const logistics = methodBody(game, 'private updateBotLogistics(');
  assert.match(logistics, /TOOLS\.pickaxe\.damage/, 'mining uses the shared pickaxe damage');
  assert.match(logistics, /world\.damageVoxel\(/, 'the dig goes through the voxel world');
  assert.match(logistics, /voxel\.type === VOXEL_BUILT/, 'placed blocks are never mined');
  assert.match(logistics, /voxel\.type === VOXEL_AIR/, 'empty cells are never mined');
  assert.match(logistics, /isWorkshopProtectedCell/, 'the garage pad stays protected');
  assert.match(logistics, /Math\.floor\(this\.world\.getGroundHeight\(x, z\)\)/,
    'the surface block is the floor of the half-block ground height');
  assert.match(logistics, /if \(dx === 0 && dz === 0\) continue;/, 'a miner never digs its own footing');
  assert.match(logistics, /task\.mined\.has/, 'each column is taken once per trip');
  assert.match(logistics, /refundLocalWorkshop\(bot\.team, task\.carried\)/,
    'the carry is banked into team stock');
  assert.match(game, /const BOT_LOGISTICS_MIN_STOCK = 110/, 'the server 110-block watermark is shared');
  assert.match(game, /const BOT_LOGISTICS_CAPACITY = 12/, 'the server carry size is shared');
  assert.match(game, /logistics: count >= 6 \? i >= count - 2 : i === 1/,
    'the roster tags dedicated miners, separate from the firebase engineers');

  // Dev Mode's named guest: blue's first body is `seppo`, everyone else keeps
  // the dev server's numbering, so the roster is still one name per body.
  const spawn = methodBody(game, 'private spawnTeamBots(');
  assert.match(game, /const DEV_MODE_SPECIAL_BOT_NAME = 'seppo'/,
    'the special bot is named seppo');
  assert.match(spawn, /devGuest = \(this\.devMode \|\| !!this\.customSettings\) && team === 'blue' && i === 0/,
    'the guest takes blue\u2019s first body in Dev Mode and Custom Match, not a slot from another team');
  assert.match(spawn, /botName = DEV_MODE_SPECIAL_BOT_NAME;/,
    'only the guest drops the numbering');
  assert.match(spawn, /botName = `bot\$\{this\.bots\.length \+ 1\}`;/,
    'the rest stay botN');
  assert.match(spawn, /role = devGuest \? 'attacker' : 'defender'/,
    'the guest pushes the flag instead of holding the base');
  // One flag, not two: the gold tag must read the guest marker rather than
  // match the name string, so a rename cannot leave the colour behind.
  const tag = methodBody(game, 'private updateBotNameTag(');
  assert.match(tag, /bot\.isDevGuest/, 'the gold tag follows the guest flag');
  assert.doesNotMatch(tag, /DEV_MODE_SPECIAL_BOT_NAME/,
    'the tag does not re-derive the guest from its name');
});

// Dev Mode is documented as running the standard 30-minute round clock, and the
// scoreboard is a board for the round: a new round has to start from zero.
test('an offline round starts with a clean scoreboard', () => {
  const game = read('src/game/game.ts');
  const start = methodBody(game, 'private startLocalMatch(');
  assert.match(start, /this\.roundsEnabled = true/, 'a local match runs the round clock itself');

  const next = methodBody(game, 'private startNextLocalRound(');
  for (const tally of ['blueCaptures', 'redCaptures']) {
    assert.match(next, new RegExp(`this\\.${tally} = 0`), `${tally} restarts with the round`);
  }
  // The server's `scores` never reset at a round boundary, so the team kill
  // totals must not either: only the round's own mark and the flag tiebreaks do.
  assert.doesNotMatch(next, /this\.blueKills = 0/, 'team kills stay cumulative like the server');
  assert.doesNotMatch(next, /this\.redKills = 0/, 'team kills stay cumulative like the server');
  assert.match(next, /this\.resetLocalRoundTallies\(\)/, 'the round tiebreak tallies start over');
  assert.match(next, /resetFlagToBase\(this\.blueFlag\)/, 'the flags go back to their stands');
  assert.match(next, /this\.roundNumber\+\+/, 'the round number advances');

  const tallies = methodBody(game, 'private resetLocalRoundTallies(');
  assert.match(tallies, /this\.roundKillBase = \{ red: this\.redKills, blue: this\.blueKills \}/,
    'a round\u2019s kills are measured from the cumulative totals');
  assert.match(tallies, /this\.localFlagTouches = \{ red: 0, blue: 0 \}/, 'touches restart with the round');
  assert.match(tallies, /this\.localFlagReturns = \{ red: 0, blue: 0 \}/, 'returns restart with the round');

  const end = methodBody(game, 'private endLocalRound(');
  // The chain itself is tested in roundResult.test.mjs; this pins the wiring:
  // the offline result hands all four tallies to the shared resolver.
  assert.match(end, /roundOutcome\(\{/, 'the offline winner comes from the shared chain');
  assert.match(end, /touches: this\.localFlagTouches/, 'the round\u2019s flag touches feed it');
  assert.match(end, /returns: this\.localFlagReturns/, 'its returns feed it');
  assert.match(end, /kills: \{/, 'and its kills feed it');
  assert.match(end, /this\.roundWinnerNote = roundResultNote\(result\)/,
    'the banner records why the round was won');
  assert.match(end, /this\.roundWins\[winner\]\+\+/, 'the round winner is recorded');
  assert.match(end, /resetFlagToBase\(this\.redFlag\)/, 'a carried or dropped flag returns at round end');

  const flags = methodBody(game, 'private updateFlags(');
  assert.match(flags, /this\.localFlagTouches\[this\.playerTeam\]\+\+/, 'a human steal counts as a touch');
  assert.match(flags, /this\.localFlagTouches\[bot\.team\]\+\+/, 'a bot steal counts as a touch');
  assert.match(flags, /this\.localFlagReturns\[this\.playerTeam\]\+\+/, 'a human return counts');
  assert.match(flags, /this\.localFlagReturns\[bot\.team\]\+\+/, 'a bot return counts');
  assert.match(flags, /this\.roundPhase === 'live' && distToHome < 7\.0/,
    'a capture only scores while the round is live, as it does on the server');

  assert.match(methodBody(game, 'private animate = (): void =>'), /this\.tickRoundClock\(dt\)/,
    'the frame drives the clock; roundTransition.test.mjs drives its behaviour');

  // The offline round keeps the battlefield: the documented difference from the
  // server's `worldReset`. Changing this means changing the Dev Mode docs.
  assert.doesNotMatch(next, /resetTerrain|localJeeps = \[\]|localEmplacements = \[\]|workshopStock/,
    'the offline round keeps the map, structures, vehicles and stock the docs describe');

  // The result banner is state, not a timed toast: it is set when the round
  // ends and cleared when the next round goes live, on both hosts.
  assert.match(next, /this\.roundWinner = null/,
    'the local round start clears the result banner');
  assert.match(next, /this\.roundWinnerNote = null/, 'and its reason');
  const snapshot = methodBody(game, 'private applyRoundSnapshot(');
  assert.match(snapshot, /round\.phase === 'live'\)[\s\S]{0,80}?this\.roundWinnerNote = null/,
    'the first live server snapshot clears it online too');
  assert.match(game, /roundResultNote\(explainRound\(\{/,
    'the online banner explains only the rungs roundEnded carries');
});

test('the offline workshop opens with the server opening stock', () => {
  const game = read('src/game/game.ts');
  const body = methodBody(game, 'private startLocalWorkshops(');
  assert.match(body, /stock: WORKSHOP_START_STOCK/,
    'local matches must open at the server opening stock, not at capacity');
  assert.match(body, /this\.localSpendTurn = \{ red: 'jeep', blue: 'jeep' \}/,
    'each round opens the spend rotation on the jeep, as LOCAL_SPEND_ORDER says');
  assert.doesNotMatch(body, /stock: WORKSHOP_CAPACITY/,
    'a full local stockpile is the drift this guard exists for');
});

// The Tab scoreboard read 0 for every row offline because only the server ever
// wrote statsById. These guards pin the local tallies to the keys the rows
// read, and to each offline way a body goes down.
test('offline kills, deaths and captures reach the scoreboard rows', () => {
  const game = read('src/game/game.ts');
  assert.match(game, /private bumpLocalStat\(id: string, tally: 'kills' \| 'deaths' \| 'captures'\)/,
    'one helper writes the local tallies');
  assert.match(game, /this\.statFor\(id\)\[tally\]\+\+/, 'the helper feeds statsById itself');

  // The rows and the tallies must agree on the key: that drift is what left
  // every row at zero while the team kill counters kept moving.
  const board = methodBody(game, 'private buildScoreboard(');
  assert.match(board, /this\.statFor\('you'\)/, 'the human row reads the human tally');
  assert.match(board, /this\.statFor\(bot\.name\)/, 'each bot row reads that bot\u2019s tally');

  const shot = methodBody(game, 'private shoot(');
  assert.match(shot, /bumpLocalStat\('you', 'kills'\)/, 'the player\u2019s kill is recorded');
  assert.match(shot, /bumpLocalStat\(hitBot\.name, 'deaths'\)/, 'the bot that died is recorded');

  const botShot = methodBody(game, 'private executeBotShot(');
  assert.equal((botShot.match(/bumpLocalStat\(bot\.name, 'kills'\)/g) || []).length, 2,
    'both the player kill and the bot-on-bot kill credit the shooter');
  assert.match(botShot, /bumpLocalStat\(target\.bot\.name, 'deaths'\)/, 'a bot-on-bot kill counts the victim');

  const nestKill = methodBody(game, 'private damageLocalBot(');
  assert.match(game, /credit: \{ team: Team; killer: string \| null \}/,
    'every damageLocalBot call must name who gets the kill');
  assert.match(nestKill, /bumpLocalStat\(credit\.killer, 'kills'\)/, 'the nest gunner is credited');
  assert.match(nestKill, /bumpLocalStat\(bot\.name, 'deaths'\)/, 'the nest kill counts the death');
  assert.match(methodBody(game, 'private fireLocalShell('),
    /owner: emplacement\.gunnerId && emplacement\.gunnerId !== this\.localPlayerId/,
    'the player\u2019s own gun is the human\u2019s row, and a bot\u2019s seat is the bot\u2019s kill');
  assert.match(methodBody(game, 'private fireNestRound('),
    /killer: gunnerIsPlayer \? 'you' : emplacement\.gunnerId/,
    'a manned nest credits its gunner, or the human when they are in the seat');
  assert.match(methodBody(game, 'private damageLocalPlayerFromNest('), /bumpLocalStat\(nest\.gunnerId, 'kills'\)/,
    'a nest that killed the player credits its gunner');

  assert.match(methodBody(game, 'private startLocalMatch('), /this\.statsById\.clear\(\)/,
    'a new local match starts the scoreboard from zero');

  assert.equal(game.split("this.bumpLocalStat('you', 'deaths')").length - 1, 1,
    'the player death is tallied in exactly one place, so it cannot double count');
  assert.match(game, /if \(this\.player\.isDead && !this\.playerWasDead\) this\.bumpLocalStat\('you', 'deaths'\)/,
    'every offline player death (shot, nest, fall) is caught once');
  assert.match(game, /if \(carrier\.bot\) this\.bumpLocalStat\(carrier\.bot\.name, 'captures'\)/,
    'the capturing bot gets the capture');
});

test('jeeps block walking bodies identically offline and on the server', () => {
  // The jeep hitbox is one shared rule (`vehicleBlocksStep`). These checks pin
  // the wiring, because a bot list is easy to miss: the client's walking bots
  // used to probe only the server-owned `jeeps` map, which is empty offline, so
  // they walked through the client's own `localJeeps`.
  const game = read('src/game/game.ts');
  const player = read('src/game/player.ts');
  const serverGame = read('src/server/serverGame.ts');

  assert.match(methodBody(game, 'private infantryBlockedByVehicle('), /vehicleBlocksStep\(x, z, y, state\)/,
    'the client hitbox checks the server snapshot list');
  assert.match(methodBody(game, 'private infantryBlockedByVehicle('), /vehicleBlocksStep\(x, z, y, jeep\)/,
    'and the offline jeep list');
  assert.match(methodBody(game, 'private checkBotVoxelCollision('), /this\.infantryBlockedByVehicle\(x, z, y, botName\)/,
    'bots reuse the same hitbox, over the jeeps the local match actually owns');
  assert.match(methodBody(game, 'private infantryBlockedByVehicle('),
    /jeep\.driverId === rider \|\| jeep\.passengerId === rider/,
    'a bot is not blocked by the jeep it is riding in');
  assert.match(game, /this\.player\.vehicleBlocked = \(x, z, y\) => this\.infantryBlockedByVehicle\(x, z, y\)/,
    'the local player uses the same hitbox');
  assert.match(player, /if \(xVoxelHit \|\| this\.blockedByVehicle\(newPos\)\)/, 'the player X step is blocked by a jeep');
  assert.match(player, /if \(zVoxelHit \|\| this\.blockedByVehicle\(newPos\)\)/, 'and the Z step too');
  assert.match(methodBody(serverGame, 'private getBotContext('), /vehicleBlocksStep\(x, z, y, jeep\)/,
    'the server bots route around the same hitbox');
});

test('the online scoreboard lists the whole roster, not just drawn bodies', () => {
  // Interest streaming drops far bodies' meshes with `playerHidden`; the Tab
  // scoreboard used to be built from those meshes, so it shrank to whoever was
  // nearby and reshuffled at every round respawn.
  const game = read('src/game/game.ts');
  const board = methodBody(game, 'private buildScoreboard(');
  assert.match(game, /private onlineRoster = new Map/, 'the client keeps a match roster');
  assert.match(board, /for \(const \[id, body\] of this\.onlineRoster\)/,
    'online rows come from the roster');
  assert.doesNotMatch(board, /for \(const \[id, remote\] of this\.remotePlayers\)/,
    'not from the interest-limited mesh map');
  assert.match(game, /connectedPlayersCount: this\.onlineRoster\.size \+ 1/,
    'the Live count is the roster, not the drawn bodies');
  assert.match(game, /onMessage\('playerHidden'[\s\S]*?this\.hideRemotePlayer\(msg\.playerId\)/,
    'an out-of-range body hides its mesh');
  assert.match(game, /onMessage\('playerLeft'[\s\S]*?this\.onlineRoster\.delete\(msg\.playerId\)/,
    'only a real leave removes the row');
  assert.match(game, /serverHidesWithPlayerHidden = msg\.playerHidden === true/,
    'the init advertises whether culls use playerHidden');
  // Hiding keeps the entry (and its last state) so a per-frame visibility pass
  // cannot redraw it; only a fresh full state clears the flag.
  assert.match(methodBody(game, 'private hideRemotePlayer('), /hiddenByInterest = true/,
    'hiding marks the body hidden instead of dropping it');
  assert.doesNotMatch(methodBody(game, 'private hideRemotePlayer('), /onlineRoster\.delete/,
    'hiding keeps the roster entry');
  assert.match(methodBody(game, 'private removeRemotePlayer('), /remotePlayers\.delete\(id\)/,
    'only a real leave drops the body entry');
});

// A bot that is being shot at used to keep trading with whichever body was
// nearest, so a rifleman plinking from a ridge was ignored. The grudge expires,
// so an old wound does not pin the bot to a target it can no longer see.
test('a bot that is shot at returns fire on its shooter before the nearest body', () => {
  const { Game } = require('../dist/tests/gameRound.cjs');
  const game = Object.create(Game.prototype);
  Object.assign(game, {
    playerTeam: 'blue',
    player: { isDead: true, position: new THREE.Vector3(0, 0, 0) },
    world: { raycast: () => null },
    localEmplacements: [],
    bots: [],
  });
  const bot = {
    name: 'b1', team: 'blue', isDead: false,
    position: new THREE.Vector3(0, 0, 0),
    mesh: { rotation: { y: 0 } },
    lastDamageTime: 0, lastAttackerName: 'shooter', lastAttackedAt: Date.now(),
  };
  const shooter = { name: 'shooter', team: 'red', isDead: false, position: new THREE.Vector3(0, 0, -60) };
  const closer = { name: 'closer', team: 'red', isDead: false, position: new THREE.Vector3(0, 0, -12) };
  game.bots = [bot, shooter, closer];

  assert.equal(game.findNearestEnemy(bot).bot.name, 'shooter', 'return fire beats the nearest body');

  bot.lastAttackerName = 'shooter';
  bot.lastAttackedAt = Date.now() - 5000;
  assert.equal(game.findNearestEnemy(bot).bot.name, 'closer', 'an expired grudge falls back to the nearest');
});

test('offline miners skim each column once, like the server', () => {
  const game = read('src/game/game.ts');
  assert.match(game, /private botSkimmedColumns = new Set<string>\(\)/,
    'the match keeps the columns it has already skimmed');
  const logistics = methodBody(game, 'private updateBotLogistics(');
  assert.match(logistics, /this\.botSkimmedColumns\.has\(/, 'a closed column is never targeted again');
  assert.match(logistics, /this\.botSkimmedColumns\.add\(/, 'and a mined column is closed');
  assert.match(logistics, /if \(dx === 0 && dz === 0\) continue;/, 'a miner never digs its own footing');
  assert.match(methodBody(game, 'private startLocalMatch('), /this\.botSkimmedColumns\.clear\(\)/,
    'a new match opens the columns again');
});

test('offline bots hold SMG fire until they are inside the weapon band', () => {
  const game = read('src/game/game.ts');
  assert.match(game, /const LOCAL_SMG_FIRE_RANGE = 32/, 'the SMG band is a named constant');
  assert.match(game, /const combatDistThreshold = bot\.weapon === 'rifle' \? 120 : LOCAL_SMG_FIRE_RANGE/,
    'the shooting gate and the aiming posture share it, so an out-of-band SMG bot closes instead of spraying');
  assert.match(methodBody(game, 'private damageLocalBot('), /bot\.lastAttackerName = credit\.killer/,
    'damage records who fired, which is what the return-fire pick reads');
});

test('a bot is as tough, and grabs a flag from as close, as on the server', () => {
  // Two rules of the fight that had drifted: the offline match spawned 100 HP
  // bots for a server that gives them 130, and took a flag at 5.2 m against the
  // server's 7 m. One constant each, read by both hosts.
  const brain = read('src/shared/botBrain.ts');
  assert.match(brain, /export const BOT_DEFAULT_MAX_HP = 130;/, 'one bot HP for both hosts');
  const game = read('src/game/game.ts');
  assert.match(
    game,
    /hp: this\.customSettings\?\.botHp \?\? BOT_DEFAULT_MAX_HP, maxHp: this\.customSettings\?\.botHp \?\? BOT_DEFAULT_MAX_HP,/,
    'the offline bot spawns with it (or the custom match override)',
  );
  assert.equal([...game.matchAll(/distTo(?:Player|Bot) < FLAG_PICKUP_RADIUS/g)].length, 2,
    'the player and the bots grab at the shared radius');
  assert.match(
    read('src/server/serverGame.ts'),
    /CAPTURE_DISTANCE = FLAG_PICKUP_RADIUS/,
    'the server reads the same constant',
  );
  assert.match(read('src/shared/types.ts'), /export const FLAG_PICKUP_RADIUS = 7\.0;/, 'the radius is 7 m');
});

test('the offline match heals the player and the bots on the server rule', () => {
  const { Game } = require('../dist/tests/gameRound.cjs');
  const { healedHp, REGEN_DELAY_SECONDS, REGEN_RATE } = require('../dist/tests/sharedTypes.cjs');
  assert.equal(healedHp(50, 100, REGEN_DELAY_SECONDS - 0.1, 1), 50, 'nothing before the delay');
  assert.equal(healedHp(50, 100, REGEN_DELAY_SECONDS, 1), 50 + REGEN_RATE, 'then the shared rate');
  assert.equal(healedHp(98, 100, 60, 1), 100, 'never past max HP');

  const game = Object.create(Game.prototype);
  game.player = { hp: 40, maxHp: 100, isDead: false };
  game.isSpectating = false;
  game.playerLastHitAt = Date.now() - 30_000;
  game.bots = [{ hp: 40, maxHp: 130, isDead: false, lastDamageTime: Date.now() - 30_000 }];
  game.updateLocalHealing(1);
  assert.equal(game.player.hp, 46, 'the player heals');
  assert.equal(game.bots[0].hp, 46, 'and a bot heals');

  game.playerLastHitAt = Date.now();
  game.bots[0].lastDamageTime = Date.now();
  game.updateLocalHealing(1);
  assert.equal(game.player.hp, 46, 'a fresh hit stops the healing');
  assert.equal(game.bots[0].hp, 46);
});
