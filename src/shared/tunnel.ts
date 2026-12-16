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
 * ahead on its straight line to the flag, or null when that column is lower
 * than the bot, which is a slope it simply walks down.
 *
 * Cutting the top cell is what makes this a sap rather than a hole. The walker
 * snaps a bot onto the top of whatever column it enters, so the cut has to come
 * from the top down: mining the face at the bot's own height would leave the
 * hill standing over its head and the snap would put it back on top. A cut
 * leaves the column level with, or one step below, the ground the bot stands
 * on, the bot walks into that drop, and the next column is cut the same way, so
 * the trench advances at the pickaxe's pace without ever sinking the bot into a
 * shaft it cannot climb out of.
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
  // A lower column is a drop the walker takes on its own.
  if (ground < from.y) return null;
  return { x, y: Math.floor(ground), z };
}
