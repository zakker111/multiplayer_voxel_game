/**
 * One ordered, run-once shutdown for SIGTERM/SIGINT and the console's `stop`:
 * stop new work, tell live clients, close the listener, then exit. A grace timer
 * covers the connection that never finishes closing, so a wedged socket delays
 * the exit instead of preventing it. The order lives here rather than in the
 * signal handlers so tests/shutdown.test.mjs can pin it without a port.
 */
import { setTimeout } from 'node:timers';

/** How long a half-open connection may hold the exit back. */
const GRACE_MS = 1500;

export interface ShutdownPlan {
  /** No more ticks, broadcasts or host console lines. */
  stopIntake: () => void;
  /** Close live clients with a reason (WebSocket 1001 "going away", SSE streams end). */
  closeClients: () => void;
  /** Stop accepting connections; call `done` once the listener has closed. */
  closeListener: (done: () => void) => void;
  /** Called exactly once, after the listener closed or the grace expired. */
  exit: () => void;
  /** Overrides GRACE_MS; tests use a short one. */
  graceMs?: number;
  /** A failing step is reported and the remaining steps still run. */
  onError?: (step: string, error: unknown) => void;
}

export interface GracefulStopPlan {
  /** Warn every connected player; returns how many sessions heard it. */
  announce: (message: string) => number;
  /** The ordered exit, run once the notice has expired. */
  shutdown: () => void;
  /** Default notice length in seconds; 0 shuts down immediately. */
  seconds?: number;
  /** Injected so tests need no real clock. */
  schedule?: (run: () => void, ms: number) => unknown;
  /** Reported once, with the number of players warned. */
  onAnnounced?: (players: number, seconds: number) => void;
}

/**
 * Warn players before an operator-requested shutdown: the console's `stop` and
 * Ctrl+C announce "shutting down in N seconds", wait, then run the ordered
 * exit. The first request wins, so a repeated command cannot stack notices.
 * Platform signals (SIGTERM from docker stop, a redeploy or systemd) bypass
 * this: they are restarts on someone else's clock, not a decision to close.
 */
export function createGracefulStop(plan: GracefulStopPlan): (seconds?: number) => void {
  let started = false;
  return (seconds = plan.seconds ?? 0) => {
    if (started) return;
    started = true;
    if (!(seconds > 0)) {
      plan.shutdown();
      return;
    }
    const players = plan.announce(`Server shutting down in ${seconds} seconds`);
    plan.onAnnounced?.(players, seconds);
    const schedule = plan.schedule ?? ((run: () => void, ms: number) => setTimeout(run, ms));
    schedule(() => {
      plan.announce('Server shutting down now');
      plan.shutdown();
    }, seconds * 1000);
  };
}

export function createShutdown(plan: ShutdownPlan): () => void {
  let started = false;
  let exited = false;

  // The listener's close callback and the grace timer race to this, so a stop
  // exits once however many of them report.
  const exit = (): void => {
    if (exited) return;
    exited = true;
    plan.exit();
  };

  const steps: Array<[string, () => void]> = [
    ['stopIntake', plan.stopIntake],
    ['closeClients', plan.closeClients],
    ['closeListener', () => plan.closeListener(exit)],
  ];

  return () => {
    if (started) return;
    started = true;
    for (const [name, run] of steps) {
      try {
        run();
      } catch (error) {
        plan.onError?.(name, error);
      }
    }
    setTimeout(exit, plan.graceMs ?? GRACE_MS).unref();
  };
}
