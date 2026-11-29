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
