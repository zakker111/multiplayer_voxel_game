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
 * - Voxel clouds: one InstancedMesh of unit boxes, spaced across the map at
 *   high altitude. They match the blocky world style, are static (no per-frame
 *   matrix writes), use baked face colours instead of per-pixel lighting, and
 *   cost one draw call.
 */

/** Direction from the world toward the sun; the key light uses the same one. */
export const SUN_DIRECTION = new THREE.Vector3(30, 50, 20).normalize();

/** Horizon haze colour, shared with the scene fog so far terrain melts into it. */
export const SKY_HORIZON_COLOR = 0xcfe4f2;

export function createSkyDome(radius = 560): THREE.Mesh {
  // The gradient is computed per pixel, so a coarse sphere is enough.
  const geometry = new THREE.SphereGeometry(radius, 16, 12);
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uZenith: { value: new THREE.Color(0x3d7cc4) },
      uHorizon: { value: new THREE.Color(SKY_HORIZON_COLOR) },
      uGround: { value: new THREE.Color(0xb4ccda) },
      uSunColor: { value: new THREE.Color(0xfff3d6) },
      uSunDir: { value: SUN_DIRECTION },
      uSunGlow: { value: 1 },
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
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'skyDome';
  mesh.renderOrder = 1000;
  mesh.frustumCulled = false;
  return mesh;
}

/** Small deterministic generator so every match gets the same clouds. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

export function createVoxelClouds(halfExtent = 320): THREE.InstancedMesh {
  const random = seededRandom(0x51c0d5);
  const matrices: THREE.Matrix4[] = [];
  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const matrix = new THREE.Matrix4();
  const addBox = (x: number, y: number, z: number, sx: number, sy: number, sz: number) => {
    position.set(x, y, z);
    scale.set(sx, sy, sz);
    matrix.compose(position, quaternion, scale);
    matrices.push(matrix.clone());
  };

  // Keep the same cloud density on every map size, so a small arena is not
  // crowded and a large one still has clouds over its edges. One cloud per
  // jittered grid cell gives even cover with no empty patch of sky. The field
  // extends past the playable edge so the horizon still has clouds when you
  // stand at a corner and look outward.
  const half = Math.max(160, halfExtent) + 120;
  const grid = Math.max(4, Math.min(12, Math.round(Math.sqrt((half * 2 * half * 2) / 16000))));
  const cell = (half * 2) / grid;
  for (let gz = 0; gz < grid; gz++) {
    for (let gx = 0; gx < grid; gx++) {
      const cx = -half + (gx + 0.5) * cell + (random() - 0.5) * cell * 0.6;
      const cz = -half + (gz + 0.5) * cell + (random() - 0.5) * cell * 0.6;
      const cy = 80 + random() * 28;
      const width = 11 + random() * 6;
      const depth = 8 + random() * 4;
      const height = 4 + random() * 1.6;
      // Overlapping chunky boxes in two tiers make a block cloud with a ragged
      // top instead of a flat slab. All clouds share one box geometry and
      // material, so the whole sky layer is a single instanced draw call.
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
      const puffs = 2 + Math.floor(random() * 3);
      for (let p = 0; p < puffs; p++) {
        const px = cx + (random() - 0.5) * width * 0.85;
        const pz = cz + (random() - 0.5) * depth * 0.55;
        const py = cy + height * 0.62 + random() * 1.4;
        addBox(
          px, py, pz,
          width * (0.34 + random() * 0.2),
          height * (0.6 + random() * 0.35),
          depth * (0.42 + random() * 0.24),
        );
      }
    }
  }

  const geometry = new THREE.BoxGeometry(1, 1, 1);
  // Bake the face tones into vertex colours: top bright white, sides pale
  // blue-white, underside a little darker. This keeps the same block-cloud
  // look as a lit material but skips per-pixel lighting for every cloud pixel.
  const faceColors = [0xe9f2fb, 0xe9f2fb, 0xffffff, 0xc6d8e8, 0xe9f2fb, 0xe9f2fb];
  const colors = new Float32Array(24 * 3);
  const color = new THREE.Color();
  for (let face = 0; face < 6; face++) {
    color.setHex(faceColors[face]);
    for (let v = 0; v < 4; v++) {
      const i = (face * 4 + v) * 3;
      colors[i] = color.r;
      colors[i + 1] = color.g;
      colors[i + 2] = color.b;
    }
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const material = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    vertexColors: true,
    // Far clouds blend into the horizon haze instead of staying bright white.
    fog: true,
  });
  const mesh = new THREE.InstancedMesh(geometry, material, matrices.length);
  for (let i = 0; i < matrices.length; i++) mesh.setMatrixAt(i, matrices[i]);
  mesh.instanceMatrix.needsUpdate = true;
  mesh.name = 'voxelClouds';
  mesh.matrixAutoUpdate = false;
  mesh.computeBoundingSphere();
  return mesh;
}
