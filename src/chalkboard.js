// The writable chalkboard.
//
// A transparent layer sits a millimetre in front of the model's slate. The
// layer is made of a few canvas tiles (so that only the tile being written on
// is re-uploaded to the GPU). The canvases store *how much* chalk is at each
// spot; the material then breaks that up against a fine grain texture, the
// way real chalk only catches on the high points of a board. Light strokes
// come out speckled, firm ones solid, and a single pass of the eraser leaves
// a faint ghost behind.

import * as THREE from './three.js';
import { BOARD } from './config.js';

const TILE_COLS = 4;
const TILE_ROWS = 2;
const GAP = 0.0015; // metres the chalk layer floats in front of the slate
const TOOTH_SIZE = 256; // grain texture resolution
const TOOTH_TEXEL = 0.0016; // metres of board covered by one grain texel
const MAX_UNDO_STROKES = 16;
const MAX_UNDO_TILES = 28; // bounds the memory used by undo snapshots

export const CHALK_WIDTH = 0.016; // metres
export const ERASER_WIDTH = 0.12;

export class Chalkboard {
  constructor({ scene, renderer, pixelsPerMetre = 800 }) {
    this.ppm = pixelsPerMetre;
    this.widthPx = Math.round(BOARD.width * this.ppm);
    this.heightPx = Math.round(BOARD.height * this.ppm);
    this.tiles = [];
    this.stroke = null;
    this.history = [];
    this.spare = []; // recycled snapshot canvases
    this.stamps = new Map();
    // Called when anything is drawn or removed, with what happened: 'chalk'
    // or 'erase' (a finished stroke), 'wipe' or 'undo'.
    this.onChange = null;

    const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    this.tooth = makeToothTexture(anisotropy);

    const tileW = Math.ceil(this.widthPx / TILE_COLS);
    const tileH = Math.ceil(this.heightPx / TILE_ROWS);
    this.group = new THREE.Group();
    this.group.name = 'chalk-layer';

    for (let row = 0; row < TILE_ROWS; row++) {
      for (let col = 0; col < TILE_COLS; col++) {
        const x0 = col * tileW;
        const y0 = row * tileH;
        const w = Math.min(tileW, this.widthPx - x0);
        const h = Math.min(tileH, this.heightPx - y0);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');

        const texture = new THREE.CanvasTexture(canvas);
        // The canvas holds premultiplied colour; upload it untouched and let
        // the shader sort it out (this keeps soft edges free of dark fringes).
        texture.premultiplyAlpha = true;
        texture.colorSpace = THREE.NoColorSpace;
        texture.anisotropy = anisotropy;
        texture.generateMipmaps = true;
        texture.minFilter = THREE.LinearMipmapLinearFilter;
        texture.magFilter = THREE.LinearFilter;

        const geometry = new THREE.PlaneGeometry(w / this.ppm, h / this.ppm);
        // Board-space position of every corner (metres from the top-left of
        // the slate), used to look up the grain.
        const uv = geometry.attributes.uv;
        const boardPos = new Float32Array(uv.count * 2);
        for (let i = 0; i < uv.count; i++) {
          boardPos[i * 2] = (x0 + uv.getX(i) * w) / this.ppm;
          boardPos[i * 2 + 1] = (y0 + (1 - uv.getY(i)) * h) / this.ppm;
        }
        geometry.setAttribute('boardPos', new THREE.BufferAttribute(boardPos, 2));

        const mesh = new THREE.Mesh(geometry, makeChalkMaterial(texture, this.tooth));
        mesh.position.set(
          BOARD.xMax - (x0 + w / 2) / this.ppm,
          BOARD.yMax - (y0 + h / 2) / this.ppm,
          BOARD.z - GAP,
        );
        mesh.rotation.y = Math.PI; // face into the room
        mesh.renderOrder = 1;
        mesh.receiveShadow = true;
        this.group.add(mesh);

        this.tiles.push({ x0, y0, w, h, canvas, ctx, texture, mesh, dirty: false });
      }
    }
    scene.add(this.group);
  }

  // ---- aiming -----------------------------------------------------------------

  // Where a ray meets the plane of the slate. `out.inside` says whether that
  // point is on the writable area; u/v are metres from its top-left corner
  // as seen from the room.
  raycast(origin, direction, out = {}) {
    if (direction.z <= 1e-6) return null;
    const t = (BOARD.z - origin.z) / direction.z;
    if (t <= 0) return null;
    const x = origin.x + direction.x * t;
    const y = origin.y + direction.y * t;
    out.x = x;
    out.y = y;
    out.z = BOARD.z;
    out.dist = t;
    out.u = BOARD.xMax - x;
    out.v = BOARD.yMax - y;
    out.inside = x >= BOARD.xMin && x <= BOARD.xMax && y >= BOARD.yMin && y <= BOARD.yMax;
    return out;
  }

  // ---- drawing ----------------------------------------------------------------

  // tool: { kind: 'chalk', color: '#rrggbb' } or { kind: 'eraser' }
  beginStroke(tool, u, v, time = performance.now()) {
    if (this.stroke) this.endStroke();
    const x = u * this.ppm;
    const y = v * this.ppm;
    const eraser = tool.kind === 'eraser';
    const width = (eraser ? ERASER_WIDTH : CHALK_WIDTH * (0.94 + Math.random() * 0.12)) * this.ppm;
    this.stroke = {
      eraser,
      stamp: this.#stamp(eraser ? '#ffffff' : tool.color, width, eraser ? 0.35 : 0.5),
      width,
      spacing: Math.max(1, width * (eraser ? 0.14 : 0.17)),
      carry: 0,
      lastX: x,
      lastY: y,
      midX: x,
      midY: y,
      lastTime: time,
      speed: 0,
      length: 0,
      startTime: time,
      snapshot: new Map(),
    };
    this.history.push(this.stroke.snapshot);
    this.#trimHistory();

    // Touching the board always leaves a mark, even without moving.
    const dabs = eraser ? 3 : 4;
    for (let i = 0; i < dabs; i++) this.#dab(x, y);
  }

  strokeTo(u, v, time = performance.now()) {
    const s = this.stroke;
    if (!s) return 0;
    const x = u * this.ppm;
    const y = v * this.ppm;
    const dist = Math.hypot(x - s.lastX, y - s.lastY);
    if (dist < 0.6) return 0;

    const dt = Math.max(1, time - s.lastTime) / 1000;
    const speed = dist / this.ppm / dt; // metres per second
    s.speed += (speed - s.speed) * 0.35;

    // Smooth the path: curve from the last midpoint to the new midpoint,
    // bending around the previous sample.
    const midX = (s.lastX + x) / 2;
    const midY = (s.lastY + y) / 2;
    this.#curve(s.midX, s.midY, s.lastX, s.lastY, midX, midY);
    s.midX = midX;
    s.midY = midY;
    s.lastX = x;
    s.lastY = y;
    s.lastTime = time;
    s.length += dist;
    return dist / this.ppm;
  }

  endStroke() {
    const s = this.stroke;
    if (!s) return;
    this.#curve(s.midX, s.midY, s.lastX, s.lastY, s.lastX, s.lastY);
    this.stroke = null;
    if (this.onChange) this.onChange(s.eraser ? 'erase' : 'chalk');
  }

  get drawing() {
    return this.stroke !== null;
  }

  // How long the current stroke has lasted and how far it has travelled.
  strokeInfo(time = performance.now()) {
    const s = this.stroke;
    return s ? { ms: time - s.startTime, metres: s.length / this.ppm } : null;
  }

  // Wipes the whole board clean (as with a wet cloth). Can be undone.
  clear() {
    if (this.stroke) this.endStroke();
    const snapshot = new Map();
    for (const tile of this.tiles) snapshot.set(tile, this.#copy(tile));
    this.history.push(snapshot);
    this.#trimHistory();
    for (const tile of this.tiles) {
      tile.ctx.clearRect(0, 0, tile.w, tile.h);
      tile.dirty = true;
    }
    if (this.onChange) this.onChange('wipe');
  }

  // Takes back the most recent stroke (or wipe). Returns false if there is
  // nothing left to undo.
  undo() {
    if (this.stroke) this.endStroke();
    let snapshot = this.history.pop();
    // Strokes that never touched the board leave empty entries; skip them.
    while (snapshot && snapshot.size === 0) snapshot = this.history.pop();
    if (!snapshot) return false;
    for (const [tile, copy] of snapshot) {
      tile.ctx.save();
      tile.ctx.globalCompositeOperation = 'copy';
      tile.ctx.globalAlpha = 1;
      tile.ctx.drawImage(copy, 0, 0);
      tile.ctx.restore();
      tile.dirty = true;
      this.spare.push(copy);
    }
    if (this.onChange) this.onChange('undo');
    return true;
  }

  get canUndo() {
    return this.history.some((snapshot) => snapshot.size > 0);
  }

  // Sends changed tiles to the GPU. Call once per frame.
  update() {
    for (const tile of this.tiles) {
      if (tile.dirty) {
        tile.texture.needsUpdate = true;
        tile.dirty = false;
      }
    }
  }

  // Writes a line of text straight onto the board (used for the date in the
  // corner). `u`/`v` locate the right-hand end of the text's baseline.
  writeText(text, u, v, { size = 0.09, color = '#f4f1e8', font = 'cursive', strength = 0.8 } = {}) {
    const px = size * this.ppm;
    for (const tile of this.tiles) {
      const ctx = tile.ctx;
      ctx.save();
      ctx.font = `${px}px ${font}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = color;
      ctx.globalAlpha = strength;
      // A soft edge reads as chalk once the grain is applied.
      ctx.shadowColor = color;
      ctx.shadowBlur = px * 0.05;
      ctx.fillText(text, u * this.ppm - tile.x0, v * this.ppm - tile.y0);
      ctx.restore();
      tile.dirty = true;
    }
  }

  // Fraction of the board covered by chalk (0..1). Slow; for tests.
  coverage() {
    let sum = 0;
    for (const tile of this.tiles) {
      const data = tile.ctx.getImageData(0, 0, tile.w, tile.h).data;
      for (let i = 3; i < data.length; i += 4) sum += data[i];
    }
    return sum / 255 / (this.widthPx * this.heightPx);
  }

  // ---- internals ----------------------------------------------------------------

  #curve(x0, y0, cx, cy, x1, y1) {
    const s = this.stroke;
    const approx = Math.hypot(cx - x0, cy - y0) + Math.hypot(x1 - cx, y1 - cy);
    if (approx < 0.01) return;
    const steps = Math.max(1, Math.ceil(approx / Math.max(1, s.spacing * 0.5)));
    let px = x0;
    let py = y0;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const a = (1 - t) * (1 - t);
      const b = 2 * (1 - t) * t;
      const c = t * t;
      const x = a * x0 + b * cx + c * x1;
      const y = a * y0 + b * cy + c * y1;
      let seg = Math.hypot(x - px, y - py);
      // Walk along this little segment, leaving a dab every `spacing` pixels.
      while (s.carry + seg >= s.spacing) {
        const f = (s.spacing - s.carry) / seg;
        px += (x - px) * f;
        py += (y - py) * f;
        seg = Math.hypot(x - px, y - py);
        s.carry = 0;
        this.#dab(px, py);
      }
      s.carry += seg;
      px = x;
      py = y;
    }
  }

  #dab(x, y) {
    const s = this.stroke;
    const half = s.stamp.width / 2;
    let flow;
    if (s.eraser) {
      flow = 0.42;
    } else {
      // Quick strokes are lighter and break up; slow ones lay chalk on thick.
      const quick = Math.min(1, s.speed / 3.2);
      flow = (0.46 - 0.24 * quick) * (0.82 + Math.random() * 0.36);
      // Chalk skips a little as it drags across the board.
      x += (Math.random() - 0.5) * 0.7;
      y += (Math.random() - 0.5) * 0.7;
    }
    for (const tile of this.tiles) {
      const tx = x - tile.x0;
      const ty = y - tile.y0;
      if (tx + half < 0 || ty + half < 0 || tx - half > tile.w || ty - half > tile.h) continue;
      if (!s.snapshot.has(tile)) s.snapshot.set(tile, this.#copy(tile));
      const ctx = tile.ctx;
      ctx.globalCompositeOperation = s.eraser ? 'destination-out' : 'source-over';
      ctx.globalAlpha = flow;
      ctx.drawImage(s.stamp, tx - half, ty - half);
      tile.dirty = true;
    }
  }

  // A soft round dab of the given colour, cached per colour and size.
  #stamp(color, width, core) {
    const size = Math.max(3, Math.ceil(width) + 2);
    const key = `${color}|${size}|${core}`;
    let stamp = this.stamps.get(key);
    if (stamp) return stamp;
    stamp = document.createElement('canvas');
    stamp.width = size;
    stamp.height = size;
    const ctx = stamp.getContext('2d');
    const c = size / 2;
    const { r, g, b } = hexToRgb(color);
    const gradient = ctx.createRadialGradient(c, c, 0, c, c, width / 2);
    gradient.addColorStop(0, `rgba(${r},${g},${b},1)`);
    gradient.addColorStop(core, `rgba(${r},${g},${b},0.92)`);
    gradient.addColorStop(1, `rgba(${r},${g},${b},0)`);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
    this.stamps.set(key, stamp);
    return stamp;
  }

  #copy(tile) {
    const copy = this.spare.pop() || document.createElement('canvas');
    if (copy.width !== tile.w || copy.height !== tile.h) {
      copy.width = tile.w;
      copy.height = tile.h;
    }
    const ctx = copy.getContext('2d');
    ctx.globalCompositeOperation = 'copy';
    ctx.drawImage(tile.canvas, 0, 0);
    return copy;
  }

  #trimHistory() {
    const count = () => this.history.reduce((n, snapshot) => n + snapshot.size, 0);
    while (this.history.length > MAX_UNDO_STROKES || (this.history.length > 1 && count() > MAX_UNDO_TILES)) {
      const dropped = this.history.shift();
      for (const copy of dropped.values()) this.spare.push(copy);
    }
    // Keep only a few spare canvases around.
    this.spare.length = Math.min(this.spare.length, 6);
  }
}

// ---- material ---------------------------------------------------------------------

const CHALK_FRAGMENT = /* glsl */ `
#ifdef USE_MAP
  vec4 chalkTexel = texture2D( map, vMapUv );
  float chalkAmount = chalkTexel.a;
  // Undo the canvas's premultiplication, then convert sRGB to linear light.
  vec3 chalkColor = chalkAmount > 0.001 ? clamp( chalkTexel.rgb / chalkAmount, 0.0, 1.0 ) : vec3( 1.0 );
  chalkColor = pow( chalkColor, vec3( 2.2 ) );
  // Chalk only sticks where the board's grain is high enough for the amount
  // of chalk pressed onto it.
  vec2 toothUv = vBoardPos * uToothScale;
  float tooth = texture2D( uTooth, toothUv ).r;
  float fine = texture2D( uTooth, toothUv * 2.3 + vec2( 0.37, 0.11 ) ).r;
  float grain = mix( tooth, fine, 0.35 );
  float cover = smoothstep( grain * 0.82, grain * 0.82 + 0.24, chalkAmount ) * ( 0.86 + 0.14 * fine );
  // From across the room the grain is smaller than a pixel. There the chalk
  // should simply fade with the amount, otherwise thin lines would vanish.
  vec2 grainPerPixel = fwidth( toothUv ) * uToothSize;
  float distant = smoothstep( 0.8, 2.4, max( grainPerPixel.x, grainPerPixel.y ) );
  cover = mix( cover, min( 1.0, chalkAmount * 1.2 ), distant );
  diffuseColor.rgb *= chalkColor;
  diffuseColor.a *= cover;
  // Chalk is powdery and bright: give it some lift so writing stays
  // readable from the back of the room.
  totalEmissiveRadiance += chalkColor * 0.32;
#endif
`;

function makeChalkMaterial(map, tooth) {
  const material = new THREE.MeshStandardMaterial({
    map,
    transparent: true,
    depthWrite: false,
    roughness: 1,
    metalness: 0,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTooth = { value: tooth };
    shader.uniforms.uToothScale = { value: 1 / (TOOTH_SIZE * TOOTH_TEXEL) };
    shader.uniforms.uToothSize = { value: TOOTH_SIZE };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 boardPos;\nvarying vec2 vBoardPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBoardPos = boardPos;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nuniform sampler2D uTooth;\nuniform float uToothScale;\nuniform float uToothSize;\nvarying vec2 vBoardPos;',
      )
      .replace('#include <map_fragment>', CHALK_FRAGMENT);
  };
  material.customProgramCacheKey = () => 'chalk-layer-2';
  return material;
}

// Tileable noise standing in for the microscopic roughness of the slate.
function makeToothTexture(anisotropy) {
  const n = TOOTH_SIZE;
  const white = new Float32Array(n * n);
  for (let i = 0; i < white.length; i++) white[i] = Math.random();

  // Blend sharp grain with a slightly blurred copy so the grain clumps a bit.
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let blur = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          blur += white[((y + dy + n) % n) * n + ((x + dx + n) % n)];
        }
      }
      blur /= 9;
      // Stretch the blurred part back out to cover the full 0..1 range.
      const soft = Math.min(1, Math.max(0, (blur - 0.5) * 2.6 + 0.5));
      const value = white[y * n + x] * 0.6 + soft * 0.4;
      const o = (y * n + x) * 4;
      data[o] = data[o + 1] = data[o + 2] = Math.round(value * 255);
      data[o + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = anisotropy;
  texture.colorSpace = THREE.NoColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function hexToRgb(hex) {
  const n = parseInt(hex.replace('#', ''), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
