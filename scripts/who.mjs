#!/usr/bin/env node
/**
 * Who is playing right now, in one command.
 *
 * Reads /api/status for the round clock, the roster (humans vs bots, per team)
 * and the upcoming phase flip, and — when the admin endpoint answers — the
 * server uptime and the names/health of the human players. The admin API is
 * localhost-only unless ADMIN_TOKEN is set, so uptime and names simply fall back
 * to a short note when those calls are refused — the command never fails over it.
 *
 * Usage: node scripts/who.mjs [url] [--token <ADMIN_TOKEN>]
 *   url  http://127.0.0.1:3333 or 84.249.14.158:3333 or just 3333
 *   env  GAME_URL, ADMIN_TOKEN, GAME_TIMEOUT_MS
 */

const rawArgs = process.argv.slice(2);
const tokenFlag = rawArgs.indexOf('--token');
const token = tokenFlag !== -1 ? rawArgs[tokenFlag + 1] : process.env.ADMIN_TOKEN || '';
const positional = rawArgs.filter((a, i) => !a.startsWith('--') && !(tokenFlag !== -1 && i === tokenFlag + 1));
const timeoutMs = Number(process.env.GAME_TIMEOUT_MS || 5000);

function resolveUrl(input) {
  const raw = (input || process.env.GAME_URL || 'http://127.0.0.1:3333').trim();
  if (/^\d+$/.test(raw)) return `http://127.0.0.1:${raw}`;
  if (/^https?:\/\//i.test(raw)) return raw.replace(/\/+$/, '');
  return `http://${raw.replace(/\/+$/, '')}`;
}

const base = resolveUrl(positional[0]);
const authHeaders = token ? { authorization: `Bearer ${token}` } : {};

async function getJson(path, headers = {}) {
  const res = await fetch(`${base}${path}`, {
    headers: { accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const err = new Error(`${path} -> HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

// RoundSnapshot.timeLeft / .intermission are fractional SECONDS, not ms.
const mmss = (seconds) => {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

const humanUp = (seconds) => {
  const total = Math.max(0, Math.round(seconds));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days) return `${days}d ${hours}h ${minutes}m`;
  if (hours) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  if (minutes) return `${minutes}m ${String(total % 60).padStart(2, '0')}s`;
  return `${total}s`;
};

/** Local wall-clock time, matching the machine's own clock and timezone. */
const clockAt = (ms) =>
  new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

const isBot = (p) =>
  String(p.id || '').startsWith('bot_') ||
  String(p.name || '').startsWith('🤖') ||
  /^bot\d+$/.test(String(p.name || ''));

try {
  const status = await getJson('/api/status');
  const round = status.round || {};
  const roster = status.roster || {};
  const serverNow = Number(status.serverTime) || Date.now();

  // Uptime lives only on the admin surface; a refused read just drops the
  // number rather than failing the whole command.
  let uptimeSec = null;
  try {
    const admin = await getJson('/api/admin/status', authHeaders);
    if (typeof admin.uptimeSec === 'number') uptimeSec = admin.uptimeSec;
  } catch (err) {
    if (err.status !== 401 && err.status !== 403) throw err;
  }

  const intermission = round.phase === 'intermission';
  const left = Math.max(0, Number(intermission ? round.intermission : round.timeLeft) || 0);
  const flipAt = serverNow + left * 1000;
  const clock =
    left <= 0
      ? `${round.phase ?? '?'} — clock expired, reset pending`
      : intermission
        ? `intermission — next round in ${mmss(left)} · starts ${clockAt(flipAt)} local`
        : `${round.phase ?? '?'} — ${mmss(left)} left · ends ${clockAt(flipAt)} local`;
  const wins = round.wins || {};
  const caps = round.captures || {};

  console.log(`Voxel FPS · ${base} · server time ${new Date(serverNow).toISOString().slice(11, 19)}Z`);
  console.log(
    uptimeSec === null
      ? 'Uptime: unknown — /api/admin/status refused this client (localhost-only without ADMIN_TOKEN)'
      : `Uptime: ${humanUp(uptimeSec)} — up since ${clockAt(serverNow - uptimeSec * 1000)} local`,
  );
  console.log(`Round ${round.round ?? '?'} · ${clock}`);
  console.log(
    `Rounds won: blue ${wins.blue ?? 0} — ${wins.red ?? 0} red   ·   ` +
      `captures this round: blue ${caps.blue ?? 0} — ${caps.red ?? 0} red`,
  );
  console.log(
    `Humans: ${roster.humans ?? 0}/${status.maxPlayers ?? '?'} seats   ·   ` +
      `roster blue ${roster.blue ?? 0}, red ${roster.red ?? 0}   ·   ` +
      `${roster.bots ?? 0} bots`,
  );
  if (status.requiresPassword) console.log('This match requires a password.');

  let players = null;
  try {
    const listed = await getJson('/api/admin/players', authHeaders);
    players = (listed.players || []).filter((p) => !isBot(p));
  } catch (err) {
    if (err.status !== 401 && err.status !== 403) throw err;
  }

  if (players === null) {
    console.log('\nNames unavailable: /api/admin/players refused this client (localhost-only without ADMIN_TOKEN).');
  } else if (!players.length) {
    console.log('\nNo human players connected — the match is bots only.');
  } else {
    console.log('\nNAME              TEAM  HP   STATE');
    for (const p of players.sort((a, b) => a.team.localeCompare(b.team) || a.name.localeCompare(b.name))) {
      const state = p.isSpectating ? 'spectating' : p.isDead ? 'dead' : 'alive';
      console.log(
        `${String(p.name).slice(0, 17).padEnd(17)} ${String(p.team).padEnd(5)} ${String(p.hp).padStart(3)}  ${state}`,
      );
    }
  }
} catch (err) {
  const hint = err.name === 'TimeoutError' ? 'timed out' : 'nothing answered — is the server running?';
  console.error(`who: cannot read ${base}/api/status — ${err.message} (${hint})`);
  process.exit(1);
}
