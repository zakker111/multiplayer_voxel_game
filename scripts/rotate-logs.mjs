#!/usr/bin/env node
/**
 * Size-based rotation for the server log.
 *
 * Uses "copytruncate": the live file is copied to <log>.1 and then truncated to
 * zero bytes in place. The running service keeps writing to the same open file
 * descriptor (systemd opens it once with O_APPEND), so no restart is needed and
 * the writable handle stays valid — the trade-off is that a log line written
 * during the copy/truncate window (milliseconds) can be lost.
 *
 * Keeps <log>.1 … <log>.KEEP, dropping the oldest first, so the total on disk
 * stays bounded by (KEEP + 1) * MAX_BYTES.
 *
 * Usage: node scripts/rotate-logs.mjs [--file PATH] [--max-bytes N] [--keep N]
 *                                     [--dry-run] [--force]
 */

import { copyFileSync, existsSync, renameSync, statSync, truncateSync, unlinkSync } from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);

function opt(name, envName, fallback) {
  const i = argv.indexOf(`--${name}`);
  if (i !== -1 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1];
  return process.env[envName] ?? fallback;
}

function positiveInt(raw, label) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    console.error(`rotate: ${label} must be a positive integer, got "${raw}"`);
    process.exit(2);
  }
  return n;
}

const file = path.resolve(opt('file', 'LOG_FILE', 'logs/systemd.log'));
const maxBytes = positiveInt(opt('max-bytes', 'MAX_BYTES', 5 * 1024 * 1024), '--max-bytes');
const keep = positiveInt(opt('keep', 'KEEP', 5), '--keep');

const human = (bytes) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${(bytes / 1024).toFixed(1)} KB`);

if (!existsSync(file)) {
  console.log(`rotate: ${file} does not exist — nothing to do`);
  process.exit(0);
}

const size = statSync(file).size;
if (size < maxBytes && !flag('force')) {
  console.log(`rotate: ${file} is ${human(size)} (limit ${human(maxBytes)}) — no rotation needed`);
  process.exit(0);
}

if (flag('dry-run')) {
  console.log(`[dry-run] would rotate ${file} (${human(size)}) into ${path.basename(file)}.1 and keep ${keep} older copies`);
  process.exit(0);
}

// Drop the oldest copy, shift the rest up, then copy + truncate the live file.
const oldest = `${file}.${keep}`;
if (existsSync(oldest)) unlinkSync(oldest);
for (let i = keep - 1; i >= 1; i -= 1) {
  const from = `${file}.${i}`;
  if (existsSync(from)) renameSync(from, `${file}.${i + 1}`);
}
copyFileSync(file, `${file}.1`);
truncateSync(file, 0);

console.log(
  `rotate: ${path.basename(file)} ${human(size)} -> ${path.basename(file)}.1, live file truncated to 0 bytes ` +
    `(keeps ${keep} copies, max ${human((keep + 1) * maxBytes)} on disk)`,
);
