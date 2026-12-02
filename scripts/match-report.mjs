// Live-match report: record a running server's event stream and report what the
// bots actually did with the hardware — structures built, who crewed the guns,
// how long they stayed, why they left, and what killed the builds.
//
//   node scripts/match-report.mjs --record 300              # 5 min from :3000
//   node scripts/match-report.mjs --record 600 --port 3216 --out /tmp/m.jsonl
//   node scripts/match-report.mjs --file /tmp/m.jsonl       # analyse a recording
//   node scripts/match-report.mjs --file /tmp/m.jsonl --json
//
// Recording mode attaches to the server's /api/game/events stream (the same one
// the browser client reads), so every number in the report is what a client was
// actually told. The stream is kept as JSONL, so the report can be re-run, or an
// older recording re-analysed, without touching the server.
//
// The analysis only uses what is broadcast — positions, hp, ammo, gunnerId and
// damage events — never internal AI state. That keeps it honest about what a
// player could observe; it also means the report cannot say *which* gate kept a
// gun empty (role, cooldown, an enemy inside the gate), only that it was empty
// and whether a team-mate was standing close enough to have taken it.
import { createReadStream, createWriteStream, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

// Bot-AI thresholds the empty-gun diagnosis is measured against. `--check
// -constants` re-reads them from the source so the report cannot quietly drift.
const GATES = {
  recruitRange: 16,   // GUN_RECRUIT_RANGE: how far a bot will walk for a gun
  idleSeconds: 12,    // GUN_IDLE_SECONDS: leave after this long with no target
  leaveHp: 0.35,      // GUN_LEAVE_HP: leave the seat at this fraction of hp
  combatGate: 10,     // bots only look for a gun with no enemy inside 10 m
};
const GUN_KINDS = new Set(['mgNest', 'cannon', 'mortar']);

const usage = `Live-match report for the voxel server.

  --record <seconds>   record a live match for N seconds, then report on it
  --file <path>        report on an existing recording (JSONL)
  --port <n>           server port to record from (default 3000)
  --host <addr>        server host (default 127.0.0.1)
  --out <path>         keep the recording here (default /tmp/voxel-match-<time>.jsonl)
  --json               print the summary as JSON instead of a text report
  --check-constants    compare the report's bot-AI thresholds with the shared bot rules
  -h, --help           this text

Examples
  node scripts/match-report.mjs --record 600 --port 3216
  node scripts/match-report.mjs --file /tmp/voxel-match-2026-11-28T10-09-16.jsonl --json`;

const args = process.argv.slice(2);
const has = (name) => args.includes(`--${name}`);
const flag = (name, fallback = null) => {
  const i = args.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const value = args[i + 1];
  return value === undefined || value.startsWith('--') ? true : value;
};

if (has('help') || args.includes('-h') || args.length === 0) {
  console.log(usage);
  process.exit(args.length === 0 ? 1 : 0);
}

/** Re-read the bot thresholds from the source and report any drift. */
const compareConstants = () => {
  // Both bot hosts read these from one module, so that is the source of truth.
  const source = readFileSync(new URL('../src/shared/botBrain.ts', import.meta.url), 'utf8');
  const sourceValues = {
    recruitRange: Number(/GUN_RECRUIT_RANGE = ([\d.]+)/.exec(source)?.[1]),
    idleSeconds: Number(/GUN_IDLE_SECONDS = ([\d.]+)/.exec(source)?.[1]),
    leaveHp: Number(/GUN_LEAVE_HP = ([\d.]+)/.exec(source)?.[1]),
    combatGate: 10, // the "nearestDist > 10" recruit gate is inline, not a constant
  };
  const rows = Object.entries(sourceValues).map(([key, value]) => {
    const same = value === GATES[key];
    return `  ${key}: report ${GATES[key]} · source ${Number.isFinite(value) ? value : 'not found'} ${same ? '✓' : '✗'}`;
  });
  console.log(`bot-AI thresholds vs src/shared/botBrain.ts:\n${rows.join('\n')}`);
  return Object.entries(sourceValues).every(([key, value]) => value === GATES[key]);
};

const host = String(flag('host', '127.0.0.1'));
const port = Number(flag('port', 3000));

/** Attach to the server's event stream and keep it as JSONL. */
const record = async (seconds, out) => {
  const url = `http://${host}:${port}/api/game/events`;
  let res;
  try {
    res = await fetch(url);
  } catch (error) {
    throw new Error(`cannot reach ${url} (${error.message}) — is the server running?`);
  }
  if (!res.ok || !res.body) throw new Error(`${url} answered ${res.status}`);

  const file = createWriteStream(out);
  const started = Date.now();
  const deadline = started + seconds * 1000;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let count = 0;

  // Progress goes to stderr so `--json` keeps stdout machine-readable.
  console.error(`recording ${seconds}s from ${url} → ${out}`);
  for (;;) {
    if (Date.now() >= deadline) break;
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n\n');
    buffer = parts.pop() ?? '';
    for (const part of parts) {
      const line = part.split('\n').find((l) => l.startsWith('data: '));
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line.slice(6)); } catch { continue; }
      file.write(`${JSON.stringify({ t: Date.now() - started, msg })}\n`);
      count += 1;
    }
  }
  await new Promise((resolve) => file.end(resolve));
  await reader.cancel().catch(() => {});
  console.error(`recorded ${count} messages in ${Math.round((Date.now() - started) / 1000)}s`);
};

/**
 * Walk a recording once and collect the report.
 *
 * Gun time is accumulated between consecutive snapshots of that gun, so
 * "crewed", "empty with ammo" and "empty after the belt ran dry" are real
 * seconds, not message counts. Once a second the analysis also samples whether
 * a team-mate was inside the recruit range of an empty gun: that is the
 * difference between "nobody was there" and "somebody was there and did not
 * take it".
 */
const analyse = async (file) => {
  const players = new Map(); // id -> {name, team, hp, dead, pos, isBot}
  const guns = new Map();
  const damage = [];
  const wrecks = [];
  const shots = [];
  let deaths = 0;
  let firstT = null;
  let lastT = 0;
  let sampledSecond = -1;

  const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const t = row.t / 1000;
    lastT = t;
    if (firstT === null) firstT = t;
    const msg = row.msg;

    if (msg.type === 'playerUpdated') {
      const s = msg.state;
      players.set(s.id, { name: s.name, team: s.team, hp: s.hp, dead: s.isDead, pos: s.position, isBot: s.isBot });
    } else if (msg.type === 'playerDied') {
      deaths += 1;
    } else if (msg.type === 'playerShot') {
      shots.push({ t, weapon: msg.weapon });
      if (shots.length > 60) shots.shift();
    } else if (msg.type === 'emplacementDamaged') {
      damage.push({ t, damage: msg.damage, hp: msg.hp });
    } else if (msg.type === 'emplacementsUpdated') {
      for (const snap of msg.emplacements) {
        let gun = guns.get(snap.id);
        if (!gun) {
          gun = {
            id: snap.id, kind: snap.kind, team: snap.team, pos: snap.position,
            first: t, last: t, lastSeen: t, maxHp: snap.hp,
            ammo: snap.ammo, ammoStart: snap.ammo, dryAt: null, wrecked: false,
            crew: [], cur: null,
            time: { crewed: 0, loaded: 0, dry: 0, mateNear: 0 },
          };
          guns.set(snap.id, gun);
        }
        if (gun.lastSeen !== null) {
          const gap = t - gun.lastSeen;
          if (gun.cur) gun.time.crewed += gap;
          else if (gun.ammo === 0) gun.time.dry += gap;
          else gun.time.loaded += gap;
        }
        gun.lastSeen = t;
        gun.last = t;
        gun.pos = snap.position;
        gun.maxHp = Math.max(gun.maxHp, snap.hp ?? 0);
        if (snap.ammo === 0 && gun.ammo > 0) gun.dryAt = t;
        gun.ammo = snap.ammo;
        if (snap.wreck && !gun.wrecked) {
          gun.wrecked = true;
          wrecks.push({ t, id: gun.id, kind: gun.kind, team: gun.team });
        }
        const prev = gun.cur?.gunner ?? null;
        const next = snap.gunnerId ?? null;
        if (prev !== next) {
          if (gun.cur) {
            gun.cur.end = t;
            gun.cur.leftAmmo = snap.ammo;
            gun.cur.leftHp = snap.hp;
          }
          gun.cur = next
            ? { gunner: next, start: t, end: null, leftAmmo: null, leftHp: null, open: false }
            : null;
          if (gun.cur) gun.crew.push(gun.cur);
        }
      }
    }

    // Once a second: was anyone actually available for an empty, loaded gun?
    const second = Math.floor(t);
    if (second !== sampledSecond) {
      sampledSecond = second;
      for (const gun of guns.values()) {
        if (!GUN_KINDS.has(gun.kind) || gun.cur || gun.wrecked || gun.ammo === 0) continue;
        for (const p of players.values()) {
          if (!p.isBot || p.dead || p.team !== gun.team) continue;
          if (Math.hypot(p.pos.x - gun.pos.x, p.pos.z - gun.pos.z) <= GATES.recruitRange) {
            gun.time.mateNear += 1;
            break;
          }
        }
      }
    }
  }

  for (const gun of guns.values()) {
    if (!gun.cur) continue;
    gun.cur.end = gun.last;
    gun.cur.leftAmmo = gun.ammo;
    gun.cur.leftHp = gun.maxHp;
    gun.cur.open = true;
  }

  const nameOf = (id) => players.get(id)?.name ?? id;
  const list = [...guns.values()].filter((g) => GUN_KINDS.has(g.kind));
  const episodes = list.flatMap((g) => g.crew.map((e) => ({ ...e, gun: g })));
  const finished = episodes.filter((e) => !e.open);
  const dwells = episodes.map((e) => +(e.end - e.start).toFixed(1)).sort((a, b) => a - b);
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const quantile = (a, p) => a[Math.min(a.length - 1, Math.floor(p * a.length))] ?? 0;

  const built = {};
  for (const gun of guns.values()) {
    const key = `${gun.kind}/${gun.team}`;
    built[key] ??= { built: 0, wrecked: 0 };
    built[key].built += 1;
  }
  for (const w of wrecks) {
    const key = `${w.kind}/${w.team}`;
    if (built[key]) built[key].wrecked += 1;
  }

  // A spectator connection (an observer or a browser tab that only watches) is
  // broadcast without a name; it is not a player who could have crewed a gun.
  const bots = [...players.values()].filter((p) => p.isBot).length;
  const humans = [...players.values()].filter((p) => !p.isBot && p.name).length;

  return {
    seconds: Math.round(lastT - firstT),
    players: { total: bots + humans, bots, humans, observers: players.size - bots - humans },
    deaths,
    structures: built,
    wrecks: wrecks.length,
    damage: {
      hits: damage.length,
      hp: damage.reduce((sum, d) => sum + (d.damage ?? 0), 0),
      // A hit is broadcast without its shooter: the weapon of the most recent
      // shot within a quarter second is the closest honest attribution.
      byWeapon: damage.reduce((acc, d) => {
        const shot = [...shots].reverse().find((s) => d.t - s.t >= 0 && d.t - s.t < 1);
        const key = shot?.weapon ?? 'unattributed';
        acc[key] = (acc[key] ?? 0) + 1;
        return acc;
      }, {}),
    },
    crew: {
      episodes: episodes.length,
      dwell: { mean: +mean(dwells).toFixed(1), median: quantile(dwells, 0.5), p90: quantile(dwells, 0.9) },
      exits: {
        dry: finished.filter((e) => e.leftAmmo === 0).length,
        wrecked: finished.filter((e) => e.leftHp === 0).length,
        idle: finished.filter((e) => e.leftAmmo > 0 && e.leftHp > 0).length,
      },
      guns: list.map((g) => ({
        id: g.id,
        kind: g.kind,
        team: g.team,
        pos: { x: Math.round(g.pos.x), z: Math.round(g.pos.z) },
        hands: g.crew.length,
        crewers: [...new Set(g.crew.map((e) => nameOf(e.gunner)))],
        dwells: g.crew.map((e) => +(e.end - e.start).toFixed(1)),
        life: +Math.round(g.last - g.first),
        crewed: +g.time.crewed.toFixed(0),
        emptyLoaded: +g.time.loaded.toFixed(0),
        emptyDry: +g.time.dry.toFixed(0),
        mateNearSeconds: +g.time.mateNear.toFixed(0),
        ammo: { start: g.ammoStart, end: g.ammo, dryAt: g.dryAt === null ? null : +g.dryAt.toFixed(0) },
      })),
    },
  };
};

const text = (r) => {
  const lines = [];
  const pct = (a, b) => (b > 0 ? `${Math.round((100 * a) / b)}%` : '—');
  const observers = r.players.observers ? `, ${r.players.observers} observers` : '';
  const human = `${r.players.humans} ${r.players.humans === 1 ? 'human' : 'humans'}`;
  lines.push(`Voxel match report — ${r.seconds}s · ${r.players.bots} bots, ${human}${observers} · ${r.deaths} deaths`);

  lines.push('\nStructures');
  const built = Object.entries(r.structures);
  if (built.length === 0) lines.push('  none placed');
  for (const [key, v] of built) lines.push(`  ${key}: ${v.built} built, ${v.wrecked} wrecked`);

  lines.push('\nBuilds under fire');
  if (r.damage.hits === 0) lines.push('  no hits recorded');
  else {
    const by = Object.entries(r.damage.byWeapon).map(([k, v]) => `${k} ${v}`).join(', ');
    lines.push(`  ${r.damage.hits} hits · ${r.damage.hp} hp applied · ${r.wrecks} wrecks`);
    lines.push(`  weapon behind each hit, approximate (nearest shot in the previous second; gun fire is never a shot): ${by}`);
  }

  lines.push('\nGun crews');
  if (r.crew.episodes === 0) lines.push('  no gun was ever crewed');
  else {
    const gunCount = `${r.crew.guns.length} ${r.crew.guns.length === 1 ? 'gun' : 'guns'}`;
    lines.push(`  ${r.crew.episodes} crew ${r.crew.episodes === 1 ? 'episode' : 'episodes'} across ${gunCount}`);
    lines.push(`  dwell: mean ${r.crew.dwell.mean}s · median ${r.crew.dwell.median}s · p90 ${r.crew.dwell.p90}s`);
    lines.push(`  hand-offs: belt empty ${r.crew.exits.dry} · gun destroyed ${r.crew.exits.wrecked} · otherwise idle/targetless ${r.crew.exits.idle}`);
    if (Math.abs(r.crew.dwell.median - GATES.idleSeconds) <= 1) {
      lines.push(`  (a median at GUN_IDLE_SECONDS=${GATES.idleSeconds} means crews left on the idle rule, not from damage or an empty belt)`);
    }
    for (const g of r.crew.guns) {
      const who = g.crewers.length ? g.crewers.join(', ') : 'nobody';
      const dwells = g.dwells.length ? g.dwells.map((d) => `${d}s`).join(' ') : '—';
      lines.push(`\n  ${g.id} ${g.kind} ${g.team} @${g.pos.x},${g.pos.z}`);
      lines.push(`    ${g.hands} ${g.hands === 1 ? 'hand' : 'hands'} (${who}) · life ${g.life}s · crewed ${g.crewed}s (${pct(g.crewed, g.life)})`);
      lines.push(`    dwells ${dwells}`);
      const belt = g.ammo.dryAt === null ? `belt ${g.ammo.start}→${g.ammo.end}` : `belt ${g.ammo.start}→0 at ${g.ammo.dryAt}s`;
      lines.push(`    ${belt} · empty with rounds ${g.emptyLoaded}s · empty after dry ${g.emptyDry}s`);
      if (g.mateNearSeconds > 0) {
        lines.push(`    while empty with rounds, a team-mate was inside ${GATES.recruitRange}m for ${g.mateNearSeconds}s`);
      }
      if (g.emptyDry > 5 && g.emptyDry >= g.emptyLoaded) {
        lines.push('    → most of its idle life was spent dry; bots have no reload, and a gun at ammo 0 is skipped for the seat');
      }
    }
  }
  lines.push(`\nMeasured against: recruit range ${GATES.recruitRange}m · idle ${GATES.idleSeconds}s · leave at ${Math.round(GATES.leaveHp * 100)}% hp · no-enemy gate ${GATES.combatGate}m`);
  lines.push('Bot role and AI task are not on the wire: the report shows a gun was empty and whether somebody was near, not which gate stopped them.');
  return lines.join('\n');
};

const main = async () => {
  if (has('check-constants')) {
    process.exitCode = compareConstants() ? 0 : 1;
    return;
  }
  let file = flag('file');
  if (file === true) throw new Error('--file wants a path to a recording');
  if (file) console.error(`analysing ${file}`);
  else {
    const seconds = Number(flag('record', 300));
    if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('--record wants a positive number of seconds');
    const out = String(flag('out', `/tmp/voxel-match-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`));
    await record(seconds, out);
    file = out;
  }
  const report = await analyse(file);
  console.log(has('json') ? JSON.stringify(report, null, 2) : `\n${text(report)}`);
};

main().catch((error) => {
  console.error(`match-report: ${error.message}`);
  process.exitCode = 1;
});
