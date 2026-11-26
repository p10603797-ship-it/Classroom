// Moves animation from one humanoid skeleton onto another.
//
// Used by the student build tool (tools/build-students.html), which runs in a
// browser so it can use three.js's own loaders and exporter.
//
// The method works in "character space" (each character's own root, facing
// +Z, Y up). For every mapped bone it measures how far the source bone has
// turned from its rest pose, in character space, and applies that same turn
// to the target bone. Rest poses that differ (an A-pose against a T-pose) are
// lined up first by turning each target bone so it points the way the
// matching source bone points at rest. Hips movement is scaled by the ratio
// of the two characters' hip heights.

import * as THREE from '../src/three.js';

// Humanoid bone names (the VRM names) in parent-before-child order.
export const HUMANOID = [
  'hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
  'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand',
  'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand',
  'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'leftToes',
  'rightUpperLeg', 'rightLowerLeg', 'rightFoot', 'rightToes',
  'leftThumbProximal', 'leftThumbIntermediate', 'leftThumbDistal',
  'leftIndexProximal', 'leftIndexIntermediate', 'leftIndexDistal',
  'leftMiddleProximal', 'leftMiddleIntermediate', 'leftMiddleDistal',
  'leftRingProximal', 'leftRingIntermediate', 'leftRingDistal',
  'leftLittleProximal', 'leftLittleIntermediate', 'leftLittleDistal',
  'rightThumbProximal', 'rightThumbIntermediate', 'rightThumbDistal',
  'rightIndexProximal', 'rightIndexIntermediate', 'rightIndexDistal',
  'rightMiddleProximal', 'rightMiddleIntermediate', 'rightMiddleDistal',
  'rightRingProximal', 'rightRingIntermediate', 'rightRingDistal',
  'rightLittleProximal', 'rightLittleIntermediate', 'rightLittleDistal',
];

// Quaternius "Universal Animation Library" (UE5 mannequin names).
export const UAL_BONES = {
  hips: 'pelvis', spine: 'spine_01', chest: 'spine_02', upperChest: 'spine_03', neck: 'neck_01', head: 'Head',
  leftShoulder: 'clavicle_l', leftUpperArm: 'upperarm_l', leftLowerArm: 'lowerarm_l', leftHand: 'hand_l',
  rightShoulder: 'clavicle_r', rightUpperArm: 'upperarm_r', rightLowerArm: 'lowerarm_r', rightHand: 'hand_r',
  leftUpperLeg: 'thigh_l', leftLowerLeg: 'calf_l', leftFoot: 'foot_l', leftToes: 'ball_l',
  rightUpperLeg: 'thigh_r', rightLowerLeg: 'calf_r', rightFoot: 'foot_r', rightToes: 'ball_r',
  leftThumbProximal: 'thumb_01_l', leftThumbIntermediate: 'thumb_02_l', leftThumbDistal: 'thumb_03_l',
  leftIndexProximal: 'index_01_l', leftIndexIntermediate: 'index_02_l', leftIndexDistal: 'index_03_l',
  leftMiddleProximal: 'middle_01_l', leftMiddleIntermediate: 'middle_02_l', leftMiddleDistal: 'middle_03_l',
  leftRingProximal: 'ring_01_l', leftRingIntermediate: 'ring_02_l', leftRingDistal: 'ring_03_l',
  leftLittleProximal: 'pinky_01_l', leftLittleIntermediate: 'pinky_02_l', leftLittleDistal: 'pinky_03_l',
  rightThumbProximal: 'thumb_01_r', rightThumbIntermediate: 'thumb_02_r', rightThumbDistal: 'thumb_03_r',
  rightIndexProximal: 'index_01_r', rightIndexIntermediate: 'index_02_r', rightIndexDistal: 'index_03_r',
  rightMiddleProximal: 'middle_01_r', rightMiddleIntermediate: 'middle_02_r', rightMiddleDistal: 'middle_03_r',
  rightRingProximal: 'ring_01_r', rightRingIntermediate: 'ring_02_r', rightRingDistal: 'ring_03_r',
  rightLittleProximal: 'pinky_01_r', rightLittleIntermediate: 'pinky_02_r', rightLittleDistal: 'pinky_03_r',
};

// The bone a humanoid bone points at (used to line up rest poses).
const CHILD = {
  hips: 'spine', spine: 'chest', chest: 'upperChest', upperChest: 'neck', neck: 'head',
  leftShoulder: 'leftUpperArm', leftUpperArm: 'leftLowerArm', leftLowerArm: 'leftHand', leftHand: 'leftMiddleProximal',
  rightShoulder: 'rightUpperArm', rightUpperArm: 'rightLowerArm', rightLowerArm: 'rightHand', rightHand: 'rightMiddleProximal',
  leftUpperLeg: 'leftLowerLeg', leftLowerLeg: 'leftFoot', leftFoot: 'leftToes',
  rightUpperLeg: 'rightLowerLeg', rightLowerLeg: 'rightFoot', rightFoot: 'rightToes',
};
for (const side of ['left', 'right']) {
  for (const f of ['Thumb', 'Index', 'Middle', 'Ring', 'Little']) {
    CHILD[`${side}${f}Proximal`] = `${side}${f}Intermediate`;
    CHILD[`${side}${f}Intermediate`] = `${side}${f}Distal`;
  }
}

// A skeleton ready for retargeting.
//   root:    the character's root object (its world matrix = character space)
//   bones:   { humanoidName: THREE.Bone }
//   facing:  +1 when the character faces +Z at rest, -1 when it faces -Z
export function describe(root, bones, facing = 1) {
  const holder = new THREE.Group();
  holder.add(root);
  holder.rotation.y = facing > 0 ? 0 : Math.PI;
  holder.updateMatrixWorld(true);
  const rest = {};
  for (const [name, bone] of Object.entries(bones)) {
    rest[name] = {
      local: bone.quaternion.clone(),
      world: bone.getWorldQuaternion(new THREE.Quaternion()),
      position: bone.getWorldPosition(new THREE.Vector3()),
      localPosition: bone.position.clone(),
    };
  }
  return { holder, root, bones, rest };
}

// Bakes `clip` (made for `source`) into a new clip for `target`.
//
// `followers` are extra target bones that are not part of the humanoid map
// but should move with one that is, e.g. the panels of a skirt following the
// thighs: [{ bone, leader: 'leftUpperLeg', weight: 0..1 }]. Each follower
// turns by `weight` of its leader's turn from rest (in character space).
export function retargetClip(source, target, clip, { fps = 30, name = clip.name, hipsScale = null, keepFingers = true, followers = [] } = {}) {
  const names = HUMANOID.filter((n) => source.bones[n] && target.bones[n] && (keepFingers || !/Thumb|Index|Middle|Ring|Little/.test(n)));

  // Line up the rest poses: the turn that makes each target bone point the
  // way its source bone points.
  const align = {};
  for (const n of names) {
    const child = CHILD[n];
    if (!child || !source.bones[child] || !target.bones[child]) {
      align[n] = new THREE.Quaternion();
      continue;
    }
    const sDir = source.rest[child].position.clone().sub(source.rest[n].position).normalize();
    const tDir = target.rest[child].position.clone().sub(target.rest[n].position).normalize();
    align[n] = new THREE.Quaternion().setFromUnitVectors(tDir, sDir);
  }
  const sHips = source.rest.hips.position;
  const tHips = target.rest.hips.position;
  const ratio = hipsScale || tHips.y / sHips.y;

  const mixer = new THREE.AnimationMixer(source.root);
  const action = mixer.clipAction(clip);
  // Played once and held at the end: a repeating action wraps the last
  // frame (t = duration) back to time 0, which bakes the first pose into the
  // last key (a sit-down that ends standing).
  action.setLoop(THREE.LoopOnce, 1);
  action.clampWhenFinished = true;
  action.play();

  const frames = Math.max(2, Math.round(clip.duration * fps) + 1);
  const times = new Float32Array(frames);
  const quats = {};
  for (const n of names) quats[n] = new Float32Array(frames * 4);
  const hipsPos = new Float32Array(frames * 3);
  const follow = followers.filter((f) => target.bones[f.leader]).map((f) => ({
    ...f,
    rest: f.bone.quaternion.clone(),
    restWorld: f.bone.getWorldQuaternion(new THREE.Quaternion()),
    values: new Float32Array(frames * 4),
  }));
  const leaderDelta = new THREE.Quaternion();
  const turn = new THREE.Quaternion();
  const identity = new THREE.Quaternion();

  const sWorld = new THREE.Quaternion();
  const delta = new THREE.Quaternion();
  const want = new THREE.Quaternion();
  const parentWorld = new THREE.Quaternion();
  const local = new THREE.Quaternion();
  const p = new THREE.Vector3();
  const tParentInv = new THREE.Matrix4();

  for (let f = 0; f < frames; f++) {
    const t = Math.min(clip.duration, (f / (frames - 1)) * clip.duration);
    times[f] = t;
    mixer.setTime(t);
    source.holder.updateMatrixWorld(true);

    // Reset the target to rest, then pose it bone by bone from the top down
    // (each bone's parent is posed before the bone itself).
    for (const n of names) target.bones[n].quaternion.copy(target.rest[n].local);
    for (const f of follow) f.bone.quaternion.copy(f.rest);
    target.bones.hips.position.copy(target.rest.hips.localPosition);
    target.holder.updateMatrixWorld(true);

    for (const n of names) {
      const sBone = source.bones[n];
      const tBone = target.bones[n];
      sBone.getWorldQuaternion(sWorld);
      // How far the source bone has turned from rest, in character space.
      delta.copy(sWorld).multiply(source.rest[n].world.clone().invert());
      want.copy(delta).multiply(align[n]).multiply(target.rest[n].world);
      tBone.parent.getWorldQuaternion(parentWorld);
      local.copy(parentWorld).invert().multiply(want);
      tBone.quaternion.copy(local);
      tBone.updateMatrixWorld(true);
      local.toArray(quats[n], f * 4);
    }

    // Followers turn part of the way with their leaders.
    for (const fw of follow) {
      const leader = target.bones[fw.leader];
      leader.getWorldQuaternion(leaderDelta).multiply(target.rest[fw.leader].world.clone().invert());
      turn.slerpQuaternions(identity, leaderDelta, fw.weight);
      want.copy(turn).multiply(fw.restWorld);
      fw.bone.parent.getWorldQuaternion(parentWorld);
      local.copy(parentWorld).invert().multiply(want);
      fw.bone.quaternion.copy(local);
      fw.bone.updateMatrixWorld(true);
      local.toArray(fw.values, f * 4);
    }

    // Hips position: the source's movement away from rest, scaled.
    source.bones.hips.getWorldPosition(p);
    p.sub(sHips).multiplyScalar(ratio).add(tHips);
    tParentInv.copy(target.bones.hips.parent.matrixWorld).invert();
    p.applyMatrix4(tParentInv);
    p.toArray(hipsPos, f * 3);
  }
  mixer.stopAllAction();
  mixer.uncacheRoot(source.root);

  // Keep the quaternion tracks continuous (no sign flips between frames).
  for (const fw of follow) quats[`follower:${fw.bone.name}`] = fw.values;
  for (const n of Object.keys(quats)) {
    const q = quats[n];
    for (let f = 1; f < frames; f++) {
      const a = (f - 1) * 4;
      const b = f * 4;
      if (q[a] * q[b] + q[a + 1] * q[b + 1] + q[a + 2] * q[b + 2] + q[a + 3] * q[b + 3] < 0) {
        for (let k = 0; k < 4; k++) q[b + k] = -q[b + k];
      }
    }
  }

  const tracks = names.map((n) => new THREE.QuaternionKeyframeTrack(`${target.bones[n].name}.quaternion`, times, quats[n]));
  for (const fw of follow) tracks.push(new THREE.QuaternionKeyframeTrack(`${fw.bone.name}.quaternion`, times, fw.values));
  tracks.push(new THREE.VectorKeyframeTrack(`${target.bones.hips.name}.position`, times, hipsPos));
  // Put everything back at rest.
  for (const n of names) target.bones[n].quaternion.copy(target.rest[n].local);
  for (const fw of follow) fw.bone.quaternion.copy(fw.rest);
  target.bones.hips.position.copy(target.rest.hips.localPosition);
  return new THREE.AnimationClip(name, clip.duration, tracks);
}
