// The students: they come up the stairs, along the hallway and in through
// the door, find their desks, pull their chairs out and sit down. When the
// lesson is over they stand up, tuck their chairs back in and leave.
//
// This file is the director: who sits where, when each student arrives,
// the route they take, keeping out of each other's (and the teacher's) way,
// the door, and the lesson from the class's side (copying each problem,
// working out answers, hands up). What a student looks like and how they
// move their body is the business of cast.js (the `body` objects used
// here); their bag, notebook and writing are classwork.js (`kit`).

import * as THREE from './three.js';
import { Navigator } from './navigation.js';
import { Kit, setUploadBudget } from './classwork.js';
import { DOOR, HALL, CHAIR, PLAYER, BOARD } from './config.js';

const RADIUS = 0.17; // a student, for path finding
const BODY_RADIUS = 0.21; // a student, for the teacher bumping into them
const WALK_SPEED = 1.05; // metres per second
const WALK_TURN_RATE = 3; // radians per second, while walking
const ARRIVAL_GAP = [1.1, 1.7]; // seconds between students arriving
const PULL_TIME = 0.55; // pulling the chair out (or tucking it in)
const SPAWN_Z = HALL.maxZ + 0.7; // in the stairwell, out of sight
const STEP_TIME = 0.75; // stepping in beside the seat (or back out)
// States in which the body walks or stands (as opposed to sitting down,
// sitting, or standing up).
const LOCOMOTION = new Set(['hallIn', 'hallOut', 'walk', 'faceBoard', 'pullChair', 'stepIn', 'stepOut', 'pushChair']);
const SEATED = new Set(['sitDown', 'seated', 'standUp']);
const WALKING = new Set(['hallIn', 'hallOut', 'walk']); // following a path

// First names for a Japanese class.
const NAMES = {
  boy: ['Haruto', 'Sota', 'Yuto', 'Riku', 'Kaito', 'Ren', 'Daiki', 'Kenta', 'Takumi', 'Sho', 'Hayato', 'Yuma'],
  girl: ['Yui', 'Sakura', 'Aoi', 'Mio', 'Rin', 'Hana', 'Mei', 'Nanami', 'Akari', 'Koharu', 'Yuna', 'Emi'],
};

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const smooth = (t) => t * t * (3 - 2 * t);
const angleTo = (from, to) => {
  let d = to - from;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
};

export class Students {
  // world: from loadWorld (collision, seats, door). cast: from cast.js.
  constructor({ scene, world, cast, onEvent = () => {}, pageScale = 1, pageUploads = 1 }) {
    this.scene = scene;
    this.pageScale = pageScale; // notebook page resolution (1 = full)
    this.pageUploads = pageUploads; // notebook pages sent to the graphics card per frame
    this.problem = null; // the problem on the board: {write, answer, index}
    this.problemWritten = false; // has the teacher started writing it up?
    this.board = new THREE.Vector3((BOARD.xMin + BOARD.xMax) / 2, (BOARD.yMin + BOARD.yMax) / 2, BOARD.z);
    this.world = world;
    this.cast = cast;
    this.nav = new Navigator(world.collision);
    this.onEvent = onEvent;
    this.list = []; // every student currently in the building
    this.pending = 0; // size of a class waiting to come in once the room is empty
    this.time = 0;
    this.doorHold = 0; // seconds the door stays open after it was last needed
    this.dismissing = false;
    this.inside = { x: DOOR.insideX, z: DOOR.centerZ };
    this.teacher = { x: 0, z: 0, present: false };
    this.focus = null; // what seated students look at: {x, y, z}
    this.circles = [];
    this.moving = false;
    this.chairsMoving = false;
    this.nextId = 1;
    this.lastExcuse = -Infinity; // one "excuse me" at a time

    // Shadows on the floor under each student.
    this.shadows = makeShadows(scene, world.seats.length + 4);

    // Where a student can walk, and how far it is from the door to every
    // seat (for deciding who goes first).
    this.nav.prepare(this.inside, RADIUS);
    for (const seat of world.seats) {
      seat.taken = null;
      seat.approach = this.#approach(seat);
    }
  }

  // Gets the graphics card ready for the class before anyone arrives: one of
  // each character (with an eye colour, glasses on one, a bag, notebook and
  // pencil case) is drawn once, so their shaders are compiled and their
  // textures sent now (behind the loading screen) rather than in the middle
  // of the lesson. They are kept, out of sight: that keeps the shaders alive
  // from one class to the next.
  warmUp(renderer, camera) {
    if (this.warm) return;
    const seat = this.world.seats[0];
    this.warm = this.cast.templates.map((template, i) => {
      const s = this.#create(seat, { template, hair: '#2b221f', skin: '#ffffff', eyes: '#6b4228', glasses: i === 0 ? '#232328' : null, height: template.info.height, name: '' });
      // Along the back of the room for this one picture.
      const x = -2.5 + i * 0.9;
      s.body.object.position.set(x, 0, -4.6);
      s.body.object.visible = true;
      s.body.update(0);
      const nb = s.kit.notebook.object;
      nb.position.set(x, 0.79, -4.2);
      nb.visible = true;
      s.kit.case.position.set(x + 0.3, 0.79, -4.2);
      s.kit.case.visible = true;
      s.kit.pencil.visible = true;
      return s;
    });
    // A look at them (so their textures go up too), and the sun's shadows.
    const view = camera.clone();
    view.position.set(0, 1.4, -2.2);
    view.lookAt(0, 0.9, -4.6);
    view.updateMatrixWorld();
    renderer.compile(this.scene, view);
    renderer.shadowMap.needsUpdate = true;
    renderer.render(this.scene, view);
    for (const s of this.warm) {
      s.body.object.visible = false;
      s.kit.notebook.object.visible = false;
      s.kit.case.visible = false;
    }
    renderer.shadowMap.needsUpdate = true;
  }

  // ---- lessons ------------------------------------------------------------------------

  // A new class arrives. `count` students; who they are is up to the cast.
  // If the last class is still on its way out, the new one waits on the
  // stairs until the room is empty.
  arrive(count) {
    this.dismissing = false;
    if (this.list.some((s) => s.leaving)) {
      this.pending = count;
      return count;
    }
    return this.#arriveNow(count);
  }

  #arriveNow(count) {
    const free = this.world.seats.filter((s) => !s.taken && s.approach);
    const n = Math.min(count, free.length);
    // Leave a few random seats empty (somebody is always off sick).
    shuffle(free);
    const chosen = free.slice(0, n);
    // Farthest seats first, so nobody has to squeeze past someone sitting
    // down in the aisle.
    chosen.sort((a, b) => b.approach.length - a.approach.length);
    const looks = this.cast.pickLooks(n);
    const used = new Set(this.list.map((s) => s.name));
    for (const look of looks) {
      const pool = NAMES[look.template.kind] || NAMES.girl;
      const free = pool.filter((name) => !used.has(name));
      look.name = free.length ? free[Math.floor(Math.random() * free.length)] : pool[Math.floor(Math.random() * pool.length)];
      used.add(look.name);
    }
    let at = this.time + 0.8;
    for (let i = 0; i < chosen.length; i++) {
      const student = this.#create(chosen[i], looks[i]);
      student.arriveAt = at;
      at += ARRIVAL_GAP[0] + Math.random() * (ARRIVAL_GAP[1] - ARRIVAL_GAP[0]);
      chosen[i].taken = student;
      this.list.push(student);
    }
    return n;
  }

  // The lesson is over: everyone stands up and leaves.
  dismiss() {
    this.dismissing = true;
    this.pending = 0; // a class still waiting on the stairs need not come in
    // Nor do students of this class who have not come up the stairs yet.
    for (let i = this.list.length - 1; i >= 0; i--) {
      const s = this.list[i];
      if (s.state !== 'waiting') continue;
      this.#remove(s);
      this.list.splice(i, 1);
    }
    // Those nearest the door go first.
    const order = [...this.list].sort((a, b) => (a.seat ? a.seat.approach.length : 0) - (b.seat ? b.seat.approach.length : 0));
    order.forEach((s, i) => {
      s.leaving = true;
      s.leaveAt = this.time + 0.4 + i * 0.35 + Math.random() * 0.6;
    });
  }

  get count() {
    return this.list.length + this.pending;
  }

  // ---- questions ----------------------------------------------------------------------

  // A few seated students put their hands up, one after another.
  // The teacher has put up a new problem (from the lesson plan): every
  // student will copy it into their notebook and have a go at it.
  newProblem(problem, index) {
    this.problem = problem ? { write: problem.write, answer: problem.answer, index } : null;
    this.problemWritten = false;
    this.asking = false;
  }

  // The teacher is writing on the board: time to copy the problem down.
  teacherWrote() {
    if (!this.problem || this.problemWritten) return;
    this.problemWritten = true;
    for (const s of this.list) {
      if (s.work && s.work.problem === this.problem && !s.work.copyAt) s.work.copyAt = this.time + 0.6 + Math.random() * 2.5;
    }
  }

  // The teacher asks the class: students who have an answer put a hand up
  // (the surer ones more readily); others may join in when they finish.
  raiseHands() {
    this.asking = true;
    const seated = this.list.filter((s) => s.state === 'seated' && !s.handUp && !s.handAt && !s.leaving);
    shuffle(seated);
    const ready = seated.filter((s) => !s.work || s.work.done);
    let n = 0;
    for (const s of ready) {
      const keen = !s.work ? 0.5 : s.work.correct ? 0.75 : 0.35;
      if (n >= 5 || Math.random() > keen) continue;
      s.handAt = this.time + 0.3 + n * (0.4 + Math.random() * 0.9);
      n += 1;
    }
    // Somebody always has a go.
    if (n === 0 && seated.length) {
      seated[0].handAt = this.time + 0.4;
      n = 1;
    }
    return n;
  }

  lowerHands() {
    for (const s of this.list) this.#lowerHand(s);
  }

  get handsUp() {
    return this.list.filter((s) => s.handUp).length;
  }

  // The student with a hand up nearest the line of sight (origin, dir are
  // THREE.Vector3s), or null.
  pick(origin, dir, maxDistance = 11) {
    let best = null;
    let bestScore = Infinity;
    const p = new THREE.Vector3();
    for (const s of this.list) {
      if (!s.handUp) continue;
      for (const bone of [s.body.bones.head, s.body.bones.rightHand, s.body.bones.chest]) {
        if (!bone) continue;
        bone.getWorldPosition(p).sub(origin);
        const along = p.dot(dir);
        if (along <= 0.2 || along > maxDistance) continue;
        const off = Math.sqrt(Math.max(0, p.lengthSq() - along * along));
        const score = off / along; // angular closeness
        if (off < 0.4 && score < bestScore) {
          bestScore = score;
          best = s;
        }
      }
    }
    return best;
  }

  // The teacher calls on a student, who answers. Returns what they say.
  callOn(s, problem) {
    const answer = problem ? problem.answer : '';
    // They say what they wrote down (or have a guess if they haven't yet).
    const w = s.work && s.work.problem && s.work.problem.write === (problem && problem.write) ? s.work : null;
    let correct;
    let said;
    if (w && w.done) {
      correct = w.correct;
      said = w.answer;
    } else if (w && !w.copied) {
      correct = false; // not even written down yet
      said = '';
    } else {
      correct = Math.random() < s.skill * 0.8;
      said = correct ? answer : wrongAnswer(answer);
    }
    let text;
    if (!answer) text = 'Um... I forgot.';
    else if (w && !w.done && !w.copied) text = 'Sorry, I haven\'t written it down yet!';
    else if (correct) text = pickOne(['It\'s ', 'I think it\'s ', '', 'Is it ']).concat(said, pickOne(['!', '.', '?']));
    else text = pickOne(['Um... ', 'Is it ', 'Maybe ']).concat(said, '?');
    if (correct && !text.endsWith('?')) text = text.replace(/[.!]$/, '!');
    this.#lowerHand(s);
    if (correct && answer) {
      // Somebody got it: everyone else's hands go down, and anyone who
      // wrote something else puts it right.
      for (const o of this.list) {
        if (o === s) continue;
        this.#lowerHand(o);
        const ow = o.work;
        if (ow && ow.problem === this.problem && ow.done && !ow.correct && !ow.fixAt) ow.fixAt = this.time + 0.8 + Math.random() * 2.5;
      }
      if (w && !w.answered) {
        // They will write down what they said.
        w.answer = answer;
        w.correct = true;
      }
    }
    s.talkUntil = this.time + 2.5;
    s.body.fidget('sitTalk');
    return { text, correct };
  }

  // One student's go at the problem on the board: copy it down (once the
  // teacher starts writing it up, or after a while anyway, as if it had
  // been read out), think, write an answer, and put it right if someone
  // else gives the right answer.
  #classwork(s) {
    if (!this.problem) return;
    let w = s.work;
    if (!w || w.problem !== this.problem) {
      const correct = Math.random() < s.skill;
      w = s.work = {
        problem: this.problem,
        copyAt: this.problemWritten ? this.time + 0.4 + Math.random() * 1.5 : 0,
        latest: this.time + 14 + Math.random() * 6,
        copied: false,
        thinkUntil: 0,
        answered: false,
        done: false,
        correct,
        answer: correct ? this.problem.answer : wrongAnswer(this.problem.answer),
        fixAt: 0,
      };
    }
    const kit = s.kit;
    if (!kit.onDesk) return;
    const busy = kit.busyWriting;
    if (!w.copied && ((w.copyAt && this.time >= w.copyAt) || this.time >= w.latest)) {
      w.copied = true;
      // "3) 36 ÷ 9 = " to be followed by the answer on the same line; a
      // worded problem gets its answer after an arrow.
      const text = w.problem.write.trim();
      const blank = /=\s*\?$/.test(text);
      kit.copy(`${w.problem.index + 1}) ${blank ? text.replace(/\?$/, '').trimEnd() + ' ' : text + ' → '}`);
    } else if (w.copied && !w.answered && !busy) {
      // Working it out (the weaker the student, the longer it takes).
      if (!w.thinkUntil) w.thinkUntil = this.time + 1 + Math.random() * 5 * (1.35 - s.skill);
      else if (this.time >= w.thinkUntil) {
        w.answered = true;
        kit.answer(w.answer);
      }
    } else if (w.answered && !w.done && !busy) {
      w.done = true;
      // The teacher already asked: put a hand up now there is an answer.
      if (this.asking && !s.handUp && !s.handAt && Math.random() < (w.correct ? 0.6 : 0.3)) s.handAt = this.time + 0.4 + Math.random();
    } else if (w.done && w.fixAt && this.time >= w.fixAt && !busy) {
      w.fixAt = 0;
      w.correct = true;
      w.answer = w.problem.answer;
      kit.fix(w.answer);
    }
  }

  #lowerHand(s) {
    s.handAt = 0;
    if (s.handUp) {
      s.handUp = false;
      s.body.raiseHand(false);
    }
  }

  get seatedCount() {
    return this.list.filter((s) => s.state === 'seated').length;
  }

  // Whether everybody who is coming has sat down.
  get settled() {
    return this.pending === 0 && this.list.every((s) => s.state === 'seated');
  }

  // Moving circles the teacher cannot walk through.
  get obstacles() {
    return this.circles;
  }

  // ---- per frame -----------------------------------------------------------------------

  // teacher: {x, z, eyeY, present}. focus: point seated students should look at.
  update(dt, teacher, focus) {
    this.time += dt;
    this.teacher = teacher;
    this.focus = focus;
    setUploadBudget(this.pageUploads);

    // Bring in a waiting class once the last one has gone.
    if (this.pending && !this.list.some((s) => s.leaving)) {
      const n = this.pending;
      this.pending = 0;
      this.#arriveNow(n);
    }

    let moving = false;
    let chairs = false;
    for (const s of this.list) {
      this.#think(s, dt);
      if (s.state !== 'seated' && s.state !== 'waiting') moving = true;
      if (s.state === 'pullChair' || s.state === 'pushChair') chairs = true;
    }
    this.moving = moving;
    this.chairsMoving = chairs;

    // Move everyone, keeping out of each other's way.
    for (const s of this.list) this.#move(s, dt);
    for (const s of this.list) this.#pose(s, dt);

    // The door opens for anybody who needs it and closes behind them.
    const needDoor = this.list.some(
      (s) =>
        (s.state === 'waiting' && s.arriveAt - this.time < 2.5) ||
        s.state === 'hallIn' ||
        s.state === 'hallOut' ||
        (s.state === 'walk' && Math.hypot(s.x - DOOR.insideX, s.z - DOOR.centerZ) < 1.2),
    );
    if (needDoor) this.doorHold = 1.2;
    else this.doorHold = Math.max(0, this.doorHold - dt);
    const door = this.world.door;
    if (door) {
      const open = this.doorHold > 0;
      if (open !== this.doorWanted) {
        this.doorWanted = open;
        this.onEvent(open ? 'doorOpen' : 'doorClose', null);
      }
      door.setOpen(open);
    }

    // Students who have gone down the stairs leave the building.
    for (let i = this.list.length - 1; i >= 0; i--) {
      const s = this.list[i];
      if (s.state === 'gone') {
        this.#remove(s);
        this.list.splice(i, 1);
      }
    }

    // Collision circles for the teacher, and floor shadows. Students out in
    // the hallway are behind the wall, but one standing in the doorway (say,
    // waiting for the teacher to make room) is not.
    this.circles = [];
    let k = 0;
    for (const s of this.list) {
      if (s.state === 'waiting' || s.x < DOOR.outsideX) continue;
      if (SEATED.has(s.state)) {
        this.circles.push({ x: s.seat.seatPoint.x, z: s.seat.seatPoint.z, r: 0.3 });
      } else {
        this.circles.push({ x: s.x, z: s.z, r: BODY_RADIUS });
      }
    }
    for (const s of this.list) {
      if (s.state === 'waiting') continue;
      const seated = SEATED.has(s.state);
      setShadow(this.shadows, k++, s.x, s.z, seated ? 0.62 : 0.5, seated ? 0.55 : 0.7);
    }
    this.shadows.count = k;
    this.shadows.instanceMatrix.needsUpdate = true;
  }

  // ---- one student ----------------------------------------------------------------------

  #create(seat, look) {
    const body = this.cast.create(look);
    body.object.visible = false;
    this.scene.add(body.object);
    const s = {
      id: this.nextId++,
      name: look.name,
      body,
      look,
      handAt: 0, // when this student will put a hand up (0: not planning to)
      handUntil: 0,
      handUp: false,
      talkUntil: 0,
      seat,
      side: seat.approach.side,
      state: 'waiting',
      x: HALL.laneX,
      z: SPAWN_Z,
      heading: Math.PI, // walking towards -Z, down the hallway
      speed: 0,
      wanted: 0, // speed the student would like to walk at
      path: [],
      pathIndex: 0,
      timer: 0,
      blocked: 0,
      waitFor: null, // the student this one is standing still for, if any
      wentRound: null, // {id, until}: who this one last took another way round
      ignore: new Map(), // id -> until when to walk past that student regardless (to break a jam)
      leaving: false,
      leaveAt: Infinity,
      arriveAt: 0,
      fidgetAt: this.time + 3 + Math.random() * 6,
      lookTarget: new THREE.Vector3(),
      lookUntil: 0,
      lookKind: 'teacher',
      skill: 0.5 + Math.random() * 0.45, // how often they get the answer right
      work: null, // this student's go at the problem on the board
      kit: null,
    };
    s.kit = new Kit(s, this.scene, { pageScale: this.pageScale });
    return s;
  }

  #remove(s) {
    if (s.seat && s.seat.taken === s) {
      s.seat.setPulled(0);
      s.seat.taken = null;
    }
    this.scene.remove(s.body.object);
    s.kit.dispose();
    s.body.dispose();
  }

  // Decides what a student does next.
  #think(s, dt) {
    switch (s.state) {
      case 'waiting':
        if (this.time >= s.arriveAt) {
          s.state = 'hallIn';
          s.body.object.visible = true;
          s.path = [
            { x: HALL.laneX, z: DOOR.centerZ + 0.45 },
            { x: DOOR.outsideX, z: DOOR.centerZ },
            { x: DOOR.insideX, z: DOOR.centerZ },
          ];
          s.pathIndex = 0;
          this.onEvent('arrive', s);
        }
        break;
      case 'hallIn':
        if (s.leaving) this.#leaveFromHere(s);
        else if (this.#arrived(s)) this.#planToSeat(s);
        else this.#askTeacher(s);
        break;
      case 'walk':
        if (s.goingOut && (this.#arrived(s) || (!s.routeGoal && Math.hypot(s.x - this.inside.x, s.z - this.inside.z) < 0.3))) {
          // Out through the door. Walking on through the point inside it,
          // rather than stopping on it first, keeps the ones behind from
          // waiting for each other there.
          this.#goOut(s, true);
        } else if (s.routeGoal) {
          // No way through yet (somebody is in the way): try again shortly.
          if (this.time >= s.retryAt) this.#setRoute(s, s.routeGoal);
        } else if (s.leaving && !s.goingOut) this.#leaveFromHere(s);
        else if (this.#arrived(s)) {
          s.state = 'faceBoard';
          this.#startTurn(s, 0);
        } else if (s.blockedByTeacher > 1.6) {
          this.#replan(s);
        }
        break;
      case 'hallOut':
        if (this.#arrived(s)) s.state = 'gone';
        else this.#askTeacher(s);
        break;
      case 'faceBoard':
        if (!s.turn && this.#teacherIn(s, [s.seat.beside(s.side)])) {
          // Someone (the teacher) is standing where the chair would go.
          s.blockedByTeacher = (s.blockedByTeacher || 0) + dt;
          this.#askTeacher(s);
        } else if (!s.turn) {
          s.heading = 0;
          s.state = 'pullChair';
          s.timer = 0;
          this.onEvent('chair', s);
          s.kit.hangBag(s.seat, s.side, PULL_TIME + STEP_TIME);
        }
        break;
      case 'pullChair':
        s.timer += dt;
        s.seat.setPulled(CHAIR.pullOut * smooth(clamp(s.timer / PULL_TIME, 0, 1)));
        if (s.timer >= PULL_TIME) {
          // Squeeze in beside the seat...
          s.state = 'stepIn';
          s.timer = 0;
          s.from = { x: s.x, z: s.z };
          s.to = s.seat.beside(s.side);
          s.duration = STEP_TIME;
          this.#steps(s, s.to, false, [0.02, 0.45, 0.4, 0.9], 0.05);
        }
        break;
      case 'stepIn':
        s.timer += dt;
        if (s.timer >= s.duration) {
          // ...and sit down sideways onto it.
          s.state = 'sitDown';
          s.timer = 0;
          s.from = { x: s.x, z: s.z };
          s.to = s.body.seatedRoot(s.seat);
          s.duration = s.body.sitDown();
          s.body.desk = { top: 0.79, edgeZ: s.seat.z - 0.28 }; // the desk in front
          this.#steps(s, s.to, true, [0.05, 0.42, 0.3, 0.72], 0.08);
        }
        break;
      case 'sitDown':
        s.timer += dt;
        if (s.timer >= s.duration) {
          s.state = 'seated';
          s.body.sitIdle();
          this.onEvent('seated', s);
          if (!s.leaving) s.kit.unpack(s.seat);
        }
        break;
      case 'seated':
        if (s.leaving && this.time >= s.leaveAt && s.kit.packed && this.#teacherIn(s, [s.seat.beside(s.side), s.seat.side(s.side)])) {
          // The teacher is standing where they would get up into: wait (and ask).
          s.blockedByTeacher = (s.blockedByTeacher || 0) + dt;
          this.#askTeacher(s);
        } else if (s.leaving && this.time >= s.leaveAt && !s.kit.packed) {
          // Pack up first.
          this.#lowerHand(s);
          s.kit.pack();
        } else if (s.leaving && this.time >= s.leaveAt) {
          this.#lowerHand(s);
          s.state = 'standUp';
          s.timer = 0;
          s.from = { x: s.x, z: s.z };
          s.to = s.seat.beside(s.side);
          s.duration = s.body.standUp();
          s.body.plantFeet();
          this.#steps(s, s.to, false, [0.05, 0.4, 0.3, 0.7], 0.08);
        } else if (this.time >= s.fidgetAt) {
          s.fidgetAt = this.time + 4 + Math.random() * 9;
          if (!s.handUp && this.time > s.talkUntil) s.body.fidget();
        }
        if (s.handAt && this.time >= s.handAt && !s.leaving) {
          s.handAt = 0;
          s.handUp = true;
          s.handUntil = this.time + 22 + Math.random() * 8;
          s.body.raiseHand(true);
          s.body.sitIdle();
        }
        if (s.handUp && this.time > s.handUntil) this.#lowerHand(s);
        if (!s.leaving) this.#classwork(s);
        break;
      case 'standUp':
        s.timer += dt;
        if (s.timer >= s.duration) {
          s.state = 'stepOut';
          s.body.desk = null;
          s.timer = 0;
          s.from = { x: s.x, z: s.z };
          s.to = s.seat.side(s.side);
          s.duration = STEP_TIME;
          this.#steps(s, s.to, false, [0.02, 0.45, 0.4, 0.9], 0.05);
        }
        break;
      case 'stepOut':
        s.timer += dt;
        if (s.timer >= s.duration) {
          s.state = 'pushChair';
          s.timer = 0;
          this.onEvent('chair', s);
          s.kit.shoulderBag(PULL_TIME + 0.25);
        }
        break;
      case 'pushChair':
        s.timer += dt;
        s.seat.setPulled(CHAIR.pullOut * (1 - smooth(clamp(s.timer / PULL_TIME, 0, 1))));
        if (s.timer >= PULL_TIME) {
          s.seat.setPulled(0);
          s.seat.taken = null;
          this.#leaveFromHere(s);
        }
        break;
      default:
    }
  }

  // Sends a student who is up and about towards the door (or back down the
  // hallway if they have not come in yet).
  #leaveFromHere(s) {
    s.leaving = true;
    if (s.state === 'hallIn') {
      if (s.seat && s.seat.taken === s) s.seat.taken = null;
      if (s.pathIndex >= 2) {
        // Already heading through the doorway (or in it): back out the way
        // they came, not straight through the wall.
        this.#goOut(s, false);
        return;
      }
      s.state = 'hallOut';
      s.path = [{ x: HALL.laneX, z: SPAWN_Z }];
      s.pathIndex = 0;
      return;
    }
    if (s.seat && s.seat.taken === s && s.seat.pulled === 0) s.seat.taken = null;
    s.goingOut = true;
    s.state = 'walk';
    this.#setRoute(s, this.inside);
  }

  // On the scripted way through the doorway there is no going round: if the
  // teacher is standing in it, ask them to move.
  #askTeacher(s) {
    if (s.blockedByTeacher > 1.6 && this.time - this.lastExcuse > 5) {
      this.lastExcuse = this.time;
      s.blockedByTeacher = 0;
      this.onEvent('excuse', s);
    }
  }

  // Out of the door, along the hallway and down the stairs. `viaInside`:
  // first on to the point just inside the door, so the student lines up
  // with the doorway (they may be up to 0.3 m off it).
  #goOut(s, viaInside) {
    s.state = 'hallOut';
    s.path = [
      { x: DOOR.outsideX, z: DOOR.centerZ },
      { x: HALL.laneX, z: DOOR.centerZ + 0.45 },
      { x: HALL.laneX, z: SPAWN_Z },
    ];
    if (viaInside) s.path.unshift({ x: this.inside.x, z: this.inside.z });
    s.pathIndex = 0;
    s.routeGoal = null;
  }

  #planToSeat(s) {
    s.state = 'walk';
    s.blockedByTeacher = 0;
    this.#setRoute(s, s.seat.side(s.side));
  }

  // A route to `goal`: around the teacher if possible, otherwise the usual
  // way (and wait for the teacher to move). If there is no way at all for
  // now, stand still and try again in a moment - never cut through desks.
  #setRoute(s, goal) {
    const from = { x: s.x, z: s.z };
    const path = this.nav.findPath(from, goal, RADIUS, this.#teacherBlock()) || this.nav.findPath(from, goal, RADIUS);
    s.pathIndex = 0;
    if (path && path.length) {
      s.path = path;
      s.routeGoal = null;
    } else {
      s.path = [];
      s.routeGoal = goal;
      s.retryAt = this.time + 1;
    }
  }

  // Finds a way round the teacher, if there is one.
  #replan(s) {
    s.blockedByTeacher = 0;
    const goal = s.path[s.path.length - 1];
    const from = { x: s.x, z: s.z };
    // A wide berth if there is room for one, else the usual margin (with the
    // teacher near the goal, the wide one can cover the goal itself).
    const path = this.nav.findPath(from, goal, RADIUS, this.#teacherBlock(0.5)) || this.nav.findPath(from, goal, RADIUS, this.#teacherBlock());
    if (path && path.length) {
      s.path = path;
      s.pathIndex = 0;
    } else if (this.time - this.lastExcuse > 5) {
      this.lastExcuse = this.time;
      this.onEvent('excuse', s);
    }
  }

  #teacherBlock(extra = 0.25) {
    const t = this.teacher;
    return t && t.present ? [{ x: t.x, z: t.z, r: PLAYER.radius + extra }] : [];
  }

  // Way point following: true once the last point is reached.
  // Is the teacher within reach of any of these spots?
  #teacherIn(s, spots) {
    const t = this.teacher;
    return t && t.present && spots.some((p) => Math.hypot(p.x - t.x, p.z - t.z) < 0.5);
  }

  // Turns the student on the spot to `heading`, stepping round.
  #startTurn(s, heading) {
    const by = angleTo(s.heading, heading);
    const duration = clamp(Math.abs(by) / 2.2, 0.3, 1.2);
    s.turn = { from: s.heading, by, time: 0, duration };
    const body = s.body;
    body.plantFeet();
    // The foot on the side it turns towards goes first (turning to a larger
    // heading is turning left).
    const lead = by > 0 ? 'left' : 'right';
    const trail = lead === 'left' ? 'right' : 'left';
    const to = s.heading + by;
    body.step(lead, body.footAt(lead, s.x, s.z, to), 0, duration * 0.55, 0.05);
    body.step(trail, body.footAt(trail, s.x, s.z, to), duration * 0.4, duration * 0.95, 0.05);
  }

  // Steps both feet to where they belong with the body at `to` (seated or
  // standing), facing the board: the foot on the side of the move first.
  // `t`: start and end of each step as fractions of s.duration.
  #steps(s, to, seated, t, lift) {
    const body = s.body;
    body.plantFeet();
    const d = s.duration;
    // Facing +Z, the body's right is -X.
    const lead = to.x < s.x ? 'right' : 'left';
    const trail = lead === 'left' ? 'right' : 'left';
    body.step(lead, body.footAt(lead, to.x, to.z, 0, seated), t[0] * d, t[1] * d, lift);
    body.step(trail, body.footAt(trail, to.x, to.z, 0, seated), t[2] * d, t[3] * d, lift);
  }

  // The point `reach` metres further along the student's path (or its end).
  #ahead(s, reach) {
    let x = s.x;
    let z = s.z;
    let left = reach;
    for (let i = s.pathIndex; i < s.path.length; i++) {
      const p = s.path[i];
      const len = Math.hypot(p.x - x, p.z - z);
      if (len >= left) return { x: x + ((p.x - x) / len) * left, z: z + ((p.z - z) / len) * left };
      left -= len;
      x = p.x;
      z = p.z;
    }
    return { x, z };
  }

  #arrived(s) {
    if (s.routeGoal) return false;
    const last = s.path[s.path.length - 1];
    const near = s.state === 'hallIn' ? 0.12 : 0.04; // in through the door without stopping
    return !last || (s.pathIndex >= s.path.length - 1 && Math.hypot(last.x - s.x, last.z - s.z) < near);
  }

  // Moves a walking student along their path.
  #move(s, dt) {
    const walking = WALKING.has(s.state);
    s.waitFor = null;
    // Turning on the spot, stepping round.
    if (s.turn) {
      const t = s.turn;
      t.time += dt;
      const f = smooth(clamp(t.time / t.duration, 0, 1));
      s.heading = t.from + t.by * f;
      s.speed = 0;
      if (t.time >= t.duration) s.turn = null;
      return;
    }
    if (s.state === 'faceBoard') {
      s.speed = 0;
      return;
    }
    if (s.state === 'sitDown' || s.state === 'standUp') {
      // Slide from beside the seat onto it (or back), timed to the body's
      // own sit-down / stand-up movement.
      const t = clamp(s.timer / s.duration, 0, 1);
      const k = s.state === 'sitDown' ? s.body.sitCurve(t) : s.body.standCurve(t);
      s.x = s.from.x + (s.to.x - s.from.x) * k;
      s.z = s.from.z + (s.to.z - s.from.z) * k;
      s.heading = 0;
      s.speed = 0;
      return;
    }
    if (s.state === 'stepIn' || s.state === 'stepOut') {
      // A couple of short steps, forwards in and backwards out.
      const t = clamp(s.timer / s.duration, 0, 1);
      const k = smooth(t);
      const len = Math.hypot(s.to.x - s.from.x, s.to.z - s.from.z);
      s.x = s.from.x + (s.to.x - s.from.x) * k;
      s.z = s.from.z + (s.to.z - s.from.z) * k;
      s.heading = 0;
      s.speed = 0; // the feet step (see #steps), so no walking on the spot
      return;
    }
    if (!walking) {
      s.speed = 0;
      return;
    }

    // Next way point: on reaching this one, or a little early when the
    // straight way to the next one is clear of furniture for the whole body
    // (cutting the corner otherwise takes a skirt or a hand through a desk).
    while (s.pathIndex < s.path.length - 1) {
      const p = s.path[s.pathIndex];
      const d = Math.hypot(p.x - s.x, p.z - s.z);
      if (d < 0.06 || (d < 0.25 && this.nav.clearLine(s, s.path[s.pathIndex + 1], BODY_RADIUS, []))) s.pathIndex++;
      else break;
    }
    const target = s.path[s.pathIndex];
    if (!target) {
      s.speed = 0;
      return;
    }
    const dx = target.x - s.x;
    const dz = target.z - s.z;
    const dist = Math.hypot(dx, dz);
    const last = s.pathIndex === s.path.length - 1;
    if (s.body.legsOn) {
      // Setting off from standing: turn round on the spot first if the way
      // lies well off to one side; then let the walk move the feet.
      const off = angleTo(s.heading, Math.atan2(dx, dz));
      if (Math.abs(off) > 0.5 && dist > 0.05) {
        this.#startTurn(s, s.heading + off);
        s.speed = 0;
        return;
      }
      s.body.releaseFeet();
    }
    if (last && dist < 0.04) {
      s.x = target.x;
      s.z = target.z;
      s.speed = 0;
      return;
    }

    // Face a point a little way along the path (so the body starts round a
    // corner before reaching it); nearing the seat, come round to face the
    // board while still walking. Slow down for sharp turns and at the end.
    const ahead = this.#ahead(s, 0.5);
    // How far there still is to go, along the rest of the path.
    let remaining = dist;
    for (let i = s.pathIndex + 1; i < s.path.length; i++) remaining += Math.hypot(s.path[i].x - s.path[i - 1].x, s.path[i].z - s.path[i - 1].z);
    let want = Math.atan2(ahead.x - s.x, ahead.z - s.z);
    if (s.state === 'walk' && !s.leaving && !s.goingOut && remaining < 0.7) want += angleTo(want, 0) * smooth(1 - remaining / 0.7);
    const turn = angleTo(s.heading, want);
    s.heading += clamp(turn, -WALK_TURN_RATE * dt, WALK_TURN_RATE * dt);
    const bend = Math.abs(angleTo(s.heading, Math.atan2(dx, dz)));
    let speed = WALK_SPEED * clamp(1.15 - Math.max(Math.abs(turn), bend * 0.6) / 1.4, 0.1, 1);
    // Brake for the end of the way, except at the door on the way in (the
    // route to the seat carries straight on from there).
    if (s.state !== 'hallIn') speed = Math.min(speed, 0.15 + remaining * 1.6);
    speed *= this.#giveWay(s, dt, dx / dist, dz / dist, speed);
    s.speed += (speed - s.speed) * (1 - Math.exp(-8 * dt));

    // The feet follow the checked path; the body turns a moment behind,
    // which is how people round a corner.
    const step = Math.min(s.speed * dt, dist);
    const fx = Math.sin(s.heading) * 0.15 + (dx / (dist || 1)) * 0.85;
    const fz = Math.cos(s.heading) * 0.15 + (dz / (dist || 1)) * 0.85;
    const len = Math.hypot(fx, fz) || 1;
    s.x += (fx / len) * step;
    s.z += (fz / len) * step;
  }

  // How much a student slows down for whoever is in the way (1 = not at
  // all). (ux, uz): the direction they are walking in, at `speed`.
  #giveWay(s, dt, ux, uz, speed) {
    const fx = Math.sin(s.heading);
    const fz = Math.cos(s.heading);
    let factor = 1;
    let byTeacher = false;
    let waitFor = null;
    const slow = (f, isTeacher, other) => {
      if (f < factor) {
        factor = f;
        byTeacher = isTeacher;
        waitFor = other;
      }
    };
    const consider = (ox, oz, stopAt, isTeacher, other) => {
      const dx = ox - s.x;
      const dz = oz - s.z;
      const d = Math.hypot(dx, dz);
      if (d > 1.1 || d < 1e-4) return;
      const ahead = (dx * fx + dz * fz) / d;
      if (ahead < 0.5) return; // not in front
      const lateral = Math.abs(dx * fz - dz * fx);
      if (lateral > 0.4) return; // off to the side
      // Two students facing each other, about to pass side by side: only
      // one of them gives way. (Straight into each other, both stop.)
      if (other && other.speed > 0.05 && lateral > 0.3) {
        const head = Math.sin(other.heading) * -dx + Math.cos(other.heading) * -dz;
        if (head / d > 0.5 && this.#goesFirst(s, other)) return;
      }
      slow(clamp((d - stopAt) / 0.35, 0, 1), isTeacher, other);
    };
    const t = this.teacher;
    // The teacher counts once the student is in the room, or on the way in
    // through the doorway (from the hallway lane the teacher is never ahead).
    if (t && t.present && (s.x > DOOR.wallX || s.state === 'hallIn')) consider(t.x, t.z, 0.5, true, null);
    for (const o of this.list) {
      if (o === s || o.state === 'waiting' || o.state === 'gone' || SEATED.has(o.state)) continue;
      if (s.ignore.has(o.id)) {
        if (this.time < s.ignore.get(o.id)) continue;
        s.ignore.delete(o.id);
      }
      consider(o.x, o.z, 0.42, false, o);
      // Someone coming in from the side whose path is about to cross or
      // merge with this one: the one further from where they meet lets the
      // other go first. Only while the other is on the move, so two never
      // end up waiting for each other this way.
      if (WALKING.has(o.state) && o.speed > 0.1 && !this.#goesFirst(s, o)) slow(this.#crossing(s, o, ux, uz, speed), false, o);
    }
    // Standing still for somebody who, in the end, is waiting for this
    // student: nobody gets out of that by waiting, so after a while one of
    // them (of two, the one further ahead; of more, the one who came in
    // first) takes another way round, or if there is none, squeezes past the
    // one in front. A queue behind somebody waiting for the teacher, or for
    // a student busy with their chair, just waits.
    if (factor < 0.05) s.blocked += dt;
    else s.blocked = Math.max(0, s.blocked - dt * 2);
    s.waitFor = factor < 0.05 ? waitFor : null;
    if (s.blocked > 2.4 && s.waitFor) {
      const ring = this.#waitingRing(s);
      if (ring && (ring.length === 1 ? this.#goesFirst(s, ring[0]) : ring.every((o) => o.id > s.id))) {
        const o = s.waitFor;
        // One way round per jam: if that did not help, squeeze past.
        const again = s.wentRound && s.wentRound.id === o.id && this.time < s.wentRound.until;
        if (again || !this.#detour(s, o)) s.ignore.set(o.id, this.time + 3);
        s.blocked = 0;
      }
    }
    s.blockedByTeacher = byTeacher && factor < 0.05 ? (s.blockedByTeacher || 0) + dt : 0;
    return factor;
  }

  // A new route for s, the one waiting for o, that keeps clear of o and
  // everyone else nearby (and the teacher), if there is one: in an aisle too
  // narrow to pass in, back to the last gap between the rows and round by
  // another aisle.
  #detour(s, o) {
    const goal = s.path[s.path.length - 1];
    if (s.state !== 'walk' || s.routeGoal || !goal) return false;
    const around = this.#teacherBlock();
    for (const q of this.list) {
      if (q === s || q.state === 'waiting' || q.state === 'gone' || SEATED.has(q.state)) continue;
      if (Math.hypot(q.x - s.x, q.z - s.z) < 1.5) around.push({ x: q.x, z: q.z, r: BODY_RADIUS + 0.05 });
    }
    const path = this.nav.findPath({ x: s.x, z: s.z }, goal, RADIUS, around);
    if (!path) return false;
    s.path = path;
    s.pathIndex = 0;
    s.wentRound = { id: o.id, until: this.time + 10 };
    return true;
  }

  // How much s (walking along (ux, uz) at `speed`) slows down to let o go by:
  // from where both are heading, how close they would come over the next
  // moment, and how soon.
  #crossing(s, o, ux, uz, speed) {
    const px = o.x - s.x;
    const pz = o.z - s.z;
    const d = Math.hypot(px, pz);
    if (d < 1e-4 || d > 2.2 || (px * ux + pz * uz) / d < -0.3) return 1; // far away, or behind
    const vx = Math.sin(o.heading) * o.speed - ux * speed;
    const vz = Math.cos(o.heading) * o.speed - uz * speed;
    const vv = vx * vx + vz * vz;
    if (vv < 1e-4) return 1;
    const tc = Math.min(-(px * vx + pz * vz) / vv, 1.2); // time of closest approach
    if (tc <= 0) return 1; // moving apart
    if (Math.hypot(px + vx * tc, pz + vz * tc) > 0.5) return 1; // will pass clear
    return clamp((tc - 0.45) / 0.5, 0, 1);
  }

  // Of two students whose ways meet, whether s goes before o: the one who is
  // further ahead of the other (who has the other more off to the side)
  // goes first; face to face, the one who came in first. Always true for
  // exactly one of the two.
  #goesFirst(s, o) {
    const px = o.x - s.x;
    const pz = o.z - s.z;
    const sees = px * Math.sin(s.heading) + pz * Math.cos(s.heading); // o ahead of s
    const seen = -px * Math.sin(o.heading) - pz * Math.cos(o.heading); // s ahead of o
    if (Math.abs(sees - seen) > 0.05) return sees < seen;
    return s.id < o.id;
  }

  // The students s is waiting for, if that chain of waiting comes back round
  // to s; otherwise null.
  #waitingRing(s) {
    const ring = [];
    for (let o = s.waitFor; o && ring.length < this.list.length; o = o.waitFor) {
      if (o === s) return ring;
      ring.push(o);
    }
    return null;
  }

  // Places the body and keeps its animation in step with what it is doing.
  #pose(s, dt) {
    const body = s.body;
    body.object.position.set(s.x, 0, s.z);
    body.object.rotation.y = s.heading;
    if (LOCOMOTION.has(s.state)) {
      body.locomote(s.speed, s.state === 'faceBoard' ? angleTo(s.heading, 0) : 0);
    }
    // Where to look: seated students follow the lesson.
    let look = null;
    if (s.state === 'seated') look = this.#seatedLook(s);
    else if (s.state === 'walk' && this.teacher.present && Math.random() < 0.002) s.glance = this.time + 1.5;
    if (!look && s.glance > this.time && this.teacher.present) look = this.#teacherHead();
    body.lookAt(look);
    if (s.state === 'waiting') return; // not here yet (and out of sight)
    // The bag, notebook and writing (which may want the eyes and hands).
    const free = s.state === 'seated' && !s.handUp && !s.handAt && this.time >= s.talkUntil;
    s.kit.update(dt, free, Math.hypot(s.x - this.teacher.x, s.z - this.teacher.z), this.focus || this.board);
    body.update(dt);
  }

  #teacherHead() {
    return new THREE.Vector3(this.teacher.x, this.teacher.eyeY || PLAYER.eyeHeight, this.teacher.z);
  }

  // Seated students mostly watch the teacher (or the board while it is being
  // written on), sometimes glance at their notes or out of the window.
  #seatedLook(s) {
    if (this.time > s.lookUntil) {
      const r = Math.random();
      s.lookKind = r < 0.8 ? 'lesson' : r < 0.91 ? 'notes' : r < 0.96 ? 'neighbour' : 'window';
      s.lookUntil = this.time + (s.lookKind === 'lesson' ? 4 + Math.random() * 7 : 1 + Math.random() * 1.8);
      if (s.lookKind === 'notes') {
        if (s.kit.onDesk) s.kit.notebook.object.getWorldPosition(s.lookTarget);
        else s.lookTarget.set(s.seat.x + (Math.random() - 0.5) * 0.2, 0.79, s.seat.z + 0.35);
      }
      if (s.lookKind === 'window') s.lookTarget.set(4.0, 1.6, s.seat.z + (Math.random() - 0.5) * 2);
      if (s.lookKind === 'neighbour') s.lookTarget.set(s.seat.x + (Math.random() < 0.5 ? -1.8 : 1.8), 1.05, s.seat.z);
    }
    if (s.handUp || this.time < s.talkUntil) return this.teacher.present ? this.#teacherHead() : null;
    if (s.lookKind === 'lesson') return this.focus || (this.teacher.present ? this.#teacherHead() : null);
    return s.lookTarget;
  }

  // Where a student approaches a seat from: the side of the chair nearer the
  // door by walking distance, and how far that is.
  #approach(seat) {
    let best = null;
    for (const sign of [-1, 1]) {
      const spot = seat.side(sign);
      if (this.world.collision.distance(spot.x, spot.z) < RADIUS - 0.02) continue;
      const path = this.nav.findPath(this.inside, spot, RADIUS);
      if (!path) continue;
      let length = 0;
      let prev = this.inside;
      for (const p of path) {
        length += Math.hypot(p.x - prev.x, p.z - prev.z);
        prev = p;
      }
      if (!best || length < best.length) best = { side: sign, length };
    }
    return best;
  }
}

// ---- floor shadows ---------------------------------------------------------------------

function makeShadows(scene, max) {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(0,0,0,0.5)');
  g.addColorStop(0.55, 'rgba(0,0,0,0.25)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const geometry = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const mesh = new THREE.InstancedMesh(geometry, material, max);
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  scene.add(mesh);
  return mesh;
}

const tmpMatrix = new THREE.Matrix4();
const tmpScale = new THREE.Vector3();
const tmpPos = new THREE.Vector3();
const tmpQuat = new THREE.Quaternion();
function setShadow(mesh, i, x, z, width, depth) {
  if (i >= mesh.instanceMatrix.count) return;
  tmpPos.set(x, 0.004, z);
  tmpScale.set(width, 1, depth);
  tmpMatrix.compose(tmpPos, tmpQuat, tmpScale);
  mesh.setMatrixAt(i, tmpMatrix);
}

function pickOne(list) {
  return list[Math.floor(Math.random() * list.length)];
}

// A plausible wrong answer: the right one with its number nudged.
function wrongAnswer(answer) {
  const m = /-?\d+(\.\d+)?/.exec(answer);
  if (!m) return answer === 'x' ? 'y' : '0';
  const n = Number(m[0]);
  const options = [n + 1, n - 1, n + 2, n - 2, n + 10, n * 2, Math.round(n / 2)].filter((v) => v !== n && v >= 0);
  const wrong = options[Math.floor(Math.random() * options.length)];
  // Fractions: nudge the top only.
  return answer.slice(0, m.index) + String(wrong) + answer.slice(m.index + m[0].length);
}

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
