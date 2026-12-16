// The settings file is the host's only configuration, so every way it can be
// wrong must be loud: a silently ignored "maxPlayers" typo looks like the
// server ignoring the host.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { DEFAULT_SETTINGS, loadServerSettings, applyServerSettings, describeSettings } = require('../dist/tests/serverSettings.cjs');

const dir = mkdtempSync(path.join(tmpdir(), 'voxel-settings-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const fileIn = (name, data) => {
  const file = path.join(dir, name);
  writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
  return file;
};

test('a server with no settings file runs on the defaults', () => {
  const result = loadServerSettings({ cwd: dir, env: {} });
  assert.equal(result.source, null);
  assert.deepEqual(result.settings, DEFAULT_SETTINGS);
  assert.equal(result.settings.logFile, 'logs/server.log');
});

test('Render defaults to the 12v12 roster render.yaml configures', () => {
  const cwd = mkdtempSync(path.join(dir, 'render-'));
  const render = loadServerSettings({ cwd, env: { RENDER: 'true' } });
  assert.equal(render.settings.bots.perTeam, 12);
  assert.equal(render.settings.bots.enabled, true);
  assert.equal(loadServerSettings({ cwd, env: { RENDER: 'true', SERVER_BOT_COUNT: '6' } }).settings.bots.perTeam, 6);
  assert.equal(loadServerSettings({ cwd, env: { RENDER: 'true', SERVER_BOT_COUNT: '' } }).settings.bots.perTeam, 12);
  assert.equal(loadServerSettings({ cwd, env: {} }).settings.bots.perTeam, 15);
  const file = fileIn('render-bots.json', { bots: { perTeam: 4 } });
  assert.equal(loadServerSettings({ file, env: { RENDER: 'true' } }).settings.bots.perTeam, 4);
});

test('mapSize defaults to the current 640 arena and can be changed on the 32-block grid', () => {
  assert.equal(DEFAULT_SETTINGS.mapSize, 640);
  assert.equal(loadServerSettings({ file: fileIn('map.json', { mapSize: 960 }), env: {} }).settings.mapSize, 960);
  assert.equal(loadServerSettings({ cwd: dir, env: { SERVER_MAP_SIZE: '1280' } }).settings.mapSize, 1280);
  assert.throws(
    () => loadServerSettings({ file: fileIn('map-small.json', { mapSize: 100 }), env: {} }),
    /"mapSize" must be a whole number between 320 and 1280/,
  );
  assert.throws(
    () => loadServerSettings({ file: fileIn('map-odd.json', { mapSize: 650 }), env: {} }),
    /"mapSize" must be a multiple of 32/,
  );
  assert.throws(() => loadServerSettings({ cwd: dir, env: { SERVER_MAP_SIZE: 'big' } }), /SERVER_MAP_SIZE/);
});

test('server-settings.json in the working directory is picked up', () => {
  const cwd = mkdtempSync(path.join(dir, 'cwd-'));
  writeFileSync(path.join(cwd, 'server-settings.json'), JSON.stringify({ port: 3100, maxPlayers: 4 }));
  const { settings, source } = loadServerSettings({ cwd, env: {} });
  assert.equal(path.basename(source), 'server-settings.json');
  assert.equal(settings.port, 3100);
  assert.equal(settings.maxPlayers, 4);
  // Untouched keys keep their defaults.
  assert.equal(settings.bots.perTeam, DEFAULT_SETTINGS.bots.perTeam);
  assert.equal(settings.roundMinutes, DEFAULT_SETTINGS.roundMinutes);
});

test('a partial file leaves every other key at its default', () => {
  const file = fileIn('partial.json', { private: true, password: 'letmein', bots: { enabled: false } });
  const { settings } = loadServerSettings({ file, env: {} });
  assert.equal(settings.private, true);
  assert.equal(settings.bots.enabled, false);
  assert.equal(settings.bots.hp, DEFAULT_SETTINGS.bots.hp);
});

test('unknown keys warn instead of failing', () => {
  const file = fileIn('typo.json', { maxPlayer: 4, bots: { perTeam: 2, hp: 120, difficulty: 'hard' } });
  const { settings, warnings } = loadServerSettings({ file, env: {} });
  assert.equal(settings.maxPlayers, DEFAULT_SETTINGS.maxPlayers);
  assert.equal(settings.bots.perTeam, 2);
  assert.ok(warnings.some((w) => w.includes('"maxPlayer"')));
  assert.ok(warnings.some((w) => w.includes('"bots.difficulty"')));
});

test('an out-of-range value names the field', () => {
  assert.throws(() => loadServerSettings({ file: fileIn('port.json', { port: 70000 }), env: {} }), /"port" must be a whole number/);
  assert.throws(() => loadServerSettings({ file: fileIn('seats.json', { maxPlayers: 0 }), env: {} }), /"maxPlayers"/);
  assert.throws(() => loadServerSettings({ file: fileIn('hp.json', { bots: { hp: 5 } }), env: {} }), /"bots\.hp"/);
  assert.throws(() => loadServerSettings({ file: fileIn('team.json', { bots: 12 }), env: {} }), /"bots" must be an object/);
  assert.throws(() => loadServerSettings({ file: fileIn('flag.json', { logDeaths: 'yes' }), env: {} }), /"logDeaths" must be true or false/);
});

test('private without a password is refused up front', () => {
  const file = fileIn('private.json', { private: true });
  assert.throws(() => loadServerSettings({ file, env: {} }), /private.*password/i);
});

test('an unreadable file names itself', () => {
  assert.throws(() => loadServerSettings({ file: fileIn('broken.json', '{ nope'), env: {} }), /broken\.json/);
});

test('environment variables beat the file', () => {
  const file = fileIn('env.json', {
    port: 3000,
    maxPlayers: 8,
    bots: { enabled: true, perTeam: 6, hp: 100 },
    private: false,
    password: 'file',
    logDeaths: false,
    respawnSeconds: 9,
  });
  const { settings } = loadServerSettings({
    file,
    env: {
      PORT: '4100',
      MAX_PLAYERS: '2',
      SERVER_BOT_COUNT: '0',
      SERVER_BOT_HP: '250',
      SERVER_PRIVATE: '1',
      SERVER_PASSWORD: 'env',
      LOG_DEATHS: '1',
      RESPAWN_SECONDS: '7',
    },
  });
  assert.equal(settings.port, 4100);
  assert.equal(settings.maxPlayers, 2);
  assert.equal(settings.bots.enabled, false, 'SERVER_BOT_COUNT=0 turns bots off');
  assert.equal(settings.bots.hp, 250);
  assert.equal(settings.private, true);
  assert.equal(settings.password, 'env');
  assert.equal(settings.logDeaths, true);
  assert.equal(settings.respawnSeconds, 7, 'RESPAWN_SECONDS beats the file value');
});

test('the bot count is a setting, and the shipped template keeps the default', () => {
  // The roster the game actually runs with is the settings file's value, so the
  // template must not quietly change it: copying the example is how a host
  // starts, and it used to say 10 per team while the default was 12.
  assert.equal(DEFAULT_SETTINGS.bots.perTeam, 15, 'no settings file means 15v15');
  const example = JSON.parse(readFileSync(new URL('../server-settings.example.json', import.meta.url), 'utf8'));
  assert.equal(example.bots.perTeam, DEFAULT_SETTINGS.bots.perTeam,
    'the example template keeps the current 15 per team');
  assert.equal(example.bots.enabled, DEFAULT_SETTINGS.bots.enabled);
  assert.equal(example.bots.hp, DEFAULT_SETTINGS.bots.hp);

  // Changing the file changes the number the game reads from the environment.
  const file = fileIn('bots.json', { bots: { enabled: true, perTeam: 6, hp: 130 } });
  const { settings } = loadServerSettings({ file, env: {} });
  const env = applyServerSettings(settings, {});
  assert.equal(settings.bots.perTeam, 6);
  assert.equal(env.SERVER_BOT_COUNT, '6', 'the resolved roster reaches the bot spawner');

  // 0 turns the roster off entirely rather than spawning an empty team loop.
  const off = loadServerSettings({ file: fileIn('bots-off.json', { bots: { perTeam: 0 } }), env: {} });
  assert.equal(off.settings.bots.enabled, false);
  assert.equal(applyServerSettings(off.settings, {}).SERVER_BOT_COUNT, '0');
});

test('respawnBlocks is a validated server setting that follows spawn by default', () => {
  assert.equal(DEFAULT_SETTINGS.respawnBlocks, null, 'null means "the same stack as spawn"');
  assert.equal(loadServerSettings({ cwd: dir, env: {} }).settings.respawnBlocks, null);
  assert.equal(loadServerSettings({ file: fileIn('rb-zero.json', { respawnBlocks: 0 }), env: {} }).settings.respawnBlocks, 0);
  assert.equal(
    loadServerSettings({ file: fileIn('rb-env.json', { respawnBlocks: 25 }), env: { SERVER_RESPAWN_BLOCKS: '8' } }).settings.respawnBlocks,
    8,
    'SERVER_RESPAWN_BLOCKS beats the file',
  );
  assert.throws(
    () => loadServerSettings({ file: fileIn('rb-high.json', { respawnBlocks: 501 }), env: {} }),
    /"respawnBlocks" must be a whole number between 0 and 500/,
  );
  assert.throws(
    () => loadServerSettings({ cwd: dir, env: { SERVER_RESPAWN_BLOCKS: '-1' } }),
    /SERVER_RESPAWN_BLOCKS/,
  );
  const applied = applyServerSettings({ ...DEFAULT_SETTINGS, respawnBlocks: 0 }, {});
  assert.equal(applied.SERVER_RESPAWN_BLOCKS, '0', '0 is a real value, not "unset"');
  const env = { SERVER_RESPAWN_BLOCKS: '9' };
  applyServerSettings(DEFAULT_SETTINGS, env);
  assert.equal(env.SERVER_RESPAWN_BLOCKS, undefined, 'null clears an inherited override');
  assert.match(describeSettings(DEFAULT_SETTINGS).join('\n'), /same blocks as spawn/);
});

test('respawnSeconds is a validated setting with a 4 s default', () => {
  assert.equal(DEFAULT_SETTINGS.respawnSeconds, 4);
  const file = fileIn('respawn.json', { respawnSeconds: 12 });
  assert.equal(loadServerSettings({ file, env: {} }).settings.respawnSeconds, 12);
  assert.throws(
    () => loadServerSettings({ file: fileIn('respawn-low.json', { respawnSeconds: -1 }), env: {} }),
    /"respawnSeconds" must be a whole number between 0 and 120/,
  );
  assert.throws(
    () => loadServerSettings({ file: fileIn('respawn-high.json', { respawnSeconds: 121 }), env: {} }),
    /"respawnSeconds"/,
  );
  assert.throws(() => loadServerSettings({ cwd: dir, env: { RESPAWN_SECONDS: 'soon' } }), /RESPAWN_SECONDS/);
  // 0 is legal: the server respawns on its next tick.
  assert.equal(loadServerSettings({ cwd: dir, env: { RESPAWN_SECONDS: '0' } }).settings.respawnSeconds, 0);
});

test('a bad environment value is named', () => {
  assert.throws(() => loadServerSettings({ cwd: dir, env: { MAX_PLAYERS: 'many' } }), /MAX_PLAYERS/);
  assert.throws(() => loadServerSettings({ cwd: dir, env: { SERVER_PRIVATE: 'maybe' } }), /SERVER_PRIVATE/);
});

test('applyServerSettings maps the resolved values onto the environment', () => {
  const env = {};
  applyServerSettings(
    {
      ...DEFAULT_SETTINGS,
      port: 3100,
      maxPlayers: 3,
      bots: { enabled: false, perTeam: 5, hp: 90 },
      roundMinutes: 12,
      mapSize: 960,
      private: true,
      password: 'pw',
      logFile: null,
      logDeaths: true,
      respawnSeconds: 6,
    },
    env,
  );
  assert.equal(env.PORT, '3100');
  assert.equal(env.MAX_PLAYERS, '3');
  assert.equal(env.SERVER_BOT_COUNT, '0');
  assert.equal(env.SERVER_BOT_HP, '90');
  assert.equal(env.ROUND_MINUTES, '12');
  assert.equal(env.SERVER_MAP_SIZE, '960');
  assert.equal(env.RESPAWN_SECONDS, '6');
  assert.equal(env.SERVER_PRIVATE, '1');
  assert.equal(env.SERVER_PASSWORD, 'pw');
  assert.equal(env.LOG_DEATHS, '1');
  assert.equal(env.LOG_FILE, undefined, 'null logFile keeps the terminal only');
});

test('describeSettings reads like the banner', () => {
  const lines = describeSettings({ ...DEFAULT_SETTINGS, private: true, password: 'x', bots: { enabled: false, perTeam: 10, hp: 130 } });
  assert.ok(lines.some((line) => line.includes('map') && line.includes('640 x 640')));
  assert.ok(lines.some((line) => line.includes('bots') && line.includes('off')));
  assert.ok(lines.some((line) => line.includes('private') && line.includes('password')));
});
