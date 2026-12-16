/** Process checks shared by the playtest supervisor, restart and autostart scripts. */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** True when a process with this pid exists (EPERM means it exists but is not ours). */
export function pidAlive(pid) {
  const target = Number(pid);
  if (!Number.isInteger(target) || target <= 0) return false;
  try {
    process.kill(target, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

/** The command line of a process, or '' when it cannot be read. */
export function processCommandLine(pid) {
  if (!pidAlive(pid)) return '';
  if (process.platform === 'linux') {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim();
    } catch {
      return '';
    }
  }
  try {
    if (process.platform === 'win32') {
      return execFileSync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`,
      ], {
        encoding: 'utf8',
        timeout: 10000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    }
    return execFileSync('ps', ['-p', String(pid), '-o', 'command='], {
      encoding: 'utf8',
      timeout: 10000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

/** True when a process command line is the playtest supervisor. */
export function commandIsSupervisor(commandLine) {
  return /supervise-playtest\.mjs(?:["'\s]|$)/i.test(String(commandLine ?? ''));
}

/** Read a positive integer pid from a file, or 0 when missing or invalid. */
export function readPidFile(file) {
  try {
    const pid = Number(readFileSync(file, 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : 0;
  } catch {
    return 0;
  }
}
