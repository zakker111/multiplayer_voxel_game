#!/usr/bin/env node
/**
 * Send the server alerts to a phone through ntfy.
 *
 * The tunnel watcher prints `ALERT:` and `RECOVERED:` lines to its log. This
 * module puts the same lines on the owner's phone, but keeps quiet hours: an
 * alert raised in the silent window is held and sent when the window ends, so
 * nothing arrives at night and nothing is lost.
 *
 * Settings come from the environment, never from a file in the repo:
 *   NTFY_TOPIC   the topic you subscribed to in the ntfy app (needed to send)
 *   NTFY_URL     server to post to, default https://ntfy.sh
 *   NTFY_TOKEN   optional access token for a protected topic
 *   QUIET_FROM   22:00 by default
 *   QUIET_TO     09:00 by default
 *   QUIET_TZ     Europe/Helsinki by default
 *
 * Usage: node scripts/notify.mjs --test
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_URL = 'https://ntfy.sh';
export const DEFAULT_QUIET_FROM = '22:00';
export const DEFAULT_QUIET_TO = '09:00';
export const DEFAULT_QUIET_TZ = 'Europe/Helsinki';
export const QUEUE_FILE = 'logs/notify-queue.json';

/** "22:05" -> 1325. Returns null for anything that is not HH:MM. */
export function minutesOfDay(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value).trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/** Minutes after midnight at `timeZone`, not on the host clock. */
export function localMinutes(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? '0');
  const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? '0');
  // Some ICU builds render midnight as 24.
  return (hour % 24) * 60 + minute;
}

/**
 * True inside the silent window. The window may cross midnight (22:00 to
 * 09:00), which is the normal case: it then covers the evening and the night.
 */
export function inQuietHours(date, { from, to, timeZone }) {
  const start = minutesOfDay(from);
  const end = minutesOfDay(to);
  if (start === null || end === null || start === end) return false;
  const now = localMinutes(date, timeZone);
  return start < end ? now >= start && now < end : now >= start || now < end;
}

/** The settings the watcher should use, with the defaults filled in. */
export function notifyConfig(env = process.env) {
  return {
    topic: (env.NTFY_TOPIC ?? '').trim(),
    url: (env.NTFY_URL ?? DEFAULT_URL).replace(/\/+$/, ''),
    token: (env.NTFY_TOKEN ?? '').trim(),
    quietFrom: env.QUIET_FROM ?? DEFAULT_QUIET_FROM,
    quietTo: env.QUIET_TO ?? DEFAULT_QUIET_TO,
    quietTimeZone: env.QUIET_TZ ?? DEFAULT_QUIET_TZ,
  };
}

/** One phone message per alert line. */
export function messageFor(event, line, now = new Date()) {
  const down = event.kind === 'down';
  return {
    line,
    title: down ? `Voxel FPS: ${event.name} is down` : `Voxel FPS: ${event.name} is back`,
    priority: down ? 4 : 3,
    tags: down ? 'rotating_light' : 'white_check_mark',
    createdAt: now.toISOString(),
  };
}

function readQueue(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(parsed) ? parsed.filter((item) => item && typeof item.line === 'string') : [];
  } catch {
    return [];
  }
}

function writeQueue(file, items) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(items, null, 2) + '\n');
}

/** Post one message to ntfy. Throws on a bad answer, so the caller can log it. */
export async function postNtfy(message, config, fetchImpl = fetch) {
  const response = await fetchImpl(`${config.url}/${encodeURIComponent(config.topic)}`, {
    method: 'POST',
    headers: {
      Title: message.title,
      Priority: String(message.priority),
      Tags: message.tags,
      ...(config.token ? { Authorization: `Bearer ${config.token}` } : {}),
    },
    body: message.line,
  });
  if (!response.ok) throw new Error(`ntfy answered HTTP ${response.status}`);
  return true;
}

/**
 * Send what may go now and hold the rest. Returns what happened, so the caller
 * can print it and the tests can check the split without a network.
 */
export async function deliver(messages, options = {}) {
  const {
    config = notifyConfig(),
    now = new Date(),
    dryRun = false,
    send = postNtfy,
    queueFile = QUEUE_FILE,
  } = options;

  if (!config.topic) {
    return { skipped: 'NTFY_TOPIC is not set', sent: 0, held: 0 };
  }
  if (dryRun) {
    return { skipped: 'dry run', sent: 0, held: 0 };
  }

  const quietFrom = minutesOfDay(config.quietFrom);
  const quietTo = minutesOfDay(config.quietTo);
  if ((quietFrom === null || quietTo === null) && messages.length > 0) {
    console.warn(
      `notify: QUIET_FROM/QUIET_TO must be HH:MM (${config.quietFrom}/${config.quietTo}); quiet hours are off`,
    );
  }

  const pending = readQueue(queueFile);
  const quiet = inQuietHours(now, {
    from: config.quietFrom,
    to: config.quietTo,
    timeZone: config.quietTimeZone,
  });

  if (quiet) {
    writeQueue(queueFile, [...pending, ...messages]);
    return { quiet: true, sent: 0, held: messages.length + pending.length };
  }

  // Held messages go first, marked with the time they were raised. A bad
  // stamp must not throw here: that wedged the queue and stopped every alert.
  const stamp = (item) => {
    const time = new Date(item.createdAt).getTime();
    return Number.isNaN(time) ? 'unknown time' : `${new Date(time).toISOString().slice(11, 16)} UTC`;
  };
  const all = pending.map((item) => ({
    ...item,
    line: `(held from ${stamp(item)}) ${item.line}`,
  })).concat(messages);

  // Empty the queue before sending: a send that fails must not cause the
  // messages that already went to go again.
  writeQueue(queueFile, []);
  let sent = 0;
  try {
    for (const message of all) {
      await send(message, config);
      sent += 1;
    }
  } catch (error) {
    writeQueue(queueFile, all.slice(sent));
    throw error;
  }
  return { sent, held: pending.length };
}

async function runCli(argv) {
  const config = notifyConfig();
  if (!argv.includes('--test')) {
    console.log('usage: node scripts/notify.mjs --test');
    return;
  }
  if (!config.topic) {
    console.error('notify: NTFY_TOPIC is not set. Add it in Settings -> Project settings -> Secrets.');
    process.exitCode = 1;
    return;
  }
  const now = new Date();
  const quiet = inQuietHours(now, {
    from: config.quietFrom,
    to: config.quietTo,
    timeZone: config.quietTimeZone,
  });
  const message = {
    line: `Test message from Voxel FPS at ${now.toISOString()}`,
    title: 'Voxel FPS: test message',
    priority: 3,
    tags: 'test_tube',
    createdAt: now.toISOString(),
  };
  if (quiet) {
    console.log(`quiet hours are on (${config.quietFrom}-${config.quietTo} ${config.quietTimeZone}); the test message is held`);
  }
  const result = await deliver([message], { config, now });
  console.log(JSON.stringify(result));
}

const runDirectly = process.argv[1]
  && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (runDirectly) {
  runCli(process.argv.slice(2)).catch((error) => {
    console.error(`notify: ${error.message}`);
    process.exitCode = 1;
  });
}
