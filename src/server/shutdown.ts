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
