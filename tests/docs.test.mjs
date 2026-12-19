// Documentation drift guard.
//
// Every stale claim this project has shipped recently was a number or a name the
// docs copied by hand: "4 bots a side" on the dev unit, a Beta button that had
// been removed, a wildcard CORS header that no longer existed. The code was
// right and the prose was not, and nobody noticed until a reader did.
//
// So this file compares the prose (README, AGENTS, DEPLOYMENT) and the UI copy in
// App.tsx against the constants and modes the code actually has. It is cheap: a
// handful of regexes over four files, no server, no build beyond `pretest`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const {
  DEV_MODE_BOTS_PER_TEAM, DEV_MODE_PLAYER_BLOCKS, DEV_MODE_BOT_BLOCKS, DEFAULT_ROUND_MINUTES,
} = require('../dist/tests/sharedTypes.cjs');
const { DEFAULT_SETTINGS } = require('../dist/tests/serverSettings.cjs');
const { isOriginAllowed, normalizeAllowedOrigins } = require('../dist/tests/originGuard.cjs');
const { transportCaps, connectRateMax } = require('../dist/tests/limits.cjs');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const DOC_NAMES = ['README.md', 'AGENTS.md', 'DEPLOYMENT.md'];
const docs = Object.fromEntries(DOC_NAMES.map((name) => [name, read(name)]));
const app = read('src/App.tsx');

/** A systemd user unit from this machine, or null where there is none (CI). */
function unit(name) {
  const file = path.join(os.homedir(), '.config', 'systemd', 'user', name);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}

/** The GitHub Pages origin this repository publishes to, derived from git. */
function pagesOrigin() {
  // `git` is not always on PATH on the machines this runs on; the bundled
  // binary is the one the deploy script itself uses.
  const candidates = ['git', '/opt/Freebuff/resources/git/bin/git'];
  for (const git of candidates) {
    try {
      const remote = execFileSync(git, ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8' }).trim();
      const match = /github\.com[:/]([^/]+)\/[^/]+?(?:\.git)?$/.exec(remote);
      if (match) return `https://${match[1].toLowerCase()}.github.io`;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

/** Every `NvN` on a line that talks about Dev Mode (the button, the badge, the dev server). */
function devModeScores(text) {
  return text
    .split('\n')
    .filter((line) => /dev mode|dev server/i.test(line))
    .flatMap((line) => [...line.matchAll(/(\d+)v(\d+)/g)].map((m) => [Number(m[1]), Number(m[2]), line.trim()]));
}

test('the docs quote the Dev Mode roster from the code, not from memory', () => {
  assert.ok(Number.isInteger(DEV_MODE_BOTS_PER_TEAM) && DEV_MODE_BOTS_PER_TEAM > 0,
    `DEV_MODE_BOTS_PER_TEAM is ${DEV_MODE_BOTS_PER_TEAM}`);

  for (const [name, text] of Object.entries(docs)) {
    for (const match of text.matchAll(/(\d+)\s+bots?\s+a\s+side/g)) {
      assert.equal(Number(match[1]), DEV_MODE_BOTS_PER_TEAM,
        `${name} says "${match[0]}", but DEV_MODE_BOTS_PER_TEAM is ${DEV_MODE_BOTS_PER_TEAM}`);
    }
    for (const match of text.matchAll(/bot1…bot(\d+)/g)) {
      assert.equal(Number(match[1]), DEV_MODE_BOTS_PER_TEAM * 2,
        `${name} says "bot1…bot${match[1]}", but both teams hold ${DEV_MODE_BOTS_PER_TEAM * 2} bots`);
    }
    for (const [left, right, line] of devModeScores(text)) {
      assert.deepEqual([left, right], [DEV_MODE_BOTS_PER_TEAM, DEV_MODE_BOTS_PER_TEAM],
        `${name} says "${left}v${right}" about Dev Mode: ${line}`);
    }
    for (const match of text.matchAll(/(\d+)-minute round clock/g)) {
      assert.equal(Number(match[1]), DEFAULT_ROUND_MINUTES,
        `${name} says a ${match[1]}-minute round clock, but DEFAULT_ROUND_MINUTES is ${DEFAULT_ROUND_MINUTES}`);
    }
  }

  // The copy in App.tsx is what players actually read, and the docs quote it.
  for (const [left, right, line] of devModeScores(app)) {
    assert.deepEqual([left, right], [DEV_MODE_BOTS_PER_TEAM, DEV_MODE_BOTS_PER_TEAM],
      `App.tsx says "${left}v${right}" about Dev Mode: ${line}`);
  }
  const label = `Dev Mode — ${DEV_MODE_BOTS_PER_TEAM}v${DEV_MODE_BOTS_PER_TEAM} bots`;
  assert.ok(app.includes(label), `the landing button should read "${label}"`);
  assert.ok(docs['DEPLOYMENT.md'].includes(label), `DEPLOYMENT.md should quote the button as "${label}"`);
  const badge = `DEV MODE — ${DEV_MODE_BOTS_PER_TEAM}v${DEV_MODE_BOTS_PER_TEAM} BOTS`;
  assert.ok(app.includes(badge), `the HUD badge should read "${badge}"`);
  assert.ok(docs['AGENTS.md'].includes(badge), `AGENTS.md should quote the badge as "${badge}"`);

  // The dev server is the online twin of the button, so the numbers Dev Mode
  // decides on the client must be the ones that unit hands the server. Skipped
  // where there is no unit (CI).
  const devUnit = unit('voxel-fps-dev.service');
  if (devUnit) {
    const envNumberIn = (name) => {
      const match = new RegExp(`^Environment=${name}=(\\d+)$`, 'm').exec(devUnit);
      return match ? Number(match[1]) : null;
    };
    assert.equal(envNumberIn('SERVER_STARTING_BLOCKS'), DEV_MODE_PLAYER_BLOCKS,
      'the dev server must start a tester with the Dev Mode inventory');
    assert.equal(envNumberIn('SERVER_BOT_BLOCKS'), DEV_MODE_BOT_BLOCKS,
      'the dev server\'s bots must build with Dev Mode\'s allowance');
    assert.equal(envNumberIn('SERVER_BOT_COUNT'), DEV_MODE_BOTS_PER_TEAM,
      'the dev server must run the Dev Mode roster');
  }

  // The online blurb is the public server's roster, from the same settings the
  // server boots with.
  const online = /Server-authoritative (\d+)v(\d+) CTF/.exec(app);
  assert.ok(online, 'the online blurb should state the roster');
  assert.deepEqual([Number(online[1]), Number(online[2])],
    [DEFAULT_SETTINGS.bots.perTeam, DEFAULT_SETTINGS.bots.perTeam],
    `the lobby says ${online[1]}v${online[2]}, but the server boots ${DEFAULT_SETTINGS.bots.perTeam} a side`);
});

test('the transport numbers the docs quote are resolved by transportCaps(), not copied by hand', () => {
  // The claims are about the sizing rule's defaults, so they are compared with an
  // empty environment: a deploy's own SSE_MAX_*/WS_MAX_* overrides are what
  // /api/status reports, not what the docs promise a 12-seat server will read.
  const capsAt = (seats) => transportCaps(seats, {});
  const quadAt = (seats) => {
    const caps = capsAt(seats);
    return [caps.sseTotal, caps.ssePerIp, caps.wsTotal, caps.wsPerIp].join(' / ');
  };

  // README's environment table quotes one transport's pair per row:
  //   | `WS_MAX_CLIENTS` / `WS_MAX_PER_IP` | `14` / `13` at 12 seats | Global / …
  const FIELD_OF_ENV = {
    SSE_MAX_SESSIONS: 'sseTotal',
    SSE_MAX_PER_IP: 'ssePerIp',
    WS_MAX_CLIENTS: 'wsTotal',
    WS_MAX_PER_IP: 'wsPerIp',
  };
  const envRowsSeen = new Set();
  for (const row of docs['README.md'].matchAll(
    /^\|\s*`([A-Z_]+)`\s*\/\s*`([A-Z_]+)`\s*\|\s*`?(\d+)`?\s*\/\s*`?(\d+)`?\s+at\s+(\d+)\s+seats?/gm,
  )) {
    const [, leftEnv, rightEnv, leftRaw, rightRaw, seatsRaw] = row;
    const seats = Number(seatsRaw);
    const caps = capsAt(seats);
    for (const [env, claimed] of [[leftEnv, Number(leftRaw)], [rightEnv, Number(rightRaw)]]) {
      const field = FIELD_OF_ENV[env];
      assert.ok(field, `README quotes a cap for ${env}, which transportCaps() does not size`);
      assert.equal(claimed, caps[field],
        `README says ${env} is ${claimed} at ${seats} seats, but transportCaps(${seats}).${field} is ${caps[field]}`);
      envRowsSeen.add(env);
    }
  }
  for (const env of Object.keys(FIELD_OF_ENV)) {
    assert.ok(envRowsSeen.has(env), `README should quote ${env} with its resolved number`);
  }

  // DEPLOYMENT quotes the whole block for the two seat counts that ship: the
  // 12-seat public server and the 6-seat dev server. Order is the field order of
  // the `transport` object in /api/status.
  const quads = [...docs['DEPLOYMENT.md'].matchAll(
    /(\d+)-seat\b[^`]{0,80}`(\d+)\s*\/\s*(\d+)\s*\/\s*(\d+)\s*\/\s*(\d+)`/g,
  )];
  const seatCounts = new Set(quads.map((row) => Number(row[1])));
  for (const seats of [12, 6]) {
    assert.ok(seatCounts.has(seats), `DEPLOYMENT.md should quote the transport block for ${seats} seats`);
  }
  for (const [, seatsRaw, sseTotal, ssePerIp, wsTotal, wsPerIp] of quads) {
    const seats = Number(seatsRaw);
    const claimed = [sseTotal, ssePerIp, wsTotal, wsPerIp].join(' / ');
    assert.equal(claimed, quadAt(seats),
      `DEPLOYMENT.md says a ${seats}-seat server reads ${claimed}, but transportCaps(${seats}) is ${quadAt(seats)}`);
  }

  // The connection window in the same README table is sized from the seats too.
  const connect = /`MAX_PLAYERS \+ 2` \((\d+) at (\d+) seats\)/.exec(docs['README.md']);
  assert.ok(connect, 'README should quote CONNECT_RATE_MAX in terms of MAX_PLAYERS');
  assert.equal(Number(connect[1]), connectRateMax(Number(connect[2])),
    `README says CONNECT_RATE_MAX is ${connect[1]} at ${connect[2]} seats, but connectRateMax() is ${connectRateMax(Number(connect[2]))}`);
});

test('the dev server unit runs the same roster and rules the docs claim', { skip: !unit('voxel-fps-dev.service') && 'no systemd user unit on this machine' }, () => {
  const devUnit = unit('voxel-fps-dev.service');
  const bots = /^Environment=SERVER_BOT_COUNT=(\d+)$/m.exec(devUnit);
  assert.ok(bots, 'the dev unit must pin SERVER_BOT_COUNT rather than inherit the default');
  assert.equal(Number(bots[1]), DEV_MODE_BOTS_PER_TEAM,
    `the dev server runs ${bots[1]} bots a side, Dev Mode runs ${DEV_MODE_BOTS_PER_TEAM}`);
  assert.doesNotMatch(devUnit, /^Environment=SERVER_BETA=1$/m, 'the dev server must not run the beta rules');
  assert.doesNotMatch(devUnit, /^Environment=ROUND_MINUTES=/m, 'the dev server must use the standard round clock');

  const claim = /`SERVER_BOT_COUNT` to that same number \((\d+)\)/.exec(docs['AGENTS.md']);
  assert.ok(claim, 'AGENTS.md should say the dev unit passes the same roster number');
  assert.equal(Number(claim[1]), DEV_MODE_BOTS_PER_TEAM, `AGENTS.md claims (${claim[1]})`);
});

test('ALLOWED_ORIGINS is the Pages origin, and the guard agrees', () => {
  const pages = pagesOrigin();
  const publicUnit = unit('voxel-fps.service');
  if (publicUnit) {
    const value = /^Environment=ALLOWED_ORIGINS=(.*)$/m.exec(publicUnit)?.[1]?.trim();
    assert.ok(value, 'the public unit must set ALLOWED_ORIGINS, or the Pages client cannot join');
    const origins = normalizeAllowedOrigins(value);
    assert.ok(origins.length > 0);
    for (const origin of origins) {
      assert.match(origin, /^https:\/\/[a-z0-9.-]+$/, `${origin} should be a bare https origin`);
      assert.equal(isOriginAllowed({ origin }, 'example.org:3333', origins), true, `${origin} must be accepted`);
    }
    if (pages) {
      assert.ok(origins.includes(pages),
        `ALLOWED_ORIGINS lists ${origins.join(', ')} but this repository publishes to ${pages}`);
    }
    assert.equal(isOriginAllowed({ origin: 'https://evil.example' }, 'example.org:3333', origins), false,
      'a random page must still be refused');
  }

  // Both places that document the setting must mention it, and the Pages build
  // must be named as the reason.
  assert.match(docs['DEPLOYMENT.md'], /`ALLOWED_ORIGINS`/, 'DEPLOYMENT.md should document ALLOWED_ORIGINS');
  assert.match(docs['README.md'], /`ALLOWED_ORIGINS`/, 'README.md should document ALLOWED_ORIGINS');
  assert.match(docs['DEPLOYMENT.md'], /github\.io/, 'DEPLOYMENT.md should name the Pages origin it is for');
});

test('every ?mode= the docs list is a mode the client handles, and vice versa', () => {
  const codeModes = new Set([...app.matchAll(/modeParam === '([a-z]+)'/g)].map((m) => m[1]));
  const docModes = new Set(DOC_NAMES.flatMap((name) => [...docs[name].matchAll(/\?mode=([a-z]+)/g)].map((m) => m[1])));

  for (const mode of docModes) {
    assert.ok(codeModes.has(mode), `the docs offer ?mode=${mode}, but App.tsx does not handle it`);
  }
  for (const mode of codeModes) {
    assert.ok(docModes.has(mode), `App.tsx handles ?mode=${mode}, but no doc lists it`);
  }
});

test('the docs do not resurrect the Beta button', () => {
  for (const [name, text] of Object.entries(docs)) {
    for (const line of text.split('\n')) {
      if (!/beta button/i.test(line)) continue;
      assert.match(line, /\bno Beta button|\bnot have a Beta button/i,
        `${name} claims a Beta button exists: ${line.trim().slice(0, 120)}`);
    }
  }
  assert.ok(!/Beta (Mode )?button/.test(app), 'App.tsx must not render a Beta button');
});

// A point light is fragment-shader uniforms in every lit material, and this GPU
// (MAX_FRAGMENT_UNIFORM_VECTORS = 1024) failed to compile an arena
// MeshStandardMaterial once a firefight had put ~150 of them in the scene: the
// muzzle flashes each added one and the loop that retires them had stalled in a
// background tab. The flash path must add no light at all: the bright batched
// blocks are the whole flash.
test('a muzzle flash adds no point light to the scene', () => {
  const game = read('src/game/game.ts');
  const start = game.indexOf('private createMuzzleFlash(');
  assert.ok(start > 0, 'createMuzzleFlash must exist');
  const body = game.slice(start, game.indexOf('\n  private createBulletTracer(', start));
  assert.ok(body.length > 0, 'createMuzzleFlash body must be findable');
  assert.doesNotMatch(body, /new THREE\.\w*Light\b/, 'no light may be created for a flash');
  assert.doesNotMatch(game, /muzzleFlash\s*:\s*THREE\.PointLight/,
    'the muzzle flash must not keep a point light: every lit shader carries it');
  assert.doesNotMatch(game, /this\.scene\.add\(this\.muzzleFlash\)/,
    'no muzzle light may be added to the scene');
  assert.match(game, /const MAX_MUZZLE_FLASHES = \d+;/, 'the flash list needs a cap');
  assert.match(body, /MAX_MUZZLE_FLASHES/, 'createMuzzleFlash must enforce that cap');
});

// The fixed named tunnel keeps one domain in tunnel.config.json; a quick tunnel
// is the fallback while that value is empty. Either way the address players keep
// is the Pages site, which reads the advertised server list, and this script is
// what keeps that list pointing at the live host.
test('refresh-links advertises the configured tunnel in the served server list', async () => {
  const { latestTunnelUrl, serverUrlOf, serverListJson, playtestUrlOf, playLink } = await import('../scripts/refresh-links.mjs');
  const { tunnelHosts, publicTunnelUrl, playtestTunnelUrl } = await import('../scripts/tunnel-config.mjs');
  assert.deepEqual(tunnelHosts('example.com'), {
    publicHost: 'voxel.example.com',
    devHost: 'dev.voxel.example.com',
    playHost: 'play.voxel.example.com',
  }, 'the one apex domain derives the public, dev and playtest fixed hosts');
  assert.deepEqual(tunnelHosts(''), { publicHost: '', devHost: '', playHost: '' },
    'an empty config keeps the quick-tunnel fallback');
  assert.equal(publicTunnelUrl('example.com'), 'https://voxel.example.com',
    'the public tunnel origin is derived from the same value');
  assert.equal(playtestTunnelUrl('example.com'), 'https://play.voxel.example.com',
    'playtest_1 has its own fixed named-tunnel origin');
  assert.equal(playtestTunnelUrl(''), '', 'an empty domain has no fixed playtest origin');
  const { tunnelTargets } = await import('../scripts/tunnel-url.mjs');
  assert.deepEqual(tunnelTargets('example.com').map((target) => target.label), ['public', 'dev'],
    'the default tunnel check keeps the shared public and dev hosts');
  assert.deepEqual(tunnelTargets('example.com', 'play').map((target) => target.url),
    ['https://play.voxel.example.com'], 'the play check asks the fixed playtest_1 host');
  assert.deepEqual(tunnelTargets('example.com', 'all').map((target) => target.label),
    ['public', 'dev', 'play']);
  assert.deepEqual(tunnelTargets('').map((target) => target.label), ['public', 'dev']);
  assert.equal(publicTunnelUrl('https://example.com/'), 'https://voxel.example.com',
    'a pasted scheme or trailing slash is normalized');
  const log = [
    'INF https://older-words.trycloudflare.com is up',
    'INF https://newest-words.trycloudflare.com is up',
  ].join('\n');
  assert.equal(latestTunnelUrl(log), 'https://newest-words.trycloudflare.com',
    'the last hostname in the log is the live one');
  assert.equal(latestTunnelUrl('no tunnel here'), null);
  assert.equal(serverUrlOf('https://newest-words.trycloudflare.com'), 'wss://newest-words.trycloudflare.com',
    'the lobby needs a websocket URL, not the tunnel page URL');
  assert.deepEqual(JSON.parse(serverListJson('wss://newest-words.trycloudflare.com')), [
    { name: 'playtest_1', url: 'wss://newest-words.trycloudflare.com' },
  ]);
  assert.deepEqual(
    JSON.parse(serverListJson('wss://newest-words.trycloudflare.com', 'wss://play.example.lhr.life')),
    [
      { name: 'playtest_1', url: 'wss://newest-words.trycloudflare.com' },
      { name: 'playtest_0', url: 'wss://play.example.lhr.life' },
    ],
    'the lobby lists both servers under different names',
  );
  assert.equal(
    playtestUrlOf(serverListJson('wss://newest-words.trycloudflare.com', 'wss://play.example.lhr.life')),
    'wss://play.example.lhr.life',
    'a timer rewrite keeps the playtest entry',
  );
  assert.equal(playtestUrlOf('not json'), '');
  assert.equal(playtestUrlOf(serverListJson('wss://newest-words.trycloudflare.com')), '');
  assert.equal(
    playLink('https://owner.github.io/game/', 'wss://newest-words.trycloudflare.com'),
    'https://owner.github.io/game/?mode=online&server=wss%3A%2F%2Fnewest-words.trycloudflare.com',
  );
});

test('the Pages build ships the stable link page and the advertised server list', () => {
  const workflow = read('.github/workflows/deploy-pages.yml');
  assert.match(workflow, /pages-dist\/servers\.json/, 'Pages must publish the advertised server list');
  assert.match(workflow, /pages-dist\/links\.html/, 'Pages must publish the stable link page');
  assert.match(workflow, /pages-dist\/health\.json/, 'Pages must publish the server health file');

  const page = read('public/links.html');
  assert.match(page, /new URL\('servers\.json', document\.baseURI\)/, 'the page must read the list relative to itself');
  assert.match(page, /\?mode=online&server=/, 'the page must build a join link for the current server');
  assert.match(page, /new URL\('health\.json', document\.baseURI\)/, 'the page must read how long a server has been down');

  // The Pages site is https:, so a plain http:// entry is blocked as mixed
  // content before CORS or an origin check can run. Advertise wss:// only.
  const advertised = JSON.parse(read('public/servers.json'));
  assert.ok(Array.isArray(advertised) && advertised.length > 0, 'servers.json must advertise the public server');
  for (const entry of advertised) {
    assert.match(entry.url, /^wss:\/\//, `${entry.url} must be wss:// to be reachable from the https lobby`);
  }
});

// A bot mesh used to build a `THREE.Mesh` per body part and per weapon piece —
// about 16 boxes of a dozen triangles each. At 24 bots that measured 349 of the
// frame's 622 draw calls, so the bodies are baked into shared merged batches.
test('bot bodies are drawn as merged batches, not one mesh each', () => {
  const game = read('src/game/game.ts');
  const start = game.indexOf('private createBotMesh(');
  assert.ok(start > 0, 'createBotMesh must exist');
  const body = game.slice(start, game.indexOf('private createNameTag(', start));
  assert.doesNotMatch(body, /new THREE\.Mesh\b/,
    'no Mesh may be built per bot: add a botPart kind instead');
  assert.match(body, /this\.botPart\(/, 'body parts go through the batched botPart helper');
  assert.match(read('src/game/bodyParts.ts'), /export const MAX_BOT_PART_INSTANCES = \d+;/,
    'the batches need a cap');
  assert.match(game, /private syncBotPartBatches\(\): void/, 'the batches need one per-frame sync');
  // The optional marks are the opt-in frame profiler (`?profile=1`); the order
  // of the three real calls is what this check is about.
  const mark = '(?:\\s*const \\w+ = profile \\? profile\\.mark\\(\\) : 0;)?';
  assert.match(game, new RegExp(
    'this\\.syncBotPartBatches\\(\\);' + mark + '\\s*\\n\\s*this\\.nameTags\\.update\\([^)]*\\);' + mark +
    '\\s*\\n\\s*this\\.renderEffects\\(\\);' + mark + '\\s*\\n\\s*this\\.renderer\\.render\\('),
    'the batch bake, the label atlas update and the effect write must all run before the frame renders');
  assert.doesNotMatch(body, /new THREE\.Sprite\b/,
    'no Sprite may be built per bot: labels go through the shared atlas');
  assert.doesNotMatch(read('src/game/bodyParts.ts'), /new THREE\.InstancedMesh/,
    'part batches must be merged geometry, not InstancedMeshes');
  assert.match(read('src/game/bodyParts.ts'), /setDrawRange\(/,
    'a merged batch must draw only its used part range');
  assert.match(read('src/game/bodyParts.ts'), /if \(!partVisible\(object\)\) continue;/,
    'hidden parts are skipped by the merged bake');
  assert.match(read('src/game/botRig.ts'), /export function createBotRig\(/,
    'the body rig must stay shared with tests/botParts.test.mjs, which counts the real parts');
  assert.match(game, /part\.layers\.set\(1\)/, 'the batch draws the part; the camera must not draw it twice');
  assert.match(read('src/game/ragdoll.ts'), /this\.onSpawnSource\?\.\(group\)/,
    'a corpse clone must hand its posed parts to the same batches, or it costs a draw call per box');
  assert.match(read('src/game/ragdoll.ts'), /layers\.set\(this\.onSpawnSource \? 1 : 0\)/,
    'a batched corpse clone must sit on the layer the camera skips, or the header says it draws itself');
});

// The load-time map is a shallow shell; only a column somebody actually dug has
// stone beneath it. Its downward faces were 409,600 of the map's 947,938 faces
// and no camera above the ground can see them, so they are drawn only for a
// deepened column, where they are a tunnel's ceiling.
test('the shallow world does not draw the underside nobody can see', () => {
  const world = read('src/game/world.ts');
  assert.match(world, /!solidNY && this\.fullColumns\.has\(/,
    'downward faces belong to fully generated columns only');
  assert.doesNotMatch(world, /if \(!solidNY\) faces\.push/,
    'an unconditional downward face is the wasted 43% again');
});

