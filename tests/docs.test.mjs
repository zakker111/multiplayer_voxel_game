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
const { DEV_MODE_BOTS_PER_TEAM, DEFAULT_ROUND_MINUTES } = require('../dist/tests/sharedTypes.cjs');
const { DEFAULT_SETTINGS } = require('../dist/tests/serverSettings.cjs');
const { isOriginAllowed, normalizeAllowedOrigins } = require('../dist/tests/originGuard.cjs');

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

  // The online blurb is the public server's roster, from the same settings the
  // server boots with.
  const online = /Server-authoritative (\d+)v(\d+) CTF/.exec(app);
  assert.ok(online, 'the online blurb should state the roster');
  assert.deepEqual([Number(online[1]), Number(online[2])],
    [DEFAULT_SETTINGS.bots.perTeam, DEFAULT_SETTINGS.bots.perTeam],
    `the lobby says ${online[1]}v${online[2]}, but the server boots ${DEFAULT_SETTINGS.bots.perTeam} a side`);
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
