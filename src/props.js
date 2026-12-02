// The school things each student carries: a backpack, a notebook, a pencil
// case and a pencil.
//
// Everything is built here from simple shapes, coloured per student and
// cheap to draw (one or two draw calls each). The notebook lies open on the
// desk; its pages are a canvas that the student writes on letter by letter,
// in their own handwriting, and it reports where the pencil tip is so the
// student's hand can follow it.
//
// Units are metres. Unless said otherwise an object lies flat with +y up
// and +z away from the student (towards the board, the way the students
// face), which puts the student's right hand towards -x.

import * as THREE from './three.js';

const HAND_FONT = '"Patrick Hand", "Segoe Print", "Bradley Hand", cursive';

// ---- small helpers ----------------------------------------------------------------------

// A seeded random source, so a student's handwriting stays the same.
export function seeded(seed) {
  let x = (seed * 2654435761) >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

// Joins geometries (each painted one colour) into one non-indexed geometry
// with vertex colours, so a whole object is a single draw call.
function build(parts) {
  const pos = [];
  const nor = [];
  const col = [];
  const c = new THREE.Color();
  for (const { geometry, color, matrix } of parts) {
    let g = geometry.index ? geometry.toNonIndexed() : geometry;
    if (matrix) g.applyMatrix4(matrix);
    if (!g.attributes.normal) g.computeVertexNormals();
    c.set(color);
    const p = g.attributes.position;
    const n = g.attributes.normal;
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      nor.push(n.getX(i), n.getY(i), n.getZ(i));
      col.push(c.r, c.g, c.b);
    }
    if (g !== geometry) g.dispose();
    geometry.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  out.computeBoundingSphere();
  return out;
}

const M = () => new THREE.Matrix4();
const shade = (hex, k) => new THREE.Color(hex).multiplyScalar(k);

// One material for every vertex-coloured prop: they differ only in colours.
let paintedMaterial = null;
function painted() {
  if (!paintedMaterial) paintedMaterial = new THREE.MeshLambertMaterial({ vertexColors: true });
  return paintedMaterial;
}

// A rounded rectangle outline (in x/y), for extruding.
function roundedRect(w, h, r) {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

// A soft box: a rounded rectangle (w by h, in x/y) extruded d deep along z,
// centred on the origin, with rounded edges.
function softBox(w, h, d, r, bevel) {
  const g = new THREE.ExtrudeGeometry(roundedRect(w - 2 * bevel, h - 2 * bevel, Math.max(0.001, r - bevel)), {
    depth: Math.max(0.001, d - 2 * bevel),
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 2,
    curveSegments: 4,
  });
  g.translate(0, 0, -(d - 2 * bevel) / 2);
  return g;
}

// ---- pencil -----------------------------------------------------------------------------

// A hexagonal pencil, 17 cm long, with its tip at the origin and the rest of
// it along +y.
export function makePencil(color = '#f2c230') {
  const r = 0.0036;
  const parts = [
    { geometry: new THREE.CylinderGeometry(r, r, 0.14, 6), color, matrix: M().makeTranslation(0, 0.018 + 0.07, 0) },
    { geometry: new THREE.CylinderGeometry(0.0011, r, 0.015, 6), color: '#e3c08f', matrix: M().makeTranslation(0, 0.003 + 0.0075, 0) },
    { geometry: new THREE.CylinderGeometry(0, 0.0011, 0.003, 6), color: '#333338', matrix: M().makeTranslation(0, 0.0015, 0) },
    { geometry: new THREE.CylinderGeometry(r * 1.06, r * 1.06, 0.008, 8), color: '#b9bcc2', matrix: M().makeTranslation(0, 0.158 + 0.004, 0) },
    { geometry: new THREE.CylinderGeometry(r, r * 0.95, 0.008, 8), color: '#ef8f9f', matrix: M().makeTranslation(0, 0.166 + 0.004, 0) },
  ];
  const mesh = new THREE.Mesh(build(parts), painted());
  mesh.name = 'pencil';
  return mesh;
}

// ---- glasses ----------------------------------------------------------------------------

// A pair of round glasses (frames only), centred on the bridge, looking
// along +z, sized for an average head (scale to fit).
export function makeGlasses(color = '#26262b') {
  const parts = [];
  for (const side of [-1, 1]) {
    parts.push({ geometry: new THREE.TorusGeometry(0.0185, 0.0014, 5, 22), color, matrix: M().makeTranslation(side * 0.031, 0, 0) });
    // The arm, back to the ear.
    parts.push({ geometry: new THREE.BoxGeometry(0.0022, 0.0026, 0.1), color, matrix: M().makeTranslation(side * 0.0505, 0.004, -0.05) });
  }
  parts.push({ geometry: new THREE.BoxGeometry(0.0255, 0.0022, 0.0022), color, matrix: M().makeTranslation(0, 0.006, 0) });
  const mesh = new THREE.Mesh(build(parts), painted());
  mesh.name = 'glasses';
  return mesh;
}

// ---- pencil case -----------------------------------------------------------------------

// A soft zip-up pencil case lying on the desk, 21 cm long, centred over the
// origin (which is on the desk).
export function makePencilCase(color = '#5d7fc4') {
  const body = new THREE.CapsuleGeometry(0.03, 0.15, 4, 10);
  const lay = M().makeRotationZ(Math.PI / 2).premultiply(M().makeScale(1, 0.78, 0.9)).premultiply(M().makeTranslation(0, 0.0235, 0));
  const zip = new THREE.BoxGeometry(0.17, 0.003, 0.006);
  const pull = new THREE.BoxGeometry(0.008, 0.004, 0.016);
  const mesh = new THREE.Mesh(
    build([
      { geometry: body, color, matrix: lay },
      { geometry: zip, color: shade(color, 0.45), matrix: M().makeTranslation(0, 0.047, 0) },
      { geometry: pull, color: '#c9ccd2', matrix: M().makeTranslation(0.08, 0.048, 0.006) },
    ]),
    painted(),
  );
  mesh.name = 'pencilCase';
  return mesh;
}

// ---- backpack --------------------------------------------------------------------------

// Kenney's "modern backpack" (CC0), once loaded: its pieces, each with the
// name of the colour it had, lined up the way makeBackpack wants them.
let bagParts = null;

export function useBackpackModel(scene) {
  scene.updateMatrixWorld(true);
  const parts = [];
  const box = new THREE.Box3();
  scene.traverse((o) => {
    if (!o.isMesh) return;
    const geometry = o.geometry.clone().applyMatrix4(o.matrixWorld);
    geometry.computeBoundingBox();
    box.union(geometry.boundingBox);
    parts.push({ geometry, role: o.material.name });
  });
  if (!parts.length) return;
  // Its plain back panel faces +z and its pockets -z already: put the top of
  // the back panel at the origin, at a school-bag size (34 cm tall).
  const fit = new THREE.Matrix4().makeScale(0.85, 0.85, 0.85).multiply(new THREE.Matrix4().makeTranslation(-(box.min.x + box.max.x) / 2, -box.max.y, -box.max.z));
  for (const p of parts) p.geometry.applyMatrix4(fit);
  bagParts = parts;
}

// A school backpack. Its origin is the top of the back panel (the side that
// rests against the wearer's back), which faces +z; the bag hangs down (-y)
// and sticks out backwards (-z). `worn` is the pair of shoulder straps seen
// while it is on someone's back, `loose` the straps lying flat when it
// isn't: show one or the other with `wear(on)`.
export function makeBackpack(color = '#2f3d63', accent = '#d9d4c7') {
  const W = 0.29;
  const H = 0.38;
  const D = 0.14;
  const dark = shade(color, 0.6);
  const body = softBox(W, H, D, 0.06, 0.018);
  const pocket = softBox(0.22, 0.15, 0.05, 0.04, 0.012);
  const handle = new THREE.TorusGeometry(0.03, 0.006, 4, 10, Math.PI);
  const zip = new THREE.TorusGeometry(W * 0.42, 0.003, 3, 16, Math.PI);
  const zip2 = new THREE.BoxGeometry(0.18, 0.004, 0.004);
  const patch = new THREE.BoxGeometry(0.06, 0.035, 0.004);
  const group = new THREE.Group();
  group.name = 'backpack';
  // Kenney's bag if it loaded (coloured for this student), else a simple
  // one made here.
  const colours = { 'Blue 2': color, 'Blue 3': shade(color, 0.62), 'Brown 1': '#3a302b', 'Brown 2': '#2b2420', 'Steel 1': '#b9bdc5' };
  const main = new THREE.Mesh(
    bagParts
      ? build(bagParts.map((p) => ({ geometry: p.geometry.clone(), color: colours[p.role] || accent })))
      : build([
          { geometry: body, color, matrix: M().makeTranslation(0, -H / 2, -D / 2) },
          { geometry: pocket, color: shade(color, 0.85), matrix: M().makeTranslation(0, -H * 0.66, -D - 0.018) },
          { geometry: handle, color: dark, matrix: M().makeTranslation(0, 0.0, -D * 0.4) },
          { geometry: zip, color: dark, matrix: M().makeRotationY(Math.PI / 2).premultiply(M().makeScale(1, 0.85, 0.55)).premultiply(M().makeTranslation(0, -H * 0.42, -D * 0.5)) },
          { geometry: zip2, color: dark, matrix: M().makeTranslation(0, -H * 0.66 + 0.06, -D - 0.044) },
          { geometry: patch, color: accent, matrix: M().makeTranslation(0, -H * 0.4, -D - 0.002) },
        ]),
    painted(),
  );
  if (bagParts) {
    // (The shapes made for the simple bag aren't needed.)
    for (const g of [body, pocket, handle, zip, zip2, patch]) g.dispose();
  }
  main.castShadow = true;
  main.receiveShadow = true;
  group.add(main);

  // Straps over the shoulders (worn): from the top of the back panel forward
  // over each shoulder and down to under the arm.
  const strap = (side) => {
    const path = new THREE.CatmullRomCurve3(
      [[0.07, -0.01, -0.005], [0.09, 0.045, 0.08], [0.095, 0.01, 0.2], [0.085, -0.12, 0.235], [0.1, -0.24, 0.19], [0.12, -0.28, 0.03]].map(([x, y, z]) => new THREE.Vector3(side * x, y, z)),
    );
    return new THREE.TubeGeometry(path, 16, 0.009, 5, false);
  };
  const worn = new THREE.Mesh(build([
    { geometry: strap(-1), color: dark },
    { geometry: strap(1), color: dark },
  ]), painted());
  worn.name = 'straps';
  // Loose: the same straps lying flat against the back panel.
  const flat = (side) => new THREE.BoxGeometry(0.032, 0.3, 0.008).translate(side * 0.08, -0.18, 0.004);
  const loose = new THREE.Mesh(build([
    { geometry: flat(-1), color: dark },
    { geometry: flat(1), color: dark },
  ]), painted());
  loose.name = 'looseStraps';
  group.add(worn, loose);
  group.userData.size = { w: W, h: H, d: D };
  group.wear = (on) => {
    worn.visible = on;
    loose.visible = !on;
  };
  group.wear(true);
  return group;
}

// ---- notebook ---------------------------------------------------------------------------

// An A4 exercise book, open: big, clear handwriting, so the teacher can
// read it standing by the desk. The page is laid out on a 1024-wide canvas
// (drawn smaller on slower devices: see `scale`).
const NB_W = 0.42; // the open spread
const NB_H = 0.3;
const CANVAS_W = 1024;
const CANVAS_H = 731;
const LINE = 66; // ruled line spacing, in canvas pixels
const TOP = 100; // first ruled line
const MARGIN = 58; // left margin of each page
const PAGE_X = [MARGIN + 8, CANVAS_W / 2 + MARGIN + 8]; // where writing starts on each page
const PAGE_END = [CANVAS_W / 2 - 30, CANVAS_W - 26];
const LINES = Math.floor((CANVAS_H - TOP - 12) / LINE) + 1;
const _target = new THREE.Vector3();

// Height of the page surface above the cover at u (0..1 across the spread):
// the pages rise from the outer edges and dip into the spine.
function pageLift(u) {
  const d = Math.abs(u - 0.5) * 2; // 0 at the spine, 1 at the outer edges
  const hump = Math.sin(Math.PI * Math.min(1, 0.25 + d * 0.75)) * 0.003;
  const spine = d < 0.07 ? (1 - d / 0.07) * 0.003 : 0;
  return 0.0045 + hump - spine;
}

// An open exercise book. `object` lies on the desk with its origin at the
// middle of the spine, on the desk surface. Write in it with write(),
// newLine() and strike(); update(dt) does the writing, a little at a time,
// and leaves the pencil tip (in the notebook's own space) in `tip`, with
// `penDown` true while it is touching the paper. New writing reaches the
// screen when upload() is called (`changed` says there is some): the owner
// decides how often, since each upload sends the whole page image.
export class Notebook {
  constructor({ cover = '#3f7d5c', seed = 1, hand = {}, scale = 1 } = {}) {
    const rnd = seeded(seed);
    this.rnd = rnd;
    // Everyone writes a little differently.
    this.hand = {
      size: hand.size ?? 52 + rnd() * 10,
      slant: hand.slant ?? -0.25 + rnd() * 0.35,
      wobble: hand.wobble ?? 1.2 + rnd() * 3.2,
      spacing: hand.spacing ?? rnd() * 4,
      speed: hand.speed ?? 7 + rnd() * 6, // letters a second
      ink: hand.ink ?? (rnd() < 0.8 ? '#3d3f47' : '#26408f'),
    };
    this.canvas = document.createElement('canvas');
    this.canvas.width = Math.round(CANVAS_W * scale);
    this.canvas.height = Math.round(CANVAS_H * scale);
    this.ctx = this.canvas.getContext('2d');
    this.ctx.setTransform(scale, 0, 0, scale, 0, 0); // draw in page units whatever the resolution
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;
    this.#blankPage();

    this.object = new THREE.Group();
    this.object.name = 'notebook';
    const pages = new THREE.Mesh(this.#pagesGeometry(), new THREE.MeshLambertMaterial({ map: this.texture }));
    pages.receiveShadow = true;
    const edges = new THREE.Mesh(this.#edgesGeometry(cover), painted());
    edges.receiveShadow = true;
    this.object.add(pages, edges);

    this.cursor = { page: 0, line: 0, x: PAGE_X[0] };
    this.jobs = [];
    this.job = null;
    this.tip = new THREE.Vector3(-0.08, 0.02, -0.05); // resting above the right-hand page
    this.penDown = false;
    this.lastWritten = null; // canvas extents of the last piece of writing
    this.changed = false; // written on since the last upload
    this.age = 0; // seconds since the last upload
  }

  // Sends the page as it is now to the graphics card.
  upload() {
    this.texture.needsUpdate = true;
    this.changed = false;
    this.age = 0;
  }

  // Queues `text` to be written where the cursor is, a word at a time (a
  // word that would not fit goes on the next line).
  write(text) {
    for (const word of String(text).match(/\S+\s*|\s+/g) || []) this.jobs.push({ kind: 'text', text: word });
  }

  newLine() {
    this.jobs.push({ kind: 'line' });
  }

  // On to a new line, unless already at the start of one.
  freshLine() {
    this.jobs.push({ kind: 'freshLine' });
  }

  // Crosses out the last thing written.
  strike() {
    this.jobs.push({ kind: 'strike' });
  }

  get busy() {
    return this.job !== null || this.jobs.length > 0;
  }

  // Does the writing, `dt` seconds at a time. Each call starts at most one
  // new word, so the owner sees the gaps between words (to look up at the
  // board, say).
  update(dt) {
    let left = dt;
    let started = false;
    while (left > 0) {
      if (!this.job) {
        if (started || !this.jobs.length) {
          this.penDown = false;
          break;
        }
        started = true;
        this.job = this.#start(this.jobs.shift());
        if (!this.job) continue;
      }
      left = this.#advance(this.job, left);
    }
    this.age += dt;
  }

  // The pencil tip in world space.
  tipWorld(target) {
    return this.object.localToWorld(target.copy(this.tip));
  }

  dispose() {
    this.texture.dispose();
    for (const o of this.object.children) {
      o.geometry.dispose();
      if (o.material !== paintedMaterial) o.material.dispose();
    }
  }

  // ---- internals ----------------------------------------------------------------------

  // Turns a queued job into something to step through: a list of strokes
  // (letters or lines) the tip moves along, after a short move to the start.
  #start(job) {
    const h = this.hand;
    const ctx = this.ctx;
    ctx.font = `${h.size}px ${HAND_FONT}`;
    if (job.kind === 'line') {
      this.#nextLine();
      return null;
    }
    if (job.kind === 'freshLine') {
      if (this.cursor.x > PAGE_X[this.cursor.page] + 1) this.#nextLine();
      return null;
    }
    if (job.kind === 'strike') {
      const w = this.lastWritten;
      if (!w) return null;
      return { strokes: [{ kind: 'strike', x0: w.x0 - 2, x1: w.x1 + 2, y: w.y - h.size * 0.32 }], i: 0, t: 0, travel: 0.25 };
    }
    // Letters, laid out from the cursor.
    const letters = [];
    let width = 0;
    for (const ch of job.text) width += ctx.measureText(ch).width + h.spacing;
    if (this.cursor.x + width > PAGE_END[this.cursor.page] && this.cursor.x > PAGE_X[this.cursor.page]) this.#nextLine();
    let x = this.cursor.x;
    const y = this.#baseline();
    for (const ch of job.text) {
      const w = ctx.measureText(ch).width;
      letters.push({ kind: 'letter', ch, x, y, w, dy: (this.rnd() - 0.5) * h.wobble, rot: (this.rnd() - 0.5) * 0.04 * h.wobble });
      x += w + h.spacing + (this.rnd() - 0.5) * 1.2;
    }
    if (!letters.length) return null;
    this.cursor.x = x;
    this.lastWritten = { x0: letters[0].x, x1: x, y };
    return { strokes: letters, i: 0, t: 0, travel: 0.2 + this.rnd() * 0.15 };
  }

  // Moves the tip along the job; returns the time left over when it ends.
  #advance(job, dt) {
    const h = this.hand;
    // First the pencil travels (lifted) to where the job starts.
    if (job.travel > 0) {
      const s = job.strokes[0];
      const target = this.#toLocal(s.kind === 'strike' ? s.x0 : s.x, s.y - h.size * 0.3, 0.006, _target);
      const k = Math.min(1, dt / job.travel);
      this.tip.lerp(target, k);
      this.penDown = false;
      const used = Math.min(dt, job.travel);
      job.travel -= used;
      return dt - used;
    }
    const s = job.strokes[job.i];
    if (!s) {
      this.job = null;
      return dt;
    }
    const duration = s.kind === 'strike' ? 0.35 : (s.ch === ' ' ? 0.6 : 1) / h.speed;
    job.t += dt;
    const f = Math.min(1, job.t / duration);
    this.penDown = s.kind === 'strike' || s.ch !== ' ';
    if (s.kind === 'strike') {
      this.#toLocal(s.x0 + (s.x1 - s.x0) * f, s.y, 0, this.tip);
    } else {
      // The tip runs across the letter with a little up-and-down, as if
      // forming it.
      const wiggle = Math.sin(f * Math.PI * 3) * h.size * 0.28;
      this.#toLocal(s.x + s.w * f, s.y - h.size * 0.32 + wiggle, s.ch === ' ' ? 0.004 : 0, this.tip);
    }
    if (f < 1) return 0;
    this.#draw(s);
    const over = job.t - duration; // time left after finishing this stroke
    job.i += 1;
    job.t = 0;
    return over;
  }

  #draw(s) {
    const ctx = this.ctx;
    const h = this.hand;
    ctx.save();
    ctx.fillStyle = h.ink;
    ctx.strokeStyle = h.ink;
    ctx.globalAlpha = 0.9;
    if (s.kind === 'strike') {
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.moveTo(s.x0, s.y + 1);
      ctx.lineTo(s.x1, s.y - 1);
      ctx.stroke();
    } else if (s.ch !== ' ') {
      ctx.font = `${h.size}px ${HAND_FONT}`;
      ctx.translate(s.x, s.y + s.dy);
      ctx.rotate(s.rot);
      ctx.transform(1, 0, h.slant, 1, 0, 0);
      ctx.fillText(s.ch, 0, 0);
    }
    ctx.restore();
    this.changed = true;
  }

  #baseline() {
    return TOP + this.cursor.line * LINE - 10;
  }

  #nextLine() {
    const c = this.cursor;
    c.line += 1;
    if (c.line >= LINES) {
      c.line = 0;
      c.page += 1;
      if (c.page > 1) {
        // Both pages full: turn over to a fresh spread.
        c.page = 0;
        this.#blankPage();
        this.changed = true;
      }
    }
    c.x = PAGE_X[c.page];
  }

  // Canvas pixels to the notebook's own space, `lift` metres above the page.
  #toLocal(cx, cy, lift, out) {
    const u = cx / CANVAS_W;
    return out.set((0.5 - u) * NB_W, pageLift(u) + 0.0006 + lift, (0.5 - cy / CANVAS_H) * NB_H);
  }

  #blankPage() {
    const ctx = this.ctx;
    ctx.fillStyle = '#f6f3e9';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    ctx.strokeStyle = 'rgba(110, 150, 200, 0.55)';
    ctx.lineWidth = 2;
    for (let i = 0; i < LINES; i++) {
      const y = TOP + i * LINE + 0.5;
      ctx.beginPath();
      ctx.moveTo(12, y);
      ctx.lineTo(CANVAS_W - 12, y);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(215, 90, 90, 0.6)';
    for (const x of [MARGIN, CANVAS_W / 2 + MARGIN]) {
      ctx.beginPath();
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, CANVAS_H);
      ctx.stroke();
    }
    // The fold in the middle.
    const g = ctx.createLinearGradient(CANVAS_W / 2 - 44, 0, CANVAS_W / 2 + 44, 0);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(0.5, 'rgba(60,50,30,0.22)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(CANVAS_W / 2 - 44, 0, 88, CANVAS_H);
  }

  // The two pages as one gently curved sheet, textured with the canvas.
  #pagesGeometry() {
    const nu = 28;
    const nv = 2;
    const pos = [];
    const uv = [];
    const index = [];
    for (let j = 0; j <= nv; j++) {
      for (let i = 0; i <= nu; i++) {
        const u = i / nu;
        const v = j / nv; // 0 near the student, 1 at the far edge
        pos.push((0.5 - u) * NB_W, pageLift(u), (v - 0.5) * NB_H); // the canvas runs to the student's right (-x)
        uv.push(u, v);
      }
    }
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const a = j * (nu + 1) + i;
        const b = a + 1;
        const c = a + nu + 1;
        const d = c + 1;
        index.push(a, b, c, b, d, c);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(index);
    g.computeVertexNormals();
    return g;
  }

  // The cover (a little larger than the pages) and the edges of the paper.
  #edgesGeometry(cover) {
    const parts = [{ geometry: new THREE.BoxGeometry(NB_W + 0.012, 0.0018, NB_H + 0.01), color: cover, matrix: M().makeTranslation(0, 0.0009, 0) }];
    for (const side of [-1, 1]) {
      // the stack of pages along the outer edges and the near and far edges
      parts.push({ geometry: new THREE.BoxGeometry(0.002, 0.0045, NB_H), color: '#e8e3d4', matrix: M().makeTranslation(side * (NB_W / 2 - 0.001), 0.0042, 0) });
      parts.push({ geometry: new THREE.BoxGeometry(NB_W, 0.0042, 0.002), color: '#e8e3d4', matrix: M().makeTranslation(0, 0.004, side * (NB_H / 2 - 0.001)) });
    }
    return build(parts);
  }
}

// ---- colours ----------------------------------------------------------------------------

export const BAG_COLOURS = ['#2f3d63', '#1f1f24', '#7a2430', '#3f5f3a', '#c45a3c', '#5b4a8a', '#2e6f8f', '#8a6a3c', '#d48fa8', '#4b4f56'];
export const NOTEBOOK_COLOURS = ['#3f7d5c', '#c0463c', '#3b63a8', '#e0b23a', '#7a4f9a', '#2f8f8a', '#d0703a', '#4a4a52'];
export const CASE_COLOURS = ['#5d7fc4', '#e06a8c', '#4fae8a', '#f0b13c', '#8a6ad0', '#3a3a40', '#c94f4f', '#7fb0d8'];
