/**
 * The client's round-trip latency readout.
 *
 * The probe asks the server for a pong every couple of seconds, and the pong
 * carries back the timestamp the ping was sent with. Two things go wrong if that
 * number is trusted blindly, and both showed up in one session on the Pages deep
 * link: the HUD sat at `23591ms` for the whole match while the tunnel's real
 * round trip was 23–107ms.
 *
 *   1. The readout is only worth what a *fresh* sample is worth. A tab that was
 *      paused (backgrounded, throttled, or a slow render loop) stops asking, and
 *      the answer to the last ping arrives after the pause with a timestamp from
 *      before it. That difference is queue time, not latency.
 *   2. A sample that took seconds is a backlog, not a round trip: a tunnel that
 *      answered in 23ms cannot have answered in 23s, and a real 2s round trip is
 *      unplayable anyway. The server clamps rewind to 250ms, so a bogus sample
 *      does not help shots either — it only lies to the player and to the rewind.
 *
 * So a sample older than {@link LATENCY_SAMPLE_MAX_MS} is dropped, and a readout
 * with no sample newer than {@link LATENCY_READOUT_MAX_AGE_MS} reports 0, which
 * the HUD renders as no badge at all rather than a stale number.
 */
export const LATENCY_SAMPLE_MAX_MS = 2000;
export const LATENCY_READOUT_MAX_AGE_MS = 6000;

export class LatencyTracker {
  private rttMs = 0;
  private sampledAt: number | null = null;
  /** The newest probe we have already taken a reading from. A late pong from an
   *  older probe must not replace a newer, more useful reading. */
  private latestSentAt: number | null = null;

  /** Take one pong. `sentAt` is the timestamp the server echoed back; returns
   *  whether the sample was plausible enough to keep. A same-machine round trip
   *  can round to 0 ms, and 0 is also what "no sample" reads as, so a kept
   *  sample is never below 1: the HUD keys the badge off a non-zero readout. */
  sample(sentAt: number, now: number): boolean {
    const rtt = now - sentAt;
    if (!Number.isFinite(rtt) || rtt < 0 || rtt > LATENCY_SAMPLE_MAX_MS) return false;
    if (this.latestSentAt !== null && sentAt <= this.latestSentAt) return false;
    this.rttMs = Math.max(1, Math.round(rtt));
    this.sampledAt = now;
    this.latestSentAt = sentAt;
    return true;
  }

  /** The round trip to show, or 0 when the last good sample is too old. A
   *  clock that moved backwards would otherwise keep an old sample "fresh". */
  read(now: number): number {
    if (this.sampledAt === null || !Number.isFinite(now) || now < this.sampledAt
      || now - this.sampledAt > LATENCY_READOUT_MAX_AGE_MS) return 0;
    return this.rttMs;
  }

  reset(): void {
    this.rttMs = 0;
    this.sampledAt = null;
    this.latestSentAt = null;
  }
}
