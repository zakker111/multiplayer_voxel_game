/**
 * Ordered shutdown shared by SIGTERM/SIGINT, the host console's `stop` and a
 * listener that closed on its own.
 *
 * The order is the contract: stop starting new work, tell live clients, stop
 * accepting connections, then exit. It runs once, so a signal that arrives while
 * `stop` is already draining cannot repeat a step or exit twice, and a step that
 * throws is reported instead of stranding the process half-stopped.
 */
import { setTimeout as delay } from 'node:timers';

export interface ShutdownPlan {
  /** No more ticks, broadcasts or host console lines. */
  stopIntake: () => void;
  /** Close live clients with a reason (WebSocket 1001 "going away", SSE streams end). */
  closeClients: () => void;
  /** Stop accepting connections; call `done` once the listener has closed. */
  closeListener: (done: () => void) => void;
  /** Called exactly once, after the listener reports closed or the grace expires. */
  exit: (code: number) => void;
  /** Exit anyway if the listener never reports closed (a half-open socket). */
  graceMs?: number;
  /** A failing step is reported; the remaining steps still run. */
  onError?: (step: string, error: unknown) => void;
}

/** Returns `shutdown(code)`; it answers `false` when a shutdown is already running. */
export function createShutdown(plan: ShutdownPlan): (code?: number) => boolean {
  let started = false;
  let exited = false;

  // The close callback and the grace timer race to the same exit; only the
  // first one wins, so neither can exit the process twice.
  const finish = (code: number): void => {
    if (exited) return;
    exited = true;
    plan.exit(code);
  };

  const step = (name: string, run: () => void): void => {
    try {
      run();
    } catch (error) {
      plan.onError?.(name, error);
    }
  };

  return (code = 0) => {
    if (started) return false;
    started = true;
    step('stopIntake', plan.stopIntake);
    step('closeClients', plan.closeClients);
    step('closeListener', () => plan.closeListener(() => finish(code)));
    delay(() => finish(code), plan.graceMs ?? 1500).unref();
    return true;
  };
}
