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

// Where the teacher starts: at the front, between the board and the
// teacher's desk, turned towards the door to watch the class come in.
export const SPAWN = { x: 0.35, z: 4.35, yaw: 0.75, pitch: -0.06 };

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

// The classroom door, on the -X wall near the front. The door leaf hangs on
// hinges at its back edge and swings out into the hallway.
export const DOOR = {
  wallX: -4.02, // the wall plane the doorway is cut into
  holeZ0: 2.81, // the cut, kept inside the door frame
  holeZ1: 3.83,
  holeTop: 2.16,
  leafZ0: 2.85, // the door leaf (the part that swings)
  leafZ1: 3.79,
  leafTop: 2.12,
  hingeX: -4.094, // hinge line: hallway face of the leaf, at its back edge
  hingeZ: 2.855,
  handleY: 1.07,
  handleZ: 3.648,
  maxAngle: 1.68, // radians the door opens (about 96 degrees)
  centerZ: 3.32, // the middle of the doorway
  insideX: -3.55, // just inside the room
  outsideX: -4.75, // just outside, in the hallway
};

// The hallway outside the door (beyond the -X wall).
export const HALL = {
  minX: -6.62,
  maxX: -4.02,
  minZ: -1.6,
  maxZ: 9.6,
  height: 3.4,
  classroomEndZ: 5.017, // the classroom's front wall; beyond it the hallway needs its own wall
  stairWidth: 1.5, // the stairway opening at the front end, against the near wall
  stairTop: 2.3,
  lockersZ0: -1.2,
  lockersZ1: 2.2,
  laneX: -5.05, // where students walk along the hallway
};

// Chair and desk measurements, relative to each chair's origin (all chairs
// are copies of one model and face the board, +Z).
export const CHAIR = {
  seatY: 0.48, // top of the seat
  seatZ: -0.0995, // centre of the seat
  backZ: -0.447, // back of the backrest
  deskFrontZ: 0.44, // the board-side edge of the desk in the same row
  pullOut: 0.34, // how far a student pulls the chair back to sit (room for the body between seat and desk)
  sideOffset: 0.4, // standing spot beside the chair, in the gap behind it
  besideOffset: 0.36, // standing spot beside the pulled-out seat
  seatClearance: 0.085, // hip joint above the seat when sitting
};
