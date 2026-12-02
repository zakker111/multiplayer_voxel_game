// Transport limits (run: node --test tests/*.test.mjs)
//
// The WebSocket path registers a player per socket and feeds every frame into
// the 20Hz loop, so it needs the same bounds the SSE fallback already has: a
// connection cap (global and per IP) and a per-socket message budget. The HTTP
// fallback has no socket to bind that budget to, so it spends one per session.
import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { TokenBucket, ConnectionLimiter, ConnectionRateWindow, SessionRateLimiter, connectRateMax, transportCaps } = require('../dist/tests/limits.cjs');

test('transport caps are sized from the seats, not picked flat', () => {
  // 12 seats, no overrides: the lobby plus two, and one more than the lobby per
  // address. Both transports, because either can be the one a client uses.
  assert.deepStrictEqual(transportCaps(12, {}), {
    seats: 12,
    sseTotal: 14,
    ssePerIp: 13,
    wsTotal: 14,
    wsPerIp: 13,
  });

  // A smaller server shrinks with it: 6 seats (the dev server) fits six people.
  const six = transportCaps(6, {});
  assert.deepStrictEqual([six.sseTotal, six.ssePerIp, six.wsTotal, six.wsPerIp], [8, 7, 8, 7]);

  // Every seat must be able to connect, twice over for a reload, or the caps
  // would refuse a player who is legitimately connected.
  for (const seats of [1, 2, 6, 12, 32, 64]) {
    const caps = transportCaps(seats, {});
    assert.ok(caps.sseTotal >= caps.seats + 2, `${seats} seats: SSE total ${caps.sseTotal}`);
    assert.ok(caps.wsTotal >= caps.seats + 2, `${seats} seats: WS total ${caps.wsTotal}`);
    assert.ok(caps.ssePerIp >= caps.seats + 1 && caps.wsPerIp >= caps.seats + 1,
      `${seats} seats: a whole lobby on one address, plus one reconnect (SSE ${caps.ssePerIp}, WS ${caps.wsPerIp})`);
  }

  // Explicit env settings still win, one for one. A per-IP default is derived
  // from the seats, not from whatever total the environment asked for.
  const override = transportCaps(12, { SSE_MAX_SESSIONS: '40', WS_MAX_PER_IP: '20' });
  assert.equal(override.sseTotal, 40);
  assert.equal(override.ssePerIp, 13);
  assert.equal(override.wsPerIp, 20);
  assert.equal(override.wsTotal, 14);
});

test('a full lobby, and its reconnects, fit inside the caps', () => {
  for (const seats of [2, 6, 12, 32]) {
    const caps = transportCaps(seats, {});
    const sockets = new ConnectionLimiter(caps.wsTotal, caps.wsPerIp);

    // Every seat connected, each player on their own address.
    for (let i = 0; i < seats; i++) assert.ok(sockets.tryAdd(`player-${i}`), `${seats} seats: player ${i} refused`);

    // A reload: the tab comes back before the server has torn the old socket
    // down, and one more attempt lands while that one closes.
    assert.ok(sockets.tryAdd('reloading-player'), `${seats} seats: the reloading tab was refused`);
    assert.ok(sockets.tryAdd('another-reload'), `${seats} seats: the second reload was refused`);

    // And the ceiling is still a ceiling: filling past it is refused, and the
    // count never overshoots it.
    assert.ok(sockets.total >= seats + 2, `${seats} seats: only ${sockets.total} connections fit`);
    let refused = false;
    for (let i = 0; i < caps.wsTotal + 4 && !refused; i++) refused = !sockets.tryAdd(`extra-${i}`);
    assert.ok(refused, `${seats} seats: the cap never refused anyone`);
    assert.ok(sockets.total <= caps.wsTotal, `${seats} seats: ${sockets.total} open, cap ${caps.wsTotal}`);
  }
});

test('a lobby behind one NAT can join, and reconnect after a restart', () => {
  const caps = transportCaps(12, {});
  const nat = new ConnectionLimiter(caps.wsTotal, caps.wsPerIp);
  for (let i = 0; i < 12; i++) assert.ok(nat.tryAdd('203.0.113.7'), `NAT lobby: socket ${i} refused`);
  assert.ok(nat.tryAdd('203.0.113.7'), 'NAT lobby: the reconnect was refused');
  assert.strictEqual(nat.tryAdd('203.0.113.7'), false, 'the per-IP cap still holds');

  // A restart is a fresh process, so all twelve reconnect from zero.
  const restarted = new ConnectionLimiter(caps.wsTotal, caps.wsPerIp);
  for (let i = 0; i < 12; i++) assert.ok(restarted.tryAdd('203.0.113.7'), `restart: reconnect ${i} refused`);
});

test('the shared connection window lets a whole lobby on one address through', () => {
  const max = connectRateMax(12);
  assert.equal(max, 14);
  assert.ok(max > 10, 'the old flat ten refused the eleventh player of a twelve-seat lobby');

  const window = new ConnectionRateWindow(max, 10_000);
  for (let i = 0; i < 12; i++) assert.ok(window.tryAdd('203.0.113.7', 0), `join ${i} refused`);
  assert.ok(window.tryAdd('203.0.113.7', 0), 'one retry fits');
  assert.ok(window.tryAdd('203.0.113.7', 0), 'a second retry fits');
  assert.strictEqual(window.tryAdd('203.0.113.7', 0), false, 'the window still closes');
  assert.ok(window.tryAdd('203.0.113.7', 10_000), 'the window slides open again');

  // Seats drive it, with the old flat ten as the floor for tiny servers.
  assert.equal(connectRateMax(2), 10);
  assert.equal(connectRateMax(64), 66);
});

test('a burst is allowed, then the sustained rate applies', () => {
  const bucket = new TokenBucket(10, 5, 0); // 10/s, burst 5
  for (let i = 0; i < 5; i++) assert.ok(bucket.tryConsume(0), `burst frame ${i}`);
  assert.strictEqual(bucket.tryConsume(0), false, 'burst exhausted within the same instant');
  assert.ok(bucket.tryConsume(100), 'one token is back after 100ms at 10/s');
});

test('sustained spam is capped to the rate', () => {
  const bucket = new TokenBucket(20, 30, 0);
  let allowed = 0;
  for (let ms = 0; ms < 1000; ms++) if (bucket.tryConsume(ms)) allowed++;

  assert.ok(allowed <= 30 + 20, `allowed ${allowed} of 1000 frames in one second`);
  assert.ok(allowed >= 25, `a normal 20Hz client must still fit (got ${allowed})`);
});

test('idle time never banks more than the burst', () => {
  const bucket = new TokenBucket(10, 5, 0);
  bucket.tryConsume(0);

  let allowed = 0;
  for (let i = 0; i < 100; i++) if (bucket.tryConsume(60_000)) allowed++;

  assert.strictEqual(allowed, 5, 'a long idle refills only up to the burst');
});

test('each socket gets its own budget', () => {
  const noisy = new TokenBucket(10, 2, 0);
  const quiet = new TokenBucket(10, 2, 0);

  noisy.tryConsume(0);
  noisy.tryConsume(0);
  assert.strictEqual(noisy.tryConsume(0), false);

  assert.ok(quiet.tryConsume(0), 'one client exhausting its budget must not affect another');
});

test('a session spends its own budget, starting from a full burst', () => {
  const limiter = new SessionRateLimiter(10, 3, 60_000);
  for (let i = 0; i < 3; i++) assert.ok(limiter.tryConsume('session-a', 0), `burst message ${i}`);

  assert.strictEqual(limiter.tryConsume('session-a', 0), false, 'the burst is exhausted');
  assert.ok(limiter.tryConsume('session-b', 0), 'another session is unaffected');
});

test('a session bucket refills at the sustained rate', () => {
  const limiter = new SessionRateLimiter(20, 1, 60_000);
  assert.ok(limiter.tryConsume('session-a', 0));
  assert.strictEqual(limiter.tryConsume('session-a', 0), false);
  assert.strictEqual(limiter.tryConsume('session-a', 40), false, '40ms is not a token yet');
  assert.ok(limiter.tryConsume('session-a', 120), 'the 20/s refill has landed');
});

test('an idle session loses its bucket when a new one arrives', () => {
  const limiter = new SessionRateLimiter(10, 2, 1000);
  limiter.tryConsume('old', 0);
  assert.strictEqual(limiter.size, 1);

  limiter.tryConsume('fresh', 1000);
  assert.strictEqual(limiter.size, 1, 'the bucket idle for the whole window is dropped');
});

test('a session still in use keeps its bucket', () => {
  const limiter = new SessionRateLimiter(10, 2, 1000);
  limiter.tryConsume('a', 0);
  limiter.tryConsume('b', 900);
  limiter.tryConsume('c', 950);

  assert.strictEqual(limiter.size, 3, 'only sessions idle past the window are pruned');
});

test('per-IP cap refuses the extra connection', () => {
  const limiter = new ConnectionLimiter(10, 2);
  assert.ok(limiter.tryAdd('1.1.1.1'));
  assert.ok(limiter.tryAdd('1.1.1.1'));

  assert.strictEqual(limiter.canAccept('1.1.1.1'), false, 'third socket from the same IP is refused');
  assert.ok(limiter.canAccept('2.2.2.2'), 'other clients are unaffected');
});

test('the global cap applies across IPs', () => {
  const limiter = new ConnectionLimiter(3, 10);
  assert.ok(limiter.tryAdd('a'));
  assert.ok(limiter.tryAdd('b'));
  assert.ok(limiter.tryAdd('c'));

  assert.strictEqual(limiter.canAccept('d'), false, 'global ceiling reached');
  limiter.remove('b');
  assert.ok(limiter.canAccept('d'), 'a freed slot is reusable');
});

test('a refused connection never takes a slot', () => {
  const limiter = new ConnectionLimiter(1, 1);
  assert.ok(limiter.tryAdd('a'));

  assert.strictEqual(limiter.tryAdd('b'), false, 'global cap is full');
  assert.strictEqual(limiter.total, 1, 'the refusal did not count');
  assert.strictEqual(limiter.countFor('b'), 0);

  limiter.remove('a');
  assert.ok(limiter.tryAdd('b'), 'the freed slot goes to the next client');
});

test('upgrades racing for the last slots cannot overshoot the cap', () => {
  const limiter = new ConnectionLimiter(2, 10);
  let accepted = 0;
  for (const ip of ['a', 'b', 'c', 'd', 'e']) if (limiter.tryAdd(ip)) accepted++;

  assert.strictEqual(accepted, 2);
  assert.strictEqual(limiter.total, 2, 'total matches the cap exactly');
});

test('releasing an unknown key is a no-op', () => {
  const limiter = new ConnectionLimiter(5, 2);
  limiter.remove('ghost');

  assert.strictEqual(limiter.total, 0);
  assert.strictEqual(limiter.countFor('ghost'), 0);
});

test('a closed connection frees exactly one slot', () => {
  const limiter = new ConnectionLimiter(5, 2);
  assert.ok(limiter.tryAdd('ip'));
  assert.ok(limiter.tryAdd('ip'));

  limiter.remove('ip');
  assert.strictEqual(limiter.countFor('ip'), 1);
  assert.strictEqual(limiter.total, 1);
  assert.ok(limiter.canAccept('ip'), 'the IP may reconnect');

  limiter.remove('ip');
  limiter.remove('ip'); // double release after close+error must not go negative
  assert.strictEqual(limiter.total, 0);
});

// The concurrent caps do not stop a client from opening and closing
// connections in a loop, so new connections are also bounded inside a window.
test('a rate window allows its quota and then refuses, per IP', () => {
  const window = new ConnectionRateWindow(3, 1000);
  for (let i = 0; i < 3; i++) assert.ok(window.tryAdd('a', 0), `attempt ${i}`);
  assert.strictEqual(window.tryAdd('a', 0), false, 'the fourth attempt inside the window is refused');
  assert.strictEqual(window.countFor('a', 0), 3);
  assert.ok(window.tryAdd('b', 0), 'another IP has its own window');
  assert.strictEqual(window.countFor('b', 0), 1);
});

test('the window slides: old attempts stop counting', () => {
  const window = new ConnectionRateWindow(2, 1000);
  assert.ok(window.tryAdd('a', 0));
  assert.ok(window.tryAdd('a', 500));
  assert.strictEqual(window.tryAdd('a', 900), false);
  // 1000 ms after the first attempt only the second one is still inside.
  assert.strictEqual(window.countFor('a', 1000), 1);
  assert.ok(window.tryAdd('a', 1000), 'the window slides, so a reconnect is allowed again');
});

test('a refused attempt is not recorded, so a hammering client cannot grow the list', () => {
  const window = new ConnectionRateWindow(2, 1000);
  assert.ok(window.tryAdd('a', 0));
  assert.ok(window.tryAdd('a', 0));
  for (let i = 0; i < 50; i++) window.tryAdd('a', 0);
  assert.strictEqual(window.countFor('a', 0), 2);
});
