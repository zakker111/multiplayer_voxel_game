import type { RoundWinner } from './types';

/** A team pair as the round tallies carry it. */
export type RoundTallies = { red: number; blue: number };

/** The server's tiebreak ladder, in order. */
export type RoundRung = 'captures' | 'touches' | 'returns' | 'kills';

const RUNG_ORDER: readonly RoundRung[] = ['captures', 'touches', 'returns', 'kills'];

const RUNG_LABEL: Record<RoundRung, string> = {
  captures: 'captures',
  touches: 'flag touches',
  returns: 'own-flag returns',
  kills: 'round kills',
};

export interface RoundResult {
  winner: RoundWinner;
  /** The rung that took the round, null for a draw. */
  rung: RoundRung | null;
  /** The deciding rung's tallies, when the client was told them. */
  margin: RoundTallies | null;
};

/** Offline: every rung is tallied on the client, so the first one that is not
 *  level takes the round and the whole result is known. Mirrors the server's
 *  `roundWinner()` chain: captures, enemy-flag touches, own-flag returns, the
 *  round's kills, and a draw only when all four are level. */
export function roundOutcome(tallies: Record<RoundRung, RoundTallies>): RoundResult {
  for (const rung of RUNG_ORDER) {
    const tally = tallies[rung];
    if (tally.red === tally.blue) continue;
    return { winner: tally.red > tally.blue ? 'red' : 'blue', rung, margin: { ...tally } };
  }
  return { winner: 'draw', rung: null, margin: null };
}

/** The tallies `roundEnded` carries, in the server's tiebreak order. */
const SENT_RUNGS = ['captures', 'touches', 'returns'] as const;

/** Online: the server names the winner and sends captures, touches and returns
 *  with `roundEnded`; the round's kills are not in that payload. Walk the same
 *  ladder over what it did send — the first rung that is not level decided the
 *  round. When every rung it sent is level, a named winner can only have won on
 *  the kills, so say that without inventing a margin. If the payload omits a
 *  rung, the decision could have been on the missing one, so return null and
 *  leave the banner silent about the reason. */
export function explainRound(input: {
  winner: RoundWinner;
  captures: RoundTallies;
  touches?: RoundTallies;
  returns?: RoundTallies;
}): RoundResult | null {
  if (input.winner === 'draw') return { winner: 'draw', rung: null, margin: null };
  for (const rung of SENT_RUNGS) {
    const tally = input[rung];
    if (!tally) return null;
    if (tally.red === tally.blue) continue;
    return { winner: input.winner, rung, margin: { ...tally } };
  }
  // Every rung the server sent is level, so the kills decided it — and the
  // payload carries no kill margin to quote.
  return { winner: input.winner, rung: 'kills', margin: null };
}

/** The banner's clause: which rung took the round and, when known, its margin
 *  in winner-major order (`3–1`, never `1–3`). */
export function roundResultNote(result: RoundResult | null): string | null {
  if (!result) return null;
  if (!result.rung) return 'all four tiebreaks level';
  if (!result.margin) return `decided on ${RUNG_LABEL[result.rung]}`;
  const high = Math.max(result.margin.red, result.margin.blue);
  const low = Math.min(result.margin.red, result.margin.blue);
  return `led on ${RUNG_LABEL[result.rung]} ${high}–${low}`;
}
