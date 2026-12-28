import { BOT_TRENCH } from './tuning';
import { GROUND_LEVEL } from './types';

export type Team = 'blue' | 'red';

/** Firing-bay offsets from the lane centre for each team's home line. */
export const FIRING_BAY_OFFSETS: Record<Team, readonly number[]> = {
  blue: [0],
  red: [-2, 0, 2],
};

/** Local/base parapet style per team: blue one slit, red three slits. */
export const TEAM_PARAPET = {
  blue: { width: 3, notchOffsets: FIRING_BAY_OFFSETS.blue },
  red: { width: 5, notchOffsets: FIRING_BAY_OFFSETS.red },
} as const;

export function isFiringBayOffset(team: Team, offset: number, half = Infinity): boolean {
  if (half < 1 || Math.abs(offset) > half) return false;
  return FIRING_BAY_OFFSETS[team].includes(offset);
}

/** Firing bay on the home line, measured from the nearest lane centre. */
export function isHomeLineBay(team: Team, x: number, homeX: number): boolean {
  const spacing = BOT_TRENCH.lineSpacingMetres;
  const rel = (((x - homeX) % spacing) + spacing) % spacing;
  const offset = rel <= Math.floor(spacing / 2) ? rel : rel - spacing;
  return isFiringBayOffset(team, offset);
}

/** Natural terrain surface height (first air cell) before any edits, using
 *  the same formula as ServerWorld terrain generation. */
export function naturalGroundHeight(x: number, z: number): number {
  return GROUND_LEVEL + Math.floor(Math.sin(x * 0.1) * Math.cos(z * 0.1) * 2) + 1;
}
