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
const { TokenBucket, ConnectionLimiter, ConnectionRateWindow, SessionRateLimiter, transportCaps } = require('../dist/tests/limits.cjs');

test('transport caps are sized from the seats, not picked flat', () => {
  // 12 seats, no overrides: two streams per seat, sockets get the headroom, and
  // each per-IP cap is a whole team's worth (half the total).
  assert.deepStrictEqual(transportCaps(12, {}), {
    seats: 12,
    sseTotal: 24,
    ssePerIp: 12,
    wsTotal: 32,
    wsPerIp: 16,
  });

  // A smaller server shrinks with it: 6 seats (the dev server) fits six people.
  const six = transportCaps(6, {});
  assert.deepStrictEqual([six.sseTotal, six.ssePerIp, six.wsTotal, six.wsPerIp], [12, 6, 20, 10]);

  // Every seat must be able to hold both transports at once, or the caps would
  // refuse a player who is legitimately connected.
  for (const seats of [1, 2, 6, 12, 32, 64]) {
    const caps = transportCaps(seats, {});
    assert.ok(caps.sseTotal >= caps.seats, `${seats} seats: SSE total ${caps.sseTotal}`);
    assert.ok(caps.wsTotal > caps.seats, `${seats} seats: WS total ${caps.wsTotal}`);
    assert.ok(caps.ssePerIp >= 2 && caps.wsPerIp >= 2, `${seats} seats: per-IP caps allow a reconnect`);
  }

  // Explicit env settings still win, one for one, and the per-IP default follows
  // the total it was derived from rather than the seat count.
  const override = transportCaps(12, { SSE_MAX_SESSIONS: '40', WS_MAX_PER_IP: '20' });
  assert.equal(override.sseTotal, 40);
  assert.equal(override.ssePerIp, 20);
  assert.equal(override.wsPerIp, 20);
  assert.equal(override.wsTotal, 32);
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
