/**
 * Opt-in per-frame profiler for the render loop.
 *
 * The draw-call probe (`scripts/measure-client.mjs`) runs the scene in Node and
 * a hidden browser tab throttles `requestAnimationFrame`, so neither says where
 * an online client's per-frame JS actually goes. This splits one `Game.animate`
 * into the three places that work can live — update, part bake, render submit —
 * and posts one batch of samples, so a visible browser can be measured without
 * a devtools session.
 *
 * Inert unless the page is opened with `?profile=1`: `enabled` is false, the
 * game skips every mark, and no observer, timer, allocation or request is made.
 * `?sink=<url>` is where the batch is POSTed (no sink: read it from
 * `window.__voxelFrameProfile.snapshot()`).
 *
 *   ?profile=1&sink=http://127.0.0.1:3124/samples
 *
 * Sections, all in ms:
 *   update   frame start -> just before `world.cull` (input, player/bots,
 *            debris, vehicles, HUD emit; `terrain` below is part of it)
 *   terrain  `world.update()` alone, the budgeted dirty-chunk remesh
 *   bake     `world.cull` + `syncBotPartBatches` (instanced bot/prop bodies)
 *   submit   `nameTags.update` + `renderEffects` + `renderer.render`
 *   js       the three above, start -> after `renderer.render`
 *   gap      frame start -> previous frame start (what rAF actually paced at)
 */

export interface FrameMarks {
  start: number;
  terrainStart: number;
  terrainEnd: number;
  updateEnd: number;
  bakeEnd: number;
  /** Draw calls the frame submitted, which says what was actually in view. */
  calls: number;
}

export interface FrameSample {
  gap: number;
  update: number;
  terrain: number;
  bake: number;
  submit: number;
  js: number;
  calls: number;
}

const WARMUP_MS = 8000;
const SAMPLE_TARGET = 420;

function readQuery(): { enabled: boolean; sink: string } {
  if (typeof location === 'undefined') return { enabled: false, sink: '' };
  try {
    const params = new URLSearchParams(location.search);
    return { enabled: params.has('profile'), sink: params.get('sink') ?? '' };
  } catch {
    return { enabled: false, sink: '' };
  }
}

const SETTINGS = readQuery();

const round = (value: number): number => Math.round(value * 100) / 100;

/** Which GL stack drew the frames: llvmpipe means software rasterisation, not
 *  the machine's GPU. */
function glInfo(): { vendor: string; renderer: string } | null {
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') ?? probe.getContext('webgl');
    if (!gl) return null;
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    const info = {
      vendor: String(debug ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR)),
      renderer: String(debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)),
    };
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return info;
  } catch {
    return null;
  }
}

class FrameProfile {
  readonly enabled = SETTINGS.enabled;
  private readonly sink = SETTINGS.sink;
  private readonly startedAt = performance.now();
  private lastStart = 0;
  private windowStart = 0;
  private samples: FrameSample[] = [];
  private posted = false;
  /** Tasks of 50 ms or more, which is what a frame gap that is neither our
   *  marks nor rasterisation looks like (React HUD commit, snapshot handling). */
  private readonly longTasks: { at: number; duration: number }[] = [];

  constructor() {
    if (!this.enabled) return;
    (window as unknown as { __voxelFrameProfile?: FrameProfile }).__voxelFrameProfile = this;
    if (typeof PerformanceObserver === 'undefined') return;
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          this.longTasks.push({ at: Math.round(entry.startTime), duration: Math.round(entry.duration) });
        }
      }).observe({ type: 'longtask', buffered: true });
    } catch {
      // A browser without the longtask entry type just reports no long tasks.
    }
  }

  /** A clock read; the game only calls this while `enabled`. */
  frameStart(): number {
    return performance.now();
  }

  /** A section boundary; the game only calls this while `enabled`. */
  mark(): number {
    return performance.now();
  }

  endFrame(marks: FrameMarks): void {
    if (this.posted) return;
    const end = performance.now();
    if (end - this.startedAt < WARMUP_MS) return;
    const { start } = marks;
    const sample: FrameSample = {
      gap: this.lastStart ? round(start - this.lastStart) : 0,
      update: round(marks.updateEnd - start),
      terrain: round(marks.terrainEnd - marks.terrainStart),
      bake: round(marks.bakeEnd - marks.updateEnd),
      submit: round(end - marks.bakeEnd),
      js: round(end - start),
      calls: marks.calls,
    };
    this.lastStart = start;
    if (!this.windowStart) this.windowStart = start;
    this.samples.push(sample);
    if (this.samples.length >= SAMPLE_TARGET) this.publish();
  }

  /** The samples so far, for `window.__voxelFrameProfile.snapshot()`. */
  snapshot(): FrameSample[] {
    return this.samples.slice();
  }

  private publish(): void {
    this.posted = true;
    const payload = {
      meta: {
        url: location.href,
        visibility: document.visibilityState,
        width: innerWidth,
        height: innerHeight,
        dpr: devicePixelRatio,
        ua: navigator.userAgent,
        warmupMs: WARMUP_MS,
        frames: this.samples.length,
        gl: glInfo(),
        longTasks: this.longTasks.filter((task) => task.at >= this.windowStart),
      },
      samples: this.samples,
    };
    if (!this.sink) return;
    fetch(this.sink, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      // A measurement must never be held open by a slow collector.
      keepalive: true,
    }).catch(() => {});
  }
}

export const frameProfile = new FrameProfile();
