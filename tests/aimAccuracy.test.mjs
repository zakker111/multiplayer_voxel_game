// Stance and aim accuracy, shared by the player, the offline bots and the
// server bots. The rules must stay in this order: aiming beats hip fire from
// the same stance, crouching tightens a still shot, and walking or sprinting
// widens it. A deliberate still shot is the steadiest case of all.
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const accuracy = require('../dist/tests/accuracy.cjs');
const { WEAPONS } = require('../dist/tests/sharedTypes.cjs');
const {
  shotSpread, stanceSpreadMultiplier, stanceAccuracyFactor, isSteady, SHOT_STANCE,
  botHitChance, stanceDistanceWeight,
} = accuracy;

const rifle = WEAPONS.rifle;
const smg = WEAPONS.smg;
const stance = (over) => ({ aimed: false, crouched: false, speed: 0, ...over });
const BOT_MIN = 0.03;
const smgFar = botHitChance(0.88, 45, 48);

test('aiming is tighter than hip fire from every stance', () => {
  for (const weapon of [rifle, smg]) {
    for (const base of [stance({}), stance({ crouched: true }), stance({ speed: 5 }),
      stance({ speed: 8, sprinting: true }), stance({ crouched: true, speed: 2 })]) {
      const hip = shotSpread(weapon, { ...base, aimed: false });
      const aimed = shotSpread(weapon, { ...base, aimed: true });
      assert.ok(aimed < hip, `${weapon.name} aimed ${aimed} must beat hip ${hip}`);
    }
  }
});

test('crouching steadies a still shot and walking spoils it', () => {
  const standStill = shotSpread(rifle, stance({}));
  const crouchStill = shotSpread(rifle, stance({ crouched: true }));
  const walk = shotSpread(rifle, stance({ speed: 5 }));
  const sprint = shotSpread(rifle, stance({ speed: 8, sprinting: true }));
  assert.ok(crouchStill < standStill, 'a crouched shot must be tighter');
  assert.ok(standStill < walk, 'walking must widen the cone');
  assert.ok(walk < sprint, 'sprinting must widen it more');
  assert.ok(crouchStill < walk, 'crouched still must beat a walking shot');
  assert.ok(isSteady(SHOT_STANCE.stillSpeed), 'the still threshold counts as steady');
  assert.ok(!isSteady(5), 'a walk is not steady');
});

test('the crawl in is gradual, not a cliff at 1 m/s', () => {
  const slow = stanceSpreadMultiplier(stance({ speed: 1 }));
  const half = stanceSpreadMultiplier(stance({ speed: 2.5 }));
  const full = stanceSpreadMultiplier(stance({ speed: 5 }));
  assert.ok(slow > 1 && slow < half && half < full, `${slow} < ${half} < ${full}`);
  assert.ok(Math.abs(full - SHOT_STANCE.walkInstability) < 1e-9);
});

test('the server bot hit chance follows the same stance order', () => {
  const still = stanceAccuracyFactor(stance({ aimed: true }));
  const crouched = stanceAccuracyFactor(stance({ aimed: true, crouched: true }));
  const walking = stanceAccuracyFactor(stance({ speed: 5 }));
  const sprinting = stanceAccuracyFactor(stance({ speed: 8, sprinting: true }));
  assert.ok(crouched > still, 'a crouched bot is more accurate');
  assert.ok(still > walking, 'a walking bot is less accurate');
  assert.ok(walking > sprinting, 'a sprinting bot is less accurate still');
});

test('the player shot uses the shared stance cone', () => {
  const src = readFileSync(new URL('../src/game/game.ts', import.meta.url), 'utf8');
  assert.match(src, /const spreadAmount = shotSpread\(weapon, \{/, 'the player reads the shared cone');
  assert.match(src, /sprinting: this\.player\.isSprinting/, 'sprinting is passed in');
  assert.match(src, /crouched: this\.player\.isCrouching/, 'crouch is passed in');
});

test('offline bots aim and pose from the same state', () => {
  const src = readFileSync(new URL('../src/game/game.ts', import.meta.url), 'utf8');
  assert.match(src, /bot\.isAiming = !!enemyTarget/, 'the offline bot sets its aim state');
  assert.match(src, /bot\.aimTransition = Math\.max\(0, Math\.min\(1,/, 'the pose blends in');
  assert.match(src, /aimed: bot\.isAiming/, 'the bot shot reads the aim state');
  assert.match(src, /Math\.max\(0\.0045, shotSpread/, 'a bot long shot is not pinpoint');
  assert.match(src, /const crouched = target\.emplacement[\s\S]{0,160}target\.bot\?\.isCrouching/, 'a crouched bot target is aimed lower');
  assert.match(src, /remote\.state\.isAiming/, 'online bodies show the aim pose');
  assert.match(src, /const holdingAimedShot =/, 'the offline long shot is marked');
  assert.match(src, /if \(!holdingAimedShot && !standingAtPost && \(targetDist/, 'a deliberate hold skips the stuck walker');
});

test('server bots aim, aim lower at crouched bodies, and hold for long shots', () => {
  const botSrc = readFileSync(new URL('../src/server/serverBot.ts', import.meta.url), 'utf8');
  const gameSrc = readFileSync(new URL('../src/server/serverGame.ts', import.meta.url), 'utf8');
  assert.match(botSrc, /stanceAccuracyFactor\(\{/, 'the server bot uses the shared stance rule');
  assert.match(botSrc, /enemy\.crouching \? 0\.8 : 1\.1/, 'a crouched target is aimed lower');
  assert.match(botSrc, /BOT_STEADY_SHOT_RANGE/, 'rifle bots hold still at long range');
  assert.match(botSrc, /this\.isAiming\) \|\|/, 'a settled aim is not read as stuck');
  assert.match(botSrc, /this\.lastAimAt > 0\.5/, 'the aimed pose fades after a fight');
  assert.match(botSrc, /crouching\?: boolean;/, 'target stance reaches the bot');
  assert.match(gameSrc, /crouching: p\.isCrouching/, 'the server fills target stance');
  assert.match(gameSrc, /targetPlayer\.isCrouching \? 0\.8 : 1\.1/, 'the shot check aims at a crouched torso');
  assert.match(gameSrc, /shotSpread\(WEAPONS\[bot\.equipment/, 'the server shot cone is shared');
});

// The bot's rolled hit chance is the fight's fairness dial: deadly through a
// doorway, a coin flip in the open at 30 m, and almost nothing at the fog wall,
// so long-range spraying cannot out-shoot a close push.
test('bot hit chance is deadly close and rare far out', () => {
  const close = botHitChance(0.95, 8, 72);
  const mid = botHitChance(0.95, 30, 72);
  const far = botHitChance(0.95, 68, 72);
  const past = botHitChance(0.95, 72, 72);
  assert.ok(close > 0.9, `a doorway shot lands: ${close}`);
  assert.ok(mid > 0.6 && mid < 0.85, `a 30 m shot is a coin flip: ${mid}`);
  assert.ok(far < 0.15, `a 68 m shot rarely lands: ${far}`);
  assert.ok(past <= BOT_MIN, `past the falloff range only the floor is left: ${past}`);
  assert.ok(smgFar < 0.15, `an SMG at 45 m is a spray: ${smgFar}`);

  // Stance counts where a wobble matters: not at a doorway, fully past 30 m.
  assert.equal(stanceDistanceWeight(3), 0);
  assert.equal(stanceDistanceWeight(45), 1);
  const movingFactor = (distance) => 1 + (0.68 - 1) * stanceDistanceWeight(distance);
  const movingClose = botHitChance(0.95, 8, 72, movingFactor(8));
  const movingMid = botHitChance(0.95, 40, 72, movingFactor(40));
  const stillMid = botHitChance(0.95, 40, 72);
  assert.ok(movingClose > 0.85, `moving still lands a close shot: ${movingClose}`);
  assert.ok(movingMid < stillMid * 0.8, `moving spoils a long shot: ${movingMid} vs ${stillMid}`);
});
