import { WORLD_HALF, vehicleSpec, emplacementSpec, type Footprint, type Position, type VehicleKind } from './types';

/**
 * Vehicle physics shared by the authoritative server and the offline client:
 * how a jeep finds the ground, whether a body fits, and where a driver can
 * step out. Pure functions over a one-method world interface, so the two sides
 * cannot drift apart.
 */

/** What the vehicle helpers may ask of a world: one solid-voxel query. */
export interface SolidSampler {
  isSolid(x: number, y: number, z: number): boolean;
}

/** A vehicle body taking part in a clearance test. */
export interface VehicleBody {
  id: string;
  kind: VehicleKind;
  position: Position;
  yaw: number;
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

/** Project a body's footprint onto its own axes. */
export function projectVehicle(x: number, z: number, yaw: number, spec: Footprint): VehicleProjection {
  const sin = Math.sin(yaw), cos = Math.cos(yaw);
  const fx = -sin, fz = -cos;
  const sx = cos, sz = -sin;
  return {
    x, z, yaw, spec,
    fx, fz, sx, sz,
    ff: Math.abs(fx * fx + fz * fz),
    sf: Math.abs(sx * fx + sz * fz),
    fs: Math.abs(fx * sx + fz * sz),
    ss: Math.abs(sx * sx + sz * sz),
  };
}

/** Footprint projections cached by body, reused across the probes of one tick.
 *  Keyed by the body object itself (a WeakMap, so no key string is built per
 *  probe and the cache cannot outlive a body), and an entry is only reused
 *  while the pose and the spec object still match: a body that moved is
 *  re-projected, so a cached compare is always the fresh one. */
export class VehicleProjectionCache {
  private readonly entries = new WeakMap<object, VehicleProjection>();

  of(body: object, x: number, z: number, yaw: number, spec: Footprint): VehicleProjection {
    const hit = this.entries.get(body);
    if (hit && hit.x === x && hit.z === z && hit.yaw === yaw && hit.spec === spec) return hit;
    const projection = projectVehicle(x, z, yaw, spec);
    this.entries.set(body, projection);
    return projection;
  }
}

/** The voxel cells a vehicle's oriented footprint overlaps. Ground and
 *  clearance walk the same cells, so they cannot disagree about a step the body
 *  is standing on: that disagreement used to stop a jeep dead at a one-voxel
 *  ledge it could have climbed. */
function footprintCells(
  position: Position, yaw: number, spec: Footprint, projection?: VehicleProjection,
): Array<[number, number]> {
  // The cell's own projection never changes (yaw 0, unit footprint); the scan
  // only moves its centre, so one object serves every cell in the grid.
  const self = projection ?? projectVehicle(position.x, position.z, yaw, spec);
  const extentX = spec.halfLength * Math.abs(self.fx) + spec.halfWidth * Math.abs(self.sx);
  const extentZ = spec.halfLength * Math.abs(self.fz) + spec.halfWidth * Math.abs(self.sz);
  const cell = projectVehicle(0, 0, 0, CELL);
  const cells: Array<[number, number]> = [];
  for (let x = Math.floor(position.x - extentX - 0.5); x <= Math.ceil(position.x + extentX + 0.5); x++) {
    for (let z = Math.floor(position.z - extentZ - 0.5); z <= Math.ceil(position.z + extentZ + 0.5); z++) {
      cell.x = x;
      cell.z = z;
      if (projectedRectsOverlap(self, cell)) cells.push([x, z]);
    }
  }
  return cells;
}

/**
 * The sweep for two footprints that were projected earlier. The four axes are
 * unrolled and nothing is allocated. The order of the arithmetic is exactly the
 * order the original object-based version used (same products, same adds, same
 * abs), which is what keeps the result bit-identical; the parity test in
 * `tests/vehiclePhysics.test.mjs` compares this and `vehicleRectsOverlap`
 * against a verbatim copy of that version over random poses.
 *
 * Unrolled on purpose rather than sharing a helper: a 24-argument kernel cost
 * more in call overhead than the unrolling saved (measured 0.91x-1.20x against
 * the object version, where this is 1.86x-2.35x). The two bodies of arithmetic
 * below must stay in step with `vehicleRectsOverlap`.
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
 *  correctly. Allocation-free: callers that test the same body repeatedly should
 *  project once and use `projectedRectsOverlap`. */
export function vehicleRectsOverlap(
  ax: number, az: number, ayaw: number, aSpec: Footprint,
  bx: number, bz: number, byaw: number, bSpec: Footprint,
): boolean {
  const asin = Math.sin(ayaw), acos = Math.cos(ayaw);
  const bsin = Math.sin(byaw), bcos = Math.cos(byaw);
  const afx = -asin, afz = -acos, asx = acos, asz = -asin;
  const bfx = -bsin, bfz = -bcos, bsx = bcos, bsz = -bsin;
  const ahl = aSpec.halfLength, ahw = aSpec.halfWidth;
  const bhl = bSpec.halfLength, bhw = bSpec.halfWidth;
  const aff = Math.abs(afx * afx + afz * afz), asf = Math.abs(asx * afx + asz * afz);
  const afs = Math.abs(afx * asx + afz * asz), ass = Math.abs(asx * asx + asz * asz);
  const bff = Math.abs(bfx * bfx + bfz * bfz), bsf = Math.abs(bsx * bfx + bsz * bfz);
  const bfs = Math.abs(bfx * bsx + bfz * bsz), bss = Math.abs(bsx * bsx + bsz * bsz);
  // axis a.f
  let pa = ax * afx + az * afz;
  let pb = bx * afx + bz * afz;
  let ha = ahl * aff + ahw * asf;
  let hb = bhl * Math.abs(bfx * afx + bfz * afz) + bhw * Math.abs(bsx * afx + bsz * afz);
  if (Math.abs(pa - pb) >= ha + hb) return false;
  // axis a.s
  pa = ax * asx + az * asz;
  pb = bx * asx + bz * asz;
  ha = ahl * afs + ahw * ass;
  hb = bhl * Math.abs(bfx * asx + bfz * asz) + bhw * Math.abs(bsx * asx + bsz * asz);
  if (Math.abs(pa - pb) >= ha + hb) return false;
  // axis b.f
  pa = ax * bfx + az * bfz;
  pb = bx * bfx + bz * bfz;
  ha = ahl * Math.abs(afx * bfx + afz * bfz) + ahw * Math.abs(asx * bfx + asz * bfz);
  hb = bhl * bff + bhw * bsf;
  if (Math.abs(pa - pb) >= ha + hb) return false;
  // axis b.s
  pa = ax * bsx + az * bsz;
  pb = bx * bsx + bz * bsz;
  ha = ahl * Math.abs(afx * bsx + afz * bsz) + ahw * Math.abs(asx * bsx + asz * bsz);
  hb = bhl * bfs + bhw * bss;
  if (Math.abs(pa - pb) >= ha + hb) return false;
  return true;
}

/**
 * Surface a vehicle body would rest on: the highest cell under its footprint,
 * provided the whole footprint is within one voxel of level and within one
 * voxel of where the body is now. A one-voxel step is drivable, and taking the
 * highest cell means the body rises onto the step before it reaches it. Null
 * when the spot is not drivable.
 */
export function vehicleGround(sampler: SolidSampler, position: Position, yaw: number, spec: Footprint): number | null {
  let high = -Infinity, low = Infinity;
  for (const [x, z] of footprintCells(position, yaw, spec)) {
    let top: number | null = null;
    // Start a voxel above the body: a step up has to lift it before the body
    // touches the step, or the body clips the step and the move is refused.
    for (let y = Math.floor(position.y + 1.5); y >= Math.floor(position.y - 2.5); y--) {
      if (sampler.isSolid(x, y, z)) { top = y + 0.5; break; }
    }
    if (top === null) return null;
    high = Math.max(high, top);
    low = Math.min(low, top);
  }
  return high - low <= 1 && Math.abs(high - position.y) <= 1 ? high : null;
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
  cache?: VehicleProjectionCache,
): boolean {
  // The candidate's projection is built for this call; the bodies it is tested
  // against are projected once and reused (`cache`), which is what the bot
  // steering probe needs: one jeep, hundreds of hypothetical poses, the same
  // few parked bodies.
  const self = projectVehicle(position.x, position.z, yaw, spec);
  const extentX = spec.halfLength * Math.abs(self.fx) + spec.halfWidth * Math.abs(self.sx);
  const extentZ = spec.halfLength * Math.abs(self.fz) + spec.halfWidth * Math.abs(self.sz);
  if (Math.abs(position.x) + extentX >= WORLD_HALF || Math.abs(position.z) + extentZ >= WORLD_HALF) return false;
  for (const [x, z] of footprintCells(position, yaw, spec, self)) {
    for (let y = Math.floor(position.y + 0.5); y <= Math.ceil(position.y + spec.height - 0.5); y++) {
      if (sampler.isSolid(x, y, z)) return false;
    }
  }
  for (const other of bodies.vehicles ?? []) {
    const otherSpec = vehicleSpec(other.kind);
    if (other.id === bodies.ignoreVehicleId) continue;
    if (Math.abs(other.position.y - position.y) >= (spec.height + otherSpec.height) / 2) continue;
    const otherProjection = cache
      ? cache.of(other, other.position.x, other.position.z, other.yaw, otherSpec)
      : projectVehicle(other.position.x, other.position.z, other.yaw, otherSpec);
    if (projectedRectsOverlap(self, otherProjection)) return false;
  }
  for (const structure of bodies.structures ?? []) {
    if (structure.id === bodies.ignoreStructureId || structure.wreck) continue;
    const structureSpec = emplacementSpec(structure.kind);
    if (!structureSpec) continue;
    if (Math.abs(structure.position.y - position.y) >= (spec.height + structureSpec.height) / 2) continue;
    const structureProjection = cache
      ? cache.of(structure, structure.position.x, structure.position.z, structure.yaw, structureSpec)
      : projectVehicle(structure.position.x, structure.position.z, structure.yaw, structureSpec);
    if (projectedRectsOverlap(self, structureProjection)) return false;
  }
  for (const body of bodies.players ?? []) {
    if (body.id === bodies.ignorePlayerId || body.isDead || body.isSpectating) continue;
    if (Math.abs(body.position.y - position.y) >= spec.height) continue;
    // Infantry capsule (0.5m radius) against the vehicle rectangle.
    const dx = body.position.x - position.x, dz = body.position.z - position.z;
    const localForward = dx * self.fx + dz * self.fz;
    const localSide = dx * self.sx + dz * self.sz;
    const clampedForward = Math.max(-spec.halfLength, Math.min(spec.halfLength, localForward));
    const clampedSide = Math.max(-spec.halfWidth, Math.min(spec.halfWidth, localSide));
    if (Math.hypot(localForward - clampedForward, localSide - clampedSide) < 0.5) return false;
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
