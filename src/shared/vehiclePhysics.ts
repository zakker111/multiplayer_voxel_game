import { WORLD_FLOOR_Y, WORLD_HALF, vehicleSpec, emplacementSpec, type Footprint, type Position, type VehicleKind } from './types';

/**
 * Vehicle physics shared by the authoritative server and the offline client:
 * how a jeep finds the ground, whether a body fits, and where a driver can
 * step out. Pure functions over a one-method world interface, so the two sides
 * cannot drift apart.
 */

/** What the vehicle helpers may ask of a world: one solid-voxel query, plus
 *  two optional column queries for worlds that index their voxels per column.
 *  When absent the helpers fall back to `isSolid` scans with the same result. */
export interface SolidSampler {
  isSolid(x: number, y: number, z: number): boolean;
  /** Highest solid integer y in [minY, maxY] at (x, z), or null when none. */
  solidTop?(x: number, z: number, maxY: number, minY: number): number | null;
  /** True when any solid voxel sits at (x, z) in [minY, maxY]. */
  solidInRange?(x: number, z: number, minY: number, maxY: number): boolean;
}

/** A vehicle body taking part in a clearance test. */
export interface VehicleBody {
  id: string;
  kind: VehicleKind;
  position: Position;
  yaw: number;
}

/** The box a round has to cross to count as a body hit. */
export interface VehicleExtent {
  halfWidth: number;
  halfLength: number;
  height: number;
}

/**
 * Distance along a normalized ray to the near face of a vehicle's rotated box,
 * or null when the ray misses it or the box is past `maxDistance`.
 *
 * One implementation for both sides: the server's `hitJeep` and the offline
 * Beta's small-arms hit test call this, so a round that stops on an online jeep
 * stops on the offline one at the same point (and a jeep behind the shooter is
 * never hit).
 */
export function rayVehicleDistance(
  origin: Position,
  direction: Position,
  vehicle: { position: Position; yaw: number },
  extent: VehicleExtent,
  maxDistance: number,
): number | null {
  const cos = Math.cos(vehicle.yaw), sin = Math.sin(vehicle.yaw);
  const dx = origin.x - vehicle.position.x, dz = origin.z - vehicle.position.z;
  const localX = cos * dx - sin * dz, localZ = sin * dx + cos * dz;
  const localDirX = cos * direction.x - sin * direction.z, localDirZ = sin * direction.x + cos * direction.z;
  let near = 0, far = maxDistance;
  const slabs = [
    [localX, localDirX, -extent.halfWidth, extent.halfWidth],
    [origin.y, direction.y, vehicle.position.y, vehicle.position.y + extent.height],
    [localZ, localDirZ, -extent.halfLength, extent.halfLength],
  ] as const;
  for (const [o, d, low, high] of slabs) {
    if (Math.abs(d) < 1e-8) {
      if (o < low || o > high) return null;
      continue;
    }
    const a = (low - o) / d, b = (high - o) / d;
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
  }
  return near <= far && near <= maxDistance ? near : null;
}

/** An infantry body taking part in a clearance test. */
export interface InfantryBody {
  id: string;
  position: Position;
  isDead?: boolean;
  isSpectating?: boolean;
}

/** A placed build taking part in a clearance test. A wreck is debris: callers
 *  that only want live structures to stop traffic leave `wreck` set. */
export interface StructureBody {
  id: string;
  kind: string;
  position: Position;
  yaw: number;
  wreck?: boolean;
}

/** Everything a clearance test may collide with, and who to ignore. */
export interface ClearanceBodies {
  vehicles?: Iterable<VehicleBody>;
  players?: Iterable<InfantryBody>;
  structures?: Iterable<StructureBody>;
  ignoreVehicleId?: string | null;
  ignorePlayerId?: string | null;
  ignoreStructureId?: string | null;
}

/** One 1×1 voxel cell as a footprint, for the grid scans below. */
const CELL: Footprint = { halfWidth: 0.5, halfLength: 0.5, height: 1 };

/** A footprint's basis and centre, worked out once and then reusable: the
 *  clearance probes test one candidate against many bodies, and every body's
 *  own axes were being recomputed for each pair. Everything here is the exact
 *  value a fresh `Math.sin`/`Math.cos` call would give, so a projected compare
 *  and a from-scratch compare agree bit for bit (tests pin it). */
export interface VehicleProjection {
  x: number;
  z: number;
  yaw: number;
  spec: Footprint;
  /** Forward axis (`-sin`, `-cos`) and side axis (`cos`, `-sin`). */
  fx: number;
  fz: number;
  sx: number;
  sz: number;
  /** |f·f|, |s·f|, |f·s|, |s·s|: the body's own dot products. */
  ff: number;
  sf: number;
  fs: number;
  ss: number;
}

/** Write a body's footprint projection into an existing object. The one body of
 *  arithmetic behind both `projectVehicle` and `vehicleRectsOverlap`, so the two
 *  cannot drift apart. */
function fillProjection(p: VehicleProjection, x: number, z: number, yaw: number, spec: Footprint): void {
  const sin = Math.sin(yaw), cos = Math.cos(yaw);
  const fx = -sin, fz = -cos;
  const sx = cos, sz = -sin;
  p.x = x;
  p.z = z;
  p.yaw = yaw;
  p.spec = spec;
  p.fx = fx;
  p.fz = fz;
  p.sx = sx;
  p.sz = sz;
  p.ff = Math.abs(fx * fx + fz * fz);
  p.sf = Math.abs(sx * fx + sz * fz);
  p.fs = Math.abs(fx * sx + fz * sz);
  p.ss = Math.abs(sx * sx + sz * sz);
}

/** Project a body's footprint onto its own axes. */
export function projectVehicle(x: number, z: number, yaw: number, spec: Footprint): VehicleProjection {
  const projection: VehicleProjection = { x, z, yaw, spec, fx: 0, fz: 0, sx: 0, sz: 0, ff: 0, sf: 0, fs: 0, ss: 0 };
  fillProjection(projection, x, z, yaw, spec);
  return projection;
}

/** The scratch pair `vehicleRectsOverlap` compares through. Both are overwritten
 *  before the sweep reads them and are consumed before the call returns, and the
 *  sweep calls nothing that could reach them, so no caller can see stale data. */
const SCRATCH_A: VehicleProjection = projectVehicle(0, 0, 0, CELL);
const SCRATCH_B: VehicleProjection = projectVehicle(0, 0, 0, CELL);

/** What a clearance probe compares against: the candidate body's footprint and,
 *  refilled once per body it tests, the other body's. The probes run once per
 *  candidate position per tick, so both live here and none is allocated; the
 *  `vehicleRectsOverlap` pair stays separate so a world sampler that asks it a
 *  question mid-probe cannot disturb a running one. A sampler only reads voxels
 *  and never starts a second probe, which is what makes one pair per probe safe. */
const SELF: VehicleProjection = projectVehicle(0, 0, 0, CELL);
const OTHER: VehicleProjection = projectVehicle(0, 0, 0, CELL);

/** Cells under a footprint, as x/z pairs in `cellXZ`, and how many there are.
 *  Ground and clearance walk the same list, so they cannot disagree about a step
 *  the body is standing on: that disagreement used to stop a jeep dead at a
 *  one-voxel ledge it could have climbed. The list is module state because the
 *  old per-call array and its per-cell tuples were the probe's remaining
 *  allocations; it grows only until it fits the largest footprint seen. */
let cellXZ = new Int32Array(0);
let cellCount = 0;
/** Extents `footprintCells` measured for the footprint it last scanned. */
let cellExtentX = 0;
let cellExtentZ = 0;
/** Pose key of the grid in `cellXZ`. Ground and clearance probe the same
 *  candidate one after the other, so the second scan reuses the first. */
let cellCacheX = NaN;
let cellCacheZ = NaN;
let cellCacheYaw = NaN;
let cellCacheHalfLength = NaN;
let cellCacheHalfWidth = NaN;

/** Fill `cellXZ` with the voxel cells a projected footprint overlaps. */
function footprintCells(self: VehicleProjection): void {
  const spec = self.spec;
  const hl = spec.halfLength, hw = spec.halfWidth;
  if (self.x === cellCacheX && self.z === cellCacheZ && self.yaw === cellCacheYaw
    && hl === cellCacheHalfLength && hw === cellCacheHalfWidth) return;
  cellCacheX = self.x;
  cellCacheZ = self.z;
  cellCacheYaw = self.yaw;
  cellCacheHalfLength = hl;
  cellCacheHalfWidth = hw;
  const fx = self.fx, fz = self.fz, sx = self.sx, sz = self.sz;
  const absFx = Math.abs(fx), absFz = Math.abs(fz), absSx = Math.abs(sx), absSz = Math.abs(sz);
  // The cell's own x/z axes (a yaw-0 unit cell) are the world-axis reach test.
  const extentX = hl * absFx + hw * absSx;
  const extentZ = hl * absFz + hw * absSz;
  cellExtentX = extentX;
  cellExtentZ = extentZ;
  cellCount = 0;
  const reachX = extentX + 0.5, reachZ = extentZ + 0.5;
  // Touching edges are clear (>=), so only cells strictly inside the reach can
  // overlap; these bounds skip the outer row the old grid only rejected.
  const minX = Math.floor(self.x - reachX) + 1, maxX = Math.ceil(self.x + reachX) - 1;
  const minZ = Math.floor(self.z - reachZ) + 1, maxZ = Math.ceil(self.z + reachZ) - 1;
  // The self axes: same products and sums as projectedRectsOverlap(self, cell),
  // with the self-side terms hoisted out of the cell loop.
  const paF = self.x * fx + self.z * fz;
  const paS = self.x * sx + self.z * sz;
  const totalF = hl * self.ff + hw * self.sf + (0.5 * absFz + 0.5 * absFx);
  const totalS = hl * self.fs + hw * self.ss + (0.5 * absSz + 0.5 * absSx);
  const cx = self.x, cz = self.z;
  for (let x = minX; x <= maxX; x++) {
    if (Math.abs(cx - x) >= reachX) continue;
    for (let z = minZ; z <= maxZ; z++) {
      if (Math.abs(cz - z) >= reachZ) continue;
      if (Math.abs(paF - (x * fx + z * fz)) >= totalF) continue;
      if (Math.abs(paS - (x * sx + z * sz)) >= totalS) continue;
      if (cellCount * 2 + 1 >= cellXZ.length) {
        const grown = new Int32Array(Math.max(64, cellXZ.length * 2));
        grown.set(cellXZ);
        cellXZ = grown;
      }
      cellXZ[cellCount * 2] = x;
      cellXZ[cellCount * 2 + 1] = z;
      cellCount++;
    }
  }
}

/**
 * The sweep for two footprints that were projected earlier: the only copy of
 * this arithmetic. The four axes are unrolled and nothing is allocated, and the
 * order of the operations is exactly the order the original object-based version
 * used (same products, same adds, same abs), which is what keeps the result
 * bit-identical; the parity test in `tests/vehiclePhysics.test.mjs` compares it
 * against a verbatim copy of that version over random poses.
 *
 * It takes projections rather than eight scalars each because the clearance
 * probes hand it bodies they projected once, and because a wide scalar kernel
 * measured slower than it saved: 24 arguments cost 0.91x-1.20x against the old
 * object version, where this is 1.83x-2.27x.
 */
export function projectedRectsOverlap(a: VehicleProjection, b: VehicleProjection): boolean {
  const ahl = a.spec.halfLength, ahw = a.spec.halfWidth;
  const bhl = b.spec.halfLength, bhw = b.spec.halfWidth;
  // axis a.f
  let pa = a.x * a.fx + a.z * a.fz;
  let pb = b.x * a.fx + b.z * a.fz;
  let ha = ahl * a.ff + ahw * a.sf;
  let hb = bhl * Math.abs(b.fx * a.fx + b.fz * a.fz) + bhw * Math.abs(b.sx * a.fx + b.sz * a.fz);
  if (Math.abs(pa - pb) >= ha + hb) return false;
  // axis a.s
  pa = a.x * a.sx + a.z * a.sz;
  pb = b.x * a.sx + b.z * a.sz;
  ha = ahl * a.fs + ahw * a.ss;
  hb = bhl * Math.abs(b.fx * a.sx + b.fz * a.sz) + bhw * Math.abs(b.sx * a.sx + b.sz * a.sz);
  if (Math.abs(pa - pb) >= ha + hb) return false;
  // axis b.f
  pa = a.x * b.fx + a.z * b.fz;
  pb = b.x * b.fx + b.z * b.fz;
  ha = ahl * Math.abs(a.fx * b.fx + a.fz * b.fz) + ahw * Math.abs(a.sx * b.fx + a.sz * b.fz);
  hb = bhl * b.ff + bhw * b.sf;
  if (Math.abs(pa - pb) >= ha + hb) return false;
  // axis b.s
  pa = a.x * b.sx + a.z * b.sz;
  pb = b.x * b.sx + b.z * b.sz;
  ha = ahl * Math.abs(a.fx * b.sx + a.fz * b.sz) + ahw * Math.abs(a.sx * b.sx + a.sz * b.sz);
  hb = bhl * b.fs + bhw * b.ss;
  if (Math.abs(pa - pb) >= ha + hb) return false;
  return true;
}

/** Separating-axis test for two oriented footprints on the XZ plane. Touching
 *  edges count as clear, so parked vehicles can be adjacent, and each side uses
 *  its own spec so vehicles and emplacements of different sizes compare
 *  correctly. Allocation-free: it projects both bodies into the scratch pair and
 *  runs the one sweep. That costs ~25% of this function's standalone speed
 *  against an inlined copy (172 ns vs 129 ns a call) and buys one implementation
 *  of the arithmetic; no tick path calls it - the tick goes through
 *  `vehicleClear`, which projects once and uses `projectedRectsOverlap` - so the
 *  trade costs nothing where it is hot. */
export function vehicleRectsOverlap(
  ax: number, az: number, ayaw: number, aSpec: Footprint,
  bx: number, bz: number, byaw: number, bSpec: Footprint,
): boolean {
  fillProjection(SCRATCH_A, ax, az, ayaw, aSpec);
  fillProjection(SCRATCH_B, bx, bz, byaw, bSpec);
  return projectedRectsOverlap(SCRATCH_A, SCRATCH_B);
}

/** How far outside a vehicle's box a walking body is kept: a body's half-width
 *  plus a little margin, one value for players and bots on both hosts. */
const INFANTRY_CLEARANCE = 0.45;

/**
 * True when a walking body's feet at (x, z) may not step into this vehicle.
 *
 * The simple hitbox infantry uses: the vehicle's rotated rectangle, padded by
 * the body's half-width. Height is compared against the vehicle's own height,
 * so a body on a different level is not held by a Jeep it stands above. The
 * vehicle's `wreck` flag is deliberately not consulted — a destroyed jeep is
 * debris the size of the jeep and stays solid until it is towed away. One test
 * for the server's bot context and the client (local player and offline bots),
 * so a step is refused in the same places online and offline.
 */
export function vehicleBlocksStep(
  x: number, z: number, y: number,
  vehicle: Pick<VehicleBody, 'kind' | 'position' | 'yaw'>,
): boolean {
  const spec = vehicleSpec(vehicle.kind);
  if (Math.abs(vehicle.position.y - y) >= spec.height) return false;
  const cos = Math.cos(vehicle.yaw), sin = Math.sin(vehicle.yaw);
  const dx = x - vehicle.position.x, dz = z - vehicle.position.z;
  const localWidth = cos * dx - sin * dz;
  const localLength = sin * dx + cos * dz;
  return Math.abs(localWidth) <= spec.halfWidth + INFANTRY_CLEARANCE
    && Math.abs(localLength) <= spec.halfLength + INFANTRY_CLEARANCE;
}

/** A footprint plus the ground tolerance it may ride over. */
export interface RideSurface extends Footprint {
  /** Highest step the hull can climb in one move, in voxels (default 1). */
  maxClimb?: number;
}

/**
 * Surface a vehicle body would rest on: the highest cell under its footprint.
 * A rise is capped at the hull's climb, so neither vehicle can mount a wall
 * more than one voxel high; a drop is not capped at all, so driving off a cliff
 * falls the whole way instead of stopping the body at the lip. Taking the
 * highest cell means the body rises onto a step before it reaches it. Null when
 * no ground exists under the footprint.
 */
export function vehicleGround(sampler: SolidSampler, position: Position, yaw: number, spec: RideSurface): number | null {
  const climb = Math.max(1, spec.maxClimb ?? 1);
  fillProjection(SELF, position.x, position.z, yaw, spec);
  footprintCells(SELF);
  let high = -Infinity;
  for (let i = 0; i < cellCount; i++) {
    const x = cellXZ[i * 2], z = cellXZ[i * 2 + 1];
    let top: number | null = null;
    // Start above the highest step the hull can take: a step up has to lift it
    // before the body touches the step, or the body clips the step and the move
    // is refused. Then search all the way down to the world floor: the drop
    // that follows is the vehicle's fall, not a refusal.
    const startY = Math.floor(position.y + climb + 0.5);
    const solidTop = sampler.solidTop;
    if (solidTop) {
      const found = solidTop.call(sampler, x, z, startY, WORLD_FLOOR_Y);
      if (found !== null) top = found + 0.5;
    } else {
      for (let y = startY; y >= WORLD_FLOOR_Y; y--) {
        if (sampler.isSolid(x, y, z)) { top = y + 0.5; break; }
      }
    }
    if (top === null) return null;
    high = Math.max(high, top);
  }
  return high - position.y <= climb ? high : null;
}

/**
 * Ground below a point, sampled as a nine-point ring: used for static things
 * (blueprint placement, where an emplacement would sit) rather than for a body
 * that moves and can stand on a one-voxel step.
 */
export function surfaceGround(sampler: SolidSampler, x: number, z: number, currentY: number): number | null {
  const heights: number[] = [];
  for (const [ox, oz] of [[0, 0], [-1, -1], [-1, 1], [1, -1], [1, 1], [-2, 0], [2, 0], [0, -2], [0, 2]]) {
    const gx = Math.round(x + ox), gz = Math.round(z + oz);
    let top: number | null = null;
    for (let y = Math.floor(currentY + 0.5); y >= Math.floor(currentY - 2.5); y--) {
      if (sampler.isSolid(gx, y, gz)) { top = y + 0.5; break; }
    }
    if (top === null) return null;
    heights.push(top);
  }
  const high = Math.max(...heights), low = Math.min(...heights);
  return high - low <= 1 && Math.abs(high - currentY) <= 1 ? high : null;
}

/**
 * Exact oriented-box footprint: movement collision uses the vehicle's real
 * rectangle rather than a circumscribed circle that rejected gaps it physically
 * fits through. No solid voxel may sit inside the body, no other vehicle or
 * live structure may overlap it, and no live infantry capsule may be inside it.
 */
export function vehicleClear(
  sampler: SolidSampler, position: Position, yaw: number, spec: Footprint, bodies: ClearanceBodies = {},
): boolean {
  fillProjection(SELF, position.x, position.z, yaw, spec);
  footprintCells(SELF);
  if (Math.abs(position.x) + cellExtentX >= WORLD_HALF || Math.abs(position.z) + cellExtentZ >= WORLD_HALF) return false;
  const yLow = Math.floor(position.y + 0.5), yHigh = Math.ceil(position.y + spec.height - 0.5);
  const solidInRange = sampler.solidInRange;
  if (solidInRange) {
    for (let i = 0; i < cellCount; i++) {
      if (solidInRange.call(sampler, cellXZ[i * 2], cellXZ[i * 2 + 1], yLow, yHigh)) return false;
    }
  } else {
    for (let i = 0; i < cellCount; i++) {
      const x = cellXZ[i * 2], z = cellXZ[i * 2 + 1];
      for (let y = yLow; y <= yHigh; y++) {
        if (sampler.isSolid(x, y, z)) return false;
      }
    }
  }
  // A rotated rectangle is inside its circumscribed circle: when the boxes are
  // apart on either world axis by more than the two radii, the exact test below
  // cannot overlap. The margin covers rounding of Math.hypot.
  const selfRadius = Math.hypot(spec.halfLength, spec.halfWidth) + 1e-6;
  for (const other of bodies.vehicles ?? []) {
    if (other.id === bodies.ignoreVehicleId) continue;
    const otherSpec = vehicleSpec(other.kind);
    if (Math.abs(other.position.y - position.y) >= (spec.height + otherSpec.height) / 2) continue;
    const dx = other.position.x - position.x, dz = other.position.z - position.z;
    const reach = selfRadius + Math.hypot(otherSpec.halfLength, otherSpec.halfWidth);
    if (Math.abs(dx) > reach || Math.abs(dz) > reach) continue;
    fillProjection(OTHER, other.position.x, other.position.z, other.yaw, otherSpec);
    if (projectedRectsOverlap(SELF, OTHER)) return false;
  }
  for (const structure of bodies.structures ?? []) {
    if (structure.id === bodies.ignoreStructureId || structure.wreck) continue;
    const structureSpec = emplacementSpec(structure.kind);
    if (!structureSpec) continue;
    if (Math.abs(structure.position.y - position.y) >= (spec.height + structureSpec.height) / 2) continue;
    const dx = structure.position.x - position.x, dz = structure.position.z - position.z;
    const reach = selfRadius + Math.hypot(structureSpec.halfLength, structureSpec.halfWidth);
    if (Math.abs(dx) > reach || Math.abs(dz) > reach) continue;
    fillProjection(OTHER, structure.position.x, structure.position.z, structure.yaw, structureSpec);
    if (projectedRectsOverlap(SELF, OTHER)) return false;
  }
  const playerReach = selfRadius + 0.5;
  for (const body of bodies.players ?? []) {
    if (body.id === bodies.ignorePlayerId || body.isDead || body.isSpectating) continue;
    if (Math.abs(body.position.y - position.y) >= spec.height) continue;
    const dx = body.position.x - position.x, dz = body.position.z - position.z;
    if (Math.abs(dx) > playerReach || Math.abs(dz) > playerReach) continue;
    // Infantry capsule (0.5m radius) against the vehicle rectangle.
    const localForward = dx * SELF.fx + dz * SELF.fz;
    const localSide = dx * SELF.sx + dz * SELF.sz;
    const clampedForward = Math.max(-spec.halfLength, Math.min(spec.halfLength, localForward));
    const clampedSide = Math.max(-spec.halfWidth, Math.min(spec.halfWidth, localSide));
    const gapForward = localForward - clampedForward, gapSide = localSide - clampedSide;
    if (gapForward >= 0.5 || gapSide >= 0.5) continue;
    if (Math.hypot(gapForward, gapSide) < 0.5) return false;
  }
  return true;
}

/**
 * Where a body stepping out of a vehicle can stand: a ring of spots around the
 * vehicle, swept sideways first and then wider, each needing solid ground close
 * to the vehicle's height, a body-sized gap, no other infantry and no other
 * vehicle. Null means there is nowhere safe this frame.
 */
export function vehicleExitSpot(
  sampler: SolidSampler, vehicle: VehicleBody, bodies: ClearanceBodies = {},
): Position | null {
  const spec = vehicleSpec(vehicle.kind);
  const players = [...(bodies.players ?? [])];
  const vehicles = [...(bodies.vehicles ?? [])];
  const structures = [...(bodies.structures ?? [])]
    .filter(s => !s.wreck && s.id !== bodies.ignoreStructureId);
  // Step out sideways, then further: the first ring clears the body itself.
  for (const radius of [spec.halfLength + 1.5, spec.halfLength + 2.5, spec.halfLength + 4]) {
    for (let i = 0; i < 8; i++) {
      const angle = vehicle.yaw + i * Math.PI / 4;
      const x = vehicle.position.x + Math.cos(angle) * radius, z = vehicle.position.z + Math.sin(angle) * radius;
      const y = vehicleGround(sampler, { x, y: vehicle.position.y, z }, vehicle.yaw, spec);
      if (y === null || Math.abs(x) >= WORLD_HALF - 1 || Math.abs(z) >= WORLD_HALF - 1) continue;
      let clear = true;
      for (const dx of [-0.45, 0.45]) for (const dz of [-0.45, 0.45]) for (const dy of [0.3, 1, 1.8]) {
        if (sampler.isSolid(Math.round(x + dx), Math.round(y + dy), Math.round(z + dz))) clear = false;
      }
      if (!clear) continue;
      if (players.some(p => p.id !== bodies.ignorePlayerId && !p.isDead && !p.isSpectating &&
        Math.abs(p.position.y - y) < 2 && Math.hypot(p.position.x - x, p.position.z - z) < 1)) continue;
      if (vehicles.some(v => v.id !== vehicle.id && v.id !== bodies.ignoreVehicleId &&
        Math.abs(v.position.y - y) < 2 && Math.hypot(v.position.x - x, v.position.z - z) < 3)) continue;
      if (structures.some(s => Math.abs(s.position.y - y) < 2 &&
        Math.hypot(s.position.x - x, s.position.z - z) < 3)) continue;
      return { x, y, z };
    }
  }
  return null;
}
