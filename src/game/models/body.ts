import type { GeometrySpec, Placement, Vec3 } from './kit';
import { voxelizePart } from './voxel';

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
 *
 * The game animates the parts named 'head', 'helmet', 'leftArm', 'rightArm',
 * 'leftLeg' and 'rightLeg', so keep those six names. A part with
 * `attach: '<name>'` moves with that parent part (eyes follow the head, the
 * brim follows the helmet); a part without `attach` sits on the body root.
 *
 * `kind` picks the shared draw batch. Parts with the same kind share one
 * shape and colour, so give each new shape or colour its own kind. Use
 * `${team}` in a kind to keep blue and red in separate batches.
 *
 * The body is built from box voxels (0.25 m grid). Voxels of one animated part
 * share `group` and `pivot`; the rig groups them so the head, helmet, arms and
 * legs still turn around the same joint. The body has 36 voxels by default.
 * `tests/botParts.test.mjs` counts the body parts, so update PARTS_PER_BODY
 * there if you add or remove parts on purpose.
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

/** Resolve a colour slot for one team to a hex colour. */
export function bodyColor(team: Team, slot: BodyColorSlot): number {
  const teamColors = TEAM_COLORS[team] as Record<string, unknown>;
  if (typeof teamColors[slot] === 'number') return teamColors[slot] as number;
  const fixed = BODY_COLORS[slot as keyof typeof BODY_COLORS];
  if (typeof fixed === 'number') return fixed;
  throw new Error(`Unknown body colour slot "${slot}"`);
}

export type BodyPart = GeometrySpec & Placement & {
  /** Name the game uses to animate this part. Keep the six required names. */
  name?: string;
  /** Batch kind; `${team}` becomes blue or red. Keep one kind per shape and colour. */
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
 * Copy a line to add a part; delete a line to remove one.
 */
const BODY_VOXEL_SIZE = 0.25;

const BODY_DESIGN: BodyPart[] = [
  // Torso
  { name: 'body', kind: 'body-${team}', shape: 'box', size: [0.6, 0.8, 0.4], at: [0, 1.1, 0], color: 'body' },

  // Head and tactical eyes / goggles facing forward along -Z
  { name: 'head', kind: 'head', shape: 'box', size: [0.4, 0.4, 0.4], at: [0, 1.8, 0], color: 'skin' },
  { kind: 'eye', shape: 'box', size: [0.08, 0.05, 0.03], at: [-0.09, 0.03, -0.205], color: 'eye', attach: 'head' },
  { kind: 'eye', shape: 'box', size: [0.08, 0.05, 0.03], at: [0.09, 0.03, -0.205], color: 'eye', attach: 'head' },

  // Helmet with a forward visor brim extending along -Z
  { name: 'helmet', kind: 'helmet-${team}', shape: 'box', size: [0.46, 0.2, 0.46], at: [0, 2.05, 0], color: 'accent' },
  { kind: 'brim-${team}', shape: 'box', size: [0.46, 0.04, 0.1], at: [0, -0.07, -0.26], color: 'accent', attach: 'helmet' },

  // Arms
  { name: 'leftArm', kind: 'arm-${team}', shape: 'box', size: [0.18, 0.6, 0.2], at: [-0.4, 1.1, 0], color: 'body' },
  { name: 'rightArm', kind: 'arm-${team}', shape: 'box', size: [0.18, 0.6, 0.2], at: [0.4, 1.1, 0], color: 'body' },

  // Legs
  { name: 'leftLeg', kind: 'leg-${team}', shape: 'box', size: [0.2, 0.6, 0.25], at: [-0.15, 0.3, 0], color: 'legs' },
  { name: 'rightLeg', kind: 'leg-${team}', shape: 'box', size: [0.2, 0.6, 0.25], at: [0.15, 0.3, 0], color: 'legs' },
];

function round6(value: number): number {
  return Math.round(value * 1000000) / 1000000;
}

/**
 * Convert the body design into box voxels. Root voxels stay in body space.
 * Attached parts (eyes, brim) are flattened to body space so the editor and
 * preview draw every voxel directly; the rig groups them by `group` and moves
 * them with the joint at `pivot`.
 */
function voxelizeBody(design: BodyPart[]): BodyPart[] {
  const pivots = new Map<string, Vec3>();
  for (const part of design) {
    if (part.name) pivots.set(part.name, part.at);
  }
  const out: BodyPart[] = [];
  for (const part of design) {
    const groupName = part.name ?? part.attach;
    const pivot = groupName ? pivots.get(groupName) : undefined;
    for (const voxel of voxelizePart(part, BODY_VOXEL_SIZE)) {
      const next = { ...voxel } as BodyPart;
      if (groupName && pivot) {
        next.group = groupName;
        next.pivot = pivot;
      }
      if (part.name) {
        next.name = part.name;
      } else if (pivot) {
        next.at = [
          round6(voxel.at[0] + pivot[0]),
          round6(voxel.at[1] + pivot[1]),
          round6(voxel.at[2] + pivot[2]),
        ];
        delete next.attach;
      }
      out.push(next);
    }
  }
  return out;
}

/** Shared voxel body for blue and red players, bots, remote players and corpses. */
export const BODY_MODEL: BodyPart[] = voxelizeBody(BODY_DESIGN);
