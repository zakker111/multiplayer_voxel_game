// Compressed static responses (run: node --test tests/*.test.mjs)
//
// The server answers text assets with a precompressed copy. What matters at the
// edge is which encoding a request may be given: a browser that refuses gzip
// (`gzip;q=0`) must not receive it, and `*` must be honoured when the coding is
// not named. The old word-boundary test matched the token inside `gzip;q=0`.
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
const require = createRequire(import.meta.url);
const { encodedStatic } = require('../dist/tests/compression.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxel-compress-'));
const bigPath = path.join(dir, 'bundle.js');
const smallPath = path.join(dir, 'tiny.js');
const mapPath = path.join(dir, 'bundle.js.map');
const source = 'console.log("voxel");\n'.repeat(120);
fs.writeFileSync(bigPath, source);
fs.writeFileSync(smallPath, 'x');
fs.writeFileSync(mapPath, source);

test('an encoding is only used when the request accepted it', () => {
  assert.strictEqual(encodedStatic(bigPath, ''), null, 'no Accept-Encoding');
  assert.strictEqual(encodedStatic(bigPath, 'identity'), null);

  const gzip = encodedStatic(bigPath, 'gzip');
  assert.strictEqual(gzip.encoding, 'gzip');
  assert.strictEqual(gunzipSync(gzip.body).toString(), source, 'the body is the file');

  const br = encodedStatic(bigPath, 'gzip, deflate, br');
  assert.strictEqual(br.encoding, 'br', 'brotli wins when both are offered');
  assert.strictEqual(brotliDecompressSync(br.body).toString(), source);
  assert.notStrictEqual(br.etag, gzip.etag, 'the two representations keep separate ETags');
});

test('q=0 is a refusal, not a mention', () => {
  assert.strictEqual(encodedStatic(bigPath, 'gzip;q=0'), null, 'gzip was refused');
  assert.strictEqual(encodedStatic(bigPath, 'br;q=0'), null, 'br was refused');
  assert.strictEqual(encodedStatic(bigPath, 'gzip;q=0, br').encoding, 'br');
  assert.strictEqual(encodedStatic(bigPath, 'br;q=0, gzip').encoding, 'gzip');
  assert.strictEqual(encodedStatic(bigPath, '*;q=0.5').encoding, 'br', 'wildcard covers br');
  assert.strictEqual(encodedStatic(bigPath, '*;q=0'), null, 'wildcard refusal covers everything');
});

test('files the build does not need compressed are left alone', () => {
  assert.strictEqual(encodedStatic(smallPath, 'gzip'), null, 'under the 1 KiB floor');
  assert.strictEqual(encodedStatic(mapPath, 'gzip'), null, 'source maps are not text the client needs');
});

test('a rewritten file is recompressed, not served from the old cache', () => {
  const filePath = path.join(dir, 'shell.html');
  fs.writeFileSync(filePath, `<p>${'a'.repeat(1500)}</p>`);
  const first = encodedStatic(filePath, 'gzip');
  const replacement = `<p>${'b'.repeat(1500)}</p>`;
  fs.writeFileSync(filePath, replacement);
  fs.utimesSync(filePath, new Date(), new Date(Date.now() + 2000));
  const second = encodedStatic(filePath, 'gzip');
  assert.strictEqual(gunzipSync(second.body).toString(), replacement);
  assert.notStrictEqual(second.etag, first.etag);
});

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
