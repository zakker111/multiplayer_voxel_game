import type { GeometrySpec, Placement, Vec3 } from './kit';

/**
 * BODY MODELS
 * ===========
 * Edit the tables in this file to change how blue and red players look.
 * A body is one line per part in BODY_MODEL. Change a part's `size`, `at`,
 * `rot` or `color`, add a new line, or delete a line.
 *
 * All distances are metres; `at` is the centre of the part in its parent's
 * local space. +Y is up, -Z is forward (eyes and helmet brim face -Z).
 *
 * Colours:
 * - Team slots: 'body' (torso and arms), 'accent' (helmet and brim),
 *   'legs'. They read TEAM_COLORS, so blue and red stay automatic.
 * - Fixed slots: 'skin' (head) and 'eye'. They read BODY_COLORS.
 * Edit TEAM_COLORS to change the blue or red paint. Add a key to both teams to
 * make a new team slot, or a key to BODY_COLORS to make a new fixed slot.
 * An unknown or missing colour slot falls back to the visible skin colour so
 * a bad edit never leaves a box invisible.
 *
 * The game animates the parts named 'head', 'helmet', 'leftArm', 'rightArm',
 * 'leftLeg' and 'rightLeg', so keep those six names. A part with
 * `attach: '<name>'` moves with that parent part (eyes follow the head, the
 * brim follows the helmet); a part without `attach` sits on the body root.
 * The exported voxel body uses `group` + `pivot` for the same joints.
 *
 * `kind` picks the shared draw batch. The rig adds a geometry/colour suffix
 * when two boxes with the same kind differ, so differently sized or coloured
 * boxes never borrow each other's size or paint. Use `${team}` in a kind to
 * keep blue and red in separate batches.
 *
 * The body is built from box voxels. The default below is the exported body
 * with 37 voxels (12 torso, 8 head, 2 eyes, 4 helmet, 2 brim, 4 arm, 4 leg and
 * 1 top torso voxel). `tests/botParts.test.mjs` counts the body parts, so
 * update PARTS_PER_BODY there if you add or remove parts on purpose.
 */

/** The two sides a body can belong to ("red" | "blue" in shared/types). */
export type Team = 'red' | 'blue';

/** Team palette for a body: torso/arms, helmet/brim, legs. Add a key to both
 *  red and blue to make a new team colour slot; `color` in BODY_MODEL picks it up. */
export const TEAM_COLORS = {
  red: { body: 0xcc2222, accent: 0xff4444, legs: 0x661111, label: 'RED' },
  blue: { body: 0x2244cc, accent: 0x4488ff, legs: 0x112266, label: 'BLUE' },
} as const satisfies Record<Team, Record<string, number | string>>;

export type TeamColorSlot = Exclude<keyof (typeof TEAM_COLORS)[Team], 'label'>;

/** Colours that are the same for both teams. Add a key to make a new fixed slot. */
export const BODY_COLORS = {
  skin: 0xffdbac,
  eye: 0x111111,
} as const;

export type BodyColorSlot = TeamColorSlot | keyof typeof BODY_COLORS;

/** Visible paint used when an edit names a colour slot that does not exist. */
export const BODY_FALLBACK_COLOR = BODY_COLORS.skin;

/** Resolve a colour slot for one team to a hex colour. Unknown or missing
 *  slots return a visible fallback instead of throwing, so one bad edit cannot
 *  stop a body or weapon from building. */
export function bodyColor(team: Team, slot: BodyColorSlot | string | undefined): number {
  const teamColors = TEAM_COLORS[team] as Record<string, unknown> | undefined;
  if (teamColors && typeof slot === 'string' && typeof teamColors[slot] === 'number') {
    return teamColors[slot] as number;
  }
  const fixed = typeof slot === 'string' ? BODY_COLORS[slot as keyof typeof BODY_COLORS] : undefined;
  if (typeof fixed === 'number') return fixed;
  return BODY_FALLBACK_COLOR;
}

export type BodyPart = GeometrySpec & Placement & {
  /** Name the game uses to animate this part. Keep the six required names. */
  name?: string;
  /** Batch kind; `${team}` becomes blue or red. */
  kind: string;
  /** Colour slot from TEAM_COLORS or BODY_COLORS. */
  color: BodyColorSlot;
  /** Name of the parent part this part moves with. Omit for the body root. */
  attach?: string;
  /** Animated part group: all voxels of one named part share this group. */
  group?: string;
  /** Joint position of the group in body space. */
  pivot?: Vec3;
  /** Editor colour override in hex. Omit to use the colour slot. */
  tint?: number;
};

/**
 * Shared body for blue and red players, bots, remote players and corpses.
 * This is the exported default body (all boxes, original sizes, positions and
 * pivots kept). Copy a line to add a part; delete a line to remove one.
 */
export const BODY_DESIGN: BodyPart[] = [
  // Torso (12 voxels, 3 rows x 2 columns x 2 depth)
  { name: 'body', kind: 'body-${team}', shape: 'box', size: [0.3, 0.266667, 0.2], at: [-0.15, 0.833333, -0.1], color: 'body', group: 'body', pivot: [0, 1.1, 0] },
  { kind: 'body-${team}', shape: 'box', size: [0.3, 0.266667, 0.2], at: [-0.15, 0.833333, 0.1], color: 'body', group: 'body', pivot: [0, 1.1, 0], name: 'body' },
  { kind: 'body-${team}', shape: 'box', size: [0.3, 0.266667, 0.2], at: [-0.15, 1.1, -0.1], color: 'body', group: 'body', pivot: [0, 1.1, 0], name: 'body' },
  { kind: 'body-${team}', shape: 'box', size: [0.3, 0.266667, 0.2], at: [-0.15, 1.1, 0.1], color: 'body', group: 'body', pivot: [0, 1.1, 0], name: 'body' },
  { kind: 'body-${team}', shape: 'box', size: [0.3, 0.266667, 0.2], at: [-0.15, 1.366667, -0.1], color: 'body', group: 'body', pivot: [0, 1.1, 0], name: 'body' },
  { kind: 'body-${team}', shape: 'box', size: [0.3, 0.266667, 0.2], at: [-0.15, 1.366667, 0.1], color: 'body', group: 'body', pivot: [0, 1.1, 0], name: 'body' },
  { kind: 'body-${team}', shape: 'box', size: [0.3, 0.266667, 0.2], at: [0.15, 0.833333, -0.1], color: 'body', group: 'body', pivot: [0, 1.1, 0], name: 'body' },
  { kind: 'body-${team}', shape: 'box', size: [0.3, 0.266667, 0.2], at: [0.15, 0.833333, 0.1], color: 'body', group: 'body', pivot: [0, 1.1, 0], name: 'body' },
  { kind: 'body-${team}', shape: 'box', size: [0.3, 0.266667, 0.2], at: [0.15, 1.1, -0.1], color: 'body', group: 'body', pivot: [0, 1.1, 0], name: 'body' },
  { kind: 'body-${team}', shape: 'box', size: [0.3, 0.266667, 0.2], at: [0.15, 1.1, 0.1], color: 'body', group: 'body', pivot: [0, 1.1, 0], name: 'body' },
  { kind: 'body-${team}', shape: 'box', size: [0.3, 0.266667, 0.2], at: [0.15, 1.366667, -0.1], color: 'body', group: 'body', pivot: [0, 1.1, 0], name: 'body' },
  { kind: 'body-${team}', shape: 'box', size: [0.3, 0.266667, 0.2], at: [0.15, 1.366667, 0.1], color: 'body', group: 'body', pivot: [0, 1.1, 0], name: 'body' },

  // Head and tactical eyes / goggles facing forward along -Z
  { name: 'head', kind: 'head', shape: 'box', size: [0.2, 0.2, 0.2], at: [-0.1, 1.7, -0.1], color: 'skin', group: 'head', pivot: [0, 1.8, 0] },
  { kind: 'head', shape: 'box', size: [0.2, 0.2, 0.2], at: [-0.1, 1.7, 0.1], color: 'skin', group: 'head', pivot: [0, 1.8, 0], name: 'head' },
  { kind: 'head', shape: 'box', size: [0.2, 0.2, 0.2], at: [-0.1, 1.9, -0.1], color: 'skin', group: 'head', pivot: [0, 1.8, 0], name: 'head' },
  { kind: 'head', shape: 'box', size: [0.2, 0.2, 0.2], at: [-0.1, 1.9, 0.1], color: 'skin', group: 'head', pivot: [0, 1.8, 0], name: 'head' },
  { kind: 'head', shape: 'box', size: [0.2, 0.2, 0.2], at: [0.1, 1.7, -0.1], color: 'skin', group: 'head', pivot: [0, 1.8, 0], name: 'head' },
  { kind: 'head', shape: 'box', size: [0.2, 0.2, 0.2], at: [0.1, 1.7, 0.1], color: 'skin', group: 'head', pivot: [0, 1.8, 0], name: 'head' },
  { kind: 'head', shape: 'box', size: [0.2, 0.2, 0.2], at: [0.1, 1.9, -0.1], color: 'skin', group: 'head', pivot: [0, 1.8, 0], name: 'head' },
  { kind: 'head', shape: 'box', size: [0.2, 0.2, 0.2], at: [0.1, 1.9, 0.1], color: 'skin', group: 'head', pivot: [0, 1.8, 0], name: 'head' },
  { kind: 'eye', shape: 'box', size: [0.08, 0.05, 0.03], at: [-0.09, 1.83, -0.205], color: 'eye', group: 'head', pivot: [0, 1.8, 0] },
  { kind: 'eye', shape: 'box', size: [0.08, 0.05, 0.03], at: [0.09, 1.83, -0.205], color: 'eye', group: 'head', pivot: [0, 1.8, 0] },

  // Helmet with a forward visor brim extending along -Z
  { name: 'helmet', kind: 'helmet-${team}', shape: 'box', size: [0.23, 0.2, 0.23], at: [-0.115, 2.05, -0.115], color: 'accent', group: 'helmet', pivot: [0, 2.05, 0] },
  { kind: 'helmet-${team}', shape: 'box', size: [0.23, 0.2, 0.23], at: [-0.115, 2.05, 0.115], color: 'accent', group: 'helmet', pivot: [0, 2.05, 0], name: 'helmet' },
  { kind: 'helmet-${team}', shape: 'box', size: [0.23, 0.2, 0.23], at: [0.115, 2.05, -0.115], color: 'accent', group: 'helmet', pivot: [0, 2.05, 0], name: 'helmet' },
  { kind: 'helmet-${team}', shape: 'box', size: [0.23, 0.2, 0.23], at: [0.115, 2.05, 0.115], color: 'accent', group: 'helmet', pivot: [0, 2.05, 0], name: 'helmet' },
  { kind: 'brim-${team}', shape: 'box', size: [0.23, 0.04, 0.1], at: [-0.115, 1.98, -0.26], color: 'accent', group: 'helmet', pivot: [0, 2.05, 0] },
  { kind: 'brim-${team}', shape: 'box', size: [0.23, 0.04, 0.1], at: [0.115, 1.98, -0.26], color: 'accent', group: 'helmet', pivot: [0, 2.05, 0] },

  // Arms (2 voxels each: lower and upper)
  { name: 'leftArm', kind: 'arm-${team}', shape: 'box', size: [0.18, 0.3, 0.2], at: [-0.4, 0.95, 0], color: 'body', group: 'leftArm', pivot: [-0.4, 1.1, 0] },
  { kind: 'arm-${team}', shape: 'box', size: [0.18, 0.3, 0.2], at: [-0.4, 1.25, 0], color: 'body', group: 'leftArm', pivot: [-0.4, 1.1, 0], name: 'leftArm' },
  { name: 'rightArm', kind: 'arm-${team}', shape: 'box', size: [0.18, 0.3, 0.2], at: [0.4, 0.95, 0], color: 'body', group: 'rightArm', pivot: [0.4, 1.1, 0] },
  { kind: 'arm-${team}', shape: 'box', size: [0.18, 0.3, 0.2], at: [0.4, 1.25, 0], color: 'body', group: 'rightArm', pivot: [0.4, 1.1, 0], name: 'rightArm' },

  // Legs (lower and upper voxels; the upper voxels are taller and slimmer)
  { name: 'leftLeg', kind: 'leg-${team}', shape: 'box', size: [0.2, 0.3, 0.25], at: [-0.15, 0.15, 0], color: 'legs', group: 'leftLeg', pivot: [-0.15, 0.3, 0] },
  { kind: 'leg-${team}', shape: 'box', size: [0.16, 0.46, 0.25], at: [-0.15, 0.45, 0], color: 'legs', group: 'leftLeg', pivot: [-0.15, 0.3, 0], name: 'leftLeg' },
  { name: 'rightLeg', kind: 'leg-${team}', shape: 'box', size: [0.2, 0.3, 0.25], at: [0.15, 0.15, 0], color: 'legs', group: 'rightLeg', pivot: [0.15, 0.3, 0] },
  { kind: 'leg-${team}', shape: 'box', size: [0.16, 0.46, 0.25], at: [0.15, 0.45, 0], color: 'legs', group: 'rightLeg', pivot: [0.15, 0.3, 0], name: 'rightLeg' },

  // Top torso voxel (neck plate)
  { kind: 'body-${team}', shape: 'box', size: [0.3, 0.266667, 0.2], at: [0, 1.5, 0], color: 'body', group: 'body', pivot: [0, 1.1, 0] },
];

/** Shared voxel body for blue and red players, bots, remote players and corpses. */
export const BODY_MODEL: BodyPart[] = BODY_DESIGN;
