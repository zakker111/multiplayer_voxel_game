// Bot soak gate: a 10-minute headless match must not freeze a bot, and stuck
// recoveries must stay under the limit. The soak runs scripts/measure-bots.mjs,
// the same probe used to judge bot AI changes by numbers.
//
// Freeze rule: a bot in a mobile state (ADVANCE, FLANK, GRABFLAG, RETURN,
// ESCORT) that is not in a seat and travels under 2 m in 45 s. Bots that hold
// posts, dig, or sit in a gun are still on purpose and are not counted. The
// window is long because a body can brush a wall for a few seconds while it
// recovers; 45 s of no travel is a freeze.
import test from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';

test('10-minute bot soak has no freeze and stays under the recovery limit', { timeout: 300_000 }, () => {
  const run = spawnSync(process.execPath, ['scripts/measure-bots.mjs', '10', '--gate'], {
    encoding: 'utf8',
    timeout: 280_000,
    env: { ...process.env, SERVER_BOT_COUNT: '20' },
  });
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;
  assert.equal(run.status, 0, `bot soak gate failed:\n${output.slice(-4000)}`);
  assert.match(output, /\[bot soak gate\] PASS: 0 freezes/);
  // The gate now also fails a match that never touches a flag, so the PASS
  // line names the pickup count and its minimum.
  assert.match(output, /\d+ flag pickup\(s\) \(minimum \d+\)/);

  // The shooting numbers must come out of the same run, so tuning reads a
  // measured fight: shots, hits, range and the range table add up.
  const jsonStart = run.stdout.lastIndexOf('\n{\n');
  const report = JSON.parse(jsonStart >= 0 ? run.stdout.slice(jsonStart) : run.stdout);
  const shooting = report.botShooting;
  assert.ok(shooting.shots > 0, 'the soak must count bot shots');
  assert.ok(shooting.hits > 0, 'the soak must count bot hits');
  assert.ok(shooting.accuracyPct > 0 && shooting.accuracyPct <= 100, `hit share out of range: ${shooting.accuracyPct}`);
  assert.ok(shooting.meanRangeM > 0 && shooting.meanRangeM < 200, `mean shot range looks wrong: ${shooting.meanRangeM}`);
  const bucketShots = Object.values(shooting.rangeBuckets).reduce((n, b) => n + b.shots, 0);
  assert.equal(bucketShots, shooting.shots, 'every shot lands in one range bucket');
  const bucketHits = Object.values(shooting.rangeBuckets).reduce((n, b) => n + b.hits, 0);
  assert.equal(bucketHits, shooting.hits, 'every hit lands in one range bucket');

  // Both home trench lines must finish inside the early window, the same rule
  // the --gate check enforces.
  const lines = report.homeTrenchLines;
  assert.ok(lines, 'the soak must report home trench line finish times');
  for (const team of ['blue', 'red']) {
    const line = lines[team];
    assert.ok(line, `missing home trench line report for ${team}`);
    assert.equal(line.columnsTotal, 45, `${team} home trench line width looks wrong: ${line.columnsTotal}`);
    assert.notEqual(line.finishedAtSeconds, null, `${team} home trench line never finished`);
    assert.ok(
      line.finishedAtSeconds <= lines.earlyWindowSeconds,
      `${team} home trench line finished at ${line.finishedAtSeconds}s, after the ${lines.earlyWindowSeconds}s window`,
    );
  }
});
