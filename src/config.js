// Shared measurements and tuning values. All world units are metres.
//
// The classroom model is authored in centimetres, so it is scaled by MODEL_SCALE
// when loaded. The numbers below were measured from the model's geometry.

// Resolved relative to this file, so the game works wherever the page lives.
export const MODEL_URL = new URL('../assets/classroom.glb', import.meta.url).href;
export const MODEL_BYTES = 8536288; // fallback for the progress bar if the server sends no length
export const MODEL_SCALE = 0.01;

// Inner faces of the room's walls.
export const ROOM = {
  minX: -4.02,
  maxX: 4.02,
  minZ: -5.017,
  maxZ: 5.017,
  height: 3.4,
};

// The writable slate of the chalkboard: a flat rectangle on the front wall
// (the +Z wall) that faces into the room (towards -Z).
export const BOARD = {
  z: 4.946,
  xMin: -2.443,
  xMax: 1.819,
  yMin: 0.858,
  yMax: 2.42,
  // The frame sticks out 2 cm in front of the slate.
  frameZ: 4.926,
};
BOARD.width = BOARD.xMax - BOARD.xMin;
BOARD.height = BOARD.yMax - BOARD.yMin;
BOARD.centerX = (BOARD.xMin + BOARD.xMax) / 2;
BOARD.centerY = (BOARD.yMin + BOARD.yMax) / 2;

export const PLAYER = {
  eyeHeight: 1.62,
  radius: 0.2,
  walkSpeed: 1.9,
  hurrySpeed: 3.3,
  // How far the teacher can reach to write (camera to board point).
  reach: 1.35,
};

// Where the teacher starts: just inside the door, looking towards the board.
export const SPAWN = { x: -2.9, z: 3.2, yaw: -2.35, pitch: -0.03 };

// Sunlight direction, matched to the light shafts baked into the model
// (they slope down from the windows at about 33 degrees).
export const SUN_DIRECTION = { x: -0.839, y: -0.545, z: -0.06 };

export const CHALK_COLORS = [
  { id: 'white', name: 'White chalk', css: '#f4f1e8' },
  { id: 'yellow', name: 'Yellow chalk', css: '#f6dc6b' },
  { id: 'pink', name: 'Pink chalk', css: '#f39ab0' },
  { id: 'blue', name: 'Blue chalk', css: '#8fc4f0' },
  { id: 'green', name: 'Green chalk', css: '#a4dc8c' },
];
