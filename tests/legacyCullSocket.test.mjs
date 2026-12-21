// A real WebSocket in front of the real Game network handlers, so each roster
// rule is proven end to end through NetworkClient and Game.buildScoreboard,
// not only through isLegacyInterestCull. Four cases:
//   - an old server's out-of-range cull at the interest edge (row stays),
//   - a real leave from an old server (row drops),
//   - a new server's `playerHidden` cull (row stays) and `playerLeft` leave (row drops),
//   - an old server's cull that lands after the viewer moved away (row stays).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { WebSocket, WebSocketServer } from 'ws';

const require = createRequire(import.meta.url);
const { Game } = require('../dist/tests/gameRound.cjs');
const { INTEREST_RADIUS, DEFAULT_WORLD_SIZE } = require('../dist/tests/sharedTypes.cjs');

const PLAYER_STATE = (overrides) => ({
  name: 'Soldier',
  team: 'red',
  position: { x: 0, y: 8.5, z: 0 },
  rotation: { yaw: 0, pitch: 0 },
  velocity: { x: 0, y: 0, z: 0 },
  hp: 100,
  isDead: false,
  equipment: 'rifle',
  isAiming: false,
  isCrouching: false,
  isSprinting: false,
  carryingFlag: false,
  ...overrides,
});

/** A session's handshake: the full roster (bodies, not connections) and its
 *  tallies. `playerHidden` is the capability flag an old server omits. */
const SESSION_INIT = ({ players, stats, playerHidden }) => ({
  type: 'init',
  playerId: 'local',
  mapSize: DEFAULT_WORLD_SIZE,
  playerHidden,
  state: PLAYER_STATE({ name: 'SocketTester', team: 'blue' }),
  players,
  stats,
});

/** Wait at most `ms` for a predicate, then fail naming what never happened. */
async function waitFor(predicate, what, ms = 3000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`not observed in time: ${what}`);
}

/** Only the fields the init/roster/scoreboard path touches. Meshes are stubs:
 *  their geometry is not what these tests are about. */
function partialOnlineGame(serverUrl) {
  const player = {
    position: { x: 0, y: 8.5, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
    velocity: { set() {} },
    hp: 100,
    isDead: false,
    respawnTimer: 0,
    updateCamera() {},
  };
  const mesh = () => ({ position: { set() {} }, rotation: { y: 0 }, visible: true, add() {} });
  const game = Object.create(Game.prototype);
  Object.assign(game, {
    gameMode: 'online',
    serverUrl,
    playerTeam: 'blue',
    playerName: 'SocketTester',
    serverPassword: '',
    localPlayerId: null,
    player,
    onlineRoster: new Map(),
    statsById: new Map(),
    remotePlayers: new Map(),
    jeeps: new Map(),
    scene: { add() {}, remove() {} },
    latency: { reset() {} },
    killfeed: [],
    damageSources: [],
    craftedSlots: [],
    teamBlueprints: {},
    serverWorkshopIncome: null,
    serverBetaRules: false,
    serverHidesWithPlayerHidden: false,
    respawnSeconds: 4,
    canSpectate: true,
    spawnProtected: false,
    inventory: 0,
    depositable: 0,
    blueCaptures: 0,
    redCaptures: 0,
    blueKills: 0,
    redKills: 0,
    showMessage() {},
    applyJeeps() {},
    applyEmplacements() {},
    // Labels have no canvas here; the release calls must still be harmless.
    nameTags: { remove() {} },
    createBotMesh() { return { group: mesh() }; },
    createNameTag() { return { anchor: { position: { y: 0 } }, cell: 0 }; },
    // The mesh stub is not a real body rig; the death effects are cosmetic.
    spawnDeathVoxels() {},
    restoreHitVoxelParts() {},
  });
  return game;
}

/**
 * One socket session: a real loopback server sends `init` when the Game's
 * socket opens, and `run` streams the scripted updates from there. Frames are
 * ordered, so init is handled before anything `run` sends. The globals, socket
 * and server are restored no matter how the case ends.
 */
async function socketSession(init, run) {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((resolve) => wss.once('listening', resolve));
  const { port } = wss.address();

  const previous = {
    WebSocket: globalThis.WebSocket,
    window: globalThis.window,
    EventSource: globalThis.EventSource,
  };
  globalThis.WebSocket = WebSocket;
  // The mesh fallback must never answer these tests: the socket does.
  globalThis.window = { location: { protocol: 'http:', host: `127.0.0.1:${port}` }, setTimeout, clearTimeout };
  globalThis.EventSource = class { constructor() { throw new Error('unexpected SSE fallback'); } };

  let socket = null;
  wss.on('connection', (open) => {
    socket = open;
    open.send(JSON.stringify(init));
  });

  const game = partialOnlineGame(`http://127.0.0.1:${port}`);
  try {
    // initializeNetwork opens the real socket itself, as the Game boot path
    // does; connecting here again would close the handshake in progress.
    game.initializeNetwork();
    await waitFor(() => socket !== null, 'the fake server accepted the socket');
    await run({ game, send: (message) => socket.send(JSON.stringify(message)) });
  } finally {
    try { game.networkClient?.disconnect(); } catch { /* already closed */ }
    try { socket?.close(); } catch { /* already closed */ }
    await new Promise((resolve) => wss.close(resolve));
    globalThis.WebSocket = previous.WebSocket;
    globalThis.window = previous.window;
    globalThis.EventSource = previous.EventSource;
  }
}

/** The row the Tab board builds for `name`, or undefined when it is gone. */
function boardRow(game, name) {
  return game.buildScoreboard().teams.flatMap((team) => team.rows).find((row) => row.name === name);
}

test('a legacy playerLeft cull at the interest edge keeps the scoreboard row', async () => {
  const init = SESSION_INIT({
    players: [
      { id: 'cullBot', state: PLAYER_STATE({ name: 'CullBot', position: { x: 100, y: 8.5, z: 0 } }) },
      { id: 'leaveBot', state: PLAYER_STATE({ name: 'LeaveBot', position: { x: 20, y: 8.5, z: 0 } }) },
    ],
    stats: {
      cullBot: { kills: 3, deaths: 1, captures: 0 },
      leaveBot: { kills: 0, deaths: 0, captures: 0 },
    },
  });

  await socketSession(init, async ({ game, send }) => {
    // CullBot was last streamed at the edge, then the old server sent the same
    // `playerLeft` it uses for a real leave. LeaveBot was only ever in init,
    // so its playerLeft is a real leave — the control in the same batch.
    send({ type: 'playerUpdated', playerId: 'cullBot', state: { position: { x: INTEREST_RADIUS - 1, y: 8.5, z: 0 } } });
    send({ type: 'playerLeft', playerId: 'cullBot' });
    send({ type: 'playerLeft', playerId: 'leaveBot' });

    await waitFor(() =>
      game.remotePlayers.get('cullBot')?.hiddenByInterest === true
      && boardRow(game, 'CullBot') !== undefined
      && boardRow(game, 'LeaveBot') === undefined,
    'the cull hid its mesh and kept its row while the leave dropped its own');

    // The frame pass must not resurrect a culled body at its last position.
    game.updateRemoteBodyVisibility();
    assert.equal(game.remotePlayers.get('cullBot').mesh.visible, false,
      'a per-frame pass leaves the culled body hidden');
    assert.equal(game.remotePlayers.get('cullBot').hiddenByInterest, true,
      'and the hidden flag stays set until the server streams the body again');

    assert.equal(game.serverHidesWithPlayerHidden, false, 'the fake server predates the capability flag');
    assert.equal(boardRow(game, 'CullBot').kills, 3, 'the kept row keeps its server tally');
  });
});

test('a real leave from a legacy server drops the row', async () => {
  const init = SESSION_INIT({
    players: [{ id: 'walker', state: PLAYER_STATE({ name: 'Walker', position: { x: 20, y: 8.5, z: 0 } }) }],
    stats: { walker: { kills: 2, deaths: 3, captures: 0 } },
  });

  await socketSession(init, async ({ game, send }) => {
    send({ type: 'playerUpdated', playerId: 'walker', state: { position: { x: 20, y: 8.5, z: 0 } } });
    await waitFor(() => game.remotePlayers.has('walker'), 'the body streamed before it left');
    // A nearby last stream is the edge test's other side: this playerLeft is a
    // leave, not a cull.
    send({ type: 'playerLeft', playerId: 'walker' });

    await waitFor(() => boardRow(game, 'Walker') === undefined, 'the nearby leave dropped the row');
    assert.equal(game.remotePlayers.has('walker'), false,
      'a real leave drops the entry, not just the mesh');
  });
});

test('a new server culls with playerHidden and a playerLeft drops the row', async () => {
  // The capability flag splits the two messages: a cull is `playerHidden` and
  // keeps the row, while every `playerLeft` is a leave.
  const init = SESSION_INIT({
    playerHidden: true,
    players: [{ id: 'leaver', state: PLAYER_STATE({ name: 'Leaver', position: { x: 20, y: 8.5, z: 0 } }) }],
    stats: { leaver: { kills: 5, deaths: 0, captures: 1 } },
  });

  await socketSession(init, async ({ game, send }) => {
    send({ type: 'playerUpdated', playerId: 'leaver', state: { position: { x: 20, y: 8.5, z: 0 } } });
    await waitFor(() => game.remotePlayers.has('leaver'), 'the body streamed before it was culled');

    // The capability's cull half: the mesh goes, the row stays.
    send({ type: 'playerHidden', playerId: 'leaver' });
    await waitFor(() => game.remotePlayers.get('leaver')?.hiddenByInterest === true,
      'playerHidden hid the mesh');
    assert.equal(game.remotePlayers.get('leaver').mesh.visible, false, 'the culled mesh is not drawn');
    assert.equal(boardRow(game, 'Leaver')?.kills, 5, 'a playerHidden cull keeps the row and its tally');

    // Coming back into view is a full state, as the server sends a body the
    // client has not seen since the cull. Streamed at the interest edge, then
    // the same `playerLeft` an old server sends for a cull. Only the capability
    // flag can drop this row, so a client that ignored it would keep the body.
    send({
      type: 'playerUpdated',
      playerId: 'leaver',
      state: PLAYER_STATE({ name: 'Leaver', position: { x: INTEREST_RADIUS - 1, y: 8.5, z: 0 } }),
    });
    await waitFor(() => game.remotePlayers.get('leaver')?.hiddenByInterest === false,
      'the body streamed again');
    assert.equal(game.remotePlayers.get('leaver').mesh.visible, true, 'the returned body is drawn again');
    send({ type: 'playerLeft', playerId: 'leaver' });

    await waitFor(() => boardRow(game, 'Leaver') === undefined, 'the new server leave dropped the row');

    assert.equal(game.serverHidesWithPlayerHidden, true, 'the handshake advertised the capability');
  });
});

test('a delta does not un-hide an interest-culled body', async () => {
  // Coming back needs a full state: a magazine or hp delta for a body that is
  // not on screen must not put its last streamed position back on screen.
  const init = SESSION_INIT({
    playerHidden: true,
    players: [{ id: 'culled', state: PLAYER_STATE({ name: 'Culled', position: { x: 20, y: 8.5, z: 0 } }) }],
  });

  await socketSession(init, async ({ game, send }) => {
    send({ type: 'playerUpdated', playerId: 'culled', state: { position: { x: 20, y: 8.5, z: 0 } } });
    await waitFor(() => game.remotePlayers.has('culled'), 'the body streamed before the cull');
    send({ type: 'playerHidden', playerId: 'culled' });
    await waitFor(() => game.remotePlayers.get('culled')?.hiddenByInterest === true, 'the cull hid it');

    send({ type: 'playerUpdated', playerId: 'culled', state: { hp: 42 } });
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(game.remotePlayers.get('culled').hiddenByInterest, true,
      'a partial update keeps the body hidden');
    assert.equal(game.remotePlayers.get('culled').state.hp, 100,
      'and is not merged into the culled body\'s state');
    game.updateRemoteBodyVisibility();
    assert.equal(game.remotePlayers.get('culled').mesh.visible, false,
      'the frame pass draws nothing for it');
  });
});

test('a legacy cull after the viewer moved out of range keeps the row', async () => {
  const init = SESSION_INIT({
    players: [{ id: 'walker', state: PLAYER_STATE({ name: 'Walker', position: { x: 20, y: 8.5, z: 0 } }) }],
    stats: { walker: { kills: 4, deaths: 0, captures: 0 } },
  });

  await socketSession(init, async ({ game, send }) => {
    // Streamed while nearby, so its last viewer distance is well inside the
    // radius — the edge test alone would not call the message a cull.
    send({ type: 'playerUpdated', playerId: 'walker', state: { position: { x: 20, y: 8.5, z: 0 } } });
    await waitFor(() => game.remotePlayers.get('walker')?.lastViewerDistance != null,
      'the nearby stream reached the client');
    assert.equal(game.remotePlayers.get('walker').lastViewerDistance, 20,
      'the last stream was well inside the interest radius, not at its edge');

    // The viewer is the one who moved: a respawn or round teleport puts it far
    // from where it last saw the body, and the old server culls on the next
    // tick. That is the viewer leaving, not the body.
    game.player.position.set(500, 8.5, 0);
    send({ type: 'playerLeft', playerId: 'walker' });

    await waitFor(() => game.remotePlayers.get('walker')?.hiddenByInterest === true,
      'the cull hid the mesh');
    if (game.updateRemoteBodyVisibility) game.updateRemoteBodyVisibility();
    assert.equal(game.remotePlayers.get('walker').mesh.visible, false,
      'the frame pass does not resurrect the body');
    assert.equal(boardRow(game, 'Walker')?.kills, 4, 'the culled body keeps its row and tally');
  });
});

test('a dead state before playerDied still throws one corpse and respawn re-arms it', async () => {
  const init = SESSION_INIT({
    playerHidden: true,
    players: [{ id: 'victim', state: PLAYER_STATE({ name: 'Victim', position: { x: 20, y: 8.5, z: 0 } }) }],
    stats: { victim: { kills: 0, deaths: 0, captures: 0 } },
  });

  await socketSession(init, async ({ game, send }) => {
    let corpses = 0;
    let bursts = 0;
    let restores = 0;
    game.ragdolls = { spawn() { corpses += 1; } };
    game.spawnDeathVoxels = () => { bursts += 1; };
    game.restoreHitVoxelParts = () => { restores += 1; };

    // The server sends the dead state first, then the death event.
    send({ type: 'playerUpdated', playerId: 'victim', state: { isDead: true, hp: 0 } });
    await waitFor(() => game.remotePlayers.get('victim')?.state.isDead === true,
      'the dead state hid the living body');
    assert.equal(corpses, 0, 'no corpse before the death event');

    send({ type: 'playerDied', playerId: 'victim', killerId: 'local', weapon: 'rifle', isHeadshot: false });
    await waitFor(() => corpses === 1, 'playerDied threw the corpse even though the state was already dead');
    assert.equal(bursts, 1, 'the death burst fires once even though the mesh is already hidden');
    assert.equal(game.remotePlayers.get('victim').mesh.visible, false, 'the living mesh stays hidden');

    // A replayed death event must not throw a second corpse.
    send({ type: 'playerDied', playerId: 'victim', killerId: 'local', weapon: 'rifle', isHeadshot: false });
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(corpses, 1, 'a resent death event does not duplicate the corpse');
    assert.equal(bursts, 1, 'a resent death event does not repeat the burst');

    // After respawn, the next death throws its own corpse again.
    send({ type: 'playerRespawned', playerId: 'victim', position: { x: 20, y: 8.5, z: 0 } });
    await waitFor(() => game.remotePlayers.get('victim')?.state.isDead === false, 'respawn re-armed the body');
    assert.equal(restores, 1, 'respawn restores the voxels the death burst took');
    send({ type: 'playerDied', playerId: 'victim', killerId: 'local', weapon: 'rifle', isHeadshot: false });
    await waitFor(() => corpses === 2, 'the next death throws a new corpse');
    assert.equal(bursts, 2, 'the next death fires its own burst');
  });
});
