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
import { useBackpackModel, makeGlasses } from './props.js';

const BASE = new URL('../assets/students/', import.meta.url);

// Hair colours a Japanese high-school class might have.
const HAIR = {
  girl: ['#17181f', '#1d1f2c', '#2b221f', '#3b2a22', '#4a3126', '#5c3a28', '#192438', '#6b4a35', '#7a4536', '#2a1a17'],
  boy: ['#18181d', '#222226', '#2e241f', '#3d2d24', '#57402f', '#c7967c', '#4a3a30', '#6a5038'],
};
// Gentle variations on skin tone (multipliers on the painted skin).
const SKIN = ['#ffffff', '#fff6ee', '#f7e9dc', '#f0dccb', '#e6cdb8', '#dcc0a6'];
// Eye colours (the painted iris is recoloured, keeping its light and dark).
const EYES = ['#6b4228', '#4a3020', '#7d6440', '#55657a', '#4c6a50', '#3a3238', '#8a5a34'];
// Some wear glasses; frame colours.
const GLASSES = ['#232328', '#232328', '#5a3a2a', '#8a2f36', '#9aa2ad', '#2c3e6a'];
// How brightly a student glows in the hallway, where nothing lights them
// (see #hallwayLight): as bright as the hallway's walls, which are drawn at
// 0.74 of their colour, and only a little darker than in the room's shade.
const HALL_GLOW = 0.74;

const Y = new THREE.Vector3(0, 1, 0);
// Small face and eye pieces: inside the head's own shadow, so not worth
// drawing into the sun's shadow map.
const FACE_PARTS = /Face(Brow|Mouth|Eyelash|Eyeline)|Eye(Iris|Highlight|White|Extra)/;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const smooth = (t) => t * t * (3 - 2 * t);
const pick = (list) => list[Math.floor(Math.random() * list.length)];

// Loads the students. `suffix` lets a host that only serves text use base64
// copies of the files (see README). `onProgress` gets 0..1.
export async function loadCast({ onProgress = () => {}, suffix = '', shadows = true, anisotropy = 1 } = {}) {
  const catalog = await (await fetch(new URL('students.json', BASE))).json();
  const total = catalog.characters.reduce((n, c) => n + c.bytes, 0);
  const done = new Map();
  const report = () => onProgress([...done.values()].reduce((a, b) => a + b, 0) / total);
  // Their backpack (small; without it they get a simpler one made in code).
  const bag = loadGLTF(new URL(`../props/backpack.glb${suffix}`, BASE).href, 15880)
    .then((gltf) => useBackpackModel(gltf.scene))
    .catch(() => {});
  const templates = await Promise.all(
    catalog.characters.map(async (c) => {
      const gltf = await loadGLTF(new URL(c.file + suffix, BASE).href, c.bytes, (f) => {
        done.set(c.id, f * c.bytes);
        report();
      });
      return makeTemplate(gltf, c, anisotropy);
    }),
  );
  await bag;
  return new Cast(templates, catalog.credits, shadows);
}

// Prepares a loaded character: lit materials, clips by name, measurements.
function makeTemplate(gltf, entry, anisotropy) {
  const info = findInfo(gltf.scene);
  const materials = new Map();
  const textures = new Set();
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    if (!materials.has(o.material)) materials.set(o.material, litMaterial(o.material));
    o.material = materials.get(o.material);
    if (o.material.map) textures.add(o.material.map);
  });
  // Smaller copies of each texture for when a student is further away
  // (without them hair, eyes and seams sparkle and crawl at a distance).
  for (const t of textures) {
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.anisotropy = anisotropy;
    t.needsUpdate = true;
  }
  const clips = {};
  for (const clip of gltf.animations) clips[clip.name] = clip;
  info.feet = {
    rest: sampleFeet(gltf.scene, info, null), // standing on the floor, by construction
    stand: sampleFeet(gltf.scene, info, clips.idle),
    seated: sampleFeet(gltf.scene, info, clips.sitIdle),
  };
  return { id: entry.id, kind: entry.kind, naturalHair: entry.naturalHair || 0, scene: gltf.scene, clips, info };
}

// Where the feet are (relative to the character's origin, facing +Z,
// unscaled) at the start of `clip`; the pose is put back afterwards.
function sampleFeet(scene, info, clip) {
  const out = {};
  const saved = [];
  scene.traverse((o) => {
    if (o.isBone) saved.push([o, o.position.clone(), o.quaternion.clone()]);
  });
  const mixer = new THREE.AnimationMixer(scene);
  if (clip) {
    mixer.clipAction(clip).play();
    mixer.update(0);
  }
  scene.updateMatrixWorld(true);
  const toLocal = scene.matrixWorld.clone().invert();
  for (const side of ['left', 'right']) {
    const foot = scene.getObjectByName(info.bones[`${side}Foot`]);
    out[side] = foot ? foot.getWorldPosition(new THREE.Vector3()).applyMatrix4(toLocal) : new THREE.Vector3();
  }
  mixer.stopAllAction();
  if (clip) mixer.uncacheClip(clip);
  for (const [o, p, q] of saved) {
    o.position.copy(p);
    o.quaternion.copy(q);
  }
  scene.updateMatrixWorld(true);
  return out;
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
  if (/EyeIris/.test(name)) return 'iris';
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
        hair: Math.random() < template.naturalHair ? null : pick(HAIR[kind]), // null: their own
        skin: pick(SKIN),
        eyes: pick(EYES),
        glasses: Math.random() < 0.2 ? pick(GLASSES) : null,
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
    shareSkeletons(this.model);

    // Own copies of the materials, tinted for this student.
    const copies = new Map();
    this.blinkers = [];
    this.model.traverse((o) => {
      if (!o.isMesh) return;
      if (!copies.has(o.material)) copies.set(o.material, tint(o.material.clone(), look, o.material));
      o.material = copies.get(o.material);
      o.castShadow = shadows && !FACE_PARTS.test(o.material.name);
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
    if (look.glasses) this.#putOnGlasses(look.glasses);
    this.eyes = [this.bones.leftEye, this.bones.rightEye].filter(Boolean);
    // Bones the code turns on top of the animation (head, back, arms, eyes).
    // three.js only writes an animated value into a bone when it changes, so
    // on a still track (the spine, sitting) or with no track at all (the
    // eyes) those turns would pile up frame after frame. Each frame they are
    // first put back to the animation's own pose.
    this.layered = ['spine', 'chest', 'upperChest', 'neck', 'head', 'leftEye', 'rightEye', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightUpperArm', 'rightLowerArm', 'rightHand', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot']
      .map((k) => this.bones[k])
      .filter(Boolean)
      .map((bone) => ({ bone, pose: bone.quaternion.clone() }));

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
    // If the standing animation puts the soles under the floor, stand that
    // much taller.
    const F = t.info.feet;
    this.standLift = Math.max(0, Math.min(F.rest.left.y - F.stand.left.y, F.rest.right.y - F.stand.right.y)) * this.scale;

    // Head turning, blinking, hand raising.
    this.look = { target: null, yaw: 0, pitch: 0, weight: 0, yawSpeed: 0, pitchSpeed: 0 };
    this.blinkAt = 1 + Math.random() * 4;
    this.blinkT = -1;
    this.hand = { on: false, weight: 0, p: 0 }; // p: how far along the raise (0 down .. 1 up)
    // Arms reaching for a point (writing, unpacking): where the wrist should
    // be, which way the elbow points, which way the fingers point; eased in
    // and out over the animation.
    const arm = () => ({ target: new THREE.Vector3(), pole: new THREE.Vector3(), fingers: new THREE.Vector3(), on: false, weight: 0 });
    this.arms = { right: arm(), left: arm() };
    this.pencilTip = null; // while writing: where the pencil tip must be (world)
    this.pencil = null;
    this.bag = null;
    this.lean = { want: 0, now: 0 }; // leaning forward over the desk (radians)
    // Feet kept planted on the floor while the body moves without walking
    // (stepping beside the desk, sitting down sideways, turning on the
    // spot): each stays where it is, or steps along a little arc to where it
    // should be, and the legs reach for it.
    const leg = (side) => ({
      side,
      at: new THREE.Vector3(), // where the foot is (world)
      from: new THREE.Vector3(),
      to: new THREE.Vector3(),
      t0: 0,
      t1: 0,
      lift: 0,
      stepping: false,
    });
    this.legs = { left: leg('left'), right: leg('right') };
    this.legsOn = false;
    this.legWeight = 0;
    this.look.lowest = -0.6; // how far down the head may look
    this.desk = null; // while seated: {top, edgeZ} of the desk in front
    this.deskLift = { left: 0, right: 0 };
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
    if (this.glasses) this.glasses.geometry.dispose();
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
    return smooth(clamp((t - 0.05) / 0.6, 0, 1)); // the hips come back from the desk as they rise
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

  // Keeps both feet where they are now until released or stepped.
  plantFeet() {
    if (this.legsOn) return;
    this.object.updateMatrixWorld(true);
    for (const L of Object.values(this.legs)) {
      const foot = this.bones[`${L.side}Foot`];
      if (foot) foot.getWorldPosition(L.at);
      L.stepping = false;
    }
    this.legsOn = true;
  }

  // Lets the animation move the feet again.
  releaseFeet() {
    this.legsOn = false;
  }

  // Steps the `side` foot to `to` (world) between t0 and t1 seconds from
  // now, lifting it `lift` metres on the way.
  step(side, to, t0, t1, lift = 0.06) {
    const L = this.legs[side];
    L.from.copy(L.at);
    L.to.copy(to);
    L.t0 = this.time + t0;
    L.t1 = this.time + Math.max(t1, t0 + 0.05);
    L.lift = lift;
    L.stepping = true;
  }

  // Where the `side` foot stands (world) with the body at (x, z) facing
  // `heading`, standing or seated.
  footAt(side, x, z, heading, seated = false, out = new THREE.Vector3()) {
    const f = this.info.feet[seated ? 'seated' : 'stand'][side];
    const c = Math.cos(heading);
    const sn = Math.sin(heading);
    const fx = f.x * this.scale;
    const fz = f.z * this.scale;
    // No lower than in the rest pose, where the soles are on the floor.
    const y = Math.max(f.y, this.info.feet.rest[side].y) * this.scale;
    return out.set(x + fx * c + fz * sn, y, z - fx * sn + fz * c);
  }

  raiseHand(on) {
    this.hand.on = on;
  }

  // Reaches the `side` ('left' or 'right') wrist to `point` (world), the
  // elbow out towards `pole` and the fingers along `fingers` (both world
  // directions; null means the body's usual ones for writing). No point lets
  // the arm go back to what the animation is doing.
  reach(side, point, pole = null, fingers = null) {
    const a = this.arms[side];
    if (!point) {
      a.on = false;
      return;
    }
    a.on = true;
    a.target.copy(point);
    this.object.getWorldQuaternion(q1);
    const s = side === 'right' ? -1 : 1; // the body's right is -x (it faces +z)
    a.pole.copy(pole || v3.set(0.85 * s, -0.45, -0.25)).normalize();
    if (!pole) a.pole.applyQuaternion(q1);
    a.fingers.copy(fingers || v3.set(-0.3 * s, -0.55, 0.78)).normalize();
    if (!fingers) a.fingers.applyQuaternion(q1);
  }

  // While writing: the right hand moves so the pencil tip is at `point`
  // (world); null stops.
  writeAt(point) {
    if (!point) {
      this.pencilTip = null;
      this.reach('right', null);
      return;
    }
    this.pencilTip = this.pencilTip || new THREE.Vector3();
    this.pencilTip.copy(point);
    if (!this.arms.right.on) this.reach('right', point);
  }

  // Leans forward over the desk by `angle` radians (0: upright).
  leanOver(angle) {
    this.lean.want = angle;
    this.look.lowest = angle > 0 ? -0.66 : -0.6;
  }

  // Puts `pencil` (tip at its origin, along +y) in the right hand, held as
  // if to write. Call while the body is still in its rest pose (straight
  // after it is made).
  holdPencil(pencil) {
    const hand = this.bones.rightHand;
    const fingers = this.bones.rightMiddleProximal;
    if (!hand || !fingers) return;
    this.model.updateMatrixWorld(true);
    hand.getWorldPosition(v1);
    fingers.getWorldPosition(v2);
    const along = v2.clone().sub(v1).normalize(); // wrist to knuckles
    const down = new THREE.Vector3(0, -1, 0); // the palm faces down in the rest pose
    const side = new THREE.Vector3().crossVectors(along, down).normalize();
    // The tip points out past the fingers and down; the pencil rests across
    // the base of the thumb and index finger.
    const tipDir = along.clone().multiplyScalar(0.62).addScaledVector(down, 0.72).addScaledVector(side, 0.3).normalize();
    const grip = v2.clone().addScaledVector(along, 0.035 * this.scale).addScaledVector(down, 0.022 * this.scale);
    const tip = grip.clone().addScaledVector(tipDir, 0.04);
    pencil.position.copy(tip);
    pencil.quaternion.setFromUnitVectors(Y, tipDir.clone().negate());
    pencil.updateMatrixWorld(true);
    hand.attach(pencil); // keeps its own size, whatever the student's
    // How it sits in the hand when not writing (writing places it exactly).
    pencil.userData.held = { position: pencil.position.clone(), quaternion: pencil.quaternion.clone() };
    this.pencil = pencil;
  }

  // Glasses on the head, in front of the eyes (made in the rest pose).
  #putOnGlasses(color) {
    const { head, leftEye, rightEye } = this.bones;
    if (!head || !leftEye || !rightEye) return;
    this.model.updateMatrixWorld(true);
    const glasses = makeGlasses(color);
    leftEye.getWorldPosition(v1);
    rightEye.getWorldPosition(v2);
    const s = this.scale;
    const mid = v1.add(v2).multiplyScalar(0.5);
    // Where the face is in front of the eyes (the eye bones sit well inside
    // the head): a ray back towards them, against the face skin only.
    let front = mid.z + 0.075 * s;
    const faces = [];
    this.model.traverse((o) => {
      if (o.isSkinnedMesh && /Face_00_SKIN$/.test(o.material.name)) faces.push(o);
    });
    for (const f of faces) f.skeleton.update(); // (bone matrices are only made at the first render)
    const hit = new THREE.Raycaster(v3.set(mid.x, mid.y, mid.z + 0.4), new THREE.Vector3(0, 0, -1), 0, 0.5).intersectObjects(faces, false)[0];
    if (hit) front = hit.point.z;
    glasses.position.set(mid.x, mid.y - 0.004 * s, front + 0.01 * s);
    glasses.scale.setScalar(s * 1.05);
    glasses.updateMatrixWorld(true);
    head.attach(glasses);
    this.glasses = glasses;
  }

  // Wears `bag` (from props.js) on the back, hung from the upper chest.
  // Call while in the rest pose; later wearBag(bag) again puts it back on.
  wearBag(bag) {
    const chest = this.bones.chest || this.bones.upperChest;
    if (!chest) return;
    if (!bag.userData.onBack) {
      // Work out once where it sits, relative to the chest bone: the top of
      // its back panel a little above and behind it.
      this.model.updateMatrixWorld(true);
      bag.removeFromParent();
      chest.getWorldPosition(v1);
      this.object.getWorldQuaternion(q1);
      const back = v2.set(0, 0, -1).applyQuaternion(q1);
      bag.position.copy(v1).addScaledVector(back, 0.11 * this.scale).add(v3.set(0, 0.09 * this.scale, 0));
      bag.quaternion.copy(q1);
      bag.scale.setScalar(1);
      bag.updateMatrixWorld(true);
      const m = new THREE.Matrix4().copy(chest.matrixWorld).invert().multiply(bag.matrixWorld);
      bag.userData.onBack = m;
    }
    chest.add(bag);
    bag.userData.onBack.decompose(bag.position, bag.quaternion, bag.scale);
    bag.wear(true);
    this.bag = bag;
  }

  // Takes the bag off (it stays where it is in the world, in `scene`).
  takeOffBag(scene) {
    if (!this.bag) return null;
    const bag = this.bag;
    scene.attach(bag);
    bag.wear(false);
    this.bag = null;
    return bag;
  }

  get handUp() {
    return this.hand.weight > 0.8;
  }

  // ---- per frame -------------------------------------------------------------------

  update(dt) {
    this.time += dt;
    for (const l of this.layered) l.bone.quaternion.copy(l.pose); // undo last frame's turns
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
    for (const l of this.layered) l.pose.copy(l.bone.quaternion); // the animation's own pose
    const sat = clamp(seatedness, 0, 1);
    this.model.position.y = (this.liftWanted || 0) * sat + this.standLift * (1 - sat);
    this.object.updateMatrixWorld(true);

    this.#plantedLegs(dt);
    this.#limitLean();
    this.#clearDesk();
    this.#leanForward(dt);
    this.#blink(dt);
    this.#turnHead(dt);
    this.#raiseHand(dt);
    this.#reachArms(dt);
    this.#armsAboveDesk(dt);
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

  // Sitting down or getting up at a desk, the clip's lean would take the
  // chest through the desk's edge: straighten up enough to stay behind it.
  #clearDesk() {
    const D = this.desk;
    if (!D || (this.mode !== 'sitDown' && this.mode !== 'standUp')) return;
    const { hips, spine, chest, upperChest } = this.bones;
    if (!hips || !spine || !chest || !upperChest) return;
    hips.getWorldPosition(v2);
    upperChest.getWorldPosition(v1);
    // The front of the chest is about 12 cm ahead of the bone.
    const over = v1.z + 0.12 * this.scale - (D.edgeZ - 0.03);
    const rise = v1.y - v2.y;
    if (over <= 0 || rise < 0.05 || v1.y > D.top + 0.45) return;
    const angle = Math.atan2(over, rise) * this.actions[this.mode].weight;
    this.object.getWorldQuaternion(q1);
    const across = v3.set(1, 0, 0).applyQuaternion(q1);
    applyWorldTurn(spine, q5.setFromAxisAngle(across, -angle * 0.5));
    applyWorldTurn(chest, q5.setFromAxisAngle(across, -angle * 0.5));
  }

  // ---- internals ----------------------------------------------------------------------

  // Legs that reach for their planted (or stepping) feet, blended over the
  // animation; the feet keep the turn the animation gives them.
  #plantedLegs(dt) {
    this.legWeight += ((this.legsOn ? 1 : 0) - this.legWeight) * (1 - Math.exp(-dt * (this.legsOn ? 30 : 10)));
    if (this.legWeight < 0.002) {
      this.legWeight = 0;
      return;
    }
    this.object.getWorldQuaternion(q1);
    for (const L of Object.values(this.legs)) {
      const upper = this.bones[`${L.side}UpperLeg`];
      const lower = this.bones[`${L.side}LowerLeg`];
      const foot = this.bones[`${L.side}Foot`];
      if (!upper || !lower || !foot) continue;
      if (L.stepping) {
        const f = clamp((this.time - L.t0) / (L.t1 - L.t0), 0, 1);
        L.at.lerpVectors(L.from, L.to, smooth(f));
        L.at.y += Math.sin(Math.PI * f) * L.lift;
        if (f >= 1) {
          L.stepping = false;
          L.at.copy(L.to);
        }
      }
      S1.copy(upper.quaternion);
      S2.copy(lower.quaternion);
      S3.copy(foot.quaternion);
      foot.getWorldQuaternion(q5); // how the animation turns the foot
      // Knees point forward (and a touch out).
      const out = L.side === 'left' ? 0.15 : -0.15;
      twoBone(upper, lower, foot, L.at, v4.set(out, 0.15, 1).normalize().applyQuaternion(q1));
      foot.getWorldQuaternion(q6);
      applyWorldTurn(foot, q7.copy(q5).multiply(q6.invert()));
      if (this.legWeight < 0.999) blendFrom(this.legWeight, upper, S1, lower, S2, foot, S3);
    }
  }

  // A little forward lean of the back, eased, on top of the animation.
  #leanForward(dt) {
    const L = this.lean;
    L.now += (L.want - L.now) * (1 - Math.exp(-dt * 4));
    if (Math.abs(L.now) < 0.002) return;
    const { spine, chest } = this.bones;
    if (!spine || !chest) return;
    this.object.getWorldQuaternion(q1);
    const across = v3.set(1, 0, 0).applyQuaternion(q1); // turning about this tips the back forward
    applyWorldTurn(spine, q5.setFromAxisAngle(across, L.now * 0.45));
    applyWorldTurn(chest, q5.setFromAxisAngle(across, L.now * 0.55));
  }

  // Arms that reach for a point, blended over the animation.
  #reachArms(dt) {
    for (const side of ['right', 'left']) {
      const a = this.arms[side];
      a.weight += ((a.on ? 1 : 0) - a.weight) * (1 - Math.exp(-dt * 6));
      if (a.weight < 0.002) {
        a.weight = 0;
        continue;
      }
      // The raised hand wins over reaching.
      if (side === 'right' && this.hand.weight > 0.01) continue;
      const B = this.bones;
      const upper = B[`${side}UpperArm`];
      const lower = B[`${side}LowerArm`];
      const end = B[`${side}Hand`];
      const fingers = B[`${side}MiddleProximal`];
      if (!upper || !lower || !end) continue;
      // (Own copies: applyWorldTurn and aim use the shared temporaries.)
      S1.copy(upper.quaternion);
      S2.copy(lower.quaternion);
      S3.copy(end.quaternion);
      const writing = side === 'right' && this.pencilTip && this.pencil;
      if (writing) this.#writingGrip(a);
      twoBone(upper, lower, end, a.target, a.pole);
      if (fingers) aim(end, fingers, a.fingers, 1);
      if (a.weight < 0.999) blendFrom(a.weight, upper, S1, lower, S2, end, S3);
    }
    this.#placePencil();
  }

  // Where the right hand goes to write at this.pencilTip: the pencil leans
  // back towards the writer and out to the right, held about 3 cm up from
  // the tip, with the wrist resting just behind and to the right of that.
  #writingGrip(a) {
    this.object.getWorldQuaternion(q1);
    const axis = this.pencilAxis || (this.pencilAxis = new THREE.Vector3());
    axis.set(-0.38, 0.8, -0.46).normalize().applyQuaternion(q1); // body frame: right is -x, back is -z
    const grip = v4.copy(this.pencilTip).addScaledVector(axis, 0.03);
    a.target.copy(grip).add(v5.set(-0.03, 0.035, -0.065).multiplyScalar(this.scale).applyQuaternion(q1));
    a.fingers.copy(grip).sub(a.target).normalize();
    a.pole.set(-0.8, -0.35, -0.5).normalize().applyQuaternion(q1);
  }

  // Seated, a hand gesturing (or resting) where the desk is would go
  // through it: lift it onto the desk top. Arms that are reaching or raised
  // are left alone.
  #armsAboveDesk(dt) {
    const D = this.desk;
    for (const side of ['left', 'right']) {
      let want = 0;
      const hand = this.bones[`${side}Hand`];
      const free = this.arms[side].weight < 0.05 && !(side === 'right' && this.hand.weight > 0.01);
      if (D && free && hand) {
        hand.getWorldPosition(v1);
        if (v1.z > D.edgeZ) want = clamp((D.top + 0.035 - v1.y) / 0.05, 0, 1);
      }
      const k = D ? this.deskLift[side] + (want - this.deskLift[side]) * (1 - Math.exp(-dt * 8)) : 0;
      this.deskLift[side] = k;
      if (k < 0.01 || !hand || !free) continue;
      const upper = this.bones[`${side}UpperArm`];
      const lower = this.bones[`${side}LowerArm`];
      S1.copy(upper.quaternion);
      S2.copy(lower.quaternion);
      hand.getWorldPosition(v1);
      v1.y = Math.max(v1.y, D.top + 0.035);
      this.object.getWorldQuaternion(q1);
      const s = side === 'right' ? -1 : 1;
      twoBone(upper, lower, hand, v1, v4.set(0.8 * s, -0.5, -0.3).normalize().applyQuaternion(q1));
      blendFrom(k, upper, S1, lower, S2);
    }
  }

  // The pencil stays in the right hand. While writing it is put exactly on
  // the page (tip on the point, leaning back); otherwise it eases back to
  // how it is held.
  #placePencil() {
    const pencil = this.pencil;
    if (!pencil || !pencil.userData.held) return;
    const held = pencil.userData.held;
    const w = this.pencilTip && this.hand.weight < 0.01 ? this.arms.right.weight : 0;
    if (w < 0.002) {
      pencil.position.copy(held.position);
      pencil.quaternion.copy(held.quaternion);
      return;
    }
    // The writing placement, in the hand's space.
    pencil.parent.updateWorldMatrix(true, false);
    q5.setFromUnitVectors(Y, this.pencilAxis);
    _m1.compose(this.pencilTip, q5, v5.set(1, 1, 1));
    _m2.copy(pencil.parent.matrixWorld).invert().multiply(_m1);
    _m2.decompose(v4, q5, v5);
    pencil.position.lerpVectors(held.position, v4, w);
    pencil.quaternion.slerpQuaternions(held.quaternion, q5, w);
  }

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
      const raw = Math.atan2(v2.x, v2.z);
      // Behind: stay on the side the head is already turned to rather than
      // whipping across when the target passes straight behind.
      wantYaw = Math.abs(raw) > 1.9 && L.yaw * raw < 0 ? Math.sign(L.yaw) * 1.15 : clamp(raw, -1.15, 1.15);
      wantPitch = clamp(Math.atan2(v2.y, Math.hypot(v2.x, v2.z)), L.lowest, 0.45);
      wantWeight = Math.abs(raw) > 2.2 ? 0.3 : 1; // behind: don't wrench the neck
    }
    // A critically damped spring, capped in speed: the head eases into a
    // turn and out of it rather than starting at full speed.
    const spring = (value, speed, want) => {
      const acc = 42 * (want - value) - 13 * speed;
      const v = clamp(speed + acc * dt, -3.6, 3.6);
      return [value + v * dt, v];
    };
    [L.yaw, L.yawSpeed] = spring(L.yaw, L.yawSpeed, wantYaw);
    [L.pitch, L.pitchSpeed] = spring(L.pitch, L.pitchSpeed, wantPitch);
    L.weight += (wantWeight - L.weight) * (1 - Math.exp(-dt * 4.5));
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
    for (const eye of this.eyes) applyWorldTurn(eye, q5.identity().slerp(worldTurn, 0.15));
  }

  // A hand up for a question: the right arm lifts, straight up, slightly
  // forward. Blended on top of whatever the body is doing.
  #raiseHand(dt) {
    const H = this.hand;
    // Up (or down) over about half a second, easing in and out.
    H.p = clamp(H.p + (H.on ? dt : -dt) / 0.45, 0, 1);
    H.weight = smooth(H.p);
    if (H.p <= 0) return;
    const upper = this.bones.rightUpperArm;
    const lower = this.bones.rightLowerArm;
    const hand = this.bones.rightHand;
    if (!upper || !lower || !hand) return;
    this.object.getWorldQuaternion(q1);
    // The arm comes up in front (the shortest way from hanging down to
    // straight up would swing it out sideways): first forward and up with
    // the elbow bent and the forearm upright, then on up to straight.
    // Directions in the body's frame (it faces +z; its right is -x).
    const up = v3.set(-0.18, 1, 0.12).normalize().applyQuaternion(q1);
    const front = v4.set(-0.22, 0.55, 0.8).normalize().applyQuaternion(q1);
    const first = smooth(clamp(H.p * 2, 0, 1));
    const second = smooth(clamp(H.p * 2 - 1, 0, 1));
    aim(upper, lower, v5.copy(front).lerp(up, second).normalize(), first);
    aim(lower, hand, up, first);
    const fingers = this.bones.rightMiddleProximal;
    if (fingers) aim(hand, fingers, up, first * 0.8);
  }
}

// Gives a copied material this student's hair or skin colour.
function tint(m, look, original) {
  const role = original.userData.role;
  if ((role === 'hair' || role === 'hairExtra') && look.hair) {
    if (role === 'hair' || original.color.getHex() !== 0xffffff) {
      m.color.set(look.hair);
      m.emissive.set(look.hair);
    }
  } else if (role === 'skin') {
    m.color.copy(original.color).multiply(new THREE.Color(look.skin));
    m.emissive.copy(m.color);
  } else if (role === 'iris' && look.eyes) {
    // Keep the painted iris's light and dark, in this student's colour.
    m.color.set(look.eyes);
    m.emissive.set(look.eyes);
    m.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <map_fragment>', IRIS_MAP)
        .replace('#include <emissivemap_fragment>', IRIS_EMISSIVE);
    };
    m.customProgramCacheKey = () => 'student-iris';
  }
  m.userData.role = role;
  return m;
}

// The iris texture as brightness only, so its colour comes from the material.
const IRIS_MAP = `
#ifdef USE_MAP
  vec4 irisTexel = texture2D( map, vMapUv );
  diffuseColor *= vec4( vec3( dot( irisTexel.rgb, vec3( 0.299, 0.587, 0.114 ) ) * 2.0 ), irisTexel.a );
#endif`;
const IRIS_EMISSIVE = `
#ifdef USE_EMISSIVEMAP
  vec4 irisGlow = texture2D( emissiveMap, vEmissiveMapUv );
  totalEmissiveRadiance *= vec3( dot( irisGlow.rgb, vec3( 0.299, 0.587, 0.114 ) ) * 2.0 );
#endif`;

// The character's meshes come with a skeleton each, mostly the same bones
// with the same bind pose. Meshes that match share one, so each body
// updates a couple of skeletons a frame rather than seventeen.
function shareSkeletons(model) {
  const shared = [];
  model.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    const sk = o.skeleton;
    const same = shared.find(
      (t) => t.bones.length === sk.bones.length && t.bones.every((b, i) => b === sk.bones[i]) && t.boneInverses.every((m, i) => m.equals(sk.boneInverses[i])),
    );
    if (same && same !== sk) o.bind(same, o.bindMatrix);
    else if (!same) shared.push(sk);
  });
}

// Turns a bone by `turn` (a rotation in world space) on top of its pose.
function applyWorldTurn(bone, turn) {
  bone.getWorldQuaternion(q6);
  q6.premultiply(turn);
  bone.parent.getWorldQuaternion(q7).invert();
  bone.quaternion.copy(q7.multiply(q6));
  // Only this bone: what hangs below it is brought up to date when it is
  // next looked at (getWorldPosition and the like refresh their chain), and
  // redoing the whole subtree (a hundred bones below the chest) on every
  // turn was most of the cost of these layers.
  bone.updateWorldMatrix(false, false);
}

// Blends bones back from their newly turned pose towards the pose saved
// before (pairs of bone, saved quaternion): `w` 1 keeps the new pose.
function blendFrom(w, ...pairs) {
  for (let i = 0; i < pairs.length; i += 2) {
    const bone = pairs[i];
    // (slerpQuaternions(a, b) on b itself would copy a over b first.)
    bone.quaternion.copy(pairs[i + 1].slerp(bone.quaternion, w));
    bone.updateWorldMatrix(false, false);
  }
}

// Two-bone reach: turns `upper` and `lower` (shoulder and elbow) so that
// `end` (the wrist) arrives at `target`, with the elbow bending out towards
// the world direction `pole`. Works in world space, on top of the pose.
function twoBone(upper, lower, end, target, pole) {
  upper.getWorldPosition(A);
  lower.getWorldPosition(B);
  end.getWorldPosition(C);
  const lab = A.distanceTo(B);
  const lbc = B.distanceTo(C);
  const lat = clamp(T.copy(target).sub(A).length(), 0.02, (lab + lbc) * 0.999);
  // Bend the elbow so the shoulder-to-wrist distance is right.
  const cur0 = D1.copy(C).sub(A).normalize().angleTo(D2.copy(B).sub(A).normalize());
  const cur1 = D1.copy(A).sub(B).normalize().angleTo(D2.copy(C).sub(B).normalize());
  const want0 = Math.acos(clamp((lbc * lbc - lab * lab - lat * lat) / (-2 * lab * lat), -1, 1));
  const want1 = Math.acos(clamp((lat * lat - lab * lab - lbc * lbc) / (-2 * lab * lbc), -1, 1));
  const axis = N.crossVectors(D1.copy(C).sub(A), D2.copy(B).sub(A));
  if (axis.lengthSq() < 1e-10) axis.crossVectors(D1.copy(C).sub(A), pole);
  axis.normalize();
  applyWorldTurn(upper, Qa.setFromAxisAngle(axis, want0 - cur0));
  applyWorldTurn(lower, Qa.setFromAxisAngle(axis, want1 - cur1));
  // Swing the whole arm so the wrist points at the target.
  end.getWorldPosition(C);
  applyWorldTurn(upper, Qa.setFromUnitVectors(D1.copy(C).sub(A).normalize(), D2.copy(target).sub(A).normalize()));
  // Roll it about the shoulder-to-target line so the elbow points at the pole.
  lower.getWorldPosition(B);
  const line = D2; // still the shoulder-to-target direction
  const e = D1.copy(B).sub(A);
  e.addScaledVector(line, -e.dot(line));
  const p = N.copy(pole).addScaledVector(line, -pole.dot(line));
  if (e.lengthSq() > 1e-8 && p.lengthSq() > 1e-8) {
    e.normalize();
    p.normalize();
    const angle = Math.atan2(T.crossVectors(e, p).dot(line), e.dot(p));
    applyWorldTurn(upper, Qa.setFromAxisAngle(line, angle));
  }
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
const v4 = new THREE.Vector3();
const v5 = new THREE.Vector3();
const A = new THREE.Vector3();
const B = new THREE.Vector3();
const C = new THREE.Vector3();
const T = new THREE.Vector3();
const N = new THREE.Vector3();
const D1 = new THREE.Vector3();
const D2 = new THREE.Vector3();
const Qa = new THREE.Quaternion();
const S1 = new THREE.Quaternion();
const S2 = new THREE.Quaternion();
const S3 = new THREE.Quaternion();
const _m1 = new THREE.Matrix4();
const _m2 = new THREE.Matrix4();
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
