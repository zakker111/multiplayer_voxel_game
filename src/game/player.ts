import * as THREE from 'three';
import { VoxelWorld } from './world';
import { BLUE_SPAWN_Z_MIN, BLUE_SPAWN_Z_MAX, RED_SPAWN_Z_MIN, RED_SPAWN_Z_MAX, SPAWN_X_RANGE, DEFAULT_RESPAWN_SECONDS, JUMP_FORCE, PLAYER_GRAVITY, isOutOfWorld } from '../shared/types';

/** Grace time after walking off a ledge during which a jump still fires. */
const COYOTE_TIME = 0.1;
/** How early a jump press is remembered before landing. */
const JUMP_BUFFER_TIME = 0.12;
/** Eye height as a share of the body height (crouching lowers both). */
const EYE_HEIGHT_FACTOR = 0.85;

export class Player {
  camera: THREE.PerspectiveCamera;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  yaw: number = 0;
  pitch: number = 0;
  hp: number = 100;
  maxHp: number = 100;
  isDead: boolean = false;
  isGrounded: boolean = false;
  isSprinting: boolean = false;
  isCrouching: boolean = false;
  height: number = 1.7;
  crouchHeight: number = 1.2;
  radius: number = 0.3;
  speed: number = 5;
  sprintMultiplier: number = 1.6;
  crouchMultiplier: number = 0.3; // Slower crouching
  jumpForce: number = JUMP_FORCE;
  /** Heavier than the old 20: a 0.64 s hop across a 1.28 m arc feels crisp
   *  instead of floaty, and still clears a one-block step. */
  gravity: number = PLAYER_GRAVITY;
  sensitivity: number = 0.002;
  respawnTimer: number = 0;
  // Set by the Game class in online mode so the server stays authoritative
  // over death/respawn timing (prevents double-respawn "die immediately" bug).
  serverAuthoritativeRespawn: boolean = false;
  /** Set by the Game class: true when a walking body may not step to this spot.
   *  This is the jeep hitbox, wrecks included, so vehicle bodywork is solid to
   *  the local player in every mode. */
  vehicleBlocked?: (x: number, z: number, y: number) => boolean;
  team: 'red' | 'blue' = 'blue';
  onRespawn?: () => void;
  onJump?: () => void;
  /** Counts down after leaving the ground so a late press still jumps. */
  private coyoteTimer: number = 0;
  /** A jump press in the air is remembered this long for landing. */
  private jumpBufferTimer: number = 0;
  
  // CTF flag system
  carryingFlag: boolean = false;
  flagMesh: THREE.Group | null = null;

  // Smooth gameplay features
  headBobTime: number = 0;
  headBobIntensity: number = 0;
  /** Smoothed eye height above the feet, eased toward `currentHeight * EYE_HEIGHT_FACTOR`
   *  so crouching and standing move the view instead of snapping it. */
  private cameraHeight: number = 1.7 * EYE_HEIGHT_FACTOR;
  weaponSwayX: number = 0;
  weaponSwayY: number = 0;
  cameraShake: number = 0;
  landingImpact: number = 0;
  isAiming: boolean = false;
  private lastVelocityY: number = 0;

  private keys: Set<string> = new Set();
  private crouchKeyPressed: boolean = false;
  private world: VoxelWorld;

  constructor(world: VoxelWorld) {
    this.world = world;
    const groundY = world.getGroundHeight(0, 0);
    this.position = new THREE.Vector3(0, groundY, 0);
    this.velocity = new THREE.Vector3(0, 0, 0);
    this.camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 700);
    this.updateCamera();
  }

  get currentHeight(): number {
    return this.isCrouching ? this.crouchHeight : this.height;
  }

  getForward(): THREE.Vector3 {
    return new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw)).normalize();
  }

  getRight(): THREE.Vector3 {
    return new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw)).normalize();
  }

  getAimDirection(): THREE.Vector3 {
    // Use camera's actual forward direction for perfect crosshair alignment
    const dir = new THREE.Vector3(0, 0, -1);
    dir.applyQuaternion(this.camera.quaternion);
    return dir.normalize();
  }

  handleKeyDown(code: string, repeat: boolean = false): void {
    this.keys.add(code.toLowerCase());
    // Held Space repeats must not queue extra jumps.
    if (code === 'Space' && !repeat) this.jump();
    if (code === 'ShiftLeft' || code === 'ShiftRight') this.isSprinting = true;
    if ((code === 'ControlLeft' || code === 'ControlRight' || code === 'KeyC') && !this.crouchKeyPressed) {
      this.crouchKeyPressed = true;
      this.isCrouching = !this.isCrouching;
    }
  }

  handleKeyUp(code: string): void {
    this.keys.delete(code.toLowerCase());
    if (code === 'ShiftLeft' || code === 'ShiftRight') this.isSprinting = false;
    if (code === 'ControlLeft' || code === 'ControlRight' || code === 'KeyC') {
      this.crouchKeyPressed = false;
    }
  }

  hasKey(code: string): boolean {
    return this.keys.has(code.toLowerCase());
  }

  clearKeys(): void {
    this.keys.clear();
    this.isSprinting = false;
    this.crouchKeyPressed = false;
    this.resetJumpBuffers();
  }

  handleMouseMove(dx: number, dy: number): void {
    if (this.isDead) return;
    // Scale sensitivity dynamically during ADS zoom for steady long-range precision
    const sensMultiplier = this.isAiming ? (this.camera.fov / 75) * 0.75 : 1.0;
    const effectiveSens = this.sensitivity * sensMultiplier;
    this.yaw -= dx * effectiveSens;
    this.pitch -= dy * effectiveSens;
    this.pitch = Math.max(-Math.PI / 2 + 0.01, Math.min(Math.PI / 2 - 0.01, this.pitch));
    
    // Add weapon sway based on mouse movement (reduced during ADS)
    this.addWeaponSway(dx * (this.isAiming ? 0.3 : 1.0), dy * (this.isAiming ? 0.3 : 1.0));
  }

  jump(): void {
    if (this.isDead) return;
    if (this.isGrounded || this.coyoteTimer > 0) {
      this.launchJump();
      return;
    }
    // Remember a press just before landing so the jump still fires.
    this.jumpBufferTimer = JUMP_BUFFER_TIME;
  }

  private launchJump(): void {
    this.velocity.y = this.jumpForce;
    this.isGrounded = false;
    this.coyoteTimer = 0;
    this.jumpBufferTimer = 0;
    if (this.onJump) this.onJump();
  }

  private resetJumpBuffers(): void {
    this.coyoteTimer = 0;
    this.jumpBufferTimer = 0;
  }

  takeDamage(amount: number): void {
    if (this.isDead) return;
    this.hp -= amount;
    if (this.hp <= 0) {
      this.hp = 0;
      this.die();
    }
  }

  die(): void {
    this.isDead = true;
    this.resetJumpBuffers();
    // Offline countdown; online the server owns the clock and its RESPAWN_SECONDS
    // reaches the client in `init`, which overwrites this per death.
    this.respawnTimer = DEFAULT_RESPAWN_SECONDS;
  }

  respawn(team: 'red' | 'blue' = 'blue', customPos?: THREE.Vector3): void {
    this.isDead = false;
    this.hp = this.maxHp;
    this.resetJumpBuffers();
    
    if (customPos) {
      this.position.copy(customPos);
    } else {
      // Spawn in team spawn zone far behind base flag
      const zMin = team === 'blue' ? BLUE_SPAWN_Z_MIN : RED_SPAWN_Z_MIN;
      const zMax = team === 'blue' ? BLUE_SPAWN_Z_MAX : RED_SPAWN_Z_MAX;
      let spawnX = 0;
      let spawnZ = (zMin + zMax) / 2;
      let groundY = this.world.getGroundHeight(spawnX, spawnZ);

      for (let attempt = 0; attempt < 20; attempt++) {
        const testX = (Math.random() - 0.5) * SPAWN_X_RANGE * 2;
        const testZ = zMin + Math.random() * (zMax - zMin);
        const testY = this.world.getGroundHeight(testX, testZ);
        // Verify head space is completely clear of solid voxels
        const vx = Math.round(testX);
        const vz = Math.round(testZ);
        if (!this.world.isSolid(vx, Math.round(testY + 0.8), vz) && !this.world.isSolid(vx, Math.round(testY + 1.6), vz)) {
          spawnX = testX;
          spawnZ = testZ;
          groundY = testY;
          break;
        }
      }
      this.position.set(spawnX, groundY, spawnZ);
    }
    this.cameraHeight = this.currentHeight * EYE_HEIGHT_FACTOR;
    this.velocity.set(0, 0, 0);
    
    // Face toward enemy team (Blue at -Z faces +Z; Red at +Z faces -Z)
    this.yaw = team === 'blue' ? Math.PI : 0;
    this.pitch = 0;
    
    // Note: Ammo reset is handled by the game class after calling respawn
  }

  private isPointInSolid(x: number, y: number, z: number): boolean {
    // Voxels are centered at integer coordinates
    const vx = Math.round(x);
    const vy = Math.round(y);
    const vz = Math.round(z);
    return this.world.isSolid(vx, vy, vz);
  }

  /** The nine sample points across the capsule, as offsets from its centre. */
  private static readonly BODY_OFFSETS: ReadonlyArray<readonly [number, number]> = [
    [0, 0], [-1, 0], [1, 0], [0, -1], [0, 1],
    [-0.7, -0.7], [0.7, -0.7], [-0.7, 0.7], [0.7, 0.7],
  ];

  private checkCollisionAt(pos: THREE.Vector3): boolean {
    const r = this.radius;
    const h = this.currentHeight;

    // Check at ankles (above floor), middle, and head level
    const yChecks = [
      pos.y + 0.15,          // Above ground surface contact point
      pos.y + h * 0.5,       // Middle
      pos.y + h - 0.1,       // Just below head
    ];

    // The radius is under a block, so several of the nine samples round to the
    // same cell — and the same cell cannot change the answer. Skipping the
    // repeat is worth it: collision is ~900 voxel lookups a frame.
    let lastX = NaN, lastY = NaN, lastZ = NaN;
    for (const cy of yChecks) {
      const ry = Math.round(cy);
      for (const [ox, oz] of Player.BODY_OFFSETS) {
        const rx = Math.round(pos.x + ox * r);
        const rz = Math.round(pos.z + oz * r);
        if (rx === lastX && ry === lastY && rz === lastZ) continue;
        lastX = rx; lastY = ry; lastZ = rz;
        if (this.world.isSolid(rx, ry, rz)) return true;
      }
    }
    return false;
  }

  // Check if player can step up over a 1-voxel obstacle
  private canStepUp(currentPos: THREE.Vector3, newPos: THREE.Vector3): boolean {
    const stepHeight = 1.0; // Can step up 1 voxel
    const testPos = newPos.clone();
    testPos.y = currentPos.y + stepHeight;
    
    // Check if there's space above the obstacle
    if (!this.checkCollisionAt(testPos)) {
      return true;
    }
    return false;
  }

  /** A vehicle blocks a walking step. A body already inside one — spawned in,
   *  or left there as the vehicle around it was towed — may step out instead of
   *  freezing in place. */
  private blockedByVehicle(pos: THREE.Vector3): boolean {
    const blocked = this.vehicleBlocked;
    if (!blocked) return false;
    if (blocked(this.position.x, this.position.z, this.position.y)) return false;
    return blocked(pos.x, pos.z, pos.y);
  }

  // Check if player is standing on ground (feet touching solid)
  private isOnGround(pos: THREE.Vector3): boolean {
    const r = this.radius * 0.8;
    // Check just below feet
    const belowY = pos.y - 0.08;
    
    const points = [
      [pos.x, pos.z],
      [pos.x - r, pos.z],
      [pos.x + r, pos.z],
      [pos.x, pos.z - r],
      [pos.x, pos.z + r],
    ];
    
    for (const [cx, cz] of points) {
      if (this.isPointInSolid(cx, belowY, cz)) return true;
    }
    return false;
  }

  // Push player out of solid voxels if stuck
  private pushOutOfSolids(pos: THREE.Vector3): THREE.Vector3 {
    const result = pos.clone();

    // Check if player is currently inside a solid
    if (!this.checkCollisionAt(result)) {
      return result; // Not stuck, return as-is
    }

    // Try to push player out in each direction
    const pushDistance = 0.1;
    const directions = [
      [pushDistance, 0, 0],
      [-pushDistance, 0, 0],
      [0, 0, pushDistance],
      [0, 0, -pushDistance],
      [0, pushDistance, 0],
    ];

    for (const [dx, dy, dz] of directions) {
      const testPos = result.clone();
      testPos.x += dx;
      testPos.y += dy;
      testPos.z += dz;
      
      if (!this.checkCollisionAt(testPos)) {
        return testPos; // Found a non-colliding position
      }
    }

    // If still stuck, move up until free
    for (let i = 0; i < 10; i++) {
      result.y += 0.5;
      if (!this.checkCollisionAt(result)) {
        return result;
      }
    }

    return result;
  }

  private findGroundBelow(x: number, z: number): number {
    // Land on the surface under this body, not on a roof above it.
    return this.world.getGroundHeightBelow(x, this.position.y, z);
  }

  update(dt: number): void {
    if (this.isDead) {
      // Online mode: the server owns death & respawn timing. Skip the local
      // countdown entirely — it previously fired onRespawn() one frame after
      // playerRespawned, respawning twice and making players appear to
      // "die immediately" right after each respawn.
      if (this.serverAuthoritativeRespawn) {
        this.updateCamera(dt);
        return;
      }
      this.respawnTimer -= dt;
      if (this.respawnTimer <= 0) {
        if (this.onRespawn) {
          this.onRespawn();
        } else {
          this.respawn(this.team);
        }
      }
      this.updateCamera(dt);
      return;
    }

    // First, check if player is stuck and push them out
    if (this.checkCollisionAt(this.position)) {
      const pushedPos = this.pushOutOfSolids(this.position);
      this.position.copy(pushedPos);
    }

    // Arrow keys for camera rotation (accessibility & preview without pointer lock)
    const turnRate = (this.isAiming ? 1.3 : 2.2) * dt;
    if (this.keys.has('arrowleft')) this.yaw += turnRate;
    if (this.keys.has('arrowright')) this.yaw -= turnRate;
    if (this.keys.has('arrowup')) {
      this.pitch += turnRate * 0.75;
      this.pitch = Math.min(Math.PI / 2 - 0.01, this.pitch);
    }
    if (this.keys.has('arrowdown')) {
      this.pitch -= turnRate * 0.75;
      this.pitch = Math.max(-Math.PI / 2 + 0.01, this.pitch);
    }

    const moveDir = new THREE.Vector3(0, 0, 0);
    const forward = this.getForward();
    const right = this.getRight();

    if (this.keys.has('keyw')) moveDir.add(forward);
    if (this.keys.has('keys')) moveDir.sub(forward);
    if (this.keys.has('keya')) moveDir.sub(right);
    if (this.keys.has('keyd')) moveDir.add(right);

    if (moveDir.length() > 0) moveDir.normalize();

    let speed = this.speed;
    if (this.isSprinting && !this.isCrouching) speed *= this.sprintMultiplier;
    if (this.isCrouching) speed *= this.crouchMultiplier;

    // Smooth acceleration for better movement feel. Exponential blending is
    // frame-rate independent: the old acceleration * dt factor changed feel
    // between 30, 60 and 144 fps.
    const targetVelX = moveDir.x * speed;
    const targetVelZ = moveDir.z * speed;
    const acceleration = this.isGrounded ? 20 : 10; // Snappier on the ground, light control in the air
    const accelBlend = 1 - Math.exp(-acceleration * dt);
    this.velocity.x += (targetVelX - this.velocity.x) * accelBlend;
    this.velocity.z += (targetVelZ - this.velocity.z) * accelBlend;

    // Check if on ground BEFORE applying gravity. Positive vertical velocity
    // means a jump is still rising, so do not ground the body on that frame.
    // Keep a short coyote window after leaving a ledge so a late press jumps.
    const wasGrounded = this.isGrounded;
    const onGround = this.velocity.y <= 0 && this.isOnGround(this.position);
    if (onGround || wasGrounded) {
      this.coyoteTimer = COYOTE_TIME;
    } else {
      this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
    }
    this.isGrounded = onGround;
    this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt);
    if (this.jumpBufferTimer > 0 && (this.isGrounded || this.coyoteTimer > 0)) {
      this.launchJump();
    }

    // Only apply gravity if not grounded AND not jumping up
    if (!this.isGrounded) {
      this.velocity.y -= this.gravity * dt;
      if (this.velocity.y < -30) this.velocity.y = -30;
    } else if (this.velocity.y <= 0) {
      // Reset vertical velocity when on ground AND not jumping
      this.velocity.y = 0;
    }

    const newPos = this.position.clone();

    // Move X axis with collision detection and step-up. A vehicle's hitbox is
    // checked separately and never steppable: you walk around a jeep, not over
    // it.
    newPos.x += this.velocity.x * dt;
    const xVoxelHit = this.checkCollisionAt(newPos);
    if (xVoxelHit || this.blockedByVehicle(newPos)) {
      // Try to step up over 1-voxel obstacle
      if (xVoxelHit && this.isGrounded && this.canStepUp(this.position, newPos)) {
        newPos.y = this.position.y + 1.0;
      } else {
        newPos.x = this.position.x;
        this.velocity.x = 0;
      }
    }

    // Move Z axis with collision detection and step-up
    newPos.z += this.velocity.z * dt;
    const zVoxelHit = this.checkCollisionAt(newPos);
    if (zVoxelHit || this.blockedByVehicle(newPos)) {
      // Try to step up over 1-voxel obstacle
      if (zVoxelHit && this.isGrounded && this.canStepUp(this.position, newPos)) {
        newPos.y = this.position.y + 1.0;
      } else {
        newPos.z = this.position.z;
        this.velocity.z = 0;
      }
    }

    // Move Y axis with collision detection
    newPos.y += this.velocity.y * dt;
    if (this.checkCollisionAt(newPos)) {
      if (this.velocity.y < 0) {
        // Falling and hit something - snap to ground
        this.isGrounded = true;
        this.coyoteTimer = COYOTE_TIME;
        const groundY = this.findGroundBelow(newPos.x, newPos.z);
        newPos.y = groundY;
      } else {
        // Hit ceiling
        newPos.y = this.position.y;
      }
      this.velocity.y = 0;
    }

    // Safety: if player falls into void, eliminate them so they respawn properly at base.
    // The bounds come from the shared world size — spawn zones sit at |z| 210..240,
    // so any smaller hardcoded extent makes every freshly spawned player "fall out
    // of the world" and get eliminated on the first frame ("spawns eliminated").
    if (isOutOfWorld(newPos)) {
      // Keep the fatal spot rather than the last safe one: online, this position
      // is what tells the server the player fell (it rejects it as movement, so
      // without the report the server revives them at the edge they fell from).
      this.position.copy(newPos);
      this.hp = 0;
      this.die();
      return;
    }

    // Final check: if still colliding, push out again
    if (this.checkCollisionAt(newPos)) {
      const pushedPos = this.pushOutOfSolids(newPos);
      newPos.copy(pushedPos);
    }

    // Detect landing impact
    if (this.isGrounded && this.lastVelocityY < -5) {
      this.landingImpact = Math.min(Math.abs(this.lastVelocityY) * 0.02, 0.15);
    }
    this.lastVelocityY = this.velocity.y;

    this.position.copy(newPos);
    // A jump pressed just before touchdown fires on the landing frame.
    if (this.jumpBufferTimer > 0 && this.isGrounded) this.launchJump();
    this.updateCamera(dt);
  }

  updateCamera(dt: number = 0.016): void {
    // Decays are per second, not per frame, so feel is the same at 30, 60 or
    // 144 fps (the old fixed multipliers ran twice as fast at 120 fps).
    const decay90 = Math.pow(0.9, dt * 60);
    // Calculate head bobbing
    const horizontalSpeed = Math.sqrt(this.velocity.x * this.velocity.x + this.velocity.z * this.velocity.z);
    if (this.isGrounded && horizontalSpeed > 0.5) {
      const bobSpeed = this.isSprinting ? 12 : this.isCrouching ? 6 : 8;
      const bobAmount = this.isSprinting ? 0.06 : this.isCrouching ? 0.025 : 0.04;
      this.headBobTime += dt * bobSpeed;
      this.headBobIntensity = Math.sin(this.headBobTime) * bobAmount;
    } else {
      this.headBobIntensity *= decay90; // Smooth fade out
    }

    // Calculate weapon sway based on mouse movement
    const swayDecay = Math.pow(0.85, dt * 60);
    this.weaponSwayX *= swayDecay;
    this.weaponSwayY *= swayDecay;

    // Apply landing impact decay
    this.landingImpact *= decay90;

    // Apply camera shake decay
    this.cameraShake *= decay90;

    // Ease the eye height so crouching and standing are smooth, not a snap.
    const targetEyeHeight = this.currentHeight * EYE_HEIGHT_FACTOR;
    if (Math.abs(this.cameraHeight - targetEyeHeight) > 0.0005) {
      this.cameraHeight += (targetEyeHeight - this.cameraHeight) * (1 - Math.exp(-18 * dt));
    }
    this.camera.position.copy(this.position);
    this.camera.position.y += this.cameraHeight;
    
    // Apply head bobbing
    this.camera.position.y += this.headBobIntensity;
    
    // Apply landing impact (camera dip)
    this.camera.position.y -= this.landingImpact;
    
    // Apply camera shake
    if (this.cameraShake > 0.001) {
      this.camera.position.x += (Math.random() - 0.5) * this.cameraShake;
      this.camera.position.y += (Math.random() - 0.5) * this.cameraShake;
    }
    
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
  }

  addWeaponSway(dx: number, dy: number): void {
    this.weaponSwayX += dx * 0.001;
    this.weaponSwayY += dy * 0.001;
    // Clamp sway
    this.weaponSwayX = Math.max(-0.05, Math.min(0.05, this.weaponSwayX));
    this.weaponSwayY = Math.max(-0.05, Math.min(0.05, this.weaponSwayY));
  }

  addCameraShake(intensity: number): void {
    this.cameraShake = Math.max(this.cameraShake, intensity);
  }

  getEyePosition(): THREE.Vector3 {
    // Use the eased eye height so the aim ray matches the view during a crouch
    // or stand transition instead of jumping ahead of the camera.
    return new THREE.Vector3(
      this.position.x,
      this.position.y + this.cameraHeight,
      this.position.z
    );
  }
}
