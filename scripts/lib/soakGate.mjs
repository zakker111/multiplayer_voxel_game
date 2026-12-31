// The bot soak gate's verdict, kept apart from the match run so a test can
// judge a made-up report without simulating a round.
//
// scripts/measure-bots.mjs builds the report from a real ServerGame and asks
// this module whether the soak passes. The checks:
//   - no bot freeze in a mobile state,
//   - stuck recoveries under a per-bot limit,
//   - both home trench lines standing inside the early window,
//   - enough flag pickups that the bots actually reach a flag.
//
// Every check comes back with an id, so the caller can name the check it cares
// about (the pickup retry) instead of matching on message text.

/** Seconds a mobile bot may go without travel before it counts as frozen. */
export const FREEZE_SECONDS = 45;
/** Metres a mobile bot must travel in FREEZE_SECONDS. A blocked bot covers less. */
export const FREEZE_PATH_METRES = 2;
/** Stuck recoveries allowed per bot per 10 minutes. */
export const RECOVERY_LIMIT_PER_BOT = 10;
/** Both home trench lines must stand complete inside this early window. */
export const HOME_LINE_EARLY_WINDOW_SECONDS = 120;
/** Flag pickups a soak must show, per bot per minute. A match where bots fight
 *  and die but never reach a flag is broken even with clean ticks and a
 *  standing home line. One pickup per 50 bot-minutes gives the CI soak
 *  (16 bots a side, 5 min) a floor of 3 touches, still well under the 3-7
 *  measured runs make there, so one low round passes instead of tripping the
 *  gate. A short match can still miss the floor on an unlucky round, so the
 *  caller retries once with another seed. */
export const PICKUPS_PER_BOT_MINUTE = 1 / 50;

/** Pickups a soak of this size must show, never less than one. */
export function pickupMinimum(playerCount, minutes) {
  return Math.max(1, Math.floor(playerCount * minutes * PICKUPS_PER_BOT_MINUTE));
}

/**
 * Judge one soak report.
 *
 * @param {object} report
 * @param {number} report.freezes       bots that froze
 * @param {number} report.recoveries    stuck recoveries in the run
 * @param {number} report.playerCount   bodies in the match
 * @param {number} report.minutes       match length
 * @param {number} report.pickups       flag pickups in the run
 * @param {number} report.worstPathMetres  worst frozen travel, for the message
 * @param {string} report.worstPath     where that freeze happened
 * @param {Record<string, {columnsBuilt: number, columnsTotal: number, finishedAtSeconds: number|null}>} report.homeTrenchLines
 * @returns {{ ok: boolean, checks: Array<{id: string, ok: boolean, message: string}>, problems: string[], minimumPickups: number, passLine: string }}
 */
export function evaluateSoakGate(report) {
  const {
    freezes, recoveries, playerCount, minutes, pickups,
    worstPathMetres, worstPath, homeTrenchLines,
  } = report;
  const recoveryLimit = Math.round(RECOVERY_LIMIT_PER_BOT * playerCount * (minutes / 10));
  const minimumPickups = pickupMinimum(playerCount, minutes);
  const checks = [];

  checks.push({
    id: 'freeze',
    ok: !(freezes > 0),
    message: `${freezes} bot freeze(s) (under ${FREEZE_PATH_METRES} m in ${FREEZE_SECONDS}s in a mobile state; worst ${Number(worstPathMetres ?? 0).toFixed(1)} m ${worstPath ?? ''})`,
  });
  checks.push({
    id: 'recoveries',
    ok: !(recoveries > recoveryLimit),
    message: `${recoveries} stuck recoveries over the limit of ${recoveryLimit}`,
  });

  const lateLines = ['blue', 'red'].filter((team) => {
    const line = homeTrenchLines[team];
    return line.finishedAtSeconds === null || line.finishedAtSeconds > HOME_LINE_EARLY_WINDOW_SECONDS;
  });
  const lateDetail = lateLines.map((team) => {
    const line = homeTrenchLines[team];
    const when = line.finishedAtSeconds === null ? 'never finished' : `finished at ${line.finishedAtSeconds}s`;
    return `${team} ${line.columnsBuilt}/${line.columnsTotal} columns, ${when}`;
  }).join('; ');
  checks.push({
    id: 'homeLine',
    ok: lateLines.length === 0,
    message: `home trench line incomplete after ${HOME_LINE_EARLY_WINDOW_SECONDS}s (${lateDetail})`,
  });

  checks.push({
    id: 'pickup',
    ok: pickups >= minimumPickups,
    message: `${pickups} flag pickup(s) in ${minutes} min, under the minimum of ${minimumPickups}: the bots fought but never reached a flag`,
  });

  const passLine = `[bot soak gate] PASS: 0 freezes, ${recoveries} recoveries (limit ${recoveryLimit}), `
    + `home lines complete at blue ${homeTrenchLines.blue.finishedAtSeconds}s / red ${homeTrenchLines.red.finishedAtSeconds}s `
    + `(window ${HOME_LINE_EARLY_WINDOW_SECONDS}s), ${pickups} flag pickup(s) (minimum ${minimumPickups})`;
  return {
    ok: checks.every((check) => check.ok),
    checks,
    problems: checks.filter((check) => !check.ok).map((check) => check.message),
    minimumPickups,
    passLine,
  };
}
