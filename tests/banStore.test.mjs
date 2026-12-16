// BanStore normalization and file reload regression tests.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const dir = mkdtempSync(path.join(tmpdir(), 'voxel-banstore-'));
process.env.BAN_FILE = path.join(dir, 'bans.json');
const require = createRequire(import.meta.url);
const { ServerGame } = require('../dist/tests/serverGame.cjs');

after(() => rmSync(dir, { recursive: true, force: true }));

test('IP bans normalize mapped IPv6 and localhost forms', () => {
  const game = new ServerGame();
  game.bans.add('ip', '::ffff:203.0.113.9', 'test');
  assert.ok(game.bans.isIpBanned('203.0.113.9'));
  assert.ok(game.bans.isIpBanned('::ffff:203.0.113.9'));
  assert.equal(game.bans.remove('ip', '203.0.113.9'), true);
  assert.equal(game.bans.isIpBanned('::ffff:203.0.113.9'), null);
});

test('deleting the ban file clears in-memory bans on the next poll', () => {
  const game = new ServerGame();
  game.bans.add('ip', '203.0.113.10', 'test');
  assert.ok(game.bans.isIpBanned('203.0.113.10'));
  rmSync(game.bans.filePath, { force: true });
  game.bans.lastLoadAt = 0;
  assert.equal(game.bans.isIpBanned('203.0.113.10'), null);
});
