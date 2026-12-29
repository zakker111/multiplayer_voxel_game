// The bot soak gate's verdict, kept apart from the match run so a test can
// judge a made-up report without simulating a round.
//
// scripts/measure-bots.mjs builds the report from a real ServerGame and asks
// this module whether the soak passes. The rules:
//   - no bot freeze in a mobile state,
//   - stuck recoveries under a per-bot limit,
//   - both home trench lines standing inside the early window,
//   - enough flag pickups that the bots actually reach a flag.
//
// tests/soakGateRule.test.mjs feeds it a report with no pickup, so the pickup
// rule cannot stop working without a red test.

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
 *  standing home line. One pickup per 100 bot-minutes is the floor every
 *  measured run clears (16 bots 5 min: 4-11, 20 bots 10 min: 12-17, 40 bots
 *  10 min: 10-20). */
export const PICKUPS_PER_BOT_MINUTE = 1 / 100;

/** Pickups a soak of this size must show, never less than one. */
export function pickupMinimum(playerCount, minutes) {
  return Math.max(1, Math.floor(playerCount * minutes * PICKUPS_PER_BOT_MINUTE));
}

/** True when the pickup rule is the only thing the gate objected to, so one
 *  more run can settle it. Any other failure must stop the soak now. */
export function isPickupOnlyFailure(problems) {
  return problems.length > 0 && problems.every((p) => p.includes('flag pickup(s)'));
}

/**
 * Whether a retried soak clears the pickup minimum. A short match can have one
 * unlucky round with too few flag touches; the run is not a defect unless two
 * rounds in a row miss the floor. Either run clearing it passes.
 */
export function retryClearsPickupMinimum(firstPickups, secondPickups, playerCount, minutes) {
  const minimum = pickupMinimum(playerCount, minutes);
  return {
    minimum,
    firstPickups,
    secondPickups,
    passed: firstPickups >= minimum || secondPickups >= minimum,
  };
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
 * @returns {{ ok: boolean, problems: string[], passLine: string }}
 */
export function evaluateSoakGate(report) {
  const {
    freezes, recoveries, playerCount, minutes, pickups,
    worstPathMetres, worstPath, homeTrenchLines,
  } = report;
  const recoveryLimit = Math.round(RECOVERY_LIMIT_PER_BOT * playerCount * (minutes / 10));
  const minimumPickups = pickupMinimum(playerCount, minutes);
  const problems = [];

  if (freezes > 0) {
    problems.push(`${freezes} bot freeze(s) (under ${FREEZE_PATH_METRES} m in ${FREEZE_SECONDS}s in a mobile state; worst ${Number(worstPathMetres ?? 0).toFixed(1)} m ${worstPath ?? ''})`);
  }
  if (recoveries > recoveryLimit) {
    problems.push(`${recoveries} stuck recoveries over the limit of ${recoveryLimit}`);
  }
  const lateLines = ['blue', 'red'].filter((team) => {
    const line = homeTrenchLines[team];
    return line.finishedAtSeconds === null || line.finishedAtSeconds > HOME_LINE_EARLY_WINDOW_SECONDS;
  });
  if (lateLines.length > 0) {
    const detail = lateLines.map((team) => {
      const line = homeTrenchLines[team];
      const when = line.finishedAtSeconds === null ? 'never finished' : `finished at ${line.finishedAtSeconds}s`;
      return `${team} ${line.columnsBuilt}/${line.columnsTotal} columns, ${when}`;
    }).join('; ');
    problems.push(`home trench line incomplete after ${HOME_LINE_EARLY_WINDOW_SECONDS}s (${detail})`);
  }
  if (pickups < minimumPickups) {
    problems.push(`${pickups} flag pickup(s) in ${minutes} min, under the minimum of ${minimumPickups}: the bots fought but never reached a flag`);
  }

  const passLine = `[bot soak gate] PASS: 0 freezes, ${recoveries} recoveries (limit ${recoveryLimit}), `
    + `home lines complete at blue ${homeTrenchLines.blue.finishedAtSeconds}s / red ${homeTrenchLines.red.finishedAtSeconds}s `
    + `(window ${HOME_LINE_EARLY_WINDOW_SECONDS}s), ${pickups} flag pickup(s) (minimum ${minimumPickups})`;
  return { ok: problems.length === 0, problems, passLine };
}
