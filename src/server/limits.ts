/**
 * Transport limits shared by the game server.
 *
 * Kept in their own module so they can be tested without booting the HTTP
 * server (server.ts pulls in Vite and binds a port).
 */

/**
 * Token bucket: `burst` operations immediately, then `ratePerSecond` sustained.
 *
 * Used per WebSocket so a client that spams frames is throttled to a humanly
 * achievable rate instead of feeding every frame to the 20Hz game loop.
 */
export class TokenBucket {
  private tokens: number;
  private lastRefillMs: number;

  constructor(
    private readonly ratePerSecond: number,
    private readonly burst: number,
    nowMs: number = Date.now(),
  ) {
    this.tokens = burst;
    this.lastRefillMs = nowMs;
  }

  /** Spend one token if one is available. Never goes below zero. */
  tryConsume(nowMs: number = Date.now()): boolean {
    const elapsedSeconds = Math.max(nowMs - this.lastRefillMs, 0) / 1000;
    this.lastRefillMs = nowMs;
    this.tokens = Math.min(this.burst, this.tokens + elapsedSeconds * this.ratePerSecond);

    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

/**
 * Token buckets keyed by session.
 *
 * The WebSocket transport is one socket per conversation, so a `TokenBucket`
 * per socket is enough. `POST /api/game/message` is authenticated by a session
 * token and can be driven from any number of connections at once, so its budget
 * has to follow the session instead. Buckets are created on first use and idle
 * ones are dropped, so a missed teardown cannot grow the map forever.
 */
export class SessionRateLimiter {
  private readonly buckets = new Map<string, { bucket: TokenBucket; lastUsedMs: number }>();

  constructor(
    private readonly ratePerSecond: number,
    private readonly burst: number,
    private readonly idleMs: number = 60_000,
  ) {}

  /** Spend one message from `key`'s budget; a new key starts with a full burst. */
  tryConsume(key: string, nowMs: number = Date.now()): boolean {
    const existing = this.buckets.get(key);
    if (existing) {
      existing.lastUsedMs = nowMs;
      return existing.bucket.tryConsume(nowMs);
    }
    this.prune(nowMs);
    const bucket = new TokenBucket(this.ratePerSecond, this.burst, nowMs);
    this.buckets.set(key, { bucket, lastUsedMs: nowMs });
    return bucket.tryConsume(nowMs);
  }

  /** A session that has been silent for `idleMs` no longer holds a bucket. */
  private prune(nowMs: number): void {
    for (const [key, entry] of this.buckets) {
      if (nowMs - entry.lastUsedMs >= this.idleMs) this.buckets.delete(key);
    }
  }

  get size(): number {
    return this.buckets.size;
  }
}

/**
 * New connections per key (client IP) inside a sliding window.
 *
 * `ConnectionLimiter` bounds the connections that are *open* at once, but a
 * client can open and close them in a loop: every handshake costs a player
 * registration, a seat check and log lines. This bounds the churn itself, and
 * both transports share one window so switching between them is not a way out.
 * Old per-key timestamps are dropped as they age out of the window, so a quiet
 * client costs nothing.
 */
export class ConnectionRateWindow {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly maxAttempts: number,
    private readonly windowMs: number,
  ) {}

  /** Record one attempt; false when this key already used its window up. */
  tryAdd(key: string, nowMs: number = Date.now()): boolean {
    const recent = (this.hits.get(key) ?? []).filter((t) => nowMs - t < this.windowMs);
    if (recent.length >= this.maxAttempts) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(nowMs);
    this.hits.set(key, recent);
    // A refused attempt is not recorded, so a hammering client never grows the
    // list past the cap; pruning keeps the map from collecting quiet keys.
    if (this.hits.size > 512) this.prune(nowMs);
    return true;
  }

  /** Attempts this key made inside the current window. */
  countFor(key: string, nowMs: number = Date.now()): number {
    return (this.hits.get(key) ?? []).filter((t) => nowMs - t < this.windowMs).length;
  }

  private prune(nowMs: number): void {
    for (const [key, times] of this.hits) {
      const recent = times.filter((t) => nowMs - t < this.windowMs);
      if (recent.length) this.hits.set(key, recent);
      else this.hits.delete(key);
    }
  }
}

/**
 * Counts live connections per key (client IP) with a global ceiling as well, so
 * one client cannot open thousands of sockets and starve everyone else.
 *
 * `canAccept` is a pure check used to refuse an upgrade before the handshake, and
 * `tryAdd` takes the slot in a single step once the socket exists: two upgrades
 * racing for the last slot cannot both win, and a refusal never consumes one.
 */
export class ConnectionLimiter {
  private readonly counts = new Map<string, number>();
  private totalCount = 0;

  constructor(
    private readonly maxTotal: number,
    private readonly maxPerKey: number,
  ) {}

  canAccept(key: string): boolean {
    return this.totalCount < this.maxTotal && (this.counts.get(key) ?? 0) < this.maxPerKey;
  }

  /** Check and count in one step. Returns false without touching the counts. */
  tryAdd(key: string): boolean {
    if (!this.canAccept(key)) return false;
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    this.totalCount++;
    return true;
  }

  /** Removing a key that was never added is a no-op (close and error can both fire). */
  remove(key: string): void {
    const current = this.counts.get(key) ?? 0;
    if (current <= 0) return;
    if (current === 1) this.counts.delete(key);
    else this.counts.set(key, current - 1);
    this.totalCount--;
  }

  get total(): number {
    return this.totalCount;
  }

  countFor(key: string): number {
    return this.counts.get(key) ?? 0;
  }
}
