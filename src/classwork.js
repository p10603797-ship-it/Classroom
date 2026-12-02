// A student's school things and what they do with them: the backpack they
// carry in and hang on the desk, the notebook and pencil case they unpack,
// and the writing: copying each problem from the board and working out an
// answer (not always the right one), crossing it out and fixing it when
// someone gives the right answer, and packing up at the end.
//
// The director (students.js) says when: hangBag() as the student pulls the
// chair out, unpack() once seated, copy()/answer()/fix() during the lesson,
// pack() before standing up, shoulderBag() on the way out. update() each
// frame does the moving and writing and steers the body (arms, head, lean).

import * as THREE from './three.js';
import { Notebook, makeBackpack, makePencil, makePencilCase, seeded, BAG_COLOURS, NOTEBOOK_COLOURS, CASE_COLOURS } from './props.js';

const DESK_Y = 0.79; // top of the students' desks
const PENCILS = ['#f2c230', '#f2c230', '#3d7bd9', '#2f9e5b', '#e0574f', '#8d5bd1'];

// Notebook pages sent to the graphics card per frame (each send is a whole
// page image, so keep it to a trickle, nearest notebooks first).
let uploadBudget = 1;
export function setUploadBudget(n) {
  uploadBudget = n;
}

export class Kit {
  constructor(student, scene, { pageScale = 1 } = {}) {
    this.s = student;
    this.scene = scene;
    const rnd = seeded(student.id * 7919 + 17);
    const any = (list) => list[Math.floor(rnd() * list.length)];
    const body = student.body;

    this.bag = makeBackpack(any(BAG_COLOURS), any(['#d9d4c7', '#f0c94a', '#e46b6b', '#7fc4e8', '#ffffff']));
    body.wearBag(this.bag);
    this.pencil = makePencil(any(PENCILS));
    body.holdPencil(this.pencil);
    this.notebook = new Notebook({ cover: any(NOTEBOOK_COLOURS), seed: student.id * 31 + 7, scale: pageScale });
    this.case = makePencilCase(any(CASE_COLOURS));
    this.notebook.object.visible = false;
    this.case.visible = false;
    scene.add(this.notebook.object, this.case);

    this.where = 'bag'; // the notebook and case: 'bag', 'desk' or on their way
    this.moves = []; // things travelling: {object, from, to(), t, duration, lift, done}
    this.steps = []; // what the hands are doing next: [{kind, ...}]
    this.step = null;
    this.writing = false;
    this.paused = false;
    this.notebookSpot = null;
    this.caseSpot = null;
    this.hook = null;
    this.copying = false; // copying from the board: looks up now and then
    this.glanceUntil = 0;
    this.time = 0;
    this.rnd = rnd;
    this.side = 1; // which side of the desk the bag hangs (+x: the student's left)
    // Where each hand is reaching (smoothed, so it glides from one thing to
    // the next rather than jumping), or null.
    this.hands = { right: null, left: null };
  }

  // ---- what the director asks for -----------------------------------------------------

  // Hangs the bag on the side of the desk over `duration` seconds.
  hangBag(seat, side, duration) {
    const bag = this.s.body.takeOffBag(this.scene);
    if (!bag) return;
    this.side = side;
    // On the hook at the side of the desk the student came in from, the
    // back of the bag flat against the desk's side.
    const edge = seat.deskEdge ? seat.deskEdge(side) : seat.x + side * 0.4;
    this.hook = {
      position: new THREE.Vector3(edge + side * 0.006, DESK_Y - 0.04, seat.z + 0.06),
      quaternion: new THREE.Quaternion().setFromAxisAngle(Y, -side * Math.PI / 2),
    };
    // Swung round by the hip on that side, not through the body.
    const s = this.s;
    const via = new THREE.Vector3(s.x + side * 0.38, 0.92, s.z - 0.05);
    this.#move(bag, () => this.hook, duration, 0, null, via, this.#handFor(side));
  }

  // Back on the shoulders over `duration` seconds (the student is walking off).
  shoulderBag(duration) {
    const bag = this.bag;
    const body = this.s.body;
    if (!bag || body.bag === bag) return;
    const target = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion() };
    const chest = body.bones.chest || body.bones.upperChest;
    const s = this.s;
    const via = new THREE.Vector3(s.x + this.side * 0.38, 0.95, s.z - 0.1);
    this.#move(bag, () => {
      // Where it sits on the back right now.
      chest.updateWorldMatrix(true, false);
      const m = _m.copy(chest.matrixWorld).multiply(bag.userData.onBack);
      m.decompose(target.position, target.quaternion, _s);
      return target;
    }, duration, 0, () => body.wearBag(bag), via, this.#handFor(this.side));
  }

  // Takes the notebook and pencil case out and puts them on the desk.
  unpack(seat) {
    if (this.where !== 'bag') return;
    const tilt = (this.s.id % 5) * 0.035 - 0.07;
    this.notebookSpot = {
      position: new THREE.Vector3(seat.x - 0.02, DESK_Y, seat.z - 0.115),
      quaternion: new THREE.Quaternion().setFromAxisAngle(Y, tilt),
    };
    this.caseSpot = {
      position: new THREE.Vector3(seat.x + 0.26, DESK_Y, seat.z + 0.2),
      quaternion: new THREE.Quaternion().setFromAxisAngle(Y, 0.25 + tilt * 2),
    };
    this.where = 'moving';
    this.steps.push(
      { kind: 'fetch', object: this.notebook.object, spot: this.notebookSpot, duration: 0.7 },
      { kind: 'fetch', object: this.case, spot: this.caseSpot, duration: 0.6 },
      {
        kind: 'done',
        then: () => {
          this.where = 'desk';
          // First things first: the date at the top of the page.
          if (!this.dated) {
            this.dated = true;
            this.notebook.write(new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' }));
            this.notebook.newLine();
          }
        },
      },
    );
  }

  // Puts everything back in the bag.
  pack() {
    if (this.where !== 'desk') return;
    this.where = 'moving';
    this.notebook.jobs.length = 0; // stop mid-sentence: the lesson is over
    this.steps.length = 0;
    this.steps.push(
      { kind: 'stow', object: this.case, duration: 0.55 },
      { kind: 'stow', object: this.notebook.object, duration: 0.6 },
      { kind: 'done', then: () => (this.where = 'bag') },
    );
  }

  // Everything is in the bag and the hands are free.
  get packed() {
    return this.where === 'bag' && !this.step && !this.steps.length;
  }

  get onDesk() {
    return this.where === 'desk';
  }

  // Copies a problem from the board, on a line of its own.
  copy(text) {
    this.notebook.freshLine();
    this.notebook.write(text);
    this.copying = true;
  }

  // Writes the answer (after the problem, on the same line).
  answer(text) {
    this.notebook.write(text);
  }

  // Crosses out the answer and writes the right one after it.
  fix(text) {
    this.notebook.strike();
    this.notebook.write(` ${text}`);
  }

  // Still writing (or about to)?
  get busyWriting() {
    return this.notebook.busy;
  }

  // ---- per frame ------------------------------------------------------------------------

  // `active`: the student is seated and free to use their hands (not
  // talking, no hand up). `near`: how far the teacher is, for sharing out
  // page updates. `board`: a point on the board, to look up at while copying.
  update(dt, active, near, board) {
    const body = this.s.body;
    this.time += dt;
    this.#moveThings(dt);
    this.pencil.visible = this.where === 'desk'; // out of the case only at the desk

    let reachRight = null;
    let reachLeft = null;
    let look = null;
    let lean = 0;
    let tip = null;

    // Something being carried (the bag, onto the hook or back on): the hand
    // goes with it.
    for (const m of this.moves) {
      if (!m.hand) continue;
      const grip = m.object.localToWorld(_p1.set(0, 0.005, m.object === this.bag ? -0.06 : 0));
      if (m.hand === 'right') reachRight = grip;
      else reachLeft = grip;
    }
    // Unpacking or packing: one thing at a time, in the hand on the bag's
    // side: reach
    // for it (in the bag, or on the desk), then carry it over the side of
    // the desk to where it goes.
    if (!this.step && this.steps.length) this.step = this.#startStep(this.steps.shift());
    if (this.step) {
      const st = this.step;
      st.t += dt;
      let grip = null;
      if (st.phase === 'reach') {
        grip = _p1.copy(st.reachTo).add(_up4);
        look = st.reachTo;
        if (st.t >= st.reachTime) this.#carry(st);
      } else if (st.object) {
        grip = _p1.copy(st.object.position).add(_up4);
        look = st.object.position;
      }
      // With the hand on the bag's side.
      if (this.#handFor(this.side) === 'right') reachRight = grip;
      else reachLeft = grip;
      lean = 0.06;
      if (st.phase === 'carry' && st.t >= st.reachTime + st.duration) {
        if (st.finish) st.finish();
        this.step = null;
      }
    } else if (this.where === 'desk' && active && this.notebook.busy) {
      // Writing: the pencil tip follows the notebook's tip; the other hand
      // holds the page; eyes on the words. Copying from the board, they
      // look up at it between words now and then.
      const nb = this.notebook;
      if (this.copying && !nb.job && this.time >= this.glanceUntil && this.rnd() < 0.4) this.glanceUntil = this.time + 0.5 + this.rnd() * 0.6;
      const glancing = this.time < this.glanceUntil;
      if (!glancing) nb.update(dt);
      tip = nb.tipWorld(_tip);
      reachLeft = nb.object.localToWorld(_p2.set(0.14, 0.03, -0.05));
      look = glancing && board ? board : tip;
      lean = glancing ? 0.04 : 0.09;
    }
    if (!this.notebook.busy) this.copying = false;

    body.writeAt(tip);
    if (!tip) body.reach('right', this.#glide('right', reachRight, dt));
    else this.hands.right = null;
    body.reach('left', this.#glide('left', reachLeft, dt));
    body.leanOver(lean);
    if (look) body.lookAt(look);

    // Page updates to the graphics card, shared out.
    const nb = this.notebook;
    if (nb.changed && near < 6 && uploadBudget > 0 && nb.age > (near < 2.5 ? 0.1 : 0.3)) {
      uploadBudget -= 1;
      nb.upload();
    }
  }

  dispose() {
    this.scene.remove(this.notebook.object, this.case);
    if (this.bag.parent) this.bag.removeFromParent();
    this.notebook.dispose();
    this.case.geometry.dispose();
    this.pencil.geometry.dispose();
    for (const o of this.bag.children) o.geometry.dispose();
  }

  // ---- internals ------------------------------------------------------------------------

  #startStep(step) {
    if (step.kind === 'done') {
      step.then();
      return null;
    }
    // The opening of the bag, and a point just past the side of the desk
    // above it (so nothing goes through the desk top on the way).
    step.bagTop = this.bag.localToWorld(new THREE.Vector3(0, -0.05, -0.07));
    step.past = new THREE.Vector3(step.bagTop.x + this.side * 0.08, DESK_Y + 0.12, step.bagTop.z);
    step.reachTo = step.kind === 'fetch' ? step.bagTop : step.object.position.clone();
    step.reachTime = step.kind === 'fetch' ? 0.4 : 0.3;
    step.phase = 'reach';
    step.t = 0;
    return step;
  }

  // The hand has the thing: off it goes.
  #carry(st) {
    st.phase = 'carry';
    if (st.kind === 'fetch') {
      st.object.position.copy(st.bagTop);
      st.object.quaternion.copy(st.spot.quaternion);
      st.object.visible = true;
      this.#move(st.object, () => st.spot, st.duration, 0, null, st.past);
    } else {
      const into = { position: st.bagTop, quaternion: st.object.quaternion.clone() };
      this.#move(st.object, () => into, st.duration, 0, () => (st.object.visible = false), st.past);
    }
  }

  // Which hand reaches to the `side` of the desk (+x is the student's left).
  #handFor(side) {
    return side > 0 ? 'left' : 'right';
  }

  // The smoothed point the `side` hand reaches for: from wherever the hand
  // is, it moves towards `want` at no more than 1.5 m/s; null lets go.
  #glide(side, want, dt) {
    if (!want) {
      this.hands[side] = null;
      return null;
    }
    let at = this.hands[side];
    if (!at) {
      const hand = this.s.body.bones[`${side}Hand`];
      at = this.hands[side] = hand ? hand.getWorldPosition(new THREE.Vector3()) : want.clone();
    }
    const d = at.distanceTo(want);
    const step = 1.5 * dt;
    if (d <= step) at.copy(want);
    else at.lerp(want, step / d);
    return at;
  }

  // Starts `object` (in the scene) on its way to target() (re-read each
  // frame, as it may move), along a small arc, or through `via` (a curve
  // that passes it halfway); `hand` ('left' or 'right') goes with it.
  #move(object, target, duration, lift, done = null, via = null, hand = null) {
    if (object.parent !== this.scene) this.scene.attach(object);
    this.moves = this.moves.filter((m) => m.object !== object);
    this.moves.push({
      object,
      from: { position: object.position.clone(), quaternion: object.quaternion.clone() },
      target,
      t: 0,
      duration,
      lift,
      done,
      via,
      hand,
    });
  }

  #moveThings(dt) {
    for (let i = this.moves.length - 1; i >= 0; i--) {
      const m = this.moves[i];
      m.t += dt;
      const f = Math.min(1, m.t / m.duration);
      const e = f * f * (3 - 2 * f);
      const to = m.target();
      if (m.via) {
        // A curve from start to end that goes through `via` halfway.
        _p2.copy(m.via).multiplyScalar(2).addScaledVector(m.from.position, -0.5).addScaledVector(to.position, -0.5);
        m.object.position.copy(m.from.position).multiplyScalar((1 - e) * (1 - e)).addScaledVector(_p2, 2 * e * (1 - e)).addScaledVector(to.position, e * e);
      } else {
        m.object.position.lerpVectors(m.from.position, to.position, e);
        m.object.position.y += Math.sin(Math.PI * f) * m.lift;
      }
      m.object.quaternion.slerpQuaternions(m.from.quaternion, to.quaternion, e);
      if (f >= 1) {
        this.moves.splice(i, 1);
        if (m.done) m.done();
      }
    }
  }
}

const Y = new THREE.Vector3(0, 1, 0);
const _up4 = new THREE.Vector3(0, 0.05, 0);
const _p1 = new THREE.Vector3();
const _p2 = new THREE.Vector3();
const _tip = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _s = new THREE.Vector3();
