// An idle tab holds a session, not a seat. Opening /api/game/events registers a
// player object so the stream can carry its token, but until that client sends
// `join` the match must not count it: /api/status used to report `humans: 1,
// blue: 13, total: 25` for a browser tab that had only connected (and the lobby
// then showed a phantom player). These cases read the real endpoint before and
// after a join.
//
// `npm run pretest` bundles dist/tests/server.cjs for this file.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const BOTS_PER_TEAM = 2;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

let server;
let base;
let output = '';

before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [path.join(root, 'dist/tests/server.cjs')], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      NODE_ENV: 'production',
      SERVER_BOT_COUNT: String(BOTS_PER_TEAM),
      MOVE_VALIDATION: 'off',
      WORKSHOP_INCOME_PER_SECOND: '0',
      OPEN_BROWSER: '0',
      LOG_FILE: '',
      MAX_PLAYERS: '12',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (chunk) => { output = (output + String(chunk)).slice(-8000); });
  server.stderr.on('data', (chunk) => { output = (output + String(chunk)).slice(-8000); });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`server exited early (${server.exitCode})\n${output}`);
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    await sleep(100);
  }
  throw new Error(`server did not answer /api/health\n${output}`);
});

after(() => { server?.kill(); });

const roster = async () => (await fetch(`${base}/api/status`).then((res) => res.json())).roster;

/** Open the SSE stream and read its `init` payload; the caller closes it. */
async function openSession() {
  const controller = new AbortController();
  const res = await fetch(`${base}/api/game/events`, {
    headers: { Accept: 'text/event-stream' },
    signal: controller.signal,
  });
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let init = null;
  const deadline = Date.now() + 5000;
  while (!init && Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    for (const line of buffer.split('\n')) {
      if (!line.startsWith('data:')) continue;
      try {
        const message = JSON.parse(line.slice(5).trim());
        if (message.type === 'init') init = message;
      } catch { /* partial frame */ }
    }
  }
  assert.ok(init?.sessionToken, 'the stream must issue a session token');
  return { init, close: () => controller.abort() };
}

test('a connected stream that has not joined is not in the roster', async () => {
  const beforeConnect = await roster();
  assert.deepEqual(beforeConnect, {
    red: BOTS_PER_TEAM,
    blue: BOTS_PER_TEAM,
    total: BOTS_PER_TEAM * 2,
    humans: 0,
    bots: BOTS_PER_TEAM * 2,
  });

  const session = await openSession();
  try {
    // The session exists, holds a token, and even opened the stream: the roster
    // must still read exactly the bots.
    assert.ok(session.init.sessionToken);
    await sleep(300);
    assert.deepEqual(await roster(), beforeConnect, 'an idle stream must not add a human or a body to a team');
  } finally {
    session.close();
  }

  // Closing the tab gives the session back and the roster is unchanged.
  await sleep(500);
  assert.deepEqual(await roster(), beforeConnect);
});

test('joining adds exactly one human and retires one bot on that team', async () => {
  const baseline = await roster();
  const session = await openSession();
  assert.ok(session.init.sessionToken);

  const post = (body) => fetch(`${base}/api/game/message`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const res = await post({ token: session.init.sessionToken, message: { type: 'join', team: 'blue' } });
  assert.equal(res.status, 200);
  await sleep(400);

  const joined = await roster();
  assert.deepEqual(joined, {
    red: BOTS_PER_TEAM,
    blue: BOTS_PER_TEAM,
    total: BOTS_PER_TEAM * 2,
    humans: 1,
    bots: BOTS_PER_TEAM * 2 - 1,
  }, 'the human replaces a bot on its own team, so the side keeps its size');
  assert.notDeepEqual(joined, baseline);

  session.close();
  await sleep(600);
  // Leaving backs a bot into the vacated slot: back to the starting roster.
  assert.deepEqual(await roster(), {
    red: BOTS_PER_TEAM,
    blue: BOTS_PER_TEAM,
    total: BOTS_PER_TEAM * 2,
    humans: 0,
    bots: BOTS_PER_TEAM * 2,
  });
});
