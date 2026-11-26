// The students' bodies: who they look like and how they move.
//
// The characters come from assets/students/ (built from openly licensed
// models by tools/build-students.mjs). Each comes with its own walking,
// standing, sitting-down, seated and standing-up animations. Here every
// student gets a body of their own: a copy of one of the characters with
// their own hair colour, skin tone and height, lit like the rest of the room.
//
// A body is driven by students.js through a small set of calls:
//   locomote(speed)       stand (0) or walk (metres per second, < 0 backwards)
//   sitDown() / standUp() start sitting down / standing up, return the time
//   sitCurve(t) / standCurve(t)  how far the feet have moved at time t (0..1)
//   sitIdle(), fidget()   while seated
//   lookAt(point | null)  turn the head (and eyes) towards a point
//   raiseHand(on)         put a hand up (or down)
//   update(dt)

import * as THREE from './three.js';
import { CHAIR, DOOR } from './config.js';
import { loadGLTF } from './world.js';

const BASE = new URL('../assets/students/', import.meta.url);

// Hair colours a Japanese high-school class might have.
const HAIR = {
  girl: ['#17181f', '#1d1f2c', '#2b221f', '#3b2a22', '#4a3126', '#5c3a28', '#192438'],
  boy: ['#18181d', '#222226', '#2e241f', '#3d2d24', '#57402f', '#c7967c'],
};
// Gentle variations on skin tone (multipliers on the painted skin).
const SKIN = ['#ffffff', '#fff6ee', '#f7e9dc', '#f0dccb', '#e6cdb8'];
// How brightly a student glows in the hallway, where nothing lights them
// (see #hallwayLight): as bright as the hallway's walls, which are drawn at
// 0.74 of their colour, and only a little darker than in the room's shade.
const HALL_GLOW = 0.74;

const Y = new THREE.Vector3(0, 1, 0);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const smooth = (t) => t * t * (3 - 2 * t);
const pick = (list) => list[Math.floor(Math.random() * list.length)];

// Loads the students. `suffix` lets a host that only serves text use base64
// copies of the files (see README). `onProgress` gets 0..1.
export async function loadCast({ onProgress = () => {}, suffix = '', shadows = true } = {}) {
  const catalog = await (await fetch(new URL('students.json', BASE))).json();
  const total = catalog.characters.reduce((n, c) => n + c.bytes, 0);
  const done = new Map();
  const report = () => onProgress([...done.values()].reduce((a, b) => a + b, 0) / total);
  const templates = await Promise.all(
    catalog.characters.map(async (c) => {
      const gltf = await loadGLTF(new URL(c.file + suffix, BASE).href, c.bytes, (f) => {
        done.set(c.id, f * c.bytes);
        report();
      });
      return makeTemplate(gltf, c);
    }),
  );
  return new Cast(templates, catalog.credits, shadows);
}

// Prepares a loaded character: lit materials, clips by name, measurements.
function makeTemplate(gltf, entry) {
  const info = findInfo(gltf.scene);
  const materials = new Map();
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    if (!materials.has(o.material)) materials.set(o.material, litMaterial(o.material));
    o.material = materials.get(o.material);
  });
  const clips = {};
  for (const clip of gltf.animations) clips[clip.name] = clip;
  return { id: entry.id, kind: entry.kind, scene: gltf.scene, clips, info };
}

function findInfo(scene) {
  let info = null;
  scene.traverse((o) => {
    if (!info && o.userData && o.userData.student) info = o.userData.student;
  });
  if (!info) throw new Error('A student model is missing its build information.');
  return info;
}

// The characters were made for a toon shader and arrive unlit. Lit materials
// let the classroom's sun and shade fall on them; a share of self-light keeps
// their painted colours as bright as the artist meant.
function litMaterial(source) {
  const m = new THREE.MeshLambertMaterial({
    name: source.name,
    map: source.map,
    color: source.color.clone(),
    emissive: source.color.clone(),
    emissiveMap: source.map,
    emissiveIntensity: 0.38,
    side: source.side,
    alphaTest: source.alphaTest,
    alphaToCoverage: source.alphaTest > 0,
  });
  m.userData.role = roleOf(source.name);
  return m;
}

function roleOf(name) {
  if (/_HAIR/.test(name)) return /_HAIR_02$/.test(name) ? 'hairExtra' : 'hair';
  if (/Face_00_SKIN|Body_00_SKIN/.test(name)) return 'skin';
  if (/AccessoryNeck/.test(name)) return 'neck';
  return 'other';
}

class Cast {
  constructor(templates, credits, shadows) {
    this.templates = templates;
    this.credits = credits;
    this.shadows = shadows;
    this.byKind = { girl: templates.filter((t) => t.kind === 'girl'), boy: templates.filter((t) => t.kind === 'boy') };
  }

  // Looks for `n` students: roughly half boys and half girls, nobody quite
  // the same as anybody else.
  pickLooks(n) {
    const looks = [];
    const boys = Math.round(n * (0.4 + Math.random() * 0.2));
    for (let i = 0; i < n; i++) {
      const kind = i < boys ? 'boy' : 'girl';
      const pool = this.byKind[kind].length ? this.byKind[kind] : this.templates;
      const template = pool[i % pool.length];
      looks.push({
        template,
        hair: pick(HAIR[kind]),
        skin: pick(SKIN),
        height: kind === 'boy' ? 1.64 + Math.random() * 0.14 : 1.53 + Math.random() * 0.13,
      });
    }
    // Mix them up so the boys don't all come in first.
    for (let i = looks.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [looks[i], looks[j]] = [looks[j], looks[i]];
    }
    return looks;
  }

  create(look) {
    return new Body(look, this.shadows);
  }
}

class Body {
  constructor(look, shadows) {
    const t = look.template;
    this.info = t.info;
    this.scale = look.height / t.info.height;

    this.object = new THREE.Group(); // at the feet; turned by the director
    this.model = THREE.SkeletonUtils.clone(t.scene);
    this.model.scale.setScalar(this.scale);
    this.object.add(this.model);

    // Own copies of the materials, tinted for this student.
    const copies = new Map();
    this.blinkers = [];
    this.model.traverse((o) => {
      if (!o.isMesh) return;
      if (!copies.has(o.material)) copies.set(o.material, tint(o.material.clone(), look, o.material));
      o.material = copies.get(o.material);
      o.castShadow = shadows;
      o.receiveShadow = true;
      if (o.morphTargetDictionary && o.morphTargetDictionary.blink !== undefined) this.blinkers.push(o);
    });
    this.materials = [...copies.values()];
    // How each one is lit in the classroom, to come back to from the hallway.
    this.roomLight = this.materials.map((m) => ({ color: m.color.clone(), glow: m.emissiveIntensity }));
    this.hallway = 0; // 0 in the classroom, 1 in the hallway

    // A skinned mesh is culled (and left out of shadows) by a sphere worked
    // out once, in whatever pose it was in at the time. A head that has since
    // sat down drifts out of its sphere and vanishes near the edges of the
    // view. So every piece gets one sphere around the whole body in any pose
    // (walking, seated, a hand up).
    this.model.updateMatrixWorld(true);
    const toModel = this.model.matrixWorld.clone().invert();
    const h = t.info.height;
    this.model.traverse((o) => {
      if (!o.isSkinnedMesh) return;
      const meshToModel = toModel.clone().multiply(o.matrixWorld);
      const centre = new THREE.Vector3(0, h * 0.5, 0).applyMatrix4(meshToModel.clone().invert());
      o.boundingSphere = new THREE.Sphere(centre, (h * 0.8) / meshToModel.getMaxScaleOnAxis());
    });

    // Bones the code moves directly.
    this.bones = {};
    for (const [humanoid, name] of Object.entries(t.info.bones)) {
      const bone = this.model.getObjectByName(name);
      if (bone) this.bones[humanoid] = bone;
    }
    // No clip moves the eyes, so nothing puts them back between frames: keep
    // their rest pose for #turnHead to start from.
    this.eyes = [this.bones.leftEye, this.bones.rightEye].filter(Boolean).map((bone) => ({ bone, rest: bone.quaternion.clone() }));

    // Animation.
    this.mixer = new THREE.AnimationMixer(this.model);
    this.actions = {};
    for (const [name, clip] of Object.entries(t.clips)) {
      const action = this.mixer.clipAction(clip);
      const once = name === 'sitDown' || name === 'standUp';
      action.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity);
      action.clampWhenFinished = once;
      action.weight = 0;
      action.enabled = true;
      action.play();
      action.time = Math.random() * clip.duration; // out of step with everyone else
      this.actions[name] = { action, weight: 0, target: 0 };
    }
    this.mode = 'stand';
    this.seatedLoop = Math.random() < 0.75 ? 'sitIdle' : 'sitTalk';
    this.#setTargets({ idle: 1 });
    for (const a of Object.values(this.actions)) a.weight = a.target;
    this.walkSpeed = t.info.walkSpeed * this.scale;

    // Head turning, blinking, hand raising.
    this.look = { target: null, yaw: 0, pitch: 0, weight: 0 };
    this.blinkAt = 1 + Math.random() * 4;
    this.blinkT = -1;
    this.hand = { on: false, weight: 0 };
    this.fidgetUntil = 0;
    this.time = 0;
    this.lift = 0; // raise or lower the whole body while seated, to fit the chair
  }

  dispose() {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.model);
    for (const m of this.materials) m.dispose();
    // Every skinned mesh has its own copy of the skeleton, and with it a
    // bone texture on the graphics card.
    this.model.traverse((o) => {
      if (o.isSkinnedMesh) o.skeleton.dispose();
    });
  }

  // ---- what the director asks for -------------------------------------------------

  locomote(speed) {
    this.mode = 'stand';
    this.speed = speed;
    const w = smooth(clamp((Math.abs(speed) - 0.05) / 0.4, 0, 1));
    this.#setTargets({ idle: 1 - w, walk: w });
    const walk = this.actions.walk;
    if (walk) walk.action.timeScale = Math.abs(speed) < 0.02 ? 1 : clamp(Math.abs(speed) / this.walkSpeed, 0.45, 1.8) * Math.sign(speed);
  }

  sitDown() {
    return this.#oneShot('sitDown', 0.9);
  }

  standUp() {
    return this.#oneShot('standUp', 0.85);
  }

  // Sitting still (the hands rest in the lap, ready to go up).
  sitIdle() {
    this.mode = 'seated';
    this.seatedLoop = 'sitIdle';
    this.#setTargets({ sitIdle: 1 });
  }

  // A little life while seated: switch between sitting still and chatting
  // (with hands). `loop` picks one.
  fidget(loop = null) {
    if (this.mode !== 'seated') return;
    this.seatedLoop = loop || pick(['sitTalk', 'sitIdle', 'sitIdle']);
    this.#setTargets({ [this.seatedLoop]: 1 });
  }

  // How far along the sideways slide onto the seat the feet are at time t.
  sitCurve(t) {
    return smooth(clamp((t - 0.05) / 0.7, 0, 1));
  }

  standCurve(t) {
    return smooth(clamp((t - 0.25) / 0.65, 0, 1));
  }

  // Where the feet go so that the hips land on the (pulled out) seat.
  seatedRoot(seat) {
    const h = this.info.seatedHips; // hips relative to the feet, unscaled
    const s = this.scale;
    // Sit a touch higher or lower so the hips rest on this chair's seat.
    this.liftWanted = clamp(seat.seatY + CHAIR.seatClearance - h[1] * s, -0.04, 0.06);
    return { x: seat.seatPoint.x - h[0] * s, z: seat.seatPoint.z - h[2] * s };
  }

  lookAt(point) {
    this.look.target = point;
  }

  raiseHand(on) {
    this.hand.on = on;
  }

  get handUp() {
    return this.hand.weight > 0.8;
  }

  // ---- per frame -------------------------------------------------------------------

  update(dt) {
    this.time += dt;
    // Fade animation weights towards their targets.
    const k = 1 - Math.exp(-dt / 0.14);
    let seatedness = 0;
    for (const [name, a] of Object.entries(this.actions)) {
      a.weight += (a.target - a.weight) * k;
      if (a.weight < 0.002 && a.target === 0) a.weight = 0;
      a.action.setEffectiveWeight(a.weight);
      if (name === 'sitIdle' || name === 'sitTalk') seatedness += a.weight;
      if (name === 'sitDown') seatedness += a.weight * clamp(a.action.time / a.action.getClip().duration / 0.6, 0, 1);
      if (name === 'standUp') seatedness += a.weight * (1 - clamp(a.action.time / a.action.getClip().duration / 0.6, 0, 1));
    }
    this.mixer.update(dt);
    this.model.position.y = (this.liftWanted || 0) * clamp(seatedness, 0, 1);
    this.object.updateMatrixWorld(true);

    this.#limitLean();
    this.#blink(dt);
    this.#turnHead(dt);
    this.#raiseHand(dt);
    this.#hallwayLight();
  }

  // The hallway has no windows, and its surfaces are drawn evenly lit by
  // hand. But past the end of the classroom nothing there stops the sun, so a
  // student would walk along it in full sunlight. In the hallway a body is
  // lit evenly too: no light from the scene (diffuse colour black), only its
  // own glow, turned up to the hallway's brightness. It fades across the
  // doorway, so nobody changes in a single step.
  #hallwayLight() {
    const f = smooth(clamp((DOOR.wallX + 0.15 - this.object.position.x) / 0.5, 0, 1));
    if (f === this.hallway) return; // nothing to change
    this.hallway = f;
    this.materials.forEach((m, i) => {
      const room = this.roomLight[i];
      m.color.copy(room.color).multiplyScalar(1 - f);
      m.emissiveIntensity = room.glow + (HALL_GLOW - room.glow) * f;
    });
  }

  // The library's sit-down and stand-up lean far forward, as if there were
  // open floor in front of the chair. With a desk there, the head would dip
  // into it, so straighten the back by however much the head leans past the
  // hips beyond a natural amount.
  #limitLean() {
    if (this.mode !== 'sitDown' && this.mode !== 'standUp') return;
    const { hips, head, spine, chest } = this.bones;
    if (!hips || !head || !spine || !chest) return;
    this.object.getWorldQuaternion(q1);
    q4.copy(q1).invert();
    head.getWorldPosition(v1);
    hips.getWorldPosition(v2);
    v1.sub(v2).applyQuaternion(q4); // head relative to hips, in the body's frame
    const allowed = 0.12 * this.scale;
    if (v1.z <= allowed || v1.y <= 0.05) return;
    const angle = (Math.atan2(v1.z, v1.y) - Math.atan2(allowed, v1.y)) * 0.9 * this.actions[this.mode].weight;
    const right = v3.set(1, 0, 0).applyQuaternion(q1);
    applyWorldTurn(spine, q5.setFromAxisAngle(right, -angle * 0.5));
    applyWorldTurn(chest, q5.setFromAxisAngle(right, -angle * 0.5));
  }

  // ---- internals ----------------------------------------------------------------------

  #oneShot(name, speed) {
    const a = this.actions[name];
    this.mode = name;
    a.action.reset();
    a.action.timeScale = speed;
    a.action.play();
    this.#setTargets({ [name]: 1 });
    return a.action.getClip().duration / speed;
  }

  #setTargets(weights) {
    for (const [name, a] of Object.entries(this.actions)) a.target = weights[name] || 0;
  }

  #blink(dt) {
    if (!this.blinkers.length) return;
    if (this.blinkT < 0 && this.time >= this.blinkAt) this.blinkT = 0;
    let v = 0;
    if (this.blinkT >= 0) {
      this.blinkT += dt;
      const t = this.blinkT / 0.16;
      v = t < 0.5 ? t * 2 : Math.max(0, 2 - t * 2);
      if (t >= 1) {
        this.blinkT = -1;
        this.blinkAt = this.time + 1.5 + Math.random() * 4.5;
        v = 0;
      }
    }
    for (const m of this.blinkers) m.morphTargetInfluences[0] = v;
  }

  // Turns neck and head (and a little the eyes) towards the look target.
  #turnHead(dt) {
    const L = this.look;
    const head = this.bones.head;
    const neck = this.bones.neck;
    // The eyes turn from rest each frame (they have no animation to reset
    // them, so otherwise every frame's turn would add to the last).
    for (const eye of this.eyes) eye.bone.quaternion.copy(eye.rest);
    if (!head || !neck) return;
    let wantYaw = 0;
    let wantPitch = 0;
    let wantWeight = 0;
    if (L.target) {
      head.getWorldPosition(v1);
      v2.copy(L.target).sub(v1);
      // Into the body's own frame (facing +Z).
      this.object.getWorldQuaternion(q1).invert();
      v2.applyQuaternion(q1);
      wantYaw = clamp(Math.atan2(v2.x, v2.z), -1.15, 1.15);
      wantPitch = clamp(Math.atan2(v2.y, Math.hypot(v2.x, v2.z)), -0.6, 0.45);
      wantWeight = Math.abs(Math.atan2(v2.x, v2.z)) > 2.2 ? 0.3 : 1; // behind: don't wrench the neck
    }
    const k = 1 - Math.exp(-dt * 4.5);
    L.yaw += (wantYaw - L.yaw) * k;
    L.pitch += (wantPitch - L.pitch) * k;
    L.weight += (wantWeight - L.weight) * k;
    if (L.weight < 0.001) return;

    this.object.getWorldQuaternion(q1);
    const turn = q2.setFromEuler(e1.set(-L.pitch * L.weight, L.yaw * L.weight, 0, 'YXZ'));
    // From the body's frame into the world: R * turn * R^-1.
    const worldTurn = q3.copy(q1).multiply(turn).multiply(q4.copy(q1).invert());
    // The neck takes about a third of the turn; the head (which moves with
    // the neck) adds the rest.
    applyWorldTurn(neck, q5.identity().slerp(worldTurn, 0.35));
    applyWorldTurn(head, q5.identity().slerp(worldTurn, 0.65));
    // Whatever the neck and head could not turn, the eyes make up a little.
    for (const eye of this.eyes) applyWorldTurn(eye.bone, q5.identity().slerp(worldTurn, 0.15));
  }

  // A hand up for a question: the right arm lifts, straight up, slightly
  // forward. Blended on top of whatever the body is doing.
  #raiseHand(dt) {
    const H = this.hand;
    H.weight += ((H.on ? 1 : 0) - H.weight) * (1 - Math.exp(-dt * 5));
    if (H.weight < 0.002) {
      H.weight = 0;
      return;
    }
    const upper = this.bones.rightUpperArm;
    const lower = this.bones.rightLowerArm;
    const hand = this.bones.rightHand;
    if (!upper || !lower || !hand) return;
    this.object.getWorldQuaternion(q1);
    // Up, a little out to the side and forward, in the body's frame.
    const up = v3.set(-0.18, 1, 0.12).normalize().applyQuaternion(q1);
    aim(upper, lower, up, H.weight);
    aim(lower, hand, up, H.weight);
    const fingers = this.bones.rightMiddleProximal;
    if (fingers) aim(hand, fingers, up, H.weight * 0.8);
  }
}

// Gives a copied material this student's hair or skin colour.
function tint(m, look, original) {
  const role = original.userData.role;
  if (role === 'hair' || role === 'hairExtra') {
    if (role === 'hair' || original.color.getHex() !== 0xffffff) {
      m.color.set(look.hair);
      m.emissive.set(look.hair);
    }
  } else if (role === 'skin') {
    m.color.copy(original.color).multiply(new THREE.Color(look.skin));
    m.emissive.copy(m.color);
  }
  m.userData.role = role;
  return m;
}

// Turns a bone by `turn` (a rotation in world space) on top of its pose.
function applyWorldTurn(bone, turn) {
  bone.getWorldQuaternion(q6);
  q6.premultiply(turn);
  bone.parent.getWorldQuaternion(q7).invert();
  bone.quaternion.copy(q7.multiply(q6));
  bone.updateMatrixWorld(true);
}

// Points `bone` (towards its `child`) along the world direction `dir`, by
// `weight` (0..1) of the way.
function aim(bone, child, dir, weight) {
  bone.getWorldPosition(v1);
  child.getWorldPosition(v2);
  v2.sub(v1).normalize();
  q8.setFromUnitVectors(v2, dir);
  q8.slerp(q0, 1 - weight);
  applyWorldTurn(bone, q8);
}

const v1 = new THREE.Vector3();
const v2 = new THREE.Vector3();
const v3 = new THREE.Vector3();
const q0 = new THREE.Quaternion();
const q1 = new THREE.Quaternion();
const q2 = new THREE.Quaternion();
const q3 = new THREE.Quaternion();
const q4 = new THREE.Quaternion();
const q5 = new THREE.Quaternion();
const q6 = new THREE.Quaternion();
const q7 = new THREE.Quaternion();
const q8 = new THREE.Quaternion();
const e1 = new THREE.Euler();
