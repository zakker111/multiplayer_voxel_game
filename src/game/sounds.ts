export interface AudioSettings {
  muted: boolean;
  /** Master volume, 0..1. */
  volume: number;
}

const AUDIO_SETTINGS_KEY = 'voxel-fps.audio-settings';

/** A wreck coming down carries much further than a rifle shot, but not across
 *  the whole map: the boom is linear-faded to nothing at this range. */
const COLLAPSE_AUDIBLE_DISTANCE = 150;

/** The abandoned jeep's fuse only has to reach someone close enough to walk
 *  back and save it. */
const SCUTTLE_HISS_AUDIBLE_DISTANCE = 60;

/** A round ringing off a hull carries to nearby infantry, not across the map. */
const JEEP_HULL_AUDIBLE_DISTANCE = 60;

/** A lob and its landing are local noises: three trenches away must not sound
 *  like your own frag. */
const GRENADE_THROW_AUDIBLE_DISTANCE = 40;
const GRENADE_BOUNCE_AUDIBLE_DISTANCE = 35;

/** The burst carries much further than the clank; it is the warning. */
const GRENADE_BLAST_AUDIBLE_DISTANCE = 170;

/** A rifle shot carries across a trench line, but not across the whole map. */
const RIFLE_SHOT_AUDIBLE_DISTANCE = 160;
/** An SMG is shorter-ranged than a rifle, so its shot fades sooner. */
const SMG_SHOT_AUDIBLE_DISTANCE = 120;

/** Digging and building are close noises: the next trench can hear a spade,
 *  a position two lines away cannot. */
const BUILD_PLACE_AUDIBLE_DISTANCE = 40;
const DIG_AUDIBLE_DISTANCE = 32;

/** Falloff shared by world-positioned sounds: full volume at the listener,
 *  silent at and past `maxDistance`. The curve is squared, so a sound half way
 *  out is a quarter as loud, not half: distant events sit well under near ones. */
export function distanceGain(distance: number, maxDistance: number): number {
  if (!Number.isFinite(distance) || !(maxDistance > 0)) return 0;
  const linear = Math.max(0, 1 - Math.max(0, distance) / maxDistance);
  return linear * linear;
}

function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(1, Math.max(0, value));
}

function loadAudioSettings(): AudioSettings {
  const defaults: AudioSettings = { muted: false, volume: 1 };
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(AUDIO_SETTINGS_KEY) : null;
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<AudioSettings> | null;
    return {
      muted: parsed?.muted === true,
      volume: clampVolume(Number(parsed?.volume ?? 1)),
    };
  } catch {
    // Private browsing / sandboxed storage can throw; defaults are fine.
    return defaults;
  }
}

export class SoundManager {
  private audioContext: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  /** Reused 1-second white-noise buffer; each effect plays a short slice. */
  private noiseBuffer: AudioBuffer | null = null;
  private noiseBufferContext: AudioContext | null = null;
  private enabled: boolean = true;
  private muted: boolean = false;
  private volume: number = 1;
  private listeners = new Set<(settings: AudioSettings) => void>();
  /** The first-gesture unlock handlers, kept so dispose() can remove them. */
  private unlockListeners: { click: () => void; keydown: () => void } | null = null;

  constructor() {
    const stored = loadAudioSettings();
    this.muted = stored.muted;
    this.volume = stored.volume;

    const initAudio = () => {
      if (!this.audioContext) {
        this.audioContext = new (window.AudioContext || (window as any).webkitAudioContext)();
        this.ensureMasterGain();
        // Resume audio context if it's suspended
        if (this.audioContext.state === 'suspended') {
          this.audioContext.resume();
        }
      }
      document.removeEventListener('click', initAudio);
      document.removeEventListener('keydown', initAudio);
      this.unlockListeners = null;
    };
    this.unlockListeners = { click: initAudio, keydown: initAudio };
    document.addEventListener('click', initAudio);
    document.addEventListener('keydown', initAudio);
  }

  /**
   * Release the audio hardware. Every Game builds its own manager, and a
   * browser allows only a handful of live AudioContexts: without this, sound
   * stopped working after a few leave/rejoin rounds.
   */
  dispose(): void {
    if (this.unlockListeners) {
      document.removeEventListener('click', this.unlockListeners.click);
      document.removeEventListener('keydown', this.unlockListeners.keydown);
      this.unlockListeners = null;
    }
    const gain = this.masterGain;
    const context = this.audioContext;
    this.masterGain = null;
    this.audioContext = null;
    this.noiseBuffer = null;
    this.noiseBufferContext = null;
    this.listeners.clear();
    try {
      gain?.disconnect();
      void context?.close();
    } catch {
      // Already closed: nothing to release.
    }
  }

  /**
   * Every sound routes through this gain node instead of straight to the
   * speakers, so mute/volume apply to one-shot tones, spatial effects and
   * remote footsteps alike.
   */
  private ensureMasterGain(): void {
    if (!this.audioContext || this.masterGain) return;
    this.masterGain = this.audioContext.createGain();
    // All effects connect into this gain; it must terminate at the output, not
    // at itself (a self-connection routes every sound straight into silence).
    this.masterGain.connect(this.audioContext.destination);
    this.applyVolume();
  }

  private applyVolume(): void {
    if (!this.masterGain || !this.audioContext) return;
    const target = this.muted ? 0 : this.volume;
    // A short ramp avoids an audible click when toggling mute.
    this.masterGain.gain.setTargetAtTime(target, this.audioContext.currentTime, 0.015);
  }

  private save(): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(
          AUDIO_SETTINGS_KEY,
          JSON.stringify({ muted: this.muted, volume: this.volume }),
        );
      }
    } catch {
      // Storage is optional; the controls still work for this session.
    }
  }

  private notify(): void {
    const settings = this.getSettings();
    for (const listener of this.listeners) listener(settings);
  }

  /** Subscribe to mute/volume changes; returns an unsubscribe function. */
  onSettingsChange(listener: (settings: AudioSettings) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getSettings(): AudioSettings {
    return { muted: this.muted, volume: this.volume };
  }

  isMuted(): boolean {
    return this.muted;
  }

  getVolume(): number {
    return this.volume;
  }

  setMuted(muted: boolean): void {
    if (this.muted === muted) return;
    this.muted = muted;
    this.applyVolume();
    this.save();
    this.notify();
  }

  toggleMuted(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  setVolume(volume: number): void {
    this.volume = clampVolume(volume);
    // Raising the slider while muted means the player wants to hear the game.
    if (this.volume > 0) this.muted = false;
    this.applyVolume();
    this.save();
    this.notify();
  }

  setEnabled(enabled: boolean) {
    this.enabled = enabled;
  }

  /** Route a one-shot into the master gain, panned when a world position put it
   *  off to one side. Panning is skipped at the centre so the common case stays
   *  a single extra node. */
  private connectOutput(node: AudioNode, pan: number): void {
    if (!this.audioContext || !this.masterGain) return;
    if (pan === 0) {
      node.connect(this.masterGain);
      return;
    }
    const panner = this.audioContext.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, pan));
    node.connect(panner);
    panner.connect(this.masterGain);
  }

  private playTone(frequency: number, duration: number, volume: number = 0.3, type: OscillatorType = 'sine', pan: number = 0) {
    if (!this.enabled || !this.audioContext) return;

    const oscillator = this.audioContext.createOscillator();
    const gainNode = this.audioContext.createGain();

    oscillator.connect(gainNode);
    this.connectOutput(gainNode, pan);

    oscillator.frequency.value = frequency;
    oscillator.type = type;

    gainNode.gain.setValueAtTime(volume, this.audioContext.currentTime);
    gainNode.gain.exponentialRampToValueAtTime(0.01, this.audioContext.currentTime + duration);

    oscillator.start(this.audioContext.currentTime);
    oscillator.stop(this.audioContext.currentTime + duration);
  }

  /** One noise buffer per audio context: generating a fresh buffer for every
   *  shot and hiss filled the audio thread with short-lived allocations. */
  private getNoiseBuffer(): AudioBuffer | null {
    const context = this.audioContext;
    if (!context) return null;
    if (!this.noiseBuffer || this.noiseBufferContext !== context) {
      const size = Math.max(1, Math.ceil(context.sampleRate));
      const buffer = context.createBuffer(1, size, context.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < size; i++) data[i] = Math.random() * 2 - 1;
      this.noiseBuffer = buffer;
      this.noiseBufferContext = context;
    }
    return this.noiseBuffer;
  }

  private playNoise(duration: number, volume: number = 0.3, pan: number = 0) {
    if (!this.enabled || !this.audioContext) return;
    const buffer = this.getNoiseBuffer();
    if (!buffer) return;

    const source = this.audioContext.createBufferSource();
    const gainNode = this.audioContext.createGain();

    source.buffer = buffer;
    source.connect(gainNode);
    this.connectOutput(gainNode, pan);

    gainNode.gain.setValueAtTime(volume, this.audioContext.currentTime);
    gainNode.gain.exponentialRampToValueAtTime(0.01, this.audioContext.currentTime + duration);

    source.start(this.audioContext.currentTime, 0, duration);
  }

  /** A dry, low hiss: noise through a lowpass, so an abandoned jeep's fuse reads
   *  as escaping pressure rather than a high-frequency spray. */
  private playHiss(duration: number, volume: number, pan: number) {
    if (!this.enabled || !this.audioContext) return;
    const buffer = this.getNoiseBuffer();
    if (!buffer) return;

    const source = this.audioContext.createBufferSource();
    const filter = this.audioContext.createBiquadFilter();
    const gainNode = this.audioContext.createGain();

    filter.type = 'lowpass';
    filter.frequency.value = 620;
    filter.Q.value = 0.7;

    source.buffer = buffer;
    source.connect(filter);
    filter.connect(gainNode);
    this.connectOutput(gainNode, pan);

    gainNode.gain.setValueAtTime(volume, this.audioContext.currentTime);
    gainNode.gain.exponentialRampToValueAtTime(0.01, this.audioContext.currentTime + duration);

    source.start(this.audioContext.currentTime, 0, duration);
  }

  /** The local player's own weapon: heard at the ear, full level. */
  rifleShot() {
    this.playNoise(0.1, 0.4);
    this.playTone(150, 0.05, 0.3, 'square');
  }

  smgShot() {
    this.playNoise(0.08, 0.3);
    this.playTone(200, 0.03, 0.2, 'square');
  }

  hitMarker() {
    this.playTone(800, 0.1, 0.2, 'sine');
  }

  killSound() {
    this.playTone(600, 0.1, 0.3, 'sine');
    setTimeout(() => this.playTone(800, 0.1, 0.3, 'sine'), 100);
  }

  /** Another body's pickaxe. At distance 0 (your own swing) it is full level. */
  pickaxeHit(distance: number = 0, pan: number = 0) {
    const gain = distanceGain(distance, DIG_AUDIBLE_DISTANCE);
    if (gain < 0.05) return;
    this.playNoise(0.15, 0.2 * gain, pan);
    this.playTone(300, 0.1, 0.2 * gain, 'triangle', pan);
  }

  spadeHit(distance: number = 0, pan: number = 0) {
    const gain = distanceGain(distance, DIG_AUDIBLE_DISTANCE);
    if (gain < 0.05) return;
    this.playNoise(0.1, 0.15 * gain, pan);
    this.playTone(250, 0.08, 0.15 * gain, 'triangle', pan);
  }

  buildPlace(distance: number = 0, pan: number = 0) {
    const gain = distanceGain(distance, BUILD_PLACE_AUDIBLE_DISTANCE);
    if (gain < 0.05) return;
    this.playTone(400, 0.1, 0.2 * gain, 'sine', pan);
    this.playTone(500, 0.1, 0.2 * gain, 'sine', pan);
  }

  voxelBreak(distance: number = 0, pan: number = 0) {
    const gain = distanceGain(distance, BUILD_PLACE_AUDIBLE_DISTANCE);
    if (gain < 0.05) return;
    this.playNoise(0.2, 0.25 * gain, pan);
    this.playTone(200, 0.15, 0.2 * gain, 'sawtooth', pan);
  }

  collapse() {
    this.playNoise(0.5, 0.4);
    this.playTone(100, 0.3, 0.3, 'sawtooth');
  }

  /** A frag leaving a hand: a short, soft whoosh, panned to the thrower's side
   *  so a bot's lob off to your left arrives from the left. */
  grenadeThrow(distance: number, pan: number = 0) {
    const gain = distanceGain(distance, GRENADE_THROW_AUDIBLE_DISTANCE);
    if (gain < 0.05) return;
    this.playNoise(0.12, 0.1 * gain, pan);
  }

  /** A frag clanking off dirt or a wall. `speed` is the impact speed, so a hard
   *  landing rings and the last small hops are quiet. */
  grenadeBounce(distance: number, pan: number, speed: number) {
    const gain = distanceGain(distance, GRENADE_BOUNCE_AUDIBLE_DISTANCE) * Math.min(1, 0.3 + speed / 10);
    if (gain < 0.05) return;
    this.playNoise(0.03, 0.12 * gain, pan);
    this.playTone(520, 0.05, 0.1 * gain, 'triangle', pan);
  }

  /** The burst: a sharp crack over a low boom, harsher than a wreck's collapse
   *  so a frag is never mistaken for falling masonry. */
  grenadeBlast(distance: number, pan: number = 0) {
    const gain = distanceGain(distance, GRENADE_BLAST_AUDIBLE_DISTANCE);
    if (gain < 0.05) return;
    this.playNoise(0.32, 0.55 * gain, pan);
    this.playTone(105, 0.26, 0.4 * gain, 'sawtooth', pan);
    this.playTone(880, 0.06, 0.18 * gain, 'square', pan);
  }

  /** The same collapse heard from a distance: the volume falls off with the
   *  listener's range, so a scuttle across the map is a distant thud instead of
   *  a full-volume blast in your ear. */
  collapseAt(distance: number, pan: number = 0) {
    const gain = distanceGain(distance, COLLAPSE_AUDIBLE_DISTANCE);
    if (gain < 0.05) return;
    this.playNoise(0.5, 0.4 * gain, pan);
    this.playTone(100, 0.3, 0.3 * gain, 'sawtooth', pan);
  }

  /** A rifle round ringing off a jeep's hull. The noise transient plus two
   *  inharmonic partials reads as sheet metal rather than a wooden thud; both
   *  layers go through the same panned master path as every other world sound.
   *  At the crew's distance (0) it is full volume; infantry nearby hear it fade. */
  jeepHullHit(distance: number, pan: number = 0) {
    const gain = distanceGain(distance, JEEP_HULL_AUDIBLE_DISTANCE);
    if (gain < 0.05) return;
    this.playNoise(0.035, 0.20 * gain, pan);
    this.playTone(1850, 0.045, 0.15 * gain, 'square', pan);
    this.playTone(710, 0.10, 0.13 * gain, 'triangle', pan);
  }

  /** One beat of the scuttle warning: `urgency` runs 0 (the warning just
   *  started) to 1 (about to blow), raising both the pitch and the level. */
  scuttleHiss(distance: number, pan: number, urgency: number) {
    const gain = distanceGain(distance, SCUTTLE_HISS_AUDIBLE_DISTANCE);
    if (gain < 0.05) return;
    const clamped = Math.max(0, Math.min(1, urgency));
    const level = gain * (0.12 + 0.24 * clamped);
    this.playHiss(0.18 + 0.12 * clamped, level, pan);
    this.playTone(95 + 55 * clamped, 0.05, level * 0.5, 'square', pan);
  }

  jump() {
    this.playTone(300, 0.1, 0.1, 'sine');
  }

  death() {
    this.playTone(200, 0.3, 0.3, 'sawtooth');
    setTimeout(() => this.playTone(150, 0.3, 0.3, 'sawtooth'), 200);
  }

  respawn() {
    this.playTone(400, 0.1, 0.2, 'sine');
    setTimeout(() => this.playTone(600, 0.1, 0.2, 'sine'), 100);
    setTimeout(() => this.playTone(800, 0.1, 0.2, 'sine'), 200);
  }

  capture() {
    // Triumphant ascending sequence for flag capture
    this.playTone(523, 0.15, 0.3, 'sine'); // C5
    setTimeout(() => this.playTone(659, 0.15, 0.3, 'sine'), 150); // E5
    setTimeout(() => this.playTone(784, 0.15, 0.3, 'sine'), 300); // G5
    setTimeout(() => this.playTone(1047, 0.3, 0.4, 'sine'), 450); // C6
    // Celebratory firework bursts
    setTimeout(() => this.captureFirework(), 500);
    setTimeout(() => this.captureFirework(), 800);
  }

  captureFirework() {
    this.playNoise(0.25, 0.35);
    this.playTone(450, 0.2, 0.25, 'triangle');
    setTimeout(() => this.playTone(900, 0.15, 0.2, 'sine'), 80);
  }

  radioBeep() {
    this.playTone(1760, 0.035, 0.12, 'sine');
    setTimeout(() => this.playTone(2200, 0.04, 0.10, 'sine'), 40);
  }

  weaponSwitch() {
    this.playTone(500, 0.05, 0.15, 'sine');
  }

  reload() {
    // Magazine out sound
    this.playNoise(0.1, 0.2);
    this.playTone(300, 0.08, 0.15, 'square');
    
    // Magazine in sound (delayed)
    setTimeout(() => {
      this.playNoise(0.1, 0.25);
      this.playTone(400, 0.1, 0.2, 'square');
    }, 800);
  }

  playSoundAtVolume(soundType: 'rifle' | 'smg', volume: number) {
    if (soundType === 'rifle') {
      this.playNoise(0.1, 0.4 * volume);
      this.playTone(150, 0.05, 0.3 * volume, 'square');
    } else if (soundType === 'smg') {
      this.playNoise(0.08, 0.3 * volume);
      this.playTone(200, 0.03, 0.2 * volume, 'square');
    }
  }

  // Spatial audio for distant gunshots with panning
  playDistantShot(weaponType: 'rifle' | 'smg', distance: number, direction: number) {
    if (!this.enabled || !this.audioContext) return;
    
    // Volume falls off with range: a far rifle is a soft thud, a near one is
    // loud. Used for every shooter other than the local player.
    const maxDistance = weaponType === 'rifle' ? RIFLE_SHOT_AUDIBLE_DISTANCE : SMG_SHOT_AUDIBLE_DISTANCE;
    const volume = distanceGain(distance, maxDistance) * 0.6;
    
    if (volume < 0.05) return; // Too far away
    
    // Create panner for spatial audio
    const panner = this.audioContext.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, direction)); // -1 = left, 1 = right
    
    if (weaponType === 'rifle') {
      // Rifle: deeper, more echoey sound
      const osc = this.audioContext.createOscillator();
      const gain = this.audioContext.createGain();
      
      osc.connect(gain);
      gain.connect(panner);
      panner.connect(this.masterGain!);
      
      osc.frequency.value = 120;
      osc.type = 'sawtooth';
      
      gain.gain.setValueAtTime(volume * 0.3, this.audioContext.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, this.audioContext.currentTime + 0.15);
      
      osc.start();
      osc.stop(this.audioContext.currentTime + 0.15);
      
      // Add noise layer
      this.playSpatialNoise(0.12, volume * 0.4, direction);
    } else {
      // SMG: higher pitched, quicker
      const osc = this.audioContext.createOscillator();
      const gain = this.audioContext.createGain();
      
      osc.connect(gain);
      gain.connect(panner);
      panner.connect(this.masterGain!);
      
      osc.frequency.value = 180;
      osc.type = 'square';
      
      gain.gain.setValueAtTime(volume * 0.25, this.audioContext.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, this.audioContext.currentTime + 0.08);
      
      osc.start();
      osc.stop(this.audioContext.currentTime + 0.08);
      
      // Add noise layer
      this.playSpatialNoise(0.08, volume * 0.3, direction);
    }
  }

  // Spatial noise with panning
  private playSpatialNoise(duration: number, volume: number, pan: number) {
    if (!this.audioContext) return;
    const buffer = this.getNoiseBuffer();
    if (!buffer) return;

    const source = this.audioContext.createBufferSource();
    const gain = this.audioContext.createGain();
    const panner = this.audioContext.createStereoPanner();
    
    source.buffer = buffer;
    source.connect(gain);
    gain.connect(panner);
    panner.connect(this.masterGain!);
    
    panner.pan.value = Math.max(-1, Math.min(1, pan));
    
    // The old buffer was generated at half amplitude; keep the same level.
    gain.gain.setValueAtTime(volume * 0.5, this.audioContext.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, this.audioContext.currentTime + duration);
    
    source.start(this.audioContext.currentTime, 0, duration);
  }

  // Bullet whizzing sound when bullet passes near player
  bulletWhizz(distance: number, direction: number) {
    if (!this.enabled || !this.audioContext) return;
    
    // Only play if bullet passed close (within 3 units)
    if (distance > 3) return;
    
    // Volume based on how close the bullet passed
    const volume = Math.max(0, 1 - distance / 3) * 0.5;
    
    if (volume < 0.05) return;
    
    // Create panner for spatial audio
    const panner = this.audioContext.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, direction));
    
    // High-pitched whizzing sound
    const osc = this.audioContext.createOscillator();
    const gain = this.audioContext.createGain();
    
    osc.connect(gain);
    gain.connect(panner);
    panner.connect(this.masterGain!);
    
    // Frequency sweep for whizzing effect
    osc.frequency.setValueAtTime(2000, this.audioContext.currentTime);
    osc.frequency.exponentialRampToValueAtTime(800, this.audioContext.currentTime + 0.15);
    osc.type = 'sine';
    
    gain.gain.setValueAtTime(volume, this.audioContext.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, this.audioContext.currentTime + 0.15);
    
    osc.start();
    osc.stop(this.audioContext.currentTime + 0.15);
    
    // Add noise layer for realism
    this.playSpatialNoise(0.1, volume * 0.3, direction);
  }

  // Bullet impact sound when bullet hits nearby surface
  bulletImpact(distance: number, direction: number) {
    if (!this.enabled || !this.audioContext) return;
    
    // Only play if impact is within 20 units
    if (distance > 20) return;
    
    const volume = Math.max(0, 1 - distance / 20) * 0.4;
    
    if (volume < 0.05) return;
    
    // Create panner for spatial audio
    const panner = this.audioContext.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, direction));
    
    // Impact sound: short noise burst
    const bufferSize = this.audioContext.sampleRate * 0.08;
    const buffer = this.audioContext.createBuffer(1, bufferSize, this.audioContext.sampleRate);
    const data = buffer.getChannelData(0);
    
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufferSize * 0.3));
    }
    
    const source = this.audioContext.createBufferSource();
    const gain = this.audioContext.createGain();
    
    source.buffer = buffer;
    source.connect(gain);
    gain.connect(panner);
    panner.connect(this.masterGain!);
    
    gain.gain.setValueAtTime(volume, this.audioContext.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, this.audioContext.currentTime + 0.08);
    
    source.start();
  }

  hurt() {
    this.playTone(180, 0.12, 0.35, 'sawtooth');
    this.playNoise(0.08, 0.25);
  }

  headshot() {
    this.playTone(1200, 0.08, 0.35, 'sine');
    setTimeout(() => this.playTone(1600, 0.1, 0.4, 'sine'), 60);
  }

  deathSound() {
    this.death();
  }

  flagPickup() {
    this.playTone(600, 0.1, 0.3, 'sine');
    setTimeout(() => this.playTone(900, 0.15, 0.35, 'sine'), 100);
  }

  flagAlarm() {
    this.playTone(400, 0.15, 0.3, 'sawtooth');
    setTimeout(() => this.playTone(300, 0.15, 0.3, 'sawtooth'), 150);
  }

  flagCapture() {
    this.capture();
  }

  bulletWhiz(pan: number = 0) {
    if (!this.enabled || !this.audioContext) return;
    const panner = this.audioContext.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, pan));

    const osc = this.audioContext.createOscillator();
    const gain = this.audioContext.createGain();
    osc.connect(gain);
    gain.connect(panner);
    panner.connect(this.masterGain!);

    // Fast Doppler sonic snap/whiz
    osc.frequency.setValueAtTime(2400, this.audioContext.currentTime);
    osc.frequency.exponentialRampToValueAtTime(700, this.audioContext.currentTime + 0.09);
    osc.type = 'sine';

    gain.gain.setValueAtTime(0.18, this.audioContext.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, this.audioContext.currentTime + 0.09);

    osc.start();
    osc.stop(this.audioContext.currentTime + 0.09);
  }

  // Footstep sound for remote players in multiplayer
  playFootstepRemote(volume: number, pitch: number, pan: number) {
    if (!this.enabled || !this.audioContext) return;
    
    const panner = this.audioContext.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, pan));
    
    // Create footstep sound with noise and tone
    const osc = this.audioContext.createOscillator();
    const gain = this.audioContext.createGain();
    
    osc.connect(gain);
    gain.connect(panner);
    panner.connect(this.masterGain!);
    
    osc.frequency.value = 100 + pitch * 50;
    osc.type = 'triangle';
    
    gain.gain.setValueAtTime(volume * 0.3, this.audioContext.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, this.audioContext.currentTime + 0.1);
    
    osc.start();
    osc.stop(this.audioContext.currentTime + 0.1);
    
    // Add noise layer for footstep texture
    this.playSpatialNoise(0.08, volume * 0.2, pan);
  }
}
