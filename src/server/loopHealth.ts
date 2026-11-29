/**
 * Liveness of the game loop, separate from liveness of the process.
 *
 * `/api/health` used to answer `ok` from Express alone: a loop that threw on
 * every frame (the tick catches and keeps the round running) or stopped
 * advancing still looked healthy to Docker's HEALTHCHECK, Render and a deploy
 * script. The tick callback marks each completed frame here and health reads it
 * back, so a loop that has not finished a frame inside `staleMs` reports
 * unhealthy.
 *
 * Pure and clock-injected so the window can be tested without a server or a
 * real 5-second wait.
 */
export interface LoopHealthReport {
  ok: boolean;
  /** Milliseconds since the newest completed frame (0 when just beat). */
  lastOkAgoMs: number;
  /** The budget the age was judged against. */
  staleMs: number;
}

/** 100 missed frames at 20Hz: a slow host is not unhealthy, a dead loop is. */
export const LOOP_STALE_MS = 5000;

export class LoopHealth {
  private lastOkMs: number;

  constructor(
    private readonly staleMs: number = LOOP_STALE_MS,
    nowMs: number = Date.now(),
  ) {
    // Boot counts as the start of the budget, so a loop that never ticks (or
    // dies before its first frame) goes stale instead of staying ok forever.
    this.lastOkMs = nowMs;
  }

  /** A frame finished: update() and broadcastState() both returned. */
  beat(nowMs: number = Date.now()): void {
    this.lastOkMs = nowMs;
  }

  check(nowMs: number = Date.now()): LoopHealthReport {
    // A clock that steps backwards must not report a negative age.
    const lastOkAgoMs = Math.max(nowMs - this.lastOkMs, 0);
    return { ok: lastOkAgoMs <= this.staleMs, lastOkAgoMs, staleMs: this.staleMs };
  }
}
