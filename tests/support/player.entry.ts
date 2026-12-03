// Bundle for tests/voidFall.test.mjs: the client's own Player and the world it
// walks on, so a fall off the edge can be reproduced without a browser.
import * as THREE from 'three';

export { THREE };
export { VoxelWorld } from '../../src/game/world';
export { Player } from '../../src/game/player';
export { isOutOfWorld, WORLD_HALF, WORLD_FLOOR_Y } from '../../src/shared/types';
