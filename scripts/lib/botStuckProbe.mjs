// Freeze probe for headless bot matches: a bot in a mobile state must travel.
// Distance is summed over a window, not measured step by step, because a bot
// climbing a slope moves slowly and a bot circling its site walks a short ring.
// Both travel; a frozen bot does not.
export const MOBILE_STATES = new Set(['ADVANCE', 'FLANK', 'GRABFLAG', 'RETURN', 'ESCORT']);

/**
 * Sample once per simulated second, for every bot.
 * A bot counts as frozen once per episode when it travels less than
 * freezePathMetres over the last freezeSeconds seconds while it is alive, not
 * seated (gun, jeep, tank) and in a mobile state. Posts, digging and duels are
 * not mobile states, so their still bodies never count.
 */
export function createStuckProbe({ freezeSeconds = 30, freezePathMetres = 2 } = {}) {
  const bots = new Map();
  let freezes = 0;
  let worstPathMetres = 0;
  let worstPath = '';

  function sample(id, { state, position, name = '', seated = false, dead = false, spectating = false }) {
    let bot = bots.get(id);
    if (!bot) {
      bot = { last: null, steps: [], counted: false };
      bots.set(id, bot);
    }
    const eligible = !dead && !spectating && !seated && MOBILE_STATES.has(state);
    if (!eligible) {
      bot.last = { x: position.x, z: position.z };
      bot.steps = [];
      bot.counted = false;
      return false;
    }
    if (bot.last) {
      bot.steps.push(Math.hypot(position.x - bot.last.x, position.z - bot.last.z));
      if (bot.steps.length > freezeSeconds) bot.steps.shift();
    }
    bot.last = { x: position.x, z: position.z };
    if (bot.steps.length < freezeSeconds) return false;
    const path = bot.steps.reduce((a, b) => a + b, 0);
    if (path > worstPathMetres) {
      worstPathMetres = path;
      worstPath = `${name} ${state}`;
    }
    if (path < freezePathMetres && !bot.counted) {
      bot.counted = true;
      freezes++;
      return true;
    }
    if (path >= freezePathMetres * 2) bot.counted = false;
    return false;
  }

  return {
    sample,
    get freezes() { return freezes; },
    get worstPathMetres() { return worstPathMetres; },
    get worstPath() { return worstPath; },
  };
}
