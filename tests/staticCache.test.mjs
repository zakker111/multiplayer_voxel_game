// Production static cache headers (run: node --test tests/*.test.mjs)
//
// Vite fingerprints dist/assets, so those URLs never change meaning and a browser
// may keep them for a year. The shell must revalidate instead, or a deploy stays
// hidden behind the shell the browser already had.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { cacheControlFor } = require('../dist/tests/staticCache.cjs');

const IMMUTABLE = 'public, max-age=31536000, immutable';

test('fingerprinted assets are immutable for a year', () => {
  assert.equal(cacheControlFor('/srv/app/dist/assets/index-0l-PofK9.js'), IMMUTABLE);
  assert.equal(cacheControlFor('/srv/app/dist/assets/three-EvoEqNQi.js'), IMMUTABLE);
  assert.equal(cacheControlFor('C:\\app\\dist\\assets\\index-abc123.js'), IMMUTABLE);
});

test('the shell and unhashed files revalidate', () => {
  assert.equal(cacheControlFor('/srv/app/dist/index.html'), 'no-cache');
  assert.equal(cacheControlFor('/srv/app/dist/favicon.ico'), 'no-cache');
  assert.equal(cacheControlFor('/srv/app/dist/assets-backup/index.js'), 'no-cache');
});
