/** The highest step the offline walker snaps a bot up unaided, in metres.
 *  `walkBotToward` refuses a taller column and sidesteps it, so a tunnel cut
 *  has to end at or below this rise for the bot to walk on. */
export const BOT_STEP_UP = 1.2;

/** One column's worth of terrain, as the cell to mine. */
export interface TunnelCut {
  x: number;
  y: number;
  z: number;
}

/**
 * The cell a Dev Mode digger cuts next: the top cell of the column one step
 * ahead on its straight line to the flag, or null when that column is level
 * with the bot or lower (a step or a drop the walker takes on its own).
 *
 * Only a rise taller than the walker can climb (`BOT_STEP_UP`) is cut, and
 * only its top cell per swing: the next call reads the shorter column, and the
 * bot walks on as soon as the rise is a step it can take. The earlier rule cut
 * any column not below the bot's feet; the walker then snapped the bot down
 * into every column it cut, so the next column came off one cell deeper each
 * time. Both Dev Mode diggers sank to the world floor beside their own spawn,
 * and the deep one-cell trench they left also trapped squadmates who walked
 * into it.
 */
export function tunnelCutCell(
  from: { x: number; y: number; z: number },
  dir: { x: number; z: number },
  groundAt: (x: number, z: number) => number,
  reach = 1.6,
): TunnelCut | null {
  const x = Math.round(from.x + dir.x * reach);
  const z = Math.round(from.z + dir.z * reach);
  const ground = groundAt(x, z);
  // No solid column (a void, or a hole already cut): there is nothing to mine.
  if (ground === 0) return null;
  // Level ground or a drop is walked; only a rise too tall to step up blocks.
  if (ground - from.y <= BOT_STEP_UP) return null;
  return { x, y: Math.floor(ground), z };
}
