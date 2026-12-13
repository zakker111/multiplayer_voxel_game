// The tunnel watcher puts ALERT and RECOVERED lines on the owner's phone. The
// two ways this goes wrong are a quiet window that does not cover the night,
// and an alert that is dropped instead of held.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  deliver,
  inQuietHours,
  localMinutes,
  messageFor,
  minutesOfDay,
  notifyConfig,
  DEFAULT_QUIET_TO,
} from '../scripts/notify.mjs';

const Helsinki = 'Europe/Helsinki';
// 23:00 Helsinki is 21:00 UTC in winter (UTC+2).
const at = (iso) => new Date(iso);

test('HH:MM parsing rejects what is not a clock time', () => {
  assert.equal(minutesOfDay('22:00'), 22 * 60);
  assert.equal(minutesOfDay('9:05'), 9 * 60 + 5);
  assert.equal(minutesOfDay('24:00'), null);
  assert.equal(minutesOfDay('22:60'), null);
  assert.equal(minutesOfDay('late'), null);
});

test('the local clock follows the time zone, not the host', () => {
  assert.equal(localMinutes(at('2026-01-15T20:00:00Z'), Helsinki), 22 * 60);
  assert.equal(localMinutes(at('2026-01-15T20:00:00Z'), 'UTC'), 20 * 60);
});

test('a window that crosses midnight covers the night', () => {
  const window = { from: '22:00', to: '09:00', timeZone: Helsinki };
  assert.equal(inQuietHours(at('2026-01-15T20:00:00Z'), window), true, '22:00 local is quiet');
  assert.equal(inQuietHours(at('2026-01-16T03:00:00Z'), window), true, '05:00 local is quiet');
  assert.equal(inQuietHours(at('2026-01-16T06:30:00Z'), window), true, '08:30 local is still quiet');
  assert.equal(inQuietHours(at('2026-01-16T07:00:00Z'), window), false, '09:00 local ends the window');
  assert.equal(inQuietHours(at('2026-01-15T17:00:00Z'), window), false, '19:00 local is awake');
  assert.equal(inQuietHours(at('2026-01-15T19:59:00Z'), window), false, '21:59 local is awake');
});

test('an alert inside the window is held, then sent once the window ends', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxel-notify-'));
  const queueFile = path.join(dir, 'queue.json');
  const config = { ...notifyConfig({ NTFY_TOPIC: 'topic' }), quietFrom: '22:00', quietTo: '09:00', quietTimeZone: Helsinki };
  const sent = [];
  const send = async (message) => { sent.push(message.line); };

  const quiet = await deliver([messageFor({ kind: 'down', name: 'playtest_1', downSeconds: 240 }, 'ALERT: playtest_1 has not answered for 4 minutes')], {
    config, now: at('2026-01-15T20:00:00Z'), send, queueFile,
  });
  assert.equal(quiet.quiet, true);
  assert.equal(quiet.sent, 0);
  assert.equal(sent.length, 0, 'nothing leaves during quiet hours');

  const awake = await deliver([], { config, now: at('2026-01-16T08:00:00Z'), send, queueFile });
  assert.equal(awake.sent, 1, 'the held alert leaves after the window');
  assert.match(sent[0], /held from/);
  assert.match(sent[0], /ALERT: playtest_1 has not answered for 4 minutes/);
  assert.equal(JSON.parse(fs.readFileSync(queueFile, 'utf8')).length, 0, 'the queue is empty again');
});

test('a message is not sent without a topic or in a dry run', async () => {
  const sent = [];
  const send = async (message) => { sent.push(message); };
  const message = messageFor({ kind: 'recovered', name: 'playtest_0', downSeconds: 60 }, 'RECOVERED: playtest_0 answers again after 1 minute');
  assert.equal((await deliver([message], { config: notifyConfig({}), send })).skipped, 'NTFY_TOPIC is not set');
  assert.equal((await deliver([message], { config: notifyConfig({ NTFY_TOPIC: 'topic' }), dryRun: true, send })).skipped, 'dry run');
  assert.equal(sent.length, 0);
});

test('the quiet window defaults to 22:00-09:00 Helsinki time', () => {
  const config = notifyConfig({});
  assert.equal(config.quietFrom, '22:00');
  assert.equal(config.quietTo, DEFAULT_QUIET_TO);
  assert.equal(config.quietTimeZone, Helsinki);
  assert.equal(config.url, 'https://ntfy.sh');
});
