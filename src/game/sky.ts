import * as THREE from 'three';

/**
 * SKY AND CLOUDS
 * ==============
 * Two cheap scene pieces that replace the flat clear colour:
 *
 * - A sky dome: one inverted sphere with a tiny gradient shader (deep blue
 *   overhead, pale horizon, soft warm glow around the sun direction). It
 *   follows the camera, never writes depth, and is drawn after the opaque
 *   scene with depth test on, so it only shades pixels that no wall, terrain
 *   or cloud covers. Cost: one draw call and no overdraw.
 * - Voxel clouds: unit boxes baked into one merged Mesh, spaced across the map
 *   at high altitude. They match the blocky world style, use baked face colours
 *   instead of per-pixel lighting, and cost one draw call. They drift with the
 *   wind and wrap around the map edge in the vertex shader, so motion costs no
 *   per-frame matrix writes and no draw calls. Merged geometry (not instancing)
 *   is several times cheaper per box on integrated GPUs.
 * - Cloud shadows: a small baked coverage texture (one red channel) made from
 *   the same cloud layout and projected onto the ground along the sun
 *   direction. The terrain material samples it once per pixel, shifted by the
 *   same drift, and darkens its diffuse colour. This gives soft moving cloud
 *   shadows without a shadow map pass and without touching draw calls.
 */

/** Direction from the world toward the sun; the key light uses the same one. */
export const SUN_DIRECTION = new THREE.Vector3(30, 50, 20).normalize();

/** Horizon haze colour, shared with the scene fog so far terrain melts into it. */
export const SKY_HORIZON_COLOR = 0xcfe4f2;

/** Wind speed of the clouds and their shadows, in metres per second. */
export const CLOUD_DRIFT_SPEED = 2.2;

/** Unit wind direction on the ground plane (mostly +X, a little +Z). */
export const CLOUD_DRIFT_DIR = new THREE.Vector2(0.93, 0.37).normalize();

/** Texels per side of the baked cloud-shadow coverage map. */
export const CLOUD_SHADOW_RESOLUTION = 384;

/** Soft edge width of a cloud shadow on the ground, in metres. */
const CLOUD_SHADOW_SOFT = 10;

/**
 * Uniforms shared by every cloud-related shader (clouds and terrain), so one
 * write per frame moves the clouds and their shadows together. All of them are
 * plain object cells: three updates them on the GPU without a material rebuild.
 */
const driftUniform = { value: new THREE.Vector2() };
const halfUniform = { value: 440 };
const invSpanUniform = { value: 1 / 880 };
const shadowMapUniform: { value: THREE.Texture } = { value: createFlatShadowTexture() };

/** 1x1 black texture: no shadow until the real cloud map is baked. */
function createFlatShadowTexture(): THREE.DataTexture {
  const texture = new THREE.DataTexture(new Uint8Array([0]), 1, 1, THREE.RedFormat);
  texture.needsUpdate = true;
  return texture;
}

/**
 * Move the clouds and their shadows to `timeSeconds` of wind. Wrapping the
 * travel by one field span is exact: every shader wraps by the same span, so
 * the jump at the wrap is invisible and the float stays small.
 */
export function updateCloudDrift(timeSeconds: number): void {
  const span = halfUniform.value * 2;
  const travelled = (timeSeconds * CLOUD_DRIFT_SPEED) % span;
  driftUniform.value.set(travelled * CLOUD_DRIFT_DIR.x, travelled * CLOUD_DRIFT_DIR.y);
}

export function createSkyDome(radius = 560): THREE.Mesh {
  // The gradient is computed per pixel, so a coarse sphere is enough.
  const geometry = new THREE.SphereGeometry(radius, 16, 12);
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uZenith: { value: new THREE.Color(0x2f6bbb) },
      uHorizon: { value: new THREE.Color(SKY_HORIZON_COLOR) },
      uGround: { value: new THREE.Color(0xaac4d6) },
      uSunColor: { value: new THREE.Color(0xfff0cc) },
      uSunDir: { value: SUN_DIRECTION },
      uSunGlow: { value: 1.15 },
    },
    vertexShader: `
      varying vec3 vDirection;
      void main() {
        // Unit direction per vertex; the fragment shader skips normalize().
        vDirection = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uZenith;
      uniform vec3 uHorizon;
      uniform vec3 uGround;
      uniform vec3 uSunColor;
      uniform vec3 uSunDir;
      uniform float uSunGlow;
      varying vec3 vDirection;
      void main() {
        vec3 dir = vDirection;
        float up = dir.y;
        // sqrt(up) is close to up^0.55 and avoids a pow() per sky pixel.
        vec3 sky = mix(uHorizon, uZenith, sqrt(clamp(up, 0.0, 1.0)));
        sky = mix(uGround, sky, smoothstep(-0.08, 0.02, up));
        // uSunDir is already unit length. Integer powers use repeated squaring
        // instead of pow(), which is much cheaper on integrated GPUs.
        float sun = max(dot(dir, uSunDir), 0.0);
        float s2 = sun * sun;
        float s4 = s2 * s2;
        float s8 = s4 * s4;
        float s16 = s8 * s8;
        float s32 = s16 * s16;
        float s64 = s32 * s32;
        float s128 = s64 * s64;
        float s256 = s128 * s128;
        float sunCore = s256 * s64;
        float sunHalo = s8 * s2;
        sky += uSunColor * (sunCore * 1.2 + sunHalo * 0.22) * uSunGlow;
        gl_FragColor = vec4(sky, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    side: THREE.BackSide,
    depthWrite: false,
    // Drawn last among opaque objects with depth test on: terrain, walls and
    // clouds already wrote depth, so the sky shader skips every covered pixel.
    depthTest: true,
    fog: false,
    // Same filmic tone curve and colour-space output as the terrain: the
    // horizon band is then identical to fogged terrain instead of showing a
    // brighter seam where the two meet.
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'skyDome';
  mesh.renderOrder = 1000;
  mesh.frustumCulled = false;
  return mesh;
}

/**
 * Add the drifting cloud shadow to a lit material. The vertex stage passes the
 * world XZ of the pixel; the fragment stage does one texture fetch and tints
 * the diffuse colour a little darker and cooler. Call once per material.
 */
export function applyCloudShadow(material: THREE.Material): void {
  // Only lit materials shade the diffuse colour; flat markers and effects
  // keep their own program.
  const lit = material instanceof THREE.MeshLambertMaterial
    || material instanceof THREE.MeshStandardMaterial
    || material instanceof THREE.MeshPhongMaterial;
  if (!lit) return;
  // Compose with any patch already on the material (the instanced body/prop
  // batches attach their per-instance emissive), so neither call replaces the
  // other's shader edit or program cache key.
  const baseCompile = material.onBeforeCompile;
  const baseKey = material.customProgramCacheKey;
  material.onBeforeCompile = (shader, renderer) => {
    baseCompile.call(material, shader, renderer);
    shader.uniforms.uCloudShadowMap = shadowMapUniform;
    shader.uniforms.uCloudDrift = driftUniform;
    shader.uniforms.uCloudHalf = halfUniform;
    shader.uniforms.uCloudInvSpan = invSpanUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec2 vCloudShadowXZ;`,
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vec4 cloudGround = vec4( transformed, 1.0 );
        #ifdef USE_INSTANCING
          cloudGround = instanceMatrix * cloudGround;
        #endif
        cloudGround = modelMatrix * cloudGround;
        vCloudShadowXZ = cloudGround.xz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec2 vCloudShadowXZ;
        uniform sampler2D uCloudShadowMap;
        uniform vec2 uCloudDrift;
        uniform float uCloudHalf;
        uniform float uCloudInvSpan;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          vec2 cloudUv = (vCloudShadowXZ - uCloudDrift + uCloudHalf) * uCloudInvSpan;
          float cloudCover = texture2D(uCloudShadowMap, cloudUv).r;
          diffuseColor.rgb *= mix(vec3(1.0), vec3(0.72, 0.77, 0.87), cloudCover);
        }`,
      );
  };
  material.customProgramCacheKey = () => `${baseKey.call(material)}|voxel-cloud-shadow`;
}

/** Small deterministic generator so every match gets the same clouds. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** One cloud box in the static layout, used to bake its ground shadow. */
interface CloudShadowBox {
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  d: number;
}

/**
 * Bake the cloud layout into a ground coverage map over [-half, half] on both
 * axes. Each box paints its footprint where the sun would throw it, with a
 * soft rounded edge. Runs once at startup, on the CPU, in well under a
 * millisecond for the whole cloud field.
 */
export function buildCloudShadowTexture(boxes: CloudShadowBox[], half: number): THREE.DataTexture {
  const res = CLOUD_SHADOW_RESOLUTION;
  const span = half * 2;
  const texel = span / res;
  const coverage = new Float32Array(res * res);
  // A point at height y throws its shadow to (x - y * sunX / sunY, ...).
  const slopeX = SUN_DIRECTION.x / SUN_DIRECTION.y;
  const slopeZ = SUN_DIRECTION.z / SUN_DIRECTION.y;
  for (const box of boxes) {
    const cx = box.x - box.y * slopeX;
    const cz = box.z - box.y * slopeZ;
    // The box has height, so its top edge throws a slightly larger footprint.
    const coreW = box.w / 2 + box.h * 0.25;
    const coreD = box.d / 2 + box.h * 0.25;
    const reachW = coreW + CLOUD_SHADOW_SOFT;
    const reachD = coreD + CLOUD_SHADOW_SOFT;
    const minU = Math.max(0, Math.floor((cx - reachW + half) / texel));
    const maxU = Math.min(res - 1, Math.ceil((cx + reachW + half) / texel));
    const minV = Math.max(0, Math.floor((cz - reachD + half) / texel));
    const maxV = Math.min(res - 1, Math.ceil((cz + reachD + half) / texel));
    for (let iv = minV; iv <= maxV; iv++) {
      const wz = -half + (iv + 0.5) * texel;
      const dz = Math.max(Math.abs(wz - cz) - coreD, 0);
      for (let iu = minU; iu <= maxU; iu++) {
        const wx = -half + (iu + 0.5) * texel;
        const dx = Math.max(Math.abs(wx - cx) - coreW, 0);
        const dist = Math.hypot(dx, dz);
        if (dist >= CLOUD_SHADOW_SOFT) continue;
        const t = dist / CLOUD_SHADOW_SOFT;
        const soft = 1 - t * t * (3 - 2 * t);
        const index = iv * res + iu;
        if (soft > coverage[index]) coverage[index] = soft;
      }
    }
  }
  const data = new Uint8Array(res * res);
  for (let i = 0; i < data.length; i++) data[i] = Math.round(coverage[i] * 255);
  const texture = new THREE.DataTexture(data, res, res, THREE.RedFormat);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

export function createVoxelClouds(halfExtent = 320): THREE.Mesh {
  const random = seededRandom(0x51c0d5);
  const matrices: THREE.Matrix4[] = [];
  const anchors: number[] = [];
  const shadowBoxes: CloudShadowBox[] = [];
  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const matrix = new THREE.Matrix4();
  // Centre of the cloud whose boxes are being added. Every box of one cloud
  // shares this anchor, so the whole cloud wraps at the map edge together.
  let anchorX = 0;
  let anchorZ = 0;
  const addBox = (x: number, y: number, z: number, sx: number, sy: number, sz: number) => {
    position.set(x, y, z);
    scale.set(sx, sy, sz);
    matrix.compose(position, quaternion, scale);
    matrices.push(matrix.clone());
    anchors.push(anchorX, anchorZ);
    shadowBoxes.push({ x, y, z, w: sx, h: sy, d: sz });
  };

  // Keep the same cloud density on every map size, so a small arena is not
  // crowded and a large one still has clouds over its edges. One cloud per
  // jittered grid cell gives even cover with no empty patch of sky. The field
  // extends past the playable edge so the horizon still has clouds when you
  // stand at a corner and look outward.
  const half = Math.max(160, halfExtent) + 120;
  const span = half * 2;
  const grid = Math.max(4, Math.min(9, Math.round(Math.sqrt((half * 2 * half * 2) / 16000))));
  const cell = (half * 2) / grid;
  for (let gz = 0; gz < grid; gz++) {
    for (let gx = 0; gx < grid; gx++) {
      const cx = -half + (gx + 0.5) * cell + (random() - 0.5) * cell * 0.6;
      const cz = -half + (gz + 0.5) * cell + (random() - 0.5) * cell * 0.6;
      const cy = 80 + random() * 28;
      const width = 21 + random() * 12;
      const depth = 14 + random() * 8;
      const height = 5 + random() * 2;
      anchorX = cx;
      anchorZ = cz;
      // Overlapping chunky boxes in two tiers make a block cloud with a ragged
      // top instead of a flat slab. All boxes are baked into one geometry, so
      // the whole sky layer is a single draw call.
      addBox(cx, cy, cz, width, height, depth);
      addBox(cx - width * 0.34, cy + height * 0.12, cz + 0.4, width * 0.62, height * 0.85, depth * 0.8);
      addBox(cx + width * 0.32, cy + height * 0.06, cz - 0.3, width * 0.58, height * 0.78, depth * 0.76);
      // A couple of lower boxes break up the flat underside seen from the ground.
      const bellies = 1 + Math.floor(random() * 2);
      for (let b = 0; b < bellies; b++) {
        addBox(
          cx + (random() - 0.5) * width * 0.45,
          cy - height * (0.24 + random() * 0.1),
          cz + (random() - 0.5) * depth * 0.35,
          width * (0.42 + random() * 0.24),
          height * (0.5 + random() * 0.22),
          depth * (0.46 + random() * 0.26),
        );
      }
      addBox(
        cx + (random() - 0.5) * width * 0.3,
        cy + height * 0.42,
        cz + (random() - 0.5) * depth * 0.3,
        width * (0.34 + random() * 0.2),
        height * (0.6 + random() * 0.35),
        depth * (0.42 + random() * 0.24),
      );
    }
  }

  // Publish the field size and its baked shadow map to the shared uniforms,
  // then let the terrain material sample them.
  halfUniform.value = half;
  invSpanUniform.value = 1 / span;
  // Free the previous map (the 1x1 placeholder on first call, or an older
  // layout when a new world is built in the same page).
  shadowMapUniform.value.dispose();
  shadowMapUniform.value = buildCloudShadowTexture(shadowBoxes, half);

  // One unit box template with baked face tones: top bright white, sides pale
  // blue-white, underside a little darker. Baking the boxes into one geometry
  // keeps the same block-cloud look but skips per-pixel lighting and avoids the
  // per-instance vertex cost that integrated GPUs charge.
  const box = new THREE.BoxGeometry(1, 1, 1);
  const faceColors = [0xe9f2fb, 0xe9f2fb, 0xffffff, 0xc6d8e8, 0xe9f2fb, 0xe9f2fb];
  const boxColors = new Float32Array(24 * 3);
  const color = new THREE.Color();
  for (let face = 0; face < 6; face++) {
    color.setHex(faceColors[face]);
    for (let v = 0; v < 4; v++) {
      const i = (face * 4 + v) * 3;
      boxColors[i] = color.r;
      boxColors[i + 1] = color.g;
      boxColors[i + 2] = color.b;
    }
  }
  const boxPos = box.attributes.position.array as Float32Array;
  const boxNormal = box.attributes.normal.array as Float32Array;
  const boxIndex = box.index!.array;
  const perBox = boxPos.length / 3;
  const vertexCount = matrices.length * perBox;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const colors = new Float32Array(vertexCount * 3);
  const anchorAttr = new Float32Array(vertexCount * 2);
  const indices = new Uint32Array(matrices.length * boxIndex.length);
  const vertex = new THREE.Vector3();
  for (let i = 0; i < matrices.length; i++) {
    const m = matrices[i];
    const ax = anchors[i * 2];
    const az = anchors[i * 2 + 1];
    for (let v = 0; v < perBox; v++) {
      const o = v * 3;
      vertex.set(boxPos[o], boxPos[o + 1], boxPos[o + 2]).applyMatrix4(m);
      const dst = i * perBox + v;
      const p = dst * 3;
      positions[p] = vertex.x;
      positions[p + 1] = vertex.y;
      positions[p + 2] = vertex.z;
      // Boxes are only translated and scaled by positive axis-aligned
      // amounts, so the template normals stay valid after the transform.
      normals[p] = boxNormal[o];
      normals[p + 1] = boxNormal[o + 1];
      normals[p + 2] = boxNormal[o + 2];
      colors[p] = boxColors[o];
      colors[p + 1] = boxColors[o + 1];
      colors[p + 2] = boxColors[o + 2];
      anchorAttr[dst * 2] = ax;
      anchorAttr[dst * 2 + 1] = az;
    }
    const io = i * boxIndex.length;
    for (let k = 0; k < boxIndex.length; k++) indices[io + k] = i * perBox + boxIndex[k];
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute('aCloudAnchor', new THREE.BufferAttribute(anchorAttr, 2));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  // Clouds wrap within [-half, half] on both axes, so one static sphere covers
  // the whole drifting field and keeps the frustum test cheap.
  geometry.boundingSphere = new THREE.Sphere(
    new THREE.Vector3(0, 100, 0),
    Math.hypot(half, half) + 80,
  );
  box.dispose();

  const material = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    vertexColors: true,
    // Far clouds blend into the horizon haze instead of staying bright white.
    fog: true,
    // Tone mapped with the rest of the scene so the far haze and the clouds
    // fade through the same curve.
  });
  // Drift and wrap in the vertex shader: a cloud's anchor moves by the shared
  // wind drift and wraps inside the field span, so the CPU writes one uniform
  // per frame and never touches a vertex.
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uCloudDrift = driftUniform;
    shader.uniforms.uCloudHalf = halfUniform;
    shader.uniforms.uCloudSpan = { value: span };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec2 aCloudAnchor;
        uniform vec2 uCloudDrift;
        uniform float uCloudHalf;
        uniform float uCloudSpan;`,
      )
      .replace(
        '#include <project_vertex>',
        `vec4 mvPosition = vec4( transformed, 1.0 );
        vec2 cloudWrapped = mod( aCloudAnchor + uCloudDrift + uCloudHalf, uCloudSpan ) - uCloudHalf;
        mvPosition.x += cloudWrapped.x - aCloudAnchor.x;
        mvPosition.z += cloudWrapped.y - aCloudAnchor.y;
        mvPosition = modelViewMatrix * mvPosition;
        gl_Position = projectionMatrix * mvPosition;`,
      );
  };
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'voxelClouds';
  mesh.matrixAutoUpdate = false;
  return mesh;
}
