import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { NetworkClient, httpAddressBlockReason, websocketUrlOf } = require('../dist/tests/networkClient.cjs');
const { DEFAULT_WORLD_SIZE } = require('../dist/tests/sharedTypes.cjs');

test('an https page names the plain-http address it cannot open', () => {
  const message = httpAddressBlockReason('http://84.249.14.158:3333', 'https:');
  assert.ok(message, 'a plain-http address on an https page is refused');
  assert.match(message, /84\.249\.14\.158:3333/, 'the message names the address the player typed');
  assert.match(message, /https/, 'and says what the page is');

  // ws:// is the same mixed-content case; the page would rewrite it to wss and
  // the plain server would answer nothing.
  assert.ok(httpAddressBlockReason('ws://84.249.14.158:3333', 'https:'));

  // Nothing is refused when it can actually work.
  assert.equal(httpAddressBlockReason('http://84.249.14.158:3333', 'http:'), null, 'an http page can open it');
  assert.equal(httpAddressBlockReason('84.249.14.158:3333', 'https:'), null, 'a bare host is assumed to speak the page protocol');
  assert.equal(httpAddressBlockReason('https://voxel.example.com', 'https:'), null);
  assert.equal(httpAddressBlockReason('wss://voxel.example.com', 'https:'), null);
  assert.equal(httpAddressBlockReason('http://localhost:3333', 'https:'), null, 'loopback is a trustworthy origin');
  assert.equal(httpAddressBlockReason('http://127.0.0.1:3000', 'https:'), null);
  assert.equal(httpAddressBlockReason('', 'https:'), null);
  assert.equal(httpAddressBlockReason(undefined, 'https:'), null);
});

test('a pasted address becomes a WebSocket URL, never ws://http//host', () => {
  // The invite link `?server=` and the lobby field can both carry an address
  // typed or pasted with a scheme. An explicit scheme keeps its TLS choice;
  // a bare host:port speaks the page's protocol.
  assert.equal(websocketUrlOf('http://127.0.0.1:3377', 'http:'), 'ws://127.0.0.1:3377');
  assert.equal(websocketUrlOf('HTTP://127.0.0.1:3377/', 'http:'), 'ws://127.0.0.1:3377');
  assert.equal(websocketUrlOf('https://voxel.example.com', 'https:'), 'wss://voxel.example.com');
  assert.equal(websocketUrlOf('https://voxel.example.com', 'http:'), 'wss://voxel.example.com',
    'an explicit https address does not downgrade on an http page');
  assert.equal(websocketUrlOf('ws://127.0.0.1:3377', 'http:'), 'ws://127.0.0.1:3377');
  assert.equal(websocketUrlOf('wss://voxel.example.com/play', 'http:'), 'wss://voxel.example.com/play');
  assert.equal(websocketUrlOf('  127.0.0.1:3377  ', 'http:'), 'ws://127.0.0.1:3377');
  assert.equal(websocketUrlOf('127.0.0.1:3377', 'https:'), 'wss://127.0.0.1:3377');

  // The client normalizes at construction, which is the only place a server
  // address becomes the socket URL (the reported failure dialled ws://http//…).
  const client = new NetworkClient('http://127.0.0.1:3377', 'blue', 'Tester');
  assert.equal(client.serverUrl, 'ws://127.0.0.1:3377');
});

/**
 * The client is server-authoritative: unless it joins, the server sends it no
 * state (no bots on screen) and ignores its actions. Every `init` starts a NEW
 * session with a new player id and session token, so a reconnect must re-send
 * the join with the token that session issued — otherwise the player sits there
 * unnamed forever, which is exactly how Beta/online play appeared as "no bots,
 * can't dig".
 */
/**
 * Booting the arena blocks the main thread long enough for connect()'s 3.5s
 * multi-tab fallback to settle before the socket's `init` is handled. The later
 * socket is still the real session: without it the client keeps a live socket,
 * receives state, and still reports "no game server answered", which is how a
 * slow machine could never get into a match.
 */
test('a WebSocket that answers after the mesh fallback still counts as the session', (t) => {
  const sent = [];
  let socket = null;

  class LateWebSocket {
    constructor(url) {
      this.url = url;
      socket = this;
    }
    send(data) { sent.push(JSON.parse(data)); }
    close() {}
  }

  globalThis.window = { location: { protocol: 'http:', host: 'localhost:3000' } };
  globalThis.WebSocket = LateWebSocket;
  globalThis.EventSource = class { constructor() { throw new Error('no SSE needed'); } };
  globalThis.fetch = () => Promise.resolve({ ok: true });

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const client = new NetworkClient('ws://127.0.0.1:9', 'blue', 'Slowboot');
  client.connect();

  // The blocked main thread lets the mesh fallback run first.
  t.mock.timers.tick(3500);
  assert.equal(client.isConnected(), false, 'the mesh is not a server connection');

  // The socket's init is only delivered once that work is done.
  socket.onmessage({ data: JSON.stringify({ type: 'init', playerId: 'p1', sessionToken: 'tok-1' }) });
  assert.equal(client.isConnected(), true, 'the late socket is the real session');
  assert.equal(client.transport, 'websocket');
  assert.equal(sent.filter((message) => message.type === 'join').length, 1, 'the joined session is announced once');

  client.disconnect();
  t.mock.timers.reset();
});

test('a reconnect re-sends join with the new session token', async () => {
  const posted = [];
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  class FakeEventSource {
    constructor(url) {
      this.url = url;
      FakeEventSource.instance = this;
    }
    close() {}
  }

  // No WebSocket server: connect() falls through to the SSE fallback.
  class DeadWebSocket {
    constructor() {
      throw new Error('simulated: no WebSocket server');
    }
  }

  globalThis.window = { location: { protocol: 'http:', host: 'localhost:3000' } };
  globalThis.WebSocket = DeadWebSocket;
  globalThis.EventSource = FakeEventSource;
  globalThis.fetch = (_url, options) => {
    posted.push(JSON.parse(options.body));
    return Promise.resolve({ ok: true });
  };

  const client = new NetworkClient('ws://127.0.0.1:9', 'blue', 'Tester');
  client.connect();

  const stream = FakeEventSource.instance;
  assert.ok(stream, 'SSE fallback stream should be opened');

  stream.onopen();
  assert.equal(client.isConnected(), true);
  assert.equal(posted.length, 0, 'join must not be sent before the session exists');

  // First session.
  stream.onmessage({ data: JSON.stringify({ type: 'init', playerId: 'p1', sessionToken: 'tok-1' }) });
  await flush();
  assert.equal(posted.length, 1, 'join is sent exactly once for the first session');
  assert.deepEqual(posted[0], {
    token: 'tok-1',
    message: { type: 'join', team: 'blue', name: 'Tester', mapSize: DEFAULT_WORLD_SIZE },
  });

  // The stream reconnects: the server opens a new session with a new token.
  stream.onmessage({ data: JSON.stringify({ type: 'init', playerId: 'p2', sessionToken: 'tok-2' }) });
  await flush();
  assert.equal(posted.length, 2, 'the reconnected session is joined again, exactly once');
  assert.deepEqual(posted[1], {
    token: 'tok-2',
    message: { type: 'join', team: 'blue', name: 'Tester', mapSize: DEFAULT_WORLD_SIZE },
  });
  assert.notEqual(posted[0].token, posted[1].token, 'the re-join must use the new token');

  client.disconnect();
});

/**
 * The game shows "Disconnected from server. Reconnecting..." and resets its
 * join flag from the disconnect callback. When the handler was never invoked,
 * a dropped session looked like a healthy one forever.
 */
test('a dropped session notifies the game once, and a healthy one stays quiet', () => {
  const notices = [];

  class FakeEventSource {
    constructor() {
      this.readyState = 1; // OPEN
      FakeEventSource.instance = this;
    }
    close() { this.readyState = FakeEventSource.CLOSED; }
  }
  FakeEventSource.CLOSED = 2;

  class DeadWebSocket {
    constructor() {
      throw new Error('simulated: no WebSocket server');
    }
  }

  globalThis.window = {
    location: { protocol: 'http:', host: 'localhost:3000' },
    setTimeout: () => 0,
    clearTimeout: () => {},
  };
  globalThis.WebSocket = DeadWebSocket;
  globalThis.EventSource = FakeEventSource;
  globalThis.fetch = () => Promise.resolve({ ok: true });

  const client = new NetworkClient('ws://127.0.0.1:9', 'blue', 'Tester');
  client.onDisconnect(() => notices.push('disconnected'));
  client.connect();

  const stream = FakeEventSource.instance;
  stream.onopen();
  assert.equal(client.isConnected(), true);
  assert.equal(notices.length, 0, 'a healthy stream never reports a disconnect');

  // The proxy caps the response and the stream is gone. EventSource is still
  // auto-reconnecting (CONNECTING), not CLOSED: the client must close it itself
  // or the library's retry loop turns into repeated join/leave sessions.
  stream.readyState = 0; // CONNECTING
  stream.onerror();
  assert.equal(stream.readyState, FakeEventSource.CLOSED, 'the client closed the stream');
  assert.equal(notices.length, 1, 'the game hears about the dropped session');
  assert.equal(client.isConnected(), false);

  // A second error from the dead stream must not queue the message again.
  stream.onerror();
  assert.equal(notices.length, 1, 'the loss is reported exactly once');

  client.disconnect();
});

/**
 * The SSE stream can be open before its init arrives. A latency probe sent in
 * that gap is disposable: queueing it would flush a timestamp from before the
 * session existed and count the init wait as network latency.
 */
test('a latency probe before SSE init is dropped, not queued', async () => {
  const posted = [];
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  class FakeEventSource {
    static CLOSED = 2;
    constructor() {
      this.readyState = 1; // OPEN
      FakeEventSource.instance = this;
    }
    close() { this.readyState = FakeEventSource.CLOSED; }
  }

  globalThis.window = {
    location: { protocol: 'http:', host: 'localhost:3000' },
    setTimeout,
    clearTimeout,
  };
  globalThis.WebSocket = class { constructor() { throw new Error('no socket'); } };
  globalThis.EventSource = FakeEventSource;
  globalThis.fetch = (_url, options) => {
    posted.push(JSON.parse(options.body));
    return Promise.resolve({ ok: true });
  };

  const client = new NetworkClient('ws://127.0.0.1:9', 'blue', 'Tester');
  let pong = null;
  client.onMessage('pong', (message) => { pong = message; });
  client.connectSSE();
  const stream = FakeEventSource.instance;
  stream.onopen();
  assert.equal(client.isConnected(), true, 'the stream is open before init');

  client.ping(111);
  await flush();
  assert.equal(posted.filter((post) => post.message.type === 'ping').length, 0,
    'a probe with no session token must not be sent or queued');

  stream.onmessage({ data: JSON.stringify({ type: 'init', playerId: 'p1', sessionToken: 'tok-1' }) });
  client.ping(222);
  await flush();
  const pings = posted.filter((post) => post.message.type === 'ping');
  assert.equal(pings.length, 1, 'the pre-init probe was not flushed with the join');
  assert.equal(pings[0].message.t, 222);
  assert.equal(pings[0].token, 'tok-1');

  stream.onmessage({ data: JSON.stringify({ type: 'pong', t: 222 }) });
  assert.deepEqual(pong, { type: 'pong', t: 222 }, 'the pong arrives through the SSE onmessage path');

  client.disconnect();
});

/**
 * Leaving online play (or being kicked) closes the socket on purpose. The old
 * socket's queued close event and any fallback timer from that connection must
 * stay inert: otherwise the game shows "Disconnected from server. Reconnecting..."
 * and an SSE stream re-joins a session the player just ended.
 */
test('an intentional disconnect stays silent and never revives a session', () => {
  const notices = [];
  let fallbackStreams = 0;

  class FakeWebSocket {
    static OPEN = 1;
    constructor(url) {
      this.url = url;
      this.readyState = FakeWebSocket.OPEN;
      FakeWebSocket.instance = this;
    }
    close() { this.readyState = 3; }
  }

  class FakeEventSource {
    constructor() {
      fallbackStreams++;
      FakeEventSource.instance = this;
    }
    close() {}
  }

  globalThis.window = {
    location: { protocol: 'http:', host: 'localhost:3000' },
    setTimeout,
    clearTimeout,
  };
  globalThis.WebSocket = FakeWebSocket;
  globalThis.EventSource = FakeEventSource;
  globalThis.fetch = () => Promise.resolve({ ok: true });

  const client = new NetworkClient('ws://127.0.0.1:9', 'blue', 'Tester');
  client.onDisconnect(() => notices.push('disconnected'));
  client.connect();

  const socket = FakeWebSocket.instance;
  assert.ok(socket, 'the WebSocket transport is opened first');
  socket.onopen?.();
  socket.onmessage({ data: JSON.stringify({ type: 'init', playerId: 'p1', sessionToken: 'tok-1' }) });
  assert.equal(client.isConnected(), true);

  // The player leaves while a close event is still queued for the old socket.
  const queuedClose = socket.onclose;
  client.disconnect();
  assert.equal(client.isConnected(), false);

  queuedClose();
  assert.equal(notices.length, 0, 'leaving on purpose must not report a lost session');

  // The 10s WebSocket timeout from that connection can still fire afterwards;
  // it calls connectSSE, which must refuse to reopen an ended session.
  client.connectSSE();
  assert.equal(fallbackStreams, 0, 'an ended session must not reopen over SSE');
});

/**
 * Booting the arena blocks the main thread for ~50s, so connect()'s 10s
 * fallback timer runs late with the WebSocket handshake still CONNECTING. The
 * stream it used to open there registered a second server player beside the
 * socket that connected a moment later: the roster counted one human twice and
 * the HUD could read "HTTP SSE" while the socket was carrying the session.
 * A handshake in progress is not a dead socket.
 */
test('a WebSocket still handshaking never opens the SSE fallback', (t) => {
  let streams = 0;

  class SlowWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    constructor(url) {
      this.url = url;
      this.readyState = SlowWebSocket.CONNECTING;
      SlowWebSocket.instance = this;
    }
    send() {}
    close() { this.readyState = 3; }
  }

  globalThis.window = {
    location: { protocol: 'http:', host: 'localhost:3000' },
    setTimeout,
    clearTimeout,
  };
  globalThis.WebSocket = SlowWebSocket;
  globalThis.EventSource = class {
    constructor() { streams++; }
    close() {}
  };
  globalThis.fetch = () => Promise.resolve({ ok: true });

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const client = new NetworkClient('ws://127.0.0.1:9', 'blue', 'Boot');
  void client.connect();

  // 10s, 20s, 30s of a handshake that has not finished: still no stream.
  t.mock.timers.tick(10000);
  t.mock.timers.tick(10000);
  t.mock.timers.tick(10000);
  assert.equal(streams, 0, 'a CONNECTING socket must not be treated as down');

  const socket = SlowWebSocket.instance;
  socket.readyState = SlowWebSocket.OPEN;
  socket.onopen?.();
  socket.onmessage({ data: JSON.stringify({ type: 'init', playerId: 'p1', sessionToken: 'tok-1' }) });
  assert.equal(client.getTransport(), 'WebSocket');
  assert.equal(client.isConnected(), true);
  assert.equal(streams, 0, 'the socket owns the session and needs no fallback');

  client.disconnect();
  t.mock.timers.reset();
});

/**
 * A handshake that never completes must still end in the fallback, or a
 * restrictive network would leave the client waiting forever. The socket is
 * closed first, so the stream cannot become a second session beside it.
 */
test('a handshake that never completes is closed before the fallback opens', (t) => {
  let streams = 0;

  class StuckWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    constructor() {
      this.readyState = StuckWebSocket.CONNECTING;
      StuckWebSocket.instance = this;
    }
    send() {}
    close() { this.readyState = 3; }
  }

  globalThis.window = {
    location: { protocol: 'http:', host: 'localhost:3000' },
    setTimeout,
    clearTimeout,
  };
  globalThis.WebSocket = StuckWebSocket;
  globalThis.EventSource = class {
    constructor() { streams++; }
    close() {}
  };
  globalThis.fetch = () => Promise.resolve({ ok: true });

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const client = new NetworkClient('ws://127.0.0.1:9', 'blue', 'Stuck');
  void client.connect();

  for (let i = 0; i < 3; i++) t.mock.timers.tick(10000);
  assert.equal(streams, 0, 'three polls of a pending handshake are still not a failure');

  t.mock.timers.tick(10000);
  assert.equal(StuckWebSocket.instance.readyState, 3, 'the dead handshake is closed, not left open');
  assert.equal(streams, 1, 'the fallback stream takes over once the socket is down');

  client.disconnect();
  t.mock.timers.reset();
});

/**
 * The server counts one player per stream. A stream the socket supersedes must
 * be closed, or the same human holds two roster slots.
 */
test('a socket that takes over closes the fallback stream', () => {
  let closedStreams = 0;
  let socketUp = false;
  const socketSent = [];

  class FlakyWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    constructor(url) {
      if (!socketUp) throw new Error('simulated: no WebSocket server');
      this.url = url;
      this.readyState = FlakyWebSocket.OPEN;
      FlakyWebSocket.instance = this;
    }
    send(data) { socketSent.push(JSON.parse(data)); }
    close() { this.readyState = 3; }
  }

  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      FakeEventSource.instance = this;
    }
    close() { closedStreams++; this.readyState = 2; }
  }

  globalThis.window = {
    location: { protocol: 'http:', host: 'localhost:3000' },
    setTimeout,
    clearTimeout,
  };
  globalThis.WebSocket = FlakyWebSocket;
  globalThis.EventSource = FakeEventSource;
  globalThis.fetch = () => Promise.resolve({ ok: true });

  const client = new NetworkClient('ws://127.0.0.1:9', 'blue', 'Tester');
  void client.connect();

  const stream = FakeEventSource.instance;
  assert.ok(stream, 'with no socket at all the fallback stream opens');
  stream.onopen();
  stream.onmessage({ data: JSON.stringify({ type: 'init', playerId: 'sse-1', sessionToken: 'tok-sse' }) });
  assert.equal(client.getTransport(), 'HTTP SSE');

  // The socket comes back, which is the reconnect path sse.onerror uses.
  socketUp = true;
  void client.connect();
  const socket = FlakyWebSocket.instance;
  socket.onopen();
  socket.onmessage({ data: JSON.stringify({ type: 'init', playerId: 'ws-1', sessionToken: 'tok-ws' }) });

  assert.equal(closedStreams, 1, 'the superseded stream is closed, not left beside the socket');
  assert.equal(client.getTransport(), 'WebSocket', 'the HUD reports the socket');
  assert.equal(client.isConnected(), true);
  assert.equal(socketSent.filter((message) => message.type === 'join').length, 1, 'the socket session joins once');

  client.disconnect();
});

/**
 * When neither transport opens, connect() settles on the local mesh after
 * 3.5s. Leaving before then must cancel that timer too, otherwise the game is
 * told it connected after the player already quit.
 */
test('an intentional disconnect cancels the pending connect fallback', async () => {
  let connected = 0;

  class DeadWebSocket {
    constructor() {
      throw new Error('simulated: no WebSocket server');
    }
  }

  class SilentEventSource {
    constructor() { this.readyState = 0; } // CONNECTING — never opens
    close() {}
  }

  globalThis.window = {
    location: { protocol: 'http:', host: 'localhost:3000' },
    setTimeout,
    clearTimeout,
  };
  globalThis.WebSocket = DeadWebSocket;
  globalThis.EventSource = SilentEventSource;
  globalThis.fetch = () => Promise.resolve({ ok: true });

  const client = new NetworkClient('ws://127.0.0.1:9', 'blue', 'Tester');
  client.onConnect(() => connected++);
  client.connect();
  client.disconnect();

  await new Promise((resolve) => setTimeout(resolve, 3700));
  assert.equal(connected, 0, 'an ended session must not report a connection');
  assert.equal(client.isConnected(), false);
  assert.equal(client.transport, 'connecting');
});

test('a mirrored peer shot carries the weapon that fired it', () => {
  const client = new NetworkClient('http://127.0.0.1:3377', 'blue', 'Tester');
  const posted = [];
  client.channel = { postMessage: (msg) => posted.push(msg) };
  client.sendShoot({ x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }, undefined, 10, 'smg');
  assert.equal(posted.length, 1);
  assert.equal(posted[0].type, 'peer_shot');
  assert.equal(posted[0].weapon, 'smg');
});


test('actions queued before SSE init are sent after the join', async () => {
  const posted = [];
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  class FakeEventSource {
    constructor() { FakeEventSource.instance = this; }
    close() {}
  }
  class DeadWebSocket {
    constructor() { throw new Error('simulated: no WebSocket server'); }
  }
  globalThis.window = { location: { protocol: 'http:', host: 'localhost:3000' } };
  globalThis.WebSocket = DeadWebSocket;
  globalThis.EventSource = FakeEventSource;
  globalThis.fetch = (_url, options) => {
    posted.push(JSON.parse(options.body));
    return Promise.resolve({ ok: true });
  };

  const client = new NetworkClient('ws://127.0.0.1:9', 'blue', 'Queued');
  client.connect();
  const stream = FakeEventSource.instance;
  stream.onopen();

  // The stream is open but init has not landed. A build must not be replayed
  // before the join, or the server drops it as an unjoined action.
  client.send({ type: 'build', position: { x: 1, y: 2, z: 3 } });
  stream.onmessage({ data: JSON.stringify({ type: 'init', playerId: 'p1', sessionToken: 'tok-1' }) });
  await flush();

  assert.equal(posted.length, 2, 'both messages were posted');
  assert.equal(posted[0].message.type, 'join', 'join goes first');
  assert.equal(posted[1].message.type, 'build', 'the queued action follows');
  assert.equal(posted[1].token, 'tok-1', 'the action uses the new session token');

  client.disconnect();
});

/**
 * The HTTP fallback fires one POST per action. Firing them side by side let a
 * slow POST overtake a fast one, so a build could land after the shot that
 * followed it. Each POST now waits behind the one before it.
 */
test('fallback HTTP actions are posted one at a time, in send order', async () => {
  const started = [];
  const pending = [];
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  class FakeEventSource {
    constructor() { FakeEventSource.instance = this; }
    close() {}
  }
  class DeadWebSocket {
    constructor() { throw new Error('simulated: no WebSocket server'); }
  }
  globalThis.window = { location: { protocol: 'http:', host: 'localhost:3000' } };
  globalThis.WebSocket = DeadWebSocket;
  globalThis.EventSource = FakeEventSource;
  globalThis.fetch = (_url, options) => {
    started.push(JSON.parse(options.body).message.type);
    return new Promise((resolve) => pending.push(() => resolve({ ok: true, status: 200 })));
  };

  const client = new NetworkClient('ws://127.0.0.1:9', 'blue', 'Ordered');
  client.connect();
  const stream = FakeEventSource.instance;
  stream.onopen();
  stream.onmessage({ data: JSON.stringify({ type: 'init', playerId: 'p1', sessionToken: 'tok-1' }) });

  await flush();
  assert.deepEqual(started, ['join'], 'the join is the first post');
  pending.shift()();

  client.send({ type: 'build', position: { x: 1, y: 2, z: 3 } });
  client.send({ type: 'reload' });
  client.send({ type: 'pickupFlag' });

  await flush();
  assert.deepEqual(started, ['join', 'build'],
    'only the build is in flight; the actions behind it have not started');
  pending.shift()();

  await flush();
  assert.deepEqual(started, ['join', 'build', 'reload'],
    'the reload follows the build that was sent before it');
  pending.shift()();

  await flush();
  assert.deepEqual(started, ['join', 'build', 'reload', 'pickupFlag'],
    'every action arrives in the order the game sent it');

  // Release the last post so nothing is left pending for the next test.
  pending.shift()?.();
  await flush();
  client.disconnect();
});

/**
 * The game sends input at 20 Hz. A server that answers each POST slowly made
 * the fallback chain grow without limit, so the player's moves ran minutes
 * behind. The waiting list is now capped: stale input is folded into the newest
 * copy, while a real action keeps its place.
 */
test('a slow fallback server never grows the send queue without limit', async () => {
  const started = [];
  const pending = [];
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  class FakeEventSource {
    constructor() { FakeEventSource.instance = this; }
    close() {}
  }
  class DeadWebSocket {
    constructor() { throw new Error('simulated: no WebSocket server'); }
  }
  globalThis.window = { location: { protocol: 'http:', host: 'localhost:3000' } };
  globalThis.WebSocket = DeadWebSocket;
  globalThis.EventSource = FakeEventSource;
  globalThis.fetch = (_url, options) => {
    started.push(JSON.parse(options.body));
    return new Promise((resolve) => pending.push(() => resolve({ ok: true, status: 200 })));
  };

  const client = new NetworkClient('ws://127.0.0.1:9', 'blue', 'Slow');
  client.connect();
  const stream = FakeEventSource.instance;
  stream.onopen();
  stream.onmessage({ data: JSON.stringify({ type: 'init', playerId: 'p1', sessionToken: 'tok-1' }) });
  await flush();
  assert.deepEqual(started.map((post) => post.message.type), ['join'], 'the join is in flight');

  // The slow join holds every action behind it: 100 input frames and a build.
  for (let seq = 0; seq < 100; seq++) client.send({ type: 'playerInput', input: { seq } });
  client.send({ type: 'build', position: { x: 1, y: 2, z: 3 } });

  pending.shift()();
  await flush();
  while (pending.length > 0) {
    pending.shift()();
    await flush();
  }

  const types = started.map((post) => post.message.type);
  assert.deepEqual(types, ['join', 'playerInput', 'build'],
    'the 100 input frames fold into one, and the action still follows them');
  assert.equal(started[1].message.input.seq, 99, 'the newest input frame is the one that survives');
  assert.equal(started[1].token, 'tok-1', 'the folded input keeps the session token');

  client.disconnect();
});

/**
 * A failed fallback POST used to end in console.warn only: the action was gone
 * and the player never heard about it. The game now gets a report once per
 * failure streak, and a later success re-arms it.
 */
test('a failed fallback action is reported, and a success re-arms the report', async () => {
  const reports = [];
  const started = [];
  const answers = [false, true, false, false];
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  class FakeEventSource {
    constructor() { FakeEventSource.instance = this; }
    close() {}
  }
  class DeadWebSocket {
    constructor() { throw new Error('simulated: no WebSocket server'); }
  }
  globalThis.window = { location: { protocol: 'http:', host: 'localhost:3000' } };
  globalThis.WebSocket = DeadWebSocket;
  globalThis.EventSource = FakeEventSource;
  globalThis.fetch = (_url, options) => {
    started.push(JSON.parse(options.body).message.type);
    const ok = answers.shift() === true;
    return Promise.resolve({ ok, status: ok ? 200 : 503 });
  };

  const client = new NetworkClient('ws://127.0.0.1:9', 'blue', 'Reporter');
  client.onSendError((message) => reports.push(message.type));
  client.connect();
  const stream = FakeEventSource.instance;
  stream.onopen();
  stream.onmessage({ data: JSON.stringify({ type: 'init', playerId: 'p1', sessionToken: 'tok-1' }) });
  await flush();

  // The join failed, so the game hears about it.
  assert.deepEqual(reports, ['join'], 'a lost join is reported');

  // A delivered action re-arms the report.
  client.send({ type: 'build', position: { x: 1, y: 2, z: 3 } });
  await flush();
  assert.deepEqual(reports, ['join'], 'a success adds no report');

  // Two failures in a row are one lost action streak: one report, not one per
  // frame. Both actions are still attempted, in order.
  client.send({ type: 'reload' });
  await flush();
  client.send({ type: 'pickupFlag' });
  await flush();

  assert.deepEqual(reports, ['join', 'reload'], 'the first failure of the streak is reported once');
  assert.deepEqual(started, ['join', 'build', 'reload', 'pickupFlag'],
    'a failed post does not drop the actions behind it');

  client.disconnect();
});
