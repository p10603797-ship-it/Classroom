// Math Class - you are the teacher.
//
// This file wires everything together: it loads the classroom, runs the
// frame loop, and decides what the player's input means in each mode.
//
//   menu   - start screen over a view of the room
//   walk   - first-person walking; hold the mouse button to write when the
//            board is within arm's reach
//   board  - standing at the board with a steady, straight-on view for neat
//            writing (the pointer moves the chalk directly)
//   paused - the pause screen

import * as THREE from './three.js';
import { BOARD, PLAYER, SPAWN, CHALK_COLORS } from './config.js';
import { loadWorld } from './world.js';
import { Chalkboard } from './chalkboard.js';
import { Hand } from './hand.js';
import { Player } from './player.js';
import { Input } from './input.js';
import { Sound } from './audio.js';
import { UI } from './ui.js';
import { ChalkDust } from './dust.js';
import { makeLesson } from './lessons.js';

const DEG = Math.PI / 180;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const SMALL_SCREEN = window.matchMedia('(max-width: 720px), (max-height: 460px)');

// ---- fonts ---------------------------------------------------------------------------

// The chalk and handwriting fonts come from Google Fonts. They are requested
// from here, not from a <link> in the page, because a stylesheet link makes
// the browser hold back this script until it has loaded - and the game must
// start even where that host is slow or blocked. Until (or unless) the fonts
// arrive, the system's own handwriting fonts are used.
const fontsReady = new Promise((resolve) => {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = 'https://fonts.googleapis.com/css2?family=Fredericka+the+Great&family=Patrick+Hand&display=swap';
  link.onload = () => {
    Promise.all([document.fonts.load('40px "Patrick Hand"'), document.fonts.load('40px "Fredericka the Great"')]).then(resolve, resolve);
  };
  link.onerror = resolve;
  window.setTimeout(resolve, 2500); // never wait long
  document.head.append(link);
});

// ---- settings (remembered between visits) ----------------------------------------

const SETTINGS_KEY = 'math-class-settings';
const settings = { tone: 2, leftHanded: false, sensitivity: 1, muted: false };
try {
  Object.assign(settings, JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'));
} catch {
  /* private browsing or blocked storage: defaults are fine */
}
function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* not remembered, nothing else to do */
  }
}

// ---- state ---------------------------------------------------------------------------

const game = {
  mode: 'loading',
  resumeMode: 'walk',
  tool: { kind: 'chalk', colorIndex: 0 },
  heldEraser: false, // right mouse button: erase while held
  chalkDown: false, // the player is pressing to write
  nearBoard: false,
  inReach: false,
  aim: { hit: false, onBoard: false, x: 0, y: 0, u: 0, v: 0, dist: 0 },
  view: { x: BOARD.centerX, y: BOARD.centerY, d: 0.85 }, // camera when at the board
  pointer: { has: false, x: 0, y: 0 },
  pan: 0,
  glide: null, // camera move between walking and the board
  cutAt: 0, // time at which the start-screen camera hands over to the player
  expectUnlock: false,
  lockFailed: false,
  wipeArmedUntil: 0,
  modeSince: 0,
  walked: 0,
  strokeMetres: 0,
  scratch: 0,
  turn: { x: 0, y: 0 }, // how far the view turned since the last frame
  lesson: { problems: [], index: 0 },
};

const canvas = document.getElementById('view');
const sound = new Sound();
sound.muted = settings.muted;

const ui = new UI({
  start: () => (game.mode === 'paused' ? resume() : startClass()),
  retry: () => window.location.reload(),
  pause: () => pause(),
  enterBoard: () => enterBoard(),
  exitBoard: () => exitBoard(),
  chalk: (i) => pickChalk(i),
  eraser: () => toggleEraser(),
  undo: () => undo(),
  wipe: () => wipe(),
  nextProblem: () => nextProblem(),
  pan: (dir) => {
    game.pan = dir;
  },
  option: (name, value) => setOption(name, value),
});
ui.setOptions(settings);

let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
} catch {
  renderer = null;
}

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(68, 1, 0.04, 400);
camera.rotation.order = 'YXZ';

let world;
let board;
let hand;
let player;
let dust;
let input;

const coarse = window.matchMedia('(pointer: coarse)').matches;
const quality = {
  shadows: true,
  shadowMapSize: coarse ? 1024 : 2048,
  maxPixelRatio: coarse ? 1.75 : 2,
  pixelRatio: 1,
};

// ---- boot ----------------------------------------------------------------------------

if (!renderer) {
  ui.showTrouble('This browser could not start 3D graphics (WebGL). Try another browser, or switch on hardware acceleration in its settings.');
} else {
  boot().catch((error) => {
    console.error(error);
    ui.showTrouble('The classroom could not be loaded. Check your connection and try again.');
  });
}

async function boot() {
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.autoClear = false;
  quality.pixelRatio = Math.min(window.devicePixelRatio || 1, quality.maxPixelRatio);
  resize();
  new ResizeObserver(resize).observe(document.getElementById('app'));

  ui.setLoading(0);
  // The page may name another copy of the model with <div id="app" data-model="...">.
  const custom = document.getElementById('app').dataset.model;
  world = await loadWorld({
    renderer,
    scene,
    quality,
    onProgress: (f) => ui.setLoading(f),
    modelUrl: custom ? new URL(custom, document.baseURI).href : undefined,
  });
  ui.setLoading(1);

  board = new Chalkboard({ scene, renderer, pixelsPerMetre: coarse ? 640 : 800 });
  board.onChange = () => ui.setCanUndo(board.canUndo);
  hand = new Hand({ environment: scene.environment });
  hand.setSkinTone(settings.tone);
  hand.setLeftHanded(settings.leftHanded);
  dust = new ChalkDust(scene);
  player = new Player(world.collision);
  player.onStep = (speed) => sound.step(speed);
  world.collision.computeReachable(SPAWN.x, SPAWN.z, PLAYER.radius);

  input = new Input({
    canvas,
    stick: document.getElementById('stick'),
    handlers: {
      key: onKey,
      look: onLook,
      buttons: onButtons,
      lockChange: onLockChange,
      lockError: onLockError,
      walkClick: () => {
        // No mouse capture yet (it was refused, or lost): try again.
        if (game.mode === 'walk' && !input.touch) input.lock();
      },
      deviceChange: () => refreshUi(),
      boardDown: onBoardDown,
      boardMove: onBoardMove,
      boardUp: onBoardUp,
      boardCancel: onBoardCancel,
      boardPan: onBoardPan,
      boardZoom: onBoardZoom,
    },
  });

  canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
  canvas.addEventListener('webglcontextrestored', () => {
    renderer.shadowMap.needsUpdate = true;
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pause();
  });

  writeDateOnBoard();
  ui.setTool(game.tool);
  ui.setCanUndo(false);

  // Draw once now so shaders are compiled before the player presses Start.
  menuCamera(0);
  renderer.compile(scene, camera);
  hand.update(0, camera, {});
  renderer.compile(hand.scene, camera);

  setMode('menu');
  ui.setReady();
  lastTime = performance.now();
  requestAnimationFrame(frame);
}

// The date, in the top right corner of the board, as teachers do.
async function writeDateOnBoard() {
  await fontsReady;
  const date = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  board.writeText(date, BOARD.width - 0.14, 0.2, {
    size: 0.085,
    font: '"Patrick Hand", "Segoe Print", "Bradley Hand", cursive',
    strength: 0.62,
  });
}

// ---- modes ---------------------------------------------------------------------------

function setMode(mode) {
  game.mode = mode;
  game.modeSince = performance.now();
  if (input) input.setMode(mode === 'walk' || mode === 'board' ? mode : 'none');
  refreshUi();
}

function refreshUi() {
  const playing = game.mode === 'walk' || game.mode === 'board';
  ui.setMode(playing ? game.mode : null, {
    touch: input ? input.touch : coarse,
    locked: input ? input.locked : false,
    nearBoard: game.nearBoard,
  });
}

function startClass() {
  if (game.mode !== 'menu') return;
  sound.unlock();
  sound.setMuted(settings.muted);
  sound.chime(false);
  newLesson();
  player.position.x = SPAWN.x;
  player.position.z = SPAWN.z;
  player.yaw = SPAWN.yaw;
  player.pitch = SPAWN.pitch;
  ui.hideMenu();
  // Fade through black from the start-screen view to the teacher's eyes.
  ui.fade(true);
  game.cutAt = performance.now() + 420;
  setMode('walk');
  if (!input.touch) input.lock();
}

function pause() {
  if (game.mode !== 'walk' && game.mode !== 'board') return;
  endStroke();
  game.resumeMode = game.mode;
  game.chalkDown = false;
  game.heldEraser = false;
  game.pan = 0;
  game.glide = null;
  setMode('paused');
  releaseMouse();
  sound.stopScratch();
  ui.setOptions(settings);
  ui.showMenu('pause');
}

function resume() {
  if (game.mode !== 'paused') return;
  sound.unlock();
  ui.hideMenu();
  setMode(game.resumeMode);
  if (game.mode === 'walk' && !input.touch) input.lock();
}

// Gives the mouse pointer back on purpose (as opposed to the player pressing
// Esc, which the browser handles itself and which pauses the game).
function releaseMouse() {
  if (input.locked) {
    game.expectUnlock = true;
    input.unlock();
  }
}

// Step up to the board: the camera glides to a straight-on view and the
// pointer is freed so it can move the chalk directly.
function enterBoard() {
  if (game.mode !== 'walk' || game.glide || game.cutAt) return;
  if (!game.nearBoard) {
    ui.toast('Walk up to the chalkboard first.');
    return;
  }
  endStroke();
  const view = game.view;
  const aimed = game.aim.onBoard;
  view.d = camera.aspect < 1 ? 1.2 : 0.85;
  view.x = aimed ? game.aim.x : player.position.x;
  view.y = aimed ? BOARD.centerY + (game.aim.y - BOARD.centerY) * 0.6 : BOARD.centerY;
  clampView();

  player.halt();
  game.pointer.has = false;
  game.chalkDown = false;
  startGlide();
  setMode('board');
  releaseMouse();
  // On a small screen the lesson card would cover the writing; fold it away.
  if (SMALL_SCREEN.matches) ui.toggleLesson(false);
}

function exitBoard() {
  if (game.mode !== 'board' || game.glide) return;
  endStroke();
  game.chalkDown = false;
  game.heldEraser = false;
  game.pan = 0;

  // Stand at the nearest free spot to where the view was.
  const spot = world.collision.nearestFree(game.view.x, BOARD.z - game.view.d, PLAYER.radius + 0.02);
  player.position.x = spot.x;
  player.position.z = spot.z;
  player.halt();
  player.yaw = Math.PI; // facing the board
  player.pitch = clamp(Math.atan2(game.view.y - PLAYER.eyeHeight, BOARD.z - spot.z), -0.5, 0.5);

  startGlide();
  setMode('walk');
  if (!input.touch) input.lock();
}

// A glide remembers where the camera is now. For the next moment the frame
// loop blends from there to wherever the new mode puts the camera.
function startGlide() {
  game.glide = {
    t: 0,
    fromPosition: camera.position.clone(),
    fromQuaternion: camera.quaternion.clone(),
    toPosition: new THREE.Vector3(),
    toQuaternion: new THREE.Quaternion(),
  };
}

function setBoardCamera() {
  camera.position.set(game.view.x, game.view.y, BOARD.z - game.view.d);
  camera.rotation.set(0, Math.PI, 0, 'YXZ');
}

// Keep the board view from wandering off the board.
function clampView() {
  const view = game.view;
  view.d = clamp(view.d, 0.5, 1.75);
  const halfH = view.d * Math.tan((camera.fov * DEG) / 2);
  const halfW = halfH * camera.aspect;
  const loX = BOARD.xMin - 0.32 + halfW;
  const hiX = BOARD.xMax + 0.32 - halfW;
  view.x = loX <= hiX ? clamp(view.x, loX, hiX) : BOARD.centerX;
  const loY = BOARD.yMin - 0.26 + halfH;
  const hiY = BOARD.yMax + 0.2 - halfH;
  view.y = loY <= hiY ? clamp(view.y, loY, hiY) : BOARD.centerY;
}

// A slow look around the room behind the start screen.
function menuCamera(time) {
  const sway = Math.sin(time * 0.00022) * 0.07;
  camera.position.set(-3.25, 1.7, -3.9);
  camera.lookAt(0.8 + sway * 6, 1.32, 4.9);
}

// ---- tools ---------------------------------------------------------------------------

function activeTool() {
  if (game.heldEraser || game.tool.kind === 'eraser') return { kind: 'eraser' };
  return { kind: 'chalk', color: CHALK_COLORS[game.tool.colorIndex].css };
}

function pickChalk(index) {
  endStroke();
  game.tool = { kind: 'chalk', colorIndex: clamp(index, 0, CHALK_COLORS.length - 1) };
  ui.setTool(game.tool);
  sound.click();
}

function toggleEraser() {
  endStroke();
  game.tool = game.tool.kind === 'eraser' ? { kind: 'chalk', colorIndex: game.tool.colorIndex ?? 0 } : { kind: 'eraser', colorIndex: game.tool.colorIndex };
  ui.setTool(game.tool);
  sound.click();
}

function undo() {
  if (board.undo()) sound.click();
  else ui.toast('Nothing to undo.');
}

// Wiping the whole board asks for a second press, so a slip can't cost a
// board full of work.
function wipe() {
  const now = performance.now();
  if (now < game.wipeArmedUntil) {
    game.wipeArmedUntil = 0;
    ui.armWipe(false);
    board.clear();
    sound.wipe();
    ui.toast('Board wiped clean. Undo brings it back.');
  } else {
    game.wipeArmedUntil = now + 3000;
    ui.armWipe(true);
    ui.toast(input.touch ? 'Tap again to wipe the whole board.' : 'Press C again to wipe the whole board.', 3000);
  }
}

function endStroke() {
  if (board && board.drawing) board.endStroke();
}

// ---- lesson plan -----------------------------------------------------------------------

function newLesson() {
  game.lesson.problems = makeLesson();
  game.lesson.index = 0;
  ui.setLesson(game.lesson.problems[0], 0, game.lesson.problems.length);
}

function nextProblem() {
  const lesson = game.lesson;
  const total = lesson.problems.length;
  if (lesson.index >= total) {
    newLesson();
    sound.chime(false);
    ui.toast('A new class comes in.');
    return;
  }
  lesson.index += 1;
  if (lesson.index < total) {
    ui.setLesson(lesson.problems[lesson.index], lesson.index, total);
    sound.click();
  } else {
    ui.setLessonDone(total);
    sound.chime(true);
  }
  ui.toggleLesson(true);
}

// ---- options ---------------------------------------------------------------------------

function setOption(name, value) {
  if (name === 'tone') {
    settings.tone = value;
    if (hand) hand.setSkinTone(value);
  } else if (name === 'leftHanded') {
    settings.leftHanded = value;
    if (hand) hand.setLeftHanded(value);
  } else if (name === 'sensitivity') {
    settings.sensitivity = clamp(value, 0.3, 2.5);
  } else if (name === 'muted') {
    settings.muted = value === 'toggle' ? !settings.muted : Boolean(value);
    sound.unlock();
    sound.setMuted(settings.muted);
  } else if (name === 'fullscreen') {
    toggleFullscreen();
    return;
  }
  saveSettings();
  ui.setOptions(settings);
}

function toggleFullscreen() {
  const app = document.getElementById('app');
  try {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (app.requestFullscreen) app.requestFullscreen().catch(() => ui.toast('Full screen is not available here.'));
    else ui.toast('Full screen is not available here.');
  } catch {
    ui.toast('Full screen is not available here.');
  }
}

// ---- input ---------------------------------------------------------------------------

function onKey(code, event) {
  if (code === 'Escape') {
    if (game.mode === 'board') exitBoard();
    else if (game.mode === 'walk') pause();
    return;
  }
  if (game.mode !== 'walk' && game.mode !== 'board') return;

  if (code === 'KeyZ') return undo();
  if (event.ctrlKey || event.metaKey || event.altKey) return;

  if (code.startsWith('Digit')) {
    const n = Number(code.slice(5));
    if (n >= 1 && n <= CHALK_COLORS.length) pickChalk(n - 1);
    else if (n === 6) toggleEraser();
    return;
  }
  switch (code) {
    case 'KeyE':
      if (game.mode === 'walk') enterBoard();
      else exitBoard();
      break;
    case 'KeyQ':
      toggleEraser();
      break;
    case 'Tab':
      pickChalk(((game.tool.colorIndex ?? 0) + 1) % CHALK_COLORS.length);
      break;
    case 'KeyC':
      wipe();
      break;
    case 'KeyN':
      nextProblem();
      break;
    case 'KeyL':
      ui.toggleLesson();
      break;
    case 'KeyM':
      setOption('muted', 'toggle');
      ui.toast(settings.muted ? 'Sound off' : 'Sound on', 1200);
      break;
    case 'KeyF':
      toggleFullscreen();
      break;
    default:
  }
}

const LOOK_SPEED = { mouse: 0.0022, drag: 0.0042, touch: 0.0052 };

function onLook(dx, dy, source) {
  if (game.mode !== 'walk' || game.glide) return;
  let scale = LOOK_SPEED[source] * settings.sensitivity;
  // Steadier hand while the chalk is on the board.
  if (board.drawing) scale *= 0.55;
  player.look(-dx * scale, -dy * scale);
  // Remember the turn so the hand can trail a little behind it.
  game.turn.x += dx * scale;
  game.turn.y += dy * scale;
  if (game.chalkDown) sampleAim(performance.now());
}

function onButtons(buttons) {
  if (game.mode !== 'walk') return;
  game.heldEraser = buttons.secondary;
  game.chalkDown = buttons.primary || buttons.secondary;
  if (!game.chalkDown) endStroke();
  else {
    endStroke(); // switching between chalk and eraser mid-press starts afresh
    sampleAim(performance.now());
  }
}

function onLockChange(locked) {
  if (locked) {
    game.lockFailed = false;
  } else if (game.expectUnlock) {
    game.expectUnlock = false;
  } else if (game.mode === 'walk') {
    // The player pressed Esc (the browser releases the mouse itself).
    pause();
    return;
  }
  refreshUi();
}

function onLockError() {
  // Mouse capture was refused. Walking still works: drag to look instead.
  if (game.mode === 'walk' && !game.lockFailed) {
    game.lockFailed = true;
    ui.toast('Hold the mouse button and drag to look around.', 3500);
  }
  refreshUi();
}

function onBoardDown(x, y, erase) {
  if (game.mode !== 'board' || game.glide) return;
  sound.unlock();
  game.pointer.has = true;
  game.pointer.x = x;
  game.pointer.y = y;
  game.heldEraser = erase;
  game.chalkDown = true;
  sampleAim(performance.now());
}

function onBoardMove(x, y, drawing) {
  if (game.mode !== 'board') return;
  game.pointer.has = true;
  game.pointer.x = x;
  game.pointer.y = y;
  if (drawing && game.chalkDown) sampleAim(performance.now());
}

function onBoardUp() {
  game.chalkDown = false;
  game.heldEraser = false;
  endStroke();
}

// A second finger landed: the player meant to move the view, not to draw.
function onBoardCancel() {
  const info = board.strokeInfo();
  game.chalkDown = false;
  endStroke();
  // Take back the dot the first finger left behind.
  if (info && info.ms < 800 && info.metres < 0.05) board.undo();
}

function onBoardPan(dxPixels, dyPixels) {
  if (game.mode !== 'board' || game.glide) return;
  const metresPerPixel = (2 * game.view.d * Math.tan((camera.fov * DEG) / 2)) / canvas.clientHeight;
  game.view.x += dxPixels * metresPerPixel;
  game.view.y += dyPixels * metresPerPixel;
  clampView();
}

function onBoardZoom(factor) {
  if (game.mode !== 'board' || game.glide) return;
  game.view.d *= factor;
  clampView();
}

// ---- aiming and writing ------------------------------------------------------------------

const eye = new THREE.Vector3();
const gaze = new THREE.Vector3();
const hit = {};
const handTarget = new THREE.Vector3();
const INTO_BOARD = new THREE.Vector3(0, 0, 1);

// Works out what the chalk is pointing at and, if the player is pressing,
// continues the stroke there. Called on every input event (so fast
// handwriting keeps all its detail) and once per frame.
function sampleAim(time) {
  const aim = game.aim;
  aim.hit = false;
  aim.onBoard = false;

  if (game.mode === 'walk') {
    player.eye(eye);
    player.forward(gaze);
    if (board.raycast(eye, gaze, hit)) {
      aim.hit = true;
      aim.onBoard = hit.inside;
      aim.x = hit.x;
      aim.y = hit.y;
      aim.u = hit.u;
      aim.v = hit.v;
      aim.dist = hit.dist;
    }
    game.inReach = aim.onBoard && aim.dist <= PLAYER.reach && input.locked;
  } else if (game.mode === 'board' && game.pointer.has && !game.glide) {
    // The board view looks straight at the board, so the point under the
    // pointer follows directly from the view's position and field of view.
    const rect = canvas.getBoundingClientRect();
    const nx = ((game.pointer.x - rect.left) / rect.width) * 2 - 1;
    const ny = 1 - ((game.pointer.y - rect.top) / rect.height) * 2;
    const halfH = game.view.d * Math.tan((camera.fov * DEG) / 2);
    aim.hit = true;
    aim.x = game.view.x - nx * halfH * camera.aspect; // screen right is -X
    aim.y = game.view.y + ny * halfH;
    aim.u = BOARD.xMax - aim.x;
    aim.v = BOARD.yMax - aim.y;
    aim.dist = game.view.d;
    aim.nx = nx;
    aim.ny = ny;
    aim.onBoard = aim.x >= BOARD.xMin && aim.x <= BOARD.xMax && aim.y >= BOARD.yMin && aim.y <= BOARD.yMax;
    game.inReach = aim.onBoard;
  } else {
    game.inReach = false;
  }

  const canWrite = game.chalkDown && game.inReach && !game.glide;
  if (canWrite) {
    if (!board.drawing) {
      const tool = activeTool();
      board.beginStroke(tool, aim.u, aim.v, time);
      if (tool.kind === 'eraser') sound.thud();
      else sound.tap();
    } else {
      game.strokeMetres += board.strokeTo(aim.u, aim.v, time);
    }
  } else if (board.drawing) {
    board.endStroke();
  }
}

// ---- frame loop ---------------------------------------------------------------------------

let lastTime = 0;
let slowFrames = 0;
let hudKey = '';

function frame(time) {
  requestAnimationFrame(frame);
  const dt = clamp((time - lastTime) / 1000, 0, 0.05);
  const rawDt = (time - lastTime) / 1000;
  lastTime = time;
  if (document.hidden) return;

  update(dt, time);
  renderer.clear();
  renderer.render(scene, camera);
  if ((game.mode === 'walk' || game.mode === 'board') && !game.cutAt) hand.render(renderer, camera);

  adaptQuality(rawDt);
}

function update(dt, time) {
  const playing = game.mode === 'walk' || game.mode === 'board';

  if (game.mode === 'menu' || game.cutAt) {
    menuCamera(time);
    if (game.cutAt && time >= game.cutAt) {
      game.cutAt = 0;
      ui.fade(false);
    }
  }

  if (game.mode === 'walk' && !game.cutAt) {
    if (!game.glide) {
      const axis = input.axis();
      player.update(dt, axis.x, axis.y, input.hurry);
      game.walked += player.speed * dt;
    }
    player.applyTo(camera);
  } else if (game.mode === 'board') {
    if (!game.glide) slideAlongBoard(dt);
    setBoardCamera();
  }

  if (game.glide) {
    const glide = game.glide;
    glide.toPosition.copy(camera.position);
    glide.toQuaternion.copy(camera.quaternion);
    glide.t = Math.min(1, glide.t + dt / 0.42);
    const e = glide.t * glide.t * (3 - 2 * glide.t);
    camera.position.lerpVectors(glide.fromPosition, glide.toPosition, e);
    camera.quaternion.slerpQuaternions(glide.fromQuaternion, glide.toQuaternion, e);
    if (glide.t >= 1) game.glide = null;
  }
  camera.updateMatrixWorld(true);

  if (playing) {
    sampleAim(time);

    // Is the teacher close enough to step up to the board?
    const p = player.position;
    game.nearBoard =
      game.mode === 'walk' &&
      BOARD.z - p.z < 2.7 &&
      p.x > BOARD.xMin - 0.9 &&
      p.x < BOARD.xMax + 0.9 &&
      Math.cos(player.yaw) < -0.2; // roughly facing the front wall

    // The hand reaches for the board whenever the chalk could touch it.
    let target = null;
    if (game.inReach || (game.mode === 'board' && game.aim.hit && nearBoardEdge())) {
      handTarget.set(clamp(game.aim.x, BOARD.xMin, BOARD.xMax), clamp(game.aim.y, BOARD.yMin, BOARD.yMax), BOARD.z);
      target = handTarget;
    }
    const tool = activeTool();
    hand.setTool(tool.kind, tool.color);
    hand.update(dt, camera, {
      target,
      normal: INTO_BOARD,
      touching: board.drawing,
      motion: {
        bob: player.stride,
        moving: game.mode === 'walk' ? player.bob : 0,
        // 1.2 cm of trailing for each radian per second of turning
        lookX: clamp((game.turn.x / Math.max(dt, 0.004)) * 0.012, -0.05, 0.05),
        lookY: clamp((game.turn.y / Math.max(dt, 0.004)) * 0.012, -0.04, 0.04),
      },
    });
    game.turn.x = 0;
    game.turn.y = 0;

    // Chalk sound and dust follow how fast the chalk is moving.
    const speed = dt > 0 ? game.strokeMetres / dt : 0;
    const level = board.drawing ? clamp(speed / 1.4, 0, 1) : 0;
    game.scratch += (level - game.scratch) * (1 - Math.exp(-(level > game.scratch ? 30 : 14) * dt));
    if (game.scratch < 0.015) game.scratch = 0;
    sound.setScratch(tool.kind === 'eraser' ? 'eraser' : 'chalk', game.scratch);
    if (board.drawing && game.strokeMetres > 0) {
      dust.emit(handTarget, tool.kind === 'eraser' ? '#e9e6dc' : tool.color, game.strokeMetres, tool.kind === 'eraser');
    }
    // Distance is added up by sampleAim (also between frames); start afresh.
    game.strokeMetres = 0;
  }

  if (game.wipeArmedUntil && time > game.wipeArmedUntil) {
    game.wipeArmedUntil = 0;
    ui.armWipe(false);
  }

  dust.update(dt);
  board.update();
  updateHud(time);
}

// In board mode the hand follows the pointer a little way past the edge of
// the board before letting go.
function nearBoardEdge() {
  const a = game.aim;
  const m = 0.12;
  return a.x > BOARD.xMin - m && a.x < BOARD.xMax + m && a.y > BOARD.yMin - m && a.y < BOARD.yMax + m;
}

// Moving the view while standing at the board: keys, the on-screen arrows,
// and (while drawing) pushing the chalk towards the edge of the screen.
function slideAlongBoard(dt) {
  const axis = input.axis();
  let right = axis.x * 1.5 + game.pan * 1.5;
  let up = axis.y * 1.0;
  if (board.drawing && game.pointer.has && game.aim.hit) {
    const edge = (n) => (Math.abs(n) > 0.74 ? Math.sign(n) * ((Math.abs(n) - 0.74) / 0.26) : 0);
    right += edge(game.aim.nx) * 0.9;
    up += edge(game.aim.ny) * 0.5;
  }
  if (right === 0 && up === 0) return;
  game.view.x -= right * dt; // screen right is -X
  game.view.y += up * dt;
  clampView();
}

function updateHud(time) {
  const playing = game.mode === 'walk' || game.mode === 'board';
  const key = `${game.mode}|${input.touch}|${input.locked}|${game.nearBoard}|${game.inReach}|${game.aim.onBoard}`;
  if (key !== hudKey) {
    hudKey = key;
    refreshUi();
    ui.setAimingAtBoard(game.inReach && game.mode === 'walk', game.mode === 'board' && game.aim.onBoard);
  }
  if (!playing) {
    ui.setHint(null);
    return;
  }

  const fresh = time - game.modeSince < 9000;
  let hint = null;
  if (game.mode === 'walk') {
    if (input.locked) {
      if (game.inReach) hint = 'Hold <kbd>click</kbd> to write · <kbd>E</kbd> for a close-up';
      // First things first: a newcomer learns to walk before anything else.
      else if (game.walked < 1.5 && fresh) hint = '<kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> to walk · move the mouse to look';
      else if (game.nearBoard) hint = '<kbd>E</kbd> Step up to the board';
    } else if (!input.touch && fresh && !game.nearBoard) {
      hint = 'Click the room to look with the mouse · <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> to walk';
    }
  } else if (fresh && !board.drawing) {
    hint = input.touch
      ? 'One finger writes · two fingers slide and zoom'
      : 'Draw with the mouse · <kbd>A</kbd> <kbd>D</kbd> slide along the board · scroll to zoom';
  }
  ui.setHint(hint);
}

// ---- display ---------------------------------------------------------------------------

function resize() {
  const app = document.getElementById('app');
  const width = Math.max(1, app.clientWidth);
  const height = Math.max(1, app.clientHeight);
  renderer.setPixelRatio(quality.pixelRatio);
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  // Tall, narrow screens get a wider vertical view so the room doesn't feel
  // like it is being watched through a letterbox.
  camera.fov = camera.aspect >= 1.3 ? 68 : 68 + clamp((1.3 - camera.aspect) / 0.8, 0, 1) * 16;
  camera.updateProjectionMatrix();
  if (game.mode === 'board') clampView();
}

// If the device can't keep up, render at a lower resolution rather than stutter.
function adaptQuality(dt) {
  if (game.mode !== 'walk' && game.mode !== 'board') return;
  if (dt > 1 / 34 && dt < 0.25) slowFrames += 1;
  else slowFrames = Math.max(0, slowFrames - 2);
  if (slowFrames > 45 && quality.pixelRatio > 0.75) {
    slowFrames = 0;
    quality.pixelRatio = Math.max(0.75, quality.pixelRatio - 0.25);
    resize();
  }
}

// A handle for poking at the game from the browser console (and for tests).
window.mathClass = {
  game,
  settings,
  sound,
  get player() {
    return player;
  },
  get board() {
    return board;
  },
  get hand() {
    return hand;
  },
  get world() {
    return world;
  },
  get input() {
    return input;
  },
  camera,
  scene,
  renderer,
  startClass,
  enterBoard,
  exitBoard,
  pause,
  resume,
};
