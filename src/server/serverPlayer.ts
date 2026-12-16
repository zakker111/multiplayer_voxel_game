import {
  PlayerState,
  Position,
  Rotation,
  PlayerInput,
  JUMP_FORCE,
  PLAYER_GRAVITY,
  PLAYER_MAX_SPEED,
  PLAYER_MOVE_BURST_SECONDS,
  PLAYER_MAX_FALL_SPEED,
  WORLD_SIZE,
  WORLD_FLOOR_Y,
  MAX_RESERVE_MAGAZINES,
  GRENADE_PER_LIFE,
  WEAPONS,
  gunStats,
  isEquipment,
  type EquipmentId,
} from '../shared/types';
import { ServerWorld } from './serverWorld';
import { footstepProfile } from '../shared/footsteps';

/**
 * Client positions are validated by default. Only an operator can turn it off
 * (via MOVE_VALIDATION=off), never a client; automated harnesses that script
 * long-range teleports on purpose set it for their feature sweep.
 */
const MOVE_VALIDATION = process.env.MOVE_VALIDATION !== 'off';
/** Highest a real jump can lift the body above its launch point, plus margin. */
const MAX_JUMP_RISE = (JUMP_FORCE * JUMP_FORCE) / (2 * PLAYER_GRAVITY) + 0.25;

export class ServerPlayer {
  id: string;
  name?: string;
  /** True for AI combatants; surfaced in getState() so clients can show them
   *  on the Tab scoreboard with a "BOT" tag. */
  isBotFlag = false;
  position: Position;
  rotation: Rotation;
  velocity: Position;
  hp: number = 100;
  maxHp: number = 100;
  team: 'red' | 'blue';
  isDead: boolean = false;
  equipment: 'rifle' | 'smg' | 'pickaxe' | 'spade' = 'rifle';
  isAiming: boolean = false;
  isCrouching: boolean = false;
  isSprinting: boolean = false;
  isGrounded: boolean = false;
  isShooting: boolean = false;
  carryingFlag: boolean = false;
  isSpectating: boolean = false;
  /** Client IP (normalized), set by ServerGame.addPlayer for admin/kick/ban tooling */
  ip?: string;
  /** Distance this player may still travel, credited by elapsed time. */
  private moveBudget = PLAYER_MAX_SPEED * PLAYER_MOVE_BURST_SECONDS;
  private lastMoveCreditAt = 0;
  /** Upward distance a fresh jump may still spend before the body lands again. */
  private upBudget = MAX_JUMP_RISE;
  
  // Footstep sound tracking
  lastFootstepTime: number = 0;
  
  /** Spawn invulnerability flag, refreshed by ServerGame on every spawn so
   *  `getState()` can tell the HUD (and remote clients) about the shield. */
  spawnProtected: boolean = false;

  // Magazine system
  currentAmmo: number = 10;
  magazineSize: number = 10;
  /** Rounds in the pouch besides the loaded magazine. A reload draws from here
   *  and nothing else refills it, so a squad that stops paying for magazines
   *  (workshop blocks at the bench) eventually runs dry. */
  reserveAmmo: number = 0;
  /** Shell packs carried for a cannon or mortar, bought at the bench. */
  shellPacks: number = 0;
  /** Frag grenades left this life; the server owns the stack online. */
  grenades: number = GRENADE_PER_LIFE;
  /** Seconds until the next frag can be thrown. */
  grenadeCooldown: number = 0;
  isReloading: boolean = false;
  reloadStartTime: number = 0;
  reloadTime: number = 2.0; // seconds
  
  private input: PlayerInput = {
    moveX: 0,
    moveZ: 0,
    jump: false,
    crouch: false,
    sprint: false,
    yaw: 0,
    pitch: 0,
  };

  constructor(id: string, position: Position, team: 'red' | 'blue') {
    this.id = id;
    this.position = { ...position };
    this.rotation = { yaw: 0, pitch: 0 };
    this.velocity = { x: 0, y: 0, z: 0 };
    this.team = team;
    this.applyWeaponLoadout();
  }

  /** What each gun still carries this life. A swap hands back the rounds it
   *  left with: refilling on swap made two key presses (2 then 1) free ammo and
   *  bypassed the bench economy entirely. */
  private carriedAmmo: Record<EquipmentId, { magazine: number; pouch: number }> = {
    rifle: { magazine: 0, pouch: 0 },
    smg: { magazine: 0, pouch: 0 },
    pickaxe: { magazine: 0, pouch: 0 },
    spade: { magazine: 0, pouch: 0 },
  };

  /** Fresh life: every gun starts at its table loadout. Called on spawn and
   *  respawn only — never on a weapon swap. */
  private applyWeaponLoadout(): void {
    for (const gun of ['rifle', 'smg'] as const) {
      const stats = WEAPONS[gun];
      this.carriedAmmo[gun] = {
        magazine: stats.magazineSize,
        pouch: stats.magazineSize * stats.reserveMagazines,
      };
    }
    this.syncCarriedAmmo();
  }

  /** Point the active magazine/pouch at the equipped item's carried rounds
   *  (tools have none, and their entries stay at zero). */
  private syncCarriedAmmo(): void {
    const stats = gunStats(this.equipment);
    this.magazineSize = stats ? stats.magazineSize : 0;
    this.reloadTime = stats ? stats.reloadTime : 0;
    this.isReloading = false;
    this.currentAmmo = this.carriedAmmo[this.equipment].magazine;
    this.reserveAmmo = this.carriedAmmo[this.equipment].pouch;
  }

  /** Rounds the pouch may hold for the equipped gun (0 for tools). */
  reserveCapacity(): number {
    const stats = gunStats(this.equipment);
    return stats ? stats.magazineSize * MAX_RESERVE_MAGAZINES : 0;
  }

  applyInput(input: PlayerInput): void {
    // Malformed/partial inputs (e.g. a build-only payload missing movement
    // fields) must never replace the stored input wholesale — that would
    // leave moveX/moveZ/yaw undefined and crash the tick loop in
    // shouldPlayFootstep(). Merge defensively instead.
    this.input = {
      ...this.input,
      ...input,
      moveX: Number.isFinite(input.moveX) ? input.moveX : this.input.moveX,
      moveZ: Number.isFinite(input.moveZ) ? input.moveZ : this.input.moveZ,
      yaw: Number.isFinite(input.yaw) ? input.yaw : this.input.yaw,
      pitch: Number.isFinite(input.pitch) ? input.pitch : this.input.pitch,
    };
    this.rotation.yaw = this.input.yaw;
    this.rotation.pitch = this.input.pitch;
    this.isCrouching = !!this.input.crouch;
    // Sending Shift while crouched is a slow crouch-walk, not a sprint; the
    // offline player gives crouch priority and the server must agree.
    this.isSprinting = !!this.input.sprint && !this.isCrouching;
    // Whitelist the item id: equipment is client-supplied, and an unknown
    // string would otherwise land in `equipment`, break every HUD lookup and
    // silently disable shooting for that player.
    if (isEquipment(input.equipment) && input.equipment !== this.equipment) {
      this.changeEquipment(input.equipment);
    }
    if (input.isAiming !== undefined) this.isAiming = !!input.isAiming;
    if (input.position) {
      const half = WORLD_SIZE / 2;
      if (
        input.position.x >= -half && input.position.x <= half &&
        input.position.z >= -half && input.position.z <= half &&
        input.position.y >= WORLD_FLOOR_Y && input.position.y <= 60
      ) {
        const next = MOVE_VALIDATION ? this.clampClientPosition(input.position) : input.position;
        this.position.x = next.x;
        this.position.y = next.y;
        this.position.z = next.z;
      }
    }
  }

  /**
   * Accept the client's position only as far as it could have travelled since
   * the previous update. Movement is client-simulated, so this is the one place
   * a modified client could otherwise teleport — e.g. straight onto the enemy
   * flag. Over-spending is clamped rather than rejected outright: a lagging
   * client keeps moving at the legal rate instead of freezing out of sync with
   * the server, while a teleport or speed hack gains no ground at all.
   */
  private clampClientPosition(target: Position): Position {
    const now = Date.now();
    const elapsed = Math.min(
      Math.max(now - this.lastMoveCreditAt, 0) / 1000,
      PLAYER_MOVE_BURST_SECONDS,
    );
    this.lastMoveCreditAt = now;
    const capacity = PLAYER_MAX_SPEED * PLAYER_MOVE_BURST_SECONDS;
    this.moveBudget = Math.min(this.moveBudget + PLAYER_MAX_SPEED * elapsed, capacity);

    const dx = target.x - this.position.x;
    const dz = target.z - this.position.z;
    const distance = Math.hypot(dx, dz);
    const allowed = Math.min(distance, this.moveBudget);
    this.moveBudget -= allowed;
    const scale = distance > 0 ? allowed / distance : 0;

    // Vertical: a jump may spend at most its real apex before landing again.
    // Per-message elapsed alone would still allow a paced 20 Hz client to climb
    // at JUMP_FORCE forever; the budget resets only when the body is grounded.
    const dy = target.y - this.position.y;
    let y: number;
    if (dy > 0) {
      const allowedUp = Math.min(dy, Math.max(0, this.upBudget), JUMP_FORCE * elapsed);
      this.upBudget -= allowedUp;
      y = this.position.y + allowedUp;
    } else {
      const maxDown = PLAYER_MAX_FALL_SPEED * elapsed;
      y = Math.max(target.y, this.position.y - maxDown);
    }

    return { x: this.position.x + dx * scale, y, z: this.position.z + dz * scale };
  }

  isAlive(): boolean {
    return !this.isDead && !this.isSpectating;
  }

  update(_dt: number, world: ServerWorld): void {
    if (this.isDead) return;

    // Skip physics and movement for spectators
    if (this.isSpectating) {
      this.updateReload();
      return;
    }

    this.updateReload();

    // The client is authoritative on position (sent via playerInput), so derive
    // "grounded" from the actual floor under the body instead of the fixed base
    // height. Comparing to GROUND_LEVEL meant every hill or hollow silenced the
    // player's footsteps; server spawns sit 0.5 m above the client's exact top.
    const floorY = world.getGroundHeightBelow(this.position.x, this.position.y, this.position.z) - 0.5;
    this.isGrounded = Math.abs(this.position.y - floorY) < 0.8;
    // Standing on the floor (allow for the 0.5 m spawn/client offset) restores
    // the next jump's whole rise budget.
    if (Math.abs(this.position.y - floorY) <= 0.51) this.upBudget = MAX_JUMP_RISE;

    // Footsteps are emitted by getFootstepData(), which owns the throttle. It
    // used to be throttled here as well, and because the game loop calls this
    // update() immediately before getFootstepData(), every step was counted
    // here and then rejected there: human footsteps never reached other clients.
  }

  getFootstepData(world: ServerWorld): { volume: number; pitch: number } | null {
    // A dead body or spectator keeps its last held input; that is not a walk.
    if (this.isDead || this.isSpectating) return null;
    if (!this.isGrounded) return null;
    
    const moveSpeed = Math.sqrt(this.input.moveX * this.input.moveX + this.input.moveZ * this.input.moveZ);
    if (moveSpeed < 0.1) return null;

    // Throttle: only emit a footstep once the interval has elapsed, otherwise
    // every tick (20Hz) would broadcast a sound event (footstep spam). The
    // cadence and volume come from the shared stance table so the offline
    // client and the server cannot drift apart.
    const { interval, volume } = footstepProfile(this.isCrouching, this.isSprinting);
    if (world.serverTime - this.lastFootstepTime < interval) return null;
    this.lastFootstepTime = world.serverTime;

    // Add some randomness to pitch
    const pitch = 0.9 + Math.random() * 0.2; // 0.9 to 1.1
    
    return { volume, pitch };
  }

  takeDamage(amount: number): void {
    this.hp -= amount;
    if (this.hp <= 0) {
      this.hp = 0;
      this.isDead = true;
    }
  }

  respawn(position: Position): void {
    // A spectating body is out of the round. Leaving spectator mode clears the
    // flag before respawning, so anything that reaches here while it is set is
    // a stray revive (a rejoin, a leftover timer) and must not land.
    if (this.isSpectating) return;
    this.position = { ...position };
    this.velocity = { x: 0, y: 0, z: 0 };
    this.hp = this.maxHp;
    this.isDead = false;
    this.upBudget = MAX_JUMP_RISE;
    // A fresh life restocks the frag pouch and clears the throw cooldown.
    this.grenades = GRENADE_PER_LIFE;
    this.grenadeCooldown = 0;
    // Reset magazine and pouch on respawn
    this.applyWeaponLoadout();
  }

  changeEquipment(equipment: EquipmentId): void {
    if (equipment === this.equipment) return;
    // Keep what the outgoing item still carries; the new one resumes its own.
    this.carriedAmmo[this.equipment] = { magazine: this.currentAmmo, pouch: this.reserveAmmo };
    this.equipment = equipment;
    this.syncCarriedAmmo();
  }

  startReload(): boolean {
    if (this.isReloading || this.currentAmmo === this.magazineSize) {
      return false;
    }
    // No pouch round to load: the magazine cannot be topped up without buying
    // more at the bench. (Tools exit above, since their magazine is empty.)
    if (this.reserveAmmo <= 0) {
      return false;
    }
    
    this.isReloading = true;
    this.reloadStartTime = Date.now() / 1000;
    return true;
  }

  updateReload(): void {
    if (!this.isReloading) return;
    
    const now = Date.now() / 1000;
    const elapsed = now - this.reloadStartTime;
    
    if (elapsed >= this.reloadTime) {
      // Only load what the pouch can pay for; a partial pouch leaves the
      // magazine short instead of conjuring rounds.
      const needed = this.magazineSize - this.currentAmmo;
      const loaded = Math.min(needed, this.reserveAmmo);
      this.currentAmmo += loaded;
      this.reserveAmmo -= loaded;
      this.isReloading = false;
    }
  }

  useAmmo(): boolean {
    if (this.isReloading || this.currentAmmo <= 0) {
      return false;
    }
    this.currentAmmo--;
    return true;
  }

  getState(): PlayerState {
    return {
      id: this.id,
      name: this.name,
      position: { ...this.position },
      rotation: { ...this.rotation },
      velocity: { ...this.velocity },
      hp: this.hp,
      team: this.team,
      isDead: this.isDead,
      equipment: this.equipment,
      isAiming: this.isAiming,
      isCrouching: this.isCrouching,
      isSprinting: this.isSprinting,
      isShooting: this.isShooting,
      currentAmmo: this.currentAmmo,
      magazineSize: this.magazineSize,
      reserveAmmo: this.reserveAmmo,
      shellPacks: this.shellPacks,
      grenades: this.grenades,
      isReloading: this.isReloading,
      aimTransition: this.isAiming ? 1 : 0, // Sync aiming state
      carryingFlag: this.carryingFlag,
      spawnProtected: this.spawnProtected || undefined,
      isBot: this.isBotFlag || undefined, // scoreboard "BOT" tag for AI combatants
    };
  }
}
