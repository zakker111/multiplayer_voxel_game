import * as THREE from 'three';
import { markFullRange } from './updateRange';

/**
 * The overhead labels of a match — bot names, the player's own tag, flag names —
 * packed into one texture atlas and drawn as one camera-facing quad batch.
 *
 * Every label used to be its own canvas, `CanvasTexture` and `Sprite`: about
 * thirty textures and thirty draw calls, all of them transparent and sorted
 * every frame. The atlas keeps the same pixels and the same world placement;
 * what changes is that the whole set costs one texture and one draw.
 *
 * The caller keeps a plain `anchor` object in the scene graph (a child of the
 * body or flag it belongs to), so every existing position, scale and visibility
 * rule still applies: the batch reads the anchor's world matrix each frame and
 * hides the quad when the anchor or any of its parents is invisible.
 */

/** One cell of the atlas, big enough for a bot's name plus its action line. */
export const TAG_CELL_WIDTH = 256;
export const TAG_CELL_HEIGHT = 128;
const COLUMNS = 6;
const ROWS = 8;
export const MAX_NAME_TAGS = COLUMNS * ROWS;
const ATLAS_WIDTH = COLUMNS * TAG_CELL_WIDTH;
const ATLAS_HEIGHT = ROWS * TAG_CELL_HEIGHT;
/** The atlas canvas is drawn at half the cell pixels: a world-space name tag is
 *  a few dozen screen pixels tall, so half resolution is visually the same and
 *  uploads a quarter of the pixels (1.6 MB instead of 6.3 MB per update). */
const ATLAS_SCALE = 0.5;
/** Minimum gap between atlas texture uploads. Bots change action/health text
 *  many times a second; each change marks the atlas dirty, and a full-canvas
 *  upload on every one of them was the single biggest main-thread stall on an
 *  integrated GPU (measured with the V8 profiler: texSubImage2D ~18% of all
 *  samples). Labels still refresh several times a second. */
const UPLOAD_INTERVAL_MS = 150;

export interface NameTagHandle {
  /** Drawn where this object's world matrix puts it. */
  anchor: THREE.Object3D;
  /** Quad size in metres, scaled by the anchor's own world scale. */
  width: number;
  height: number;
  /** Pixels of the cell this label paints into: the full cell for a bot's
   *  name-plus-action tag, half of it for a one-line label. Keeping the label's
   *  own pixel shape is what keeps its on-screen size unchanged. */
  texHeight: number;
  /** Atlas cell, or -1 once released. */
  cell: number;
}

const scratchPosition = new THREE.Vector3();
const scratchRight = new THREE.Vector3();
const scratchUp = new THREE.Vector3();
const scratchScale = new THREE.Vector3();
const scratchCamPos = new THREE.Vector3();
const MAX_TAG_DISTANCE_SQ = 170 * 170;

export class NameTagBatch {
  readonly texture: THREE.CanvasTexture;
  private readonly root: THREE.Scene;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly geometry: THREE.BufferGeometry;
  private readonly positions: Float32Array;
  private readonly uv: Float32Array;
  private readonly positionAttribute: THREE.BufferAttribute;
  private readonly uvAttribute: THREE.BufferAttribute;
  private readonly mesh: THREE.Mesh;
  private readonly handles: NameTagHandle[] = [];
  private readonly freeCells: number[] = [];
  private dirty = false;
  private lastUpload = 0;

  constructor(scene: THREE.Scene, maxTags = MAX_NAME_TAGS) {
    this.root = scene;
    this.canvas = document.createElement('canvas');
    this.canvas.width = Math.round(ATLAS_WIDTH * ATLAS_SCALE);
    this.canvas.height = Math.round(ATLAS_HEIGHT * ATLAS_SCALE);
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('name tag atlas needs a 2d context');
    this.ctx = ctx;
    this.texture = new THREE.CanvasTexture(this.canvas);
    // Canvas pixels are sRGB; without this the atlas is decoded as linear and
    // team labels render washed out.
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.generateMipmaps = false;

    this.positions = new Float32Array(maxTags * 4 * 3);
    this.uv = new Float32Array(maxTags * 4 * 2);
    const indices = new Uint16Array(maxTags * 6);
    for (let i = 0; i < maxTags; i++) {
      const v = i * 4;
      indices.set([v, v + 1, v + 2, v, v + 2, v + 3], i * 6);
    }
    this.geometry = new THREE.BufferGeometry();
    this.positionAttribute = new THREE.BufferAttribute(this.positions, 3);
    this.positionAttribute.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.positionAttribute);
    this.uvAttribute = new THREE.BufferAttribute(this.uv, 2);
    this.uvAttribute.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('uv', this.uvAttribute);
    this.geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    this.geometry.setDrawRange(0, 0);

    this.mesh = new THREE.Mesh(this.geometry, new THREE.MeshBasicMaterial({
      map: this.texture,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    }));
    // The batch spans the whole arena, so one bounds cannot cull it; each tag
    // is dropped in `update` when its anchor is out of the scene.
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    scene.add(this.mesh);
  }

  /** Reserve a label for `anchor`; draw it with `paint`. */
  add(anchor: THREE.Object3D, width: number, height: number, texHeight = TAG_CELL_HEIGHT): NameTagHandle {
    const cell = this.freeCells.pop() ?? this.handles.length;
    if (cell >= MAX_NAME_TAGS) {
      // Full atlas: hand back a label with no cell. It draws nothing and costs
      // nothing, where throwing here left the body that asked for it half-built
      // and invisible for the rest of the match.
      return { anchor, width, height, texHeight, cell: -1 };
    }
    const handle: NameTagHandle = { anchor, width, height, texHeight, cell };
    this.handles.push(handle);
    return handle;
  }

  /** Paint a label into its cell. The context is clipped and moved to the cell,
   *  so drawing code can use the same coordinates it used on its own canvas. */
  paint(handle: NameTagHandle, draw: (ctx: CanvasRenderingContext2D, width: number, height: number) => void): void {
    if (handle.cell < 0) return;
    const x = (handle.cell % COLUMNS) * TAG_CELL_WIDTH;
    const y = Math.floor(handle.cell / COLUMNS) * TAG_CELL_HEIGHT;
    const ctx = this.ctx;
    ctx.save();
    // Draw in the full-size cell coordinates; the transform maps them onto
    // the half-resolution canvas.
    ctx.setTransform(ATLAS_SCALE, 0, 0, ATLAS_SCALE, 0, 0);
    ctx.beginPath();
    ctx.rect(x, y, TAG_CELL_WIDTH, handle.texHeight);
    ctx.clip();
    ctx.clearRect(x, y, TAG_CELL_WIDTH, handle.texHeight);
    ctx.translate(x, y);
    draw(ctx, TAG_CELL_WIDTH, TAG_CELL_HEIGHT);
    ctx.restore();
    this.dirty = true;
  }

  /** Give the cell back. The caller removes the anchor from the scene. */
  remove(handle: NameTagHandle): void {
    if (handle.cell < 0) return;
    const index = this.handles.indexOf(handle);
    if (index >= 0) this.handles.splice(index, 1);
    const x = (handle.cell % COLUMNS) * TAG_CELL_WIDTH;
    const y = Math.floor(handle.cell / COLUMNS) * TAG_CELL_HEIGHT;
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(ATLAS_SCALE, 0, 0, ATLAS_SCALE, 0, 0);
    ctx.clearRect(x, y, TAG_CELL_WIDTH, TAG_CELL_HEIGHT);
    ctx.restore();
    this.dirty = true;
    this.freeCells.push(handle.cell);
    handle.cell = -1;
  }

  /** One camera-facing quad per visible label. Called after the camera is
   *  placed for the frame and before the render. */
  update(camera: THREE.Camera): void {
    if (this.dirty) {
      const now = performance.now();
      if (now - this.lastUpload >= UPLOAD_INTERVAL_MS) {
        this.texture.needsUpdate = true;
        this.lastUpload = now;
        this.dirty = false;
      }
    }
    camera.updateMatrixWorld();
    scratchRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
    scratchUp.setFromMatrixColumn(camera.matrixWorld, 1).normalize();
    camera.getWorldPosition(scratchCamPos);
    // A label whose owner left the scene frees its cell; every removal site
    // would otherwise have to remember to release it.
    for (let i = this.handles.length - 1; i >= 0; i--) {
      if (!this.handles[i].anchor.parent) this.remove(this.handles[i]);
    }
    let count = 0;
    for (const handle of this.handles) {
      const anchor = handle.anchor;
      if (handle.cell < 0 || !this.anchorVisible(anchor)) continue;
      anchor.updateWorldMatrix(true, false);
      scratchPosition.setFromMatrixPosition(anchor.matrixWorld);
      if (scratchPosition.distanceToSquared(scratchCamPos) > MAX_TAG_DISTANCE_SQ) continue;
      scratchScale.setFromMatrixScale(anchor.matrixWorld);
      const halfWidth = (handle.width * scratchScale.x) / 2;
      const halfHeight = (handle.height * scratchScale.y) / 2;
      const o = count * 12;
      // Bottom-left, bottom-right, top-right, top-left, in the camera's plane.
      this.writeCorner(o, scratchPosition, -halfWidth, -halfHeight);
      this.writeCorner(o + 3, scratchPosition, halfWidth, -halfHeight);
      this.writeCorner(o + 6, scratchPosition, halfWidth, halfHeight);
      this.writeCorner(o + 9, scratchPosition, -halfWidth, halfHeight);
      this.writeCellUv(count, handle.cell, handle.texHeight);
      count++;
    }
    this.geometry.setDrawRange(0, count * 6);
    if (count > 0) {
      markFullRange(this.positionAttribute, count * 12);
      markFullRange(this.uvAttribute, count * 8);
    }
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.texture.dispose();
    this.mesh.removeFromParent();
  }

  private writeCorner(offset: number, centre: THREE.Vector3, side: number, up: number): void {
    this.positions[offset] = centre.x + scratchRight.x * side + scratchUp.x * up;
    this.positions[offset + 1] = centre.y + scratchRight.y * side + scratchUp.y * up;
    this.positions[offset + 2] = centre.z + scratchRight.z * side + scratchUp.z * up;
  }

  /** Visible through every parent, and still parented into the scene. */
  private anchorVisible(anchor: THREE.Object3D): boolean {
    let node: THREE.Object3D | null = anchor;
    while (node) {
      if (node === this.root) return true;
      if (!node.visible) return false;
      node = node.parent;
    }
    return false;
  }

  /** Cell rect in atlas UVs at the slot this frame draws, with the canvas' top
   *  row at v = 1 (three flips the texture on upload). Written per frame so a
   *  released label never leaves a stale rect behind. */
  private writeCellUv(index: number, cell: number, texHeight: number): void {
    const x0 = (cell % COLUMNS) * TAG_CELL_WIDTH;
    const y0 = Math.floor(cell / COLUMNS) * TAG_CELL_HEIGHT;
    const u0 = x0 / ATLAS_WIDTH;
    const u1 = (x0 + TAG_CELL_WIDTH) / ATLAS_WIDTH;
    const v1 = 1 - y0 / ATLAS_HEIGHT;
    const v0 = 1 - (y0 + texHeight) / ATLAS_HEIGHT;
    // Write straight into the buffer: the old this.uv.set([...]) built a new
    // 8-element array for every label on every frame.
    const o = index * 8;
    this.uv[o] = u0; this.uv[o + 1] = v0;
    this.uv[o + 2] = u1; this.uv[o + 3] = v0;
    this.uv[o + 4] = u1; this.uv[o + 5] = v1;
    this.uv[o + 6] = u0; this.uv[o + 7] = v1;
  }
}
