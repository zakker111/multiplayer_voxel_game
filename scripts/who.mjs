#!/usr/bin/env node
/**
 * Who is playing right now, in one command.
 *
 * Reads /api/status for the round clock and the roster (humans vs bots, per
 * team) and, when the admin endpoint answers, /api/admin/players for the names
 * and health of the human players. The admin endpoint is localhost-only unless
 * ADMIN_TOKEN is set, so names simply fall back to counts when that call is
 * refused — the command never fails over it.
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

const mmss = (ms) => {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

const isBot = (p) => String(p.id || '').startsWith('bot_') || String(p.name || '').startsWith('🤖');

try {
  const status = await getJson('/api/status');
  const round = status.round || {};
  const roster = status.roster || {};

  const clock =
    round.phase === 'intermission'
      ? `intermission — next round in ${mmss(round.intermission ?? round.timeLeft ?? 0)}`
      : (round.timeLeft ?? 0) <= 0
        ? `${round.phase ?? '?'} — clock expired, reset pending`
        : `${round.phase ?? '?'} — ${mmss(round.timeLeft)} left`;
  const wins = round.wins || {};
  const caps = round.captures || {};

  console.log(`Voxel FPS · ${base} · server time ${new Date(status.serverTime).toISOString().slice(11, 19)}Z`);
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
    const listed = await getJson('/api/admin/players', token ? { authorization: `Bearer ${token}` } : {});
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
