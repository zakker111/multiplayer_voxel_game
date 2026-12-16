#!/usr/bin/env node
/**
 * Install (or remove) playtest_1 autostart on the laptop.
 *
 * The installed autostart runs scripts/supervise-playtest.mjs, which starts the
 * game server and Cloudflare quick tunnel, waits for the bots to be active,
 * restarts either process if it stops, and publishes the tunnel URL.
 *
 * Platform behaviour:
 *   Windows: Task Scheduler task "VoxelPlaytest1". By default it runs at
 *            sign-in. `install --boot` also starts it at boot before sign-in,
 *            using Task Scheduler S4U so no password is stored. That option
 *            needs an Administrator terminal and the "Log on as a batch job"
 *            right (Administrators have it by default).
 *   Linux:   user systemd unit "voxel-playtest1.service", with linger so it
 *            starts at boot before sign-in when allowed.
 *   macOS:   LaunchAgent "com.voxel.playtest1" at login.
 *
 * Usage:
 *   node scripts/install-playtest-autostart.mjs [install [--boot]|uninstall|status]
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveCloudflared } from './supervise-playtest.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'supervise-playtest.mjs');
const TASK_NAME = 'VoxelPlaytest1';
const UNIT_NAME = 'voxel-playtest1.service';
const PLIST_LABEL = 'com.voxel.playtest1';
const PLIST_NAME = `${PLIST_LABEL}.plist`;

export function xmlEscape(value) {
  return String(value).replace(/[<>&'"]/g, (char) => ({
    '<': '&lt;',
    '>': '&gt;',
    '&': '&amp;',
    "'": '&apos;',
    '"': '&quot;',
  }[char]));
}

function vbsString(value) {
  return String(value).replace(/"/g, '""');
}

function isAbsoluteAny(value) {
  const text = String(value ?? '');
  return path.isAbsolute(text) || /^[A-Za-z]:[\\/]/.test(text);
}

/** Small hidden VBS launcher so the scheduled task shows no console window. */
export function buildWindowsVbs({ root, node, script, cloudflared = '' } = {}) {
  const command = `"${node}" "${script}"`;
  const lines = [
    'Option Explicit',
    'Dim shell, code',
    'Set shell = CreateObject("WScript.Shell")',
    `shell.CurrentDirectory = "${vbsString(root)}"`,
  ];
  if (cloudflared && isAbsoluteAny(cloudflared)) {
    lines.push('Dim env');
    lines.push('Set env = shell.Environment("PROCESS")');
    lines.push(`env("CLOUDFLARED") = "${vbsString(cloudflared)}"`);
  }
  lines.push(`code = shell.Run "${vbsString(command)}", 0, True`);
  lines.push('WScript.Quit code');
  return `${lines.join('\r\n')}\r\n`;
}

/**
 * Task Scheduler XML for the current user. By default the task starts at
 * sign-in with an interactive token. With `boot: true`, it also has a boot
 * trigger and uses S4U: Windows runs it before sign-in without storing the
 * user's password anywhere, but the token has no network credentials and
 * cannot open encrypted files.
 */
export function buildWindowsTaskXml({
  user,
  vbsPath,
  root = '',
  wscript = 'C:\\Windows\\System32\\wscript.exe',
  boot = false,
} = {}) {
  const args = `//B //Nologo "${vbsPath}"`;
  const logonTrigger = [
    '    <LogonTrigger>',
    '      <Enabled>true</Enabled>',
    `      <UserId>${xmlEscape(user)}</UserId>`,
    '    </LogonTrigger>',
  ];
  const triggers = boot
    ? [
      '    <BootTrigger>',
      '      <Enabled>true</Enabled>',
      '    </BootTrigger>',
      ...logonTrigger,
    ]
    : logonTrigger;
  const logonType = boot ? 'S4U' : 'InteractiveToken';
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    '  <RegistrationInfo>',
    '    <Description>Keep the Voxel playtest_1 server and tunnel running.</Description>',
    '  </RegistrationInfo>',
    '  <Triggers>',
    ...triggers,
    '  </Triggers>',
    '  <Principals>',
    '    <Principal id="Author">',
    `      <UserId>${xmlEscape(user)}</UserId>`,
    `      <LogonType>${logonType}</LogonType>`,
    '      <RunLevel>LeastPrivilege</RunLevel>',
    '    </Principal>',
    '  </Principals>',
    '  <Settings>',
    '    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>',
    '    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
    '    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
    '    <AllowHardTerminate>true</AllowHardTerminate>',
    '    <StartWhenAvailable>true</StartWhenAvailable>',
    '    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>',
    '    <IdleSettings>',
    '      <StopOnIdleEnd>false</StopOnIdleEnd>',
    '      <RestartOnIdle>false</RestartOnIdle>',
    '    </IdleSettings>',
    '    <AllowStartOnDemand>true</AllowStartOnDemand>',
    '    <Enabled>true</Enabled>',
    '    <Hidden>false</Hidden>',
    '    <RunOnlyIfIdle>false</RunOnlyIfIdle>',
    '    <WakeToRun>false</WakeToRun>',
    '    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>',
    '    <Priority>7</Priority>',
    '    <RestartOnFailure>',
    '      <Interval>PT1M</Interval>',
    '      <Count>10</Count>',
    '    </RestartOnFailure>',
    '  </Settings>',
    '  <Actions Context="Author">',
    '    <Exec>',
    `      <Command>${xmlEscape(wscript)}</Command>`,
    `      <Arguments>${xmlEscape(args)}</Arguments>`,
    `      <WorkingDirectory>${xmlEscape(root)}</WorkingDirectory>`,
    '    </Exec>',
    '  </Actions>',
    '</Task>',
    '',
  ].join('\r\n');
}

function systemdValue(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%');
}

/** Systemd user unit for Linux. */
export function buildSystemdUnit({
  root,
  node,
  script,
  pathEnv = process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
  cloudflared = '',
} = {}) {
  const lines = [
    '[Unit]',
    'Description=Voxel playtest_1 server and tunnel supervisor',
    'After=network.target',
    '',
    '[Service]',
    'Type=simple',
    `WorkingDirectory="${systemdValue(root)}"`,
    `ExecStart="${systemdValue(node)}" "${systemdValue(script)}"`,
    'Restart=always',
    'RestartSec=5',
    'TimeoutStopSec=30',
    `Environment="PATH=${systemdValue(pathEnv)}"`,
  ];
  if (cloudflared && isAbsoluteAny(cloudflared)) {
    lines.push(`Environment="CLOUDFLARED=${systemdValue(cloudflared)}"`);
  }
  lines.push(
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  );
  return lines.join('\n');
}

/** LaunchAgent plist for macOS. */
export function buildLaunchdPlist({
  root,
  node,
  script,
  pathEnv = process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
  cloudflared = '',
  logFile = path.join(root, 'logs', 'playtest1-launchd.log'),
} = {}) {
  const env = [
    '    <key>PATH</key>',
    `    <string>${xmlEscape(pathEnv)}</string>`,
  ];
  if (cloudflared && isAbsoluteAny(cloudflared)) {
    env.push('    <key>CLOUDFLARED</key>', `    <string>${xmlEscape(cloudflared)}</string>`);
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${PLIST_LABEL}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    `    <string>${xmlEscape(node)}</string>`,
    `    <string>${xmlEscape(script)}</string>`,
    '  </array>',
    '  <key>WorkingDirectory</key>',
    `  <string>${xmlEscape(root)}</string>`,
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <true/>',
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    ...env,
    '  </dict>',
    '  <key>StandardOutPath</key>',
    `  <string>${xmlEscape(logFile)}</string>`,
    '  <key>StandardErrorPath</key>',
    `  <string>${xmlEscape(logFile)}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

function say(line) {
  console.log(`autostart: ${line}`);
}

function runInherit(command, args) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32' && command.toLowerCase().endsWith('.cmd'),
  });
  if (result.error) throw new Error(`${command} could not run: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed with exit code ${result.status}`);
}

function runQuiet(command, args, options = {}) {
  return spawnSync(command, args, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60000,
    ...options,
  });
}

function ensureBuild() {
  const server = path.join(ROOT, 'dist', 'server.cjs');
  const client = path.join(ROOT, 'dist', 'index.html');
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const modules = path.join(ROOT, 'node_modules');
  const hasBuildTools = existsSync(path.join(modules, 'vite', 'package.json'))
    && existsSync(path.join(modules, 'esbuild', 'package.json'));
  if (!existsSync(modules) || !hasBuildTools) {
    say('dependencies are missing; running npm ci');
    runInherit(npm, ['ci', '--include=dev']);
  }
  say('building the game so the server includes the current code');
  runInherit(npm, ['run', 'build']);
  if (!existsSync(server) || !existsSync(client)) {
    throw new Error('build did not create dist/server.cjs and dist/index.html');
  }
}

function findCloudflared() {
  const bin = resolveCloudflared(ROOT, process.env);
  const probe = runQuiet(bin, ['--version'], { timeout: 8000 });
  if (probe.status === 0) {
    say(`cloudflared: ${bin}`);
    return bin;
  }
  say(`WARNING: cloudflared was not found (${bin}).`);
  say('Install cloudflared, or set CLOUDFLARED to its full path, then restart the service.');
  say('The game server will still run on LAN, but the public playtest_1 URL needs the tunnel.');
  return bin;
}

function currentWindowsUser() {
  const name = process.env.USERNAME || os.userInfo().username;
  const domain = process.env.USERDOMAIN;
  return domain ? `${domain}\\${name}` : name;
}

/** True when a process command line is this supervisor, not a reused PID. */
export function commandIsSupervisor(commandLine) {
  return /supervise-playtest\.mjs(?:["'\s]|$)/i.test(String(commandLine ?? ''));
}

function processCommandLine(pid) {
  if (process.platform === 'linux') {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ');
    } catch {
      return '';
    }
  }
  if (process.platform === 'win32') {
    const result = runQuiet('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`,
    ], { timeout: 10000 });
    return result.status === 0 ? String(result.stdout || '') : '';
  }
  const result = runQuiet('ps', ['-p', String(pid), '-o', 'command=']);
  return result.status === 0 ? String(result.stdout || '') : '';
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

/** Stop a manually started supervisor and wait for it to exit, so the new
 *  service/task can take the lock file and port without racing it. */
function stopSupervisorPid() {
  const pidFile = path.join(ROOT, 'logs', 'playtest1-supervisor.pid');
  let pid = 0;
  try {
    pid = Number(readFileSync(pidFile, 'utf8').trim());
  } catch {
    return;
  }
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (commandIsSupervisor(processCommandLine(pid))) {
    if (process.platform === 'win32') {
      runQuiet('taskkill', ['/PID', String(pid), '/T', '/F'], { timeout: 10000 });
    } else {
      try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ }
      // The supervisor may wait 10 s for its server and 5 s for its tunnel
      // before exiting; killing sooner would orphan those children.
      for (let i = 0; i < 200 && pidAlive(pid); i += 1) sleepSync(100);
      // A supervisor stuck past that budget would keep the lock file; force it.
      if (pidAlive(pid) && commandIsSupervisor(processCommandLine(pid))) {
        try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
        for (let i = 0; i < 30 && pidAlive(pid); i += 1) sleepSync(100);
      }
    }
  }
  // Remove the lock only when it still names the supervisor we stopped and
  // that process is gone; a fresh supervisor may already have replaced it.
  try {
    if (!pidAlive(pid) && Number(readFileSync(pidFile, 'utf8').trim()) === pid) unlinkSync(pidFile);
  } catch {
    /* already gone */
  }
}

function installWindows(cloudflared, { boot = false } = {}) {
  const logsDir = path.join(ROOT, 'logs');
  mkdirSync(logsDir, { recursive: true });
  const vbsPath = path.join(logsDir, 'playtest1-autostart.vbs');
  const xmlPath = path.join(logsDir, 'playtest1-autostart.xml');
  const wscript = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe');

  writeFileSync(vbsPath, buildWindowsVbs({
    root: ROOT,
    node: process.execPath,
    script: SCRIPT,
    cloudflared,
  }));
  const xml = buildWindowsTaskXml({
    user: currentWindowsUser(),
    vbsPath,
    root: ROOT,
    wscript,
    boot,
  });
  writeFileSync(xmlPath, `\ufeff${xml}`, 'utf16le');

  runQuiet('schtasks', ['/End', '/TN', TASK_NAME]);
  stopSupervisorPid();
  const create = runQuiet('schtasks', ['/Create', '/TN', TASK_NAME, '/XML', xmlPath, '/F']);
  if (create.status !== 0) {
    const detail = (create.stderr || create.stdout || create.error?.message || '').trim();
    const hint = boot
      ? '\n--boot needs an Administrator terminal (right-click Terminal, then Run as administrator). It stores no password.'
      : '';
    throw new Error(`schtasks /Create failed: ${detail}${hint}`);
  }
  say(boot
    ? `installed Task Scheduler task ${TASK_NAME}; it starts at boot before sign-in (no stored password) and now`
    : `installed Task Scheduler task ${TASK_NAME}; it starts at sign-in and now`);
  const start = runQuiet('schtasks', ['/Run', '/TN', TASK_NAME]);
  if (start.status !== 0) {
    say(`WARNING: the task was installed but could not start now: ${(start.stderr || start.stdout || '').trim()}`);
    say(`Start it with: schtasks /Run /TN ${TASK_NAME}`);
  }
  say(`logs: ${path.join(ROOT, 'logs', 'playtest1-supervisor.log')}`);
}

function uninstallWindows() {
  runQuiet('schtasks', ['/End', '/TN', TASK_NAME]);
  const del = runQuiet('schtasks', ['/Delete', '/TN', TASK_NAME, '/F']);
  if (del.status !== 0) say(`task ${TASK_NAME} was not present (or could not be removed)`);
  stopSupervisorPid();
  for (const name of ['playtest1-autostart.vbs', 'playtest1-autostart.xml']) {
    try {
      unlinkSync(path.join(ROOT, 'logs', name));
    } catch {
      /* already gone */
    }
  }
  say(`removed Task Scheduler task ${TASK_NAME}`);
}

function statusWindows() {
  const query = runQuiet('schtasks', ['/Query', '/TN', TASK_NAME]);
  if (query.status === 0) {
    const xml = runQuiet('schtasks', ['/Query', '/TN', TASK_NAME, '/XML'], { encoding: 'buffer' });
    const raw = Buffer.isBuffer(xml.stdout) ? xml.stdout : Buffer.from(xml.stdout || '');
    const xmlText = raw[0] === 0xff && raw[1] === 0xfe ? raw.toString('utf16le') : raw.toString('utf8');
    const startsAtBoot = xml.status === 0 && /<BootTrigger>/i.test(xmlText);
    say(`task ${TASK_NAME} is installed (${startsAtBoot ? 'at boot and sign-in, no stored password' : 'at sign-in'})`);
    const pidFile = path.join(ROOT, 'logs', 'playtest1-supervisor.pid');
    let pid = 0;
    try {
      pid = Number(readFileSync(pidFile, 'utf8').trim()) || 0;
    } catch {
      /* no supervisor running */
    }
    if (pid > 0) say(`supervisor pid file: ${pid}`);
    console.log(query.stdout.trim());
  } else {
    say(`task ${TASK_NAME} is NOT installed`);
  }
}

function installLinux(cloudflared) {
  const unitDir = path.join(os.homedir(), '.config', 'systemd', 'user');
  const unitPath = path.join(unitDir, UNIT_NAME);
  mkdirSync(unitDir, { recursive: true });
  writeFileSync(unitPath, buildSystemdUnit({
    root: ROOT,
    node: process.execPath,
    script: SCRIPT,
    pathEnv: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    cloudflared,
  }));

  const reload = runQuiet('systemctl', ['--user', 'daemon-reload']);
  if (reload.status !== 0) throw new Error(`systemctl --user daemon-reload failed: ${(reload.stderr || reload.error?.message || '').trim()}`);
  const enable = runQuiet('systemctl', ['--user', 'enable', UNIT_NAME]);
  if (enable.status !== 0) throw new Error(`systemctl --user enable ${UNIT_NAME} failed: ${(enable.stderr || enable.error?.message || '').trim()}`);
  // A supervisor started by hand holds the pid lock; stop it before the unit
  // starts, or the unit instance exits at once as a duplicate.
  stopSupervisorPid();
  const start = runQuiet('systemctl', ['--user', 'restart', UNIT_NAME]);
  if (start.status !== 0) throw new Error(`systemctl --user restart ${UNIT_NAME} failed: ${(start.stderr || start.error?.message || '').trim()}`);
  say(`installed ${unitPath}; it starts now and at boot`);

  const user = os.userInfo().username;
  const linger = runQuiet('loginctl', ['enable-linger', user]);
  if (linger.status !== 0) {
    say(`WARNING: could not turn on boot start for ${user}. Run: sudo loginctl enable-linger ${user}`);
  }
  say(`logs: ${path.join(ROOT, 'logs', 'playtest1-supervisor.log')}`);
}

function uninstallLinux() {
  const unitPath = path.join(os.homedir(), '.config', 'systemd', 'user', UNIT_NAME);
  runQuiet('systemctl', ['--user', 'disable', '--now', UNIT_NAME]);
  stopSupervisorPid();
  try {
    unlinkSync(unitPath);
  } catch {
    /* already gone */
  }
  runQuiet('systemctl', ['--user', 'daemon-reload']);
  say(`removed systemd user unit ${UNIT_NAME}`);
}

function statusLinux() {
  const unitPath = path.join(os.homedir(), '.config', 'systemd', 'user', UNIT_NAME);
  if (!existsSync(unitPath)) {
    say(`${UNIT_NAME} is NOT installed`);
    return;
  }
  const active = runQuiet('systemctl', ['--user', 'is-active', UNIT_NAME]);
  say(`${UNIT_NAME} is installed (${(active.stdout || '').trim() || 'unknown'})`);
}

function installMac(cloudflared) {
  const dir = path.join(os.homedir(), 'Library', 'LaunchAgents');
  const plistPath = path.join(dir, PLIST_NAME);
  mkdirSync(dir, { recursive: true });
  mkdirSync(path.join(ROOT, 'logs'), { recursive: true });
  writeFileSync(plistPath, buildLaunchdPlist({
    root: ROOT,
    node: process.execPath,
    script: SCRIPT,
    pathEnv: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    cloudflared,
  }));
  const uid = process.getuid();
  runQuiet('launchctl', ['bootout', `gui/${uid}/${PLIST_LABEL}`]);
  stopSupervisorPid();
  let boot = runQuiet('launchctl', ['bootstrap', `gui/${uid}`, plistPath]);
  if (boot.status !== 0) {
    boot = runQuiet('launchctl', ['load', '-w', plistPath]);
    if (boot.status !== 0) {
      throw new Error(`launchctl could not load ${plistPath}: ${(boot.stderr || boot.error?.message || '').trim()}`);
    }
  }
  say(`installed ${plistPath}; it starts at login and now`);
  say(`logs: ${path.join(ROOT, 'logs', 'playtest1-supervisor.log')}`);
}

function uninstallMac() {
  const plistPath = path.join(os.homedir(), 'Library', 'LaunchAgents', PLIST_NAME);
  runQuiet('launchctl', ['bootout', `gui/${process.getuid()}/${PLIST_LABEL}`]);
  runQuiet('launchctl', ['unload', '-w', plistPath]);
  stopSupervisorPid();
  try {
    unlinkSync(plistPath);
  } catch {
    /* already gone */
  }
  say(`removed LaunchAgent ${PLIST_LABEL}`);
}

function statusMac() {
  const plistPath = path.join(os.homedir(), 'Library', 'LaunchAgents', PLIST_NAME);
  if (!existsSync(plistPath)) {
    say(`${PLIST_LABEL} is NOT installed`);
    return;
  }
  const print = runQuiet('launchctl', ['print', `gui/${process.getuid()}/${PLIST_LABEL}`]);
  say(`${PLIST_LABEL} is installed (${print.status === 0 ? 'listed by launchd' : 'not running'})`);
}

function main() {
  const args = process.argv.slice(2);
  const boot = args.includes('--boot');
  const command = (args.find((arg) => !arg.startsWith('--')) || 'install').toLowerCase();
  const extra = args.filter((arg) => arg !== '--boot' && arg.toLowerCase() !== command);
  if (!['install', 'uninstall', 'status'].includes(command) || extra.length || (boot && command !== 'install')) {
    console.error('usage: node scripts/install-playtest-autostart.mjs [install [--boot]|uninstall|status]');
    process.exitCode = 2;
    return;
  }
  if (boot && process.platform !== 'win32') {
    console.error('autostart: --boot is only for Windows');
    process.exitCode = 2;
    return;
  }

  if (command === 'install') {
    ensureBuild();
    const cloudflared = findCloudflared();
    if (process.platform === 'win32') installWindows(cloudflared, { boot });
    else if (process.platform === 'linux') installLinux(cloudflared);
    else if (process.platform === 'darwin') installMac(cloudflared);
    else throw new Error(`unsupported platform: ${process.platform}`);
  } else if (command === 'uninstall') {
    if (process.platform === 'win32') uninstallWindows();
    else if (process.platform === 'linux') uninstallLinux();
    else if (process.platform === 'darwin') uninstallMac();
    else throw new Error(`unsupported platform: ${process.platform}`);
  } else if (process.platform === 'win32') statusWindows();
  else if (process.platform === 'linux') statusLinux();
  else if (process.platform === 'darwin') statusMac();
  else throw new Error(`unsupported platform: ${process.platform}`);
}

const runDirectly = process.argv[1]
  && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (runDirectly) {
  try {
    main();
  } catch (error) {
    console.error(`autostart: ${error.message}`);
    process.exitCode = 1;
  }
}
