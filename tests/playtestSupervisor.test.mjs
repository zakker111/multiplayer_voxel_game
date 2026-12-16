// The playtest_1 supervisor must keep the lobby entry current, wait for the
// bot roster before calling a fresh server ready, and produce valid autostart
// definitions for the laptop on each platform.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  SERVER_NAME,
  TUNNEL_NAME,
  playtestTunnelSettings,
  restartDelayMs,
  serverUrlOf,
  tunnelUrlFromText,
  withServerUrl,
} from '../scripts/supervise-playtest.mjs';
import { rosterReady } from '../scripts/wait-for-active-bots.mjs';
import {
  buildLaunchdPlist,
  buildSystemdUnit,
  buildWindowsTaskXml,
  buildWindowsVbs,
  commandIsSupervisor,
  xmlEscape,
} from '../scripts/install-playtest-autostart.mjs';
import {
  commandIsSupervisor as sharedCommandIsSupervisor,
  pidAlive,
  processCommandLine,
  readPidFile,
} from '../scripts/process-check.mjs';

const list = `${JSON.stringify([
  { name: 'playtest_1', url: 'wss://old.trycloudflare.com' },
  { name: 'playtest_0', url: 'wss://tunnel.example' },
], null, 2)}\n`;

test('the supervisor updates only the playtest_1 lobby entry', () => {
  const next = withServerUrl(list, 'wss://new.trycloudflare.com');
  assert.equal(next.changed, true);
  assert.deepEqual(JSON.parse(next.text), [
    { name: 'playtest_1', url: 'wss://new.trycloudflare.com' },
    { name: 'playtest_0', url: 'wss://tunnel.example' },
  ]);
  assert.match(next.text, /\n$/);
});

test('an unchanged playtest_1 address leaves the list alone', () => {
  const next = withServerUrl(list, 'wss://old.trycloudflare.com');
  assert.equal(next.changed, false);
  assert.equal(next.text, list);
});

test('the playtest_1 entry is added when the list has no row for it', () => {
  const onlyOther = `${JSON.stringify([{ name: 'playtest_0', url: 'wss://tunnel.example' }], null, 2)}\n`;
  const next = withServerUrl(onlyOther, 'wss://new.trycloudflare.com');
  assert.deepEqual(JSON.parse(next.text), [
    { name: 'playtest_0', url: 'wss://tunnel.example' },
    { name: SERVER_NAME, url: 'wss://new.trycloudflare.com' },
  ]);
});

test('broken or non-list server files are not rewritten', () => {
  assert.equal(withServerUrl('not json', 'wss://new.trycloudflare.com'), null);
  assert.equal(withServerUrl('{"a":1}', 'wss://new.trycloudflare.com'), null);
});

test('a filled tunnel domain selects the fixed playtest_1 host and named tunnel', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'voxel-tunnel-config-'));
  try {
    const file = path.join(dir, 'tunnel.config.json');
    writeFileSync(file, JSON.stringify({ domain: 'example.com' }));
    const settings = playtestTunnelSettings({ configPath: file, env: {} });
    assert.equal(settings.domain, 'example.com');
    assert.equal(settings.playHost, 'play.voxel.example.com');
    assert.equal(settings.fixedUrl, 'https://play.voxel.example.com');
    assert.equal(settings.name, TUNNEL_NAME);

    const custom = playtestTunnelSettings({ configPath: file, env: { PLAYTEST1_TUNNEL_NAME: 'playtest' } });
    assert.equal(custom.name, 'playtest', 'the named tunnel can have another name');
    assert.equal(custom.fixedUrl, 'https://play.voxel.example.com');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an empty or missing tunnel config keeps the quick-tunnel fallback', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'voxel-tunnel-config-'));
  try {
    const empty = path.join(dir, 'empty.json');
    writeFileSync(empty, JSON.stringify({ domain: '' }));
    const settings = playtestTunnelSettings({ configPath: empty, env: {} });
    assert.equal(settings.fixedUrl, '');
    assert.equal(settings.playHost, '');
    const missing = playtestTunnelSettings({ configPath: path.join(dir, 'missing.json'), env: {} });
    assert.equal(missing.fixedUrl, '', 'a checkout without tunnel.config.json still uses a quick tunnel');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the newest quick-tunnel URL is read from cloudflared output', () => {
  const out = [
    'INF |  https://first-words.trycloudflare.com  |',
    'INF |  https://second-words.trycloudflare.com |',
  ].join('\n');
  assert.equal(tunnelUrlFromText(out), 'https://second-words.trycloudflare.com');
  assert.equal(tunnelUrlFromText('no tunnel here'), null);
  assert.equal(serverUrlOf('https://second-words.trycloudflare.com'), 'wss://second-words.trycloudflare.com');
});

test('a fresh server is ready only when the active bots reach the roster', () => {
  assert.equal(rosterReady(null), false);
  assert.equal(rosterReady({ activeBots: 0 }), false, 'a status without a roster is not ready');
  assert.equal(rosterReady({ roster: { bots: 30 }, activeBots: 0 }), false);
  assert.equal(rosterReady({ roster: { bots: 30 }, activeBots: 29 }), false);
  assert.equal(rosterReady({ roster: { bots: 30 }, activeBots: 30 }), true);
  assert.equal(rosterReady({ roster: { bots: 0 } }), true, 'a humans-only server is ready with zero bots');
});

test('restart backoff grows and is capped', () => {
  assert.equal(restartDelayMs(1), 2000);
  assert.equal(restartDelayMs(2), 4000);
  assert.equal(restartDelayMs(3), 8000);
  assert.equal(restartDelayMs(20), 30000);
});

test('Windows task XML quotes the user and paths and escapes markup', () => {
  const xml = buildWindowsTaskXml({
    user: 'PC\\a&b',
    vbsPath: 'C:\\repo\\logs\\playtest1-autostart.vbs',
    root: 'C:\\repo',
    wscript: 'C:\\Windows\\System32\\wscript.exe',
  });
  assert.match(xml, /<LogonTrigger>/);
  assert.match(xml, /<UserId>PC\\a&amp;b<\/UserId>/);
  assert.match(xml, /<Arguments>\/\/B \/\/Nologo &quot;C:\\repo\\logs\\playtest1-autostart\.vbs&quot;<\/Arguments>/);
  assert.match(xml, /<WorkingDirectory>C:\\repo<\/WorkingDirectory>/);
  assert.ok(xml.includes('DisallowStartIfOnBatteries>false'));
});

test('the Windows boot task starts before sign-in without a stored password', () => {
  const xml = buildWindowsTaskXml({
    user: 'PC\\alice',
    vbsPath: 'C:\\repo\\logs\\playtest1-autostart.vbs',
    root: 'C:\\repo',
    boot: true,
  });
  assert.match(xml, /<BootTrigger>/);
  assert.match(xml, /<LogonTrigger>/);
  assert.match(xml, /<LogonType>S4U<\/LogonType>/);
  assert.match(xml, /<UserId>PC\\alice<\/UserId>/);
  assert.ok(!xml.includes('<LogonType>Password</LogonType>'));
  assert.ok(!xml.includes('InteractiveToken'));
  assert.ok(!/password\s*=/i.test(xml), 'the task XML never carries a password');
});

test('the installer stops only a supervisor process, never a reused PID', () => {
  assert.equal(commandIsSupervisor('node scripts/supervise-playtest.mjs'), true);
  assert.equal(commandIsSupervisor('"C:\\Program Files\\nodejs\\node.exe" "C:\\repo\\scripts\\supervise-playtest.mjs"'), true);
  assert.equal(commandIsSupervisor('node scripts/other.mjs'), false);
  assert.equal(commandIsSupervisor(''), false);
});

test('the Windows VBS launcher runs node hidden and passes cloudflared', () => {
  const vbs = buildWindowsVbs({
    root: 'C:\\My Repo',
    node: 'C:\\Program Files\\nodejs\\node.exe',
    script: 'C:\\My Repo\\scripts\\supervise-playtest.mjs',
    cloudflared: 'C:\\Tools\\cloudflared.exe',
  });
  assert.ok(vbs.includes('shell.CurrentDirectory = "C:\\My Repo"'));
  assert.ok(vbs.includes('env("CLOUDFLARED") = "C:\\Tools\\cloudflared.exe"'));
  assert.ok(vbs.includes('shell.Run """C:\\Program Files\\nodejs\\node.exe"" ""C:\\My Repo\\scripts\\supervise-playtest.mjs""", 0, True'));
});

test('the Linux unit restarts the supervisor and keeps the cloudflared path', () => {
  const unit = buildSystemdUnit({
    root: '/home/me/voxel',
    node: '/usr/bin/node',
    script: '/home/me/voxel/scripts/supervise-playtest.mjs',
    pathEnv: '/usr/local/bin:/usr/bin',
    cloudflared: '/usr/local/bin/cloudflared',
  });
  assert.match(unit, /^\[Unit\]$/m);
  assert.match(unit, /^Restart=always$/m);
  assert.match(unit, /^WantedBy=default\.target$/m);
  assert.ok(unit.includes('ExecStart="/usr/bin/node" "/home/me/voxel/scripts/supervise-playtest.mjs"'));
  assert.ok(unit.includes('Environment="CLOUDFLARED=/usr/local/bin/cloudflared"'));
  const spaced = buildSystemdUnit({
    root: '/home/me/voxel & stuff',
    node: '/usr/bin/node',
    script: '/home/me/voxel & stuff/scripts/supervise-playtest.mjs',
  });
  assert.ok(spaced.includes('WorkingDirectory="/home/me/voxel & stuff"'));
});

test('the macOS LaunchAgent keeps the supervisor alive and escapes paths', () => {
  const plist = buildLaunchdPlist({
    root: '/Users/me/voxel & stuff',
    node: '/usr/local/bin/node',
    script: '/Users/me/voxel & stuff/scripts/supervise-playtest.mjs',
  });
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.match(plist, /<key>KeepAlive<\/key>\s*<true\/>/);
  assert.ok(plist.includes('/Users/me/voxel &amp; stuff'));
  assert.equal(xmlEscape('<a "b">'), '&lt;a &quot;b&quot;&gt;');
});

test('shared process checks validate pids, commands and pid files', () => {
  assert.equal(sharedCommandIsSupervisor, commandIsSupervisor, 'the installer re-exports the shared matcher');
  assert.equal(pidAlive(process.pid), true);
  assert.equal(pidAlive(0), false);
  assert.equal(pidAlive(-1), false);
  assert.equal(pidAlive(Number.NaN), false);
  assert.equal(pidAlive(99999999), false);
  assert.ok(processCommandLine(process.pid).length > 0, 'the current process has a command line');
  assert.equal(processCommandLine(99999999), '');

  const dir = mkdtempSync(path.join(tmpdir(), 'voxel-process-check-'));
  try {
    assert.equal(readPidFile(path.join(dir, 'missing.pid')), 0);
    const file = path.join(dir, 'supervisor.pid');
    writeFileSync(file, '4321\n');
    assert.equal(readPidFile(file), 4321);
    writeFileSync(file, 'not-a-pid\n');
    assert.equal(readPidFile(file), 0);
    writeFileSync(file, '0\n');
    assert.equal(readPidFile(file), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
