/**
 * Out-of-band error and crash reports.
 *
 * The host log (`logger.ts`) is the full record, but it only exists on the box:
 * a crashed Render deploy, a dead dev unit or a game loop that throws on every
 * frame leaves a log file nobody is watching. This module posts a small JSON
 * incident to one webhook when the process fails — an uncaught exception, an
 * unhandled rejection, a failed boot, a loop that stops finishing frames, a
 * tick that throws, or a shutdown step that fails.
 *
 * Configuration is runtime environment, like ADMIN_TOKEN (not a
 * server-settings.json key):
 *   ALERT_WEBHOOK_URL   endpoint to POST incidents to; unset = reporting off
 *   ALERT_SERVICE       service name in the payload (default voxel-fps-dev or
 *                       voxel-fps-public, from NODE_ENV)
 *   ALERT_ENVIRONMENT   payload environment (default NODE_ENV || development)
 *
 * The body carries `text` (Slack-style) and `content` (Discord-style) beside
 * the structured fields, so one URL serves a chat channel or a custom
 * collector without a second knob.
 *
 * Two rules matter as much as the delivery:
 *  - reporting never throws into the caller: a dead monitor must not take the
 *    game with it;
 *  - the webhook URL can embed a secret token (Discord, Slack), so it is never
 *    logged, and a failed send is logged without the URL.
 *
 * Pure apart from the timers the caller passes in, so tests can drive the
 * dedupe, rate cap, crash path and watchdog without a network or a real clock.
 */

export type IncidentKind =
  | 'uncaught-exception'
  | 'unhandled-rejection'
  | 'boot-failure'
  | 'tick-failure'
  | 'loop-dead'
  | 'loop-recovered'
  | 'shutdown-step';

export interface Incident {
  kind: IncidentKind;
  message: string;
  stack?: string;
  /** Small, safe facts (counts, ids, settings) — never player IPs or tokens. */
  context?: Record<string, unknown>;
}

export interface CrashReporter {
  /** False when ALERT_WEBHOOK_URL is unset: every report is a no-op. */
  readonly enabled: boolean;
  /** The service name this reporter stamps on incidents. */
  readonly service: string;
  /** Post one incident. Never rejects; resolves true when the sink took it. */
  report(incident: Incident): Promise<boolean>;
  /** Wait for in-flight posts (for an exit path), up to `ms`. */
  flush(ms?: number): Promise<void>;
}

export interface CrashReporterOptions {
  url?: string;
  service?: string;
  environment?: string;
  release?: string;
  log?: (level: 'warn' | 'error', message: string) => void;
  /** Injected in tests; defaults to the global fetch. */
  send?: (url: string, body: string, signal: AbortSignal) => Promise<{ ok: boolean; status: number }>;
  now?: () => number;
  /** At most this many posts inside `windowMs` (default 5 per minute). */
  maxPerWindow?: number;
  windowMs?: number;
  /** One identical kind+message inside this window is folded (default 60 s). */
  dedupeMs?: number;
  /** Per-request deadline for the webhook (default 4 s). */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 4000;
const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_MAX_PER_WINDOW = 5;
const DEFAULT_DEDUPE_MS = 60_000;
/** One log line per minute for a sink that is down or refusing. */
const SEND_ERROR_LOG_MS = 60_000;

const defaultSend = async (url: string, body: string, signal: AbortSignal) => {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    signal,
  });
  return { ok: response.ok, status: response.status };
};

/** Best-effort message/stack from anything a callback can throw. */
export function describeThrown(value: unknown): { message: string; stack?: string } {
  if (value instanceof Error) {
    return { message: value.message || value.name, stack: value.stack };
  }
  if (typeof value === 'string') return { message: value };
  try {
    return { message: JSON.stringify(value) ?? String(value) };
  } catch {
    return { message: String(value) };
  }
}

export function createCrashReporter(options: CrashReporterOptions = {}): CrashReporter {
  const url = (options.url ?? '').trim();
  const environment = options.environment || 'development';
  const service = options.service || `voxel-fps-${environment === 'production' ? 'public' : 'dev'}`;
  const release = options.release ?? '';
  const log = options.log ?? (() => {});
  const send = options.send ?? defaultSend;
  const now = options.now ?? (() => Date.now());
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const maxPerWindow = options.maxPerWindow ?? DEFAULT_MAX_PER_WINDOW;
  const dedupeMs = options.dedupeMs ?? DEFAULT_DEDUPE_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const lastSentAt = new Map<string, number>();
  const recentSends: number[] = [];
  const inFlight = new Set<Promise<boolean>>();
  let suppressed = 0;
  let lastSendErrorAt = 0;

  const logSendError = (message: string): void => {
    const at = now();
    if (at - lastSendErrorAt < SEND_ERROR_LOG_MS) return;
    lastSendErrorAt = at;
    // Deliberately no URL: a webhook URL is a credential.
    log('warn', `error reporting unavailable: ${message}`);
  };

  const report = (incident: Incident): Promise<boolean> => {
    if (!url) return Promise.resolve(false);
    const at = now();
    const fingerprint = `${incident.kind}|${incident.message}`;

    const previous = lastSentAt.get(fingerprint);
    if (previous !== undefined && at - previous < dedupeMs) {
      suppressed++;
      return Promise.resolve(false);
    }
    while (recentSends.length > 0 && at - recentSends[0] > windowMs) recentSends.shift();
    if (recentSends.length >= maxPerWindow) {
      suppressed++;
      return Promise.resolve(false);
    }

    // Prune fingerprints older than the dedupe window so the map stays small.
    for (const [key, sentAt] of lastSentAt) {
      if (at - sentAt > dedupeMs) lastSentAt.delete(key);
    }
    lastSentAt.set(fingerprint, at);
    recentSends.push(at);

    // Suppressed events ride along with the next delivered one, so a storm is
    // visible as a count instead of vanishing.
    const folded = suppressed;
    suppressed = 0;
    const text = `[${service}] ${incident.kind}: ${incident.message}`;
    const payload = {
      text,
      content: text,
      event: incident.kind,
      service,
      environment,
      ...(release ? { release } : {}),
      at: new Date(at).toISOString(),
      pid: process.pid,
      uptimeSec: Math.round(process.uptime()),
      message: incident.message,
      ...(incident.stack ? { stack: incident.stack } : {}),
      ...(folded > 0 ? { suppressed: folded } : {}),
      ...(incident.context ? { context: incident.context } : {}),
    };
    let body: string;
    try {
      body = JSON.stringify(payload);
    } catch {
      body = JSON.stringify({ ...payload, context: '[unserializable context]' });
    }

    const sending = Promise.resolve()
      .then(() => send(url, body, AbortSignal.timeout(timeoutMs)))
      .then((result) => {
        if (result.ok) return true;
        logSendError(`webhook answered HTTP ${result.status}`);
        return false;
      })
      .catch((error: unknown) => {
        logSendError(describeThrown(error).message);
        return false;
      });
    inFlight.add(sending);
    void sending.finally(() => inFlight.delete(sending));
    return sending;
  };

  const flush = async (ms = DEFAULT_TIMEOUT_MS + 1000): Promise<void> => {
    if (inFlight.size === 0) return;
    const settled = Promise.allSettled([...inFlight]).then(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      settled,
      new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); }),
    ]);
    if (timer) clearTimeout(timer);
  };

  return { enabled: url.length > 0, service, report, flush };
}

export interface ProcessHandlerOptions {
  reporter: CrashReporter;
  log?: (level: 'warn' | 'error', message: string) => void;
  /** Injected so a test can watch the crash path; defaults to process.exit. */
  exit?: (code: number) => void;
  /** How long the crash path may spend delivering the report (default 3 s). */
  flushMs?: number;
}

/**
 * Route the two process-level failures that used to make it only to stderr.
 *
 * An uncaught exception is fatal by Node's own contract and by the time it is
 * raised the process may be half-updated, so it is reported and then the
 * process exits as it would have — with a hard deadline, because a dead
 * webhook must not turn a crash into a hang. An unhandled rejection is
 * reported but does not exit: the tick loop already survives a bad frame, and
 * one subsystem's rejected promise must not end every match on the server.
 */
export interface ProcessErrorHandlers {
  /** Exposed so a test can drive the crash path without emitting a process event
   *  (the node:test runner claims `uncaughtException` for its own reporting). */
  uncaught: (error: unknown) => void;
  rejection: (reason: unknown) => void;
  detach: () => void;
}

export function installProcessErrorHandlers(options: ProcessHandlerOptions): ProcessErrorHandlers {
  const log = options.log ?? (() => {});
  const exit = options.exit ?? ((code: number) => { process.exit(code); });
  const flushMs = options.flushMs ?? 3000;

  const onUncaught = (error: unknown): void => {
    const { message, stack } = describeThrown(error);
    log('error', `uncaught exception: ${message}`);
    const deadline = setTimeout(() => exit(1), flushMs + 1000);
    deadline.unref?.();
    void options.reporter.report({ kind: 'uncaught-exception', message, stack })
      .finally(() => {
        clearTimeout(deadline);
        exit(1);
      });
  };

  const onRejection = (reason: unknown): void => {
    const { message, stack } = describeThrown(reason);
    log('error', `unhandled rejection: ${message}`);
    void options.reporter.report({ kind: 'unhandled-rejection', message, stack });
  };

  process.on('uncaughtException', onUncaught);
  process.on('unhandledRejection', onRejection);
  return {
    uncaught: onUncaught,
    rejection: onRejection,
    detach: () => {
      process.off('uncaughtException', onUncaught);
      process.off('unhandledRejection', onRejection);
    },
  };
}

export interface LoopHealthLike {
  check(nowMs?: number): { ok: boolean; lastOkAgoMs: number; staleMs: number };
}

export interface LoopWatchdogOptions {
  reporter: CrashReporter;
  health: LoopHealthLike;
  log?: (level: 'info' | 'warn' | 'error', message: string) => void;
  intervalMs?: number;
  now?: () => number;
  setInterval?: (run: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearInterval?: (handle: ReturnType<typeof setInterval>) => void;
}

/**
 * Watch `/api/health`'s own signal and report the transition it cannot.
 *
 * A loop that stops finishing frames is exactly the failure a log file hides:
 * the process is still up, Express still answers /api/status, and the only
 * symptom is that nothing moves. One alert per stale episode (and one when it
 * recovers) keeps a long outage from posting every second.
 */
export function startLoopWatchdog(options: LoopWatchdogOptions): () => void {
  const log = options.log ?? (() => {});
  const now = options.now ?? (() => Date.now());
  const intervalMs = options.intervalMs ?? 1000;
  const setIntervalFn = options.setInterval ?? ((run, ms) => setInterval(run, ms));
  const clearIntervalFn = options.clearInterval ?? ((handle) => clearInterval(handle));

  let deadSinceMs: number | null = null;
  const check = (): void => {
    const at = now();
    const health = options.health.check(at);
    if (!health.ok) {
      if (deadSinceMs !== null) return;
      deadSinceMs = at;
      const message = `game loop stopped finishing frames (last frame ${health.lastOkAgoMs}ms ago, budget ${health.staleMs}ms)`;
      log('error', message);
      void options.reporter.report({
        kind: 'loop-dead',
        message,
        context: { lastOkAgoMs: health.lastOkAgoMs, staleMs: health.staleMs },
      });
      return;
    }
    if (deadSinceMs === null) return;
    const deadForMs = Math.max(at - deadSinceMs, 0);
    deadSinceMs = null;
    const message = `game loop recovered after ${deadForMs}ms without a completed frame`;
    log('warn', message);
    void options.reporter.report({ kind: 'loop-recovered', message, context: { deadForMs } });
  };

  const handle = setIntervalFn(check, intervalMs);
  handle.unref?.();
  return () => clearIntervalFn(handle);
}
