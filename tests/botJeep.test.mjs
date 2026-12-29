import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const { JEEP_COST, JEEP_MAX_HP, JEEP_IDLE_LIFETIME_SECONDS, WRECK_LIFETIME_SECONDS } = require('../dist/tests/sharedTypes.cjs');
const types = require('../dist/tests/sharedTypes.cjs');
// Match the layout ServerGame applies for the default arena.
types.applyWorldSize(types.DEFAULT_WORLD_SIZE);
process.env.SERVER_BOT_COUNT = '0';
const conn = () => ({ send: () => {}, isOpen: () => true });

function fixture() {
  const game = new ServerGame();
  // Exact stock arithmetic below: no HQ trickle while the clock is advanced.
  game.workshopIncomeRate = 0;
  const id = game.addBot('blue', 'Driver');
  const bot = game.players.get(id);
  bot.job = 'patrol'; bot.engineer = false;
  bot.position = { ...game.getWorkshops().blue.position };
  return { game, id, bot };
}
function run(game, seconds) { for (let i = 0; i < seconds * 20; i++) game.update(0.05); }

test('bots build, board and drive; engineers and support stay on foot', () => {
  const { game, id, bot } = fixture();
  const supportId = game.addBot('blue', 'Support');
  const support = game.players.get(supportId);
  support.job = 'holder'; support.engineer = false;
  support.position = { ...bot.position, x: bot.position.x - 5 };
  const engineerId = game.addBot('blue', 'Engineer');
  const engineer = game.players.get(engineerId);
  engineer.job = 'patrol'; engineer.engineer = true;
  engineer.position = { ...bot.position, x: bot.position.x - 5, z: bot.position.z + 3 };
  const stock = game.workshopStock.blue;
  run(game, 7);
  assert.equal(game.botJeepStats.built, 1);
  assert.equal(game.botJeepStats.entered, 1);
  assert.equal(game.workshopStock.blue, stock - JEEP_COST);
  assert.equal(game.driverJeep(id)?.driverId, id);
  assert.equal(game.driverJeep(supportId), undefined);
  assert.equal(game.driverJeep(engineerId), undefined);
  const jeep = game.driverJeep(id);
  const start = { ...jeep.position };
  run(game, 2);
  assert.ok(Math.hypot(jeep.position.x - start.x, jeep.position.z - start.z) > 1, 'bot drives the real vehicle');
  assert.deepEqual(bot.position, jeep.position, 'infantry AI does not overwrite driving position');
  // Inside the assault jeep's dismount radius (55 m): the errand ends and the
  // runner finishes the approach on foot.
  jeep.position = { x: types.RED_FLAG_POS.x + 50, y: jeep.position.y, z: types.RED_FLAG_POS.z };
  game.update(0.05);
  assert.equal(jeep.driverId, null, 'bot exits near objective');
  assert.equal(game.botJeepStats.arrived, 1);
  assert.equal(bot.stateName, 'GRABFLAG');
  game.update(0.05);
  assert.equal(bot.carryingFlag, false, 'not teleported onto flag');
});

test('each team can drive across real terrain and exit near the enemy objective', () => {
  for (const team of ['blue', 'red']) {
    const game = new ServerGame();
  // Exact stock arithmetic below: no HQ trickle while the clock is advanced.
  game.workshopIncomeRate = 0;
    const id = game.addBot(team, 'Route driver');
    const bot = game.players.get(id);
    bot.job = 'patrol'; bot.engineer = false;
    bot.position = { ...game.getWorkshops()[team].position };
    for (let tick = 0; tick < 80 * 20 && game.botJeepStats.arrived === 0 && game.botJeepStats.abandoned === 0; tick++) {
      game.update(0.05);
    }
    assert.equal(game.botJeepStats.entered, 1, `${team} boarded a jeep`);
    assert.equal(game.botJeepStats.arrived, 1, `${team} reached the objective area without teleporting`);
    assert.equal(game.botJeepStats.abandoned, 0);
    assert.equal(game.driverJeep(id), undefined, `${team} exited the jeep`);
    assert.equal(bot.stateName, 'GRABFLAG');
  }
});

test('a bot jeep takes its flank lane and stages before the final leg', () => {
  const { game, bot } = fixture();
  const task = { lane: 0.8, staged: false };
  const jeep = { position: { x: 0, y: types.RED_FLAG_POS.y ?? 10, z: 0 } };
  const stage = game.botJeepRouteTarget(bot, jeep, task);
  assert.ok(Math.abs(stage.x) > 40, `the lane is off the centre line (x=${stage.x})`);
  assert.ok(stage.z > 0 && stage.z < types.RED_FLAG_POS.z, 'the flank ends short of the enemy stand');
  assert.equal(task.staged, false, 'the staging point is not reached yet');

  jeep.position = { x: stage.x, y: stage.y, z: stage.z };
  const final = game.botJeepRouteTarget(bot, jeep, task);
  assert.equal(task.staged, true, 'reaching the staging point commits to the final leg');
  assert.ok(final.z > stage.z, 'the final leg heads for the stand');
  assert.ok(Math.abs(final.x) < Math.abs(stage.x), 'the final leg converges on the flag');
});

test('nearby humans have priority and may take a stopped bot jeep at the garage', () => {
  const { game, id, bot } = fixture();
  const humanId = game.addPlayer(conn());
  // A human join replaces the newest team bot; keep the driver as the earlier bot.
  game.addBot('blue', 'Replacement slot');
  game.handleMessage(humanId, { type: 'join', team: 'blue' });
  const human = game.players.get(humanId);
  human.team = 'blue'; human.position = { ...bot.position, x: bot.position.x - 6 };
  run(game, 3);
  assert.equal(game.jeeps.size, 0, 'bot does not build near a human');
  human.position = { x: 0, y: 10, z: 0 };
  run(game, 6);
  const jeep = game.driverJeep(id);
  assert.ok(jeep);
  const workshop = game.getWorkshops().blue.position;
  jeep.position = { x: workshop.x + 11, y: workshop.y, z: workshop.z };
  jeep.speed = 0;
  bot.position = { ...jeep.position };
  human.position = { ...jeep.position, x: jeep.position.x + 3 };
  game.handleMessage(humanId, { type: 'enterJeep', vehicleId: jeep.id });
  assert.equal(jeep.driverId, humanId);
  assert.equal(game.botJeepTasks.has(id), false);
  assert.equal(game.botJeepStats.humanYields, 1);
});

test('a cooled-down garage jeep is not replaced, but a distant empty jeep does not block a new one', () => {
  const { game, id, bot } = fixture();
  run(game, 7);
  const jeep = game.driverJeep(id);
  assert.ok(jeep);
  game.finishBotJeepTask(bot, 'stuck');
  const workshop = game.getWorkshops().blue.position;
  jeep.position = { x: workshop.x + 11, y: workshop.y, z: workshop.z };
  bot.position = { ...workshop };
  game.workshopStock.blue = JEEP_COST;
  game.botJeepCooldown.set(id, 0);
  run(game, 1);
  assert.equal(game.jeeps.size, 1, 'a nearby cooled-down vehicle is not replaced');
  assert.equal(game.botJeepStats.built, 1);
  jeep.position = { x: 0, y: workshop.y, z: 0 };
  bot.position = { ...workshop };
  run(game, 1);
  assert.equal(game.jeeps.size, 2, 'a distant empty vehicle does not prevent a garage build');
  assert.equal(game.botJeepStats.built, 2);
});

test('damaged or repeatedly stuck drivers exit with bounded recovery', () => {
  const { game, id, bot } = fixture();
  run(game, 7);
  const jeep = game.driverJeep(id);
  assert.ok(jeep);
  jeep.hp = JEEP_MAX_HP * 0.2;
  game.update(0.05);
  assert.equal(jeep.driverId, null);
  assert.equal(game.botJeepStats.damagedExits, 1);
  assert.equal(bot.stateName, 'GRABFLAG');
  jeep.hp = JEEP_MAX_HP; // restore the test vehicle before starting a new trip
  game.botJeepCooldown.set(id, 0);
  // Return the vehicle to the garage so the next driver can acquire it.
  const workshop = game.getWorkshops().blue.position;
  jeep.position = { x: workshop.x + 11, y: workshop.y, z: workshop.z };
  bot.position = { ...jeep.position, x: jeep.position.x - 3 };
  run(game, 1);
  assert.equal(jeep.driverId, id);
  // Emulate a solid obstacle on all sides using the actual collision callback.
  const clear = game.jeepClear.bind(game);
  game.jeepClear = () => false;
  run(game, 35);
  game.jeepClear = clear;
  assert.equal(jeep.driverId, null, 'recovery eventually abandons the vehicle');
  assert.ok(game.botJeepStats.recoveries > 0);
  assert.ok(game.botJeepStats.abandoned > 0);
  assert.equal(game.botJeepTasks.has(id), false);
  assert.ok(game.botJeepVehicleCooldown.get(jeep.id) > game.world.serverTime, 'abandoned jeep is temporarily avoided');
});

test('a bot assigned a jeep that idles out tears the task down and can take a new one', () => {
  const { game, id, bot } = fixture();
  game.workshopStock.blue = 200;
  // A jeep has been built and left standing empty on the garage pad.
  game.buildJeep(id);
  const jeep = [...game.jeeps.values()][0];
  assert.ok(jeep, 'the jeep was built');
  assert.equal(jeep.driverId, null);

  // The normal garage assignment picks it up. The bot starts far enough away
  // that it cannot reach the jeep before the idle clock runs out.
  bot.position = { x: bot.position.x - 50, y: bot.position.y, z: bot.position.z };
  game.assignBotJeepTasks();
  assert.equal(game.botJeepTasks.get(id)?.jeepId, jeep.id, 'the bot is walking to the empty jeep');

  jeep.idleSince = game.world.serverTime - (JEEP_IDLE_LIFETIME_SECONDS - 1);
  run(game, 2);
  assert.equal(jeep.wreck, true, 'the untouched jeep burns down where it stood');
  assert.equal([...game.botJeepTasks.values()].filter((task) => task.jeepId === jeep.id).length, 0,
    'no task is left pointing at the burning jeep');
  assert.equal(game.botJeepTasks.has(id), false, 'the approach is torn down, not stalled');
  assert.ok(game.botJeepCooldown.get(id) > game.world.serverTime,
    'the bot waits out the jeep cooldown instead of retrying the same ghost every tick');

  // Back to normal duty, and still eligible for jeep work once the cooldown
  // lapses and the garage has stock again: one lost jeep, not a lost bot.
  const start = { ...bot.position };
  run(game, 3);
  assert.ok(Math.hypot(bot.position.x - start.x, bot.position.z - start.z) > 1, 'the bot carries on with its patrol');
  game.botJeepCooldown.set(id, 0);
  game.workshopStock.blue = 200;
  game.assignBotJeepTasks();
  assert.equal(game.botJeepTasks.has(id), true, 'the bot can be handed a fresh jeep job');

  // The burning husk is towed after the usual wreck lifetime, and no task is
  // left pointing at a jeep that no longer exists.
  run(game, WRECK_LIFETIME_SECONDS + 2);
  assert.equal(game.jeeps.has(jeep.id), false, 'the scuttled wreck is removed after its time is up');
  assert.equal([...game.botJeepTasks.values()].filter((task) => task.jeepId === jeep.id).length, 0,
    'nothing still points at the towed jeep');
});

test('a jeep a bot built and left empty idles away without stalling the bot', () => {
  const { game, id, bot } = fixture();
  run(game, 7);
  const jeep = game.driverJeep(id);
  assert.ok(jeep, 'the bot built and boarded a jeep');

  // The bot finishes its run and steps out; the jeep is now empty and parked.
  game.finishBotJeepTask(bot, 'arrived');
  assert.equal(jeep.driverId, null);
  jeep.position = { x: 0, y: jeep.position.y, z: 0 }; // away from the garage, so nobody claims it
  jeep.idleSince = game.world.serverTime - (JEEP_IDLE_LIFETIME_SECONDS - 1);

  const start = { ...bot.position };
  run(game, 2);
  assert.equal(jeep.wreck, true, 'the empty bot jeep blows up where it was parked');
  assert.equal([...game.botJeepTasks.values()].filter((task) => task.jeepId === jeep.id).length, 0,
    'no task references the burning jeep');
  assert.equal([...game.botRideTasks.values()].filter((ride) => ride.jeepId === jeep.id).length, 0,
    'no passenger ride is left hanging on it');

  run(game, 4);
  assert.ok(Math.hypot(bot.position.x - start.x, bot.position.z - start.z) > 1,
    `the bot is not standing over the empty pad (${Math.hypot(bot.position.x - start.x, bot.position.z - start.z).toFixed(1)}m)`);

  run(game, WRECK_LIFETIME_SECONDS + 2);
  assert.equal(game.jeeps.has(jeep.id), false, 'the husk is towed once the wreck lifetime is up');
});

test('a bot driver takes a teammate standing beside the jeep', () => {
  const { game, id } = fixture();
  run(game, 7);
  const jeep = game.driverJeep(id);
  assert.ok(jeep, 'a bot is at the wheel');
  const mateId = game.addBot('blue', 'Mate');
  const mate = game.players.get(mateId);
  mate.job = 'patrol';
  mate.engineer = false;
  mate.position = { x: jeep.position.x + 2, y: jeep.position.y, z: jeep.position.z };
  game.update(0.05);
  assert.equal(jeep.passengerId, mateId, 'the free second seat takes the nearby teammate');
  assert.equal(game.botJeepStats.passengerRides, 1);
  assert.ok(game.jeepSnapshots().some(j => j.passengerId === mateId), 'the snapshot carries the rider');
});
