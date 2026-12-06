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

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');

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
  assert.match(crate, /emplacementTeamLimit\('supplyCrate'/, 'the shared 3-per-team cap is enforced');
  assert.match(crate, /localEmplacementSpot\('supplyCrate'/, 'placement goes through the shared ghost rules');
  assert.match(crate, /workshop\.stock -= spec\.cost/, 'the team stock pays for the build');
  assert.match(crate, /this\.localSpendTurnIs\(bot\.team, 'supplyCrate'\)/,
    'a crate is bought only on the team\u2019s crate turn');
  const jeep = methodBody(game, 'private assignBotJeepMissions(');
  assert.match(jeep, /this\.localSpendTurnIs\(team, 'jeep'\)/,
    'a bot jeep errand buys only on the team\u2019s jeep turn');
  assert.match(nest, /this\.localSpendTurnIs\(bot\.team, 'mgNest'\)/,
    'the nest is built only on the nest turn');
  assert.match(game, /const LOCAL_SPEND_ORDER: LocalPurchase\[\] = \['mgNest', 'jeep', 'supplyCrate'\]/,
    'the rotation opens on the nest, then alternates jeep and crate');
  assert.match(crate, /advanceLocalSpendTurn\(bot\.team\)/, 'a crate purchase hands the turn on');
  assert.match(nest, /advanceLocalSpendTurn\(bot\.team\)/, 'a nest purchase hands the turn on');
  const mission = methodBody(game, 'private updateBotJeepMission(');
  assert.match(mission, /advanceLocalSpendTurn\(bot\.team\)/, 'a purchased jeep hands the turn on');
  assert.match(crate, /addLocalEmplacement\(spec, bot\.team/,
    'the built snapshot goes through the shared emplacement builder');

  // Offline income: the server's mining logistics, not just the HQ trickle.
  const assignLogistics = methodBody(game, 'private assignBotLogisticsTasks(');
  assert.match(assignLogistics, /BOT_LOGISTICS_PER_TEAM/, 'two miners a team, like the server');
  assert.match(assignLogistics, /BOT_LOGISTICS_MIN_STOCK/, 'no trip once the shop is stocked');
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

  // Dev Mode's named guest: blue's first body is `eppo`, everyone else keeps
  // the dev server's numbering, so the roster is still one name per body.
  const spawn = methodBody(game, 'private spawnTeamBots(');
  assert.match(game, /const DEV_MODE_SPECIAL_BOT_NAME = 'eppo'/,
    'the special bot is named eppo');
  assert.match(spawn, /devGuest = this\.devMode && team === 'blue' && i === 0/,
    'the guest takes blue\u2019s first body, not a slot from another team');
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

  const clock = methodBody(game, 'private tickRoundClock(');
  assert.match(clock, /this\.endLocalRound\(\)/, 'the local clock ends its own round');
  assert.match(clock, /this\.startNextLocalRound\(\)/, 'and starts the next one');
  assert.match(methodBody(game, 'private animate = (): void =>'), /this\.tickRoundClock\(dt\)/,
    'the frame drives the clock; the transition itself is behavioural in roundTransition.test.mjs');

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
  assert.match(body, /this\.localSpendTurn = \{ red: 'mgNest', blue: 'mgNest' \}/,
    'each round opens the spend rotation on the nest');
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
  assert.match(methodBody(game, 'private updateLocalShells('), /killer: 'you'/,
    'the player\u2019s own artillery is credited to the human');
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
  assert.match(game, /isLegacyInterestCull\(remote\.lastViewerDistance, currentDistance, remote\.streamed\)/,
    'an older server\u2019s playerLeft cull is told apart from a leave');
  assert.match(read('src/server/serverGame.ts'), /playerHidden: true,/,
    'new servers advertise the split in init');
  assert.match(methodBody(game, 'private hideRemotePlayer('), /this\.remotePlayers\.delete\(id\)/,
    'hiding keeps the roster entry');
});
