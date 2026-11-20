// The teacher's hand, seen in first person.
//
// The hand is built from simple shapes (no extra model file): a palm, jointed
// fingers, a shirt cuff and a cardigan sleeve. It holds either a stick of
// chalk or the board eraser. It is drawn on top of the room in its own little
// scene so it can never poke through a wall, and it reaches out so that the
// tip of the chalk sits exactly on the spot being written on.

import * as THREE from './three.js';

const UP = new THREE.Vector3(0, 1, 0);
const DEG = Math.PI / 180;

export const SKIN_TONES = ['#f1cfb4', '#e2b08c', '#c68b62', '#9c6644', '#6a4530'];
const SLEEVE_COLOR = '#7c2f3e';
const CUFF_COLOR = '#f2efe8';

// ---- hand anatomy (metres; wrist at the origin, fingers point along -Z,
// ---- back of the hand faces +Y, thumb on the -X side: a right hand) ---------

const FINGERS = [
  { name: 'index', base: [-0.026, 0.002, -0.088], lengths: [0.042, 0.025, 0.021], radius: 0.0083 },
  { name: 'middle', base: [-0.007, 0.004, -0.093], lengths: [0.046, 0.028, 0.022], radius: 0.0086 },
  { name: 'ring', base: [0.012, 0.002, -0.088], lengths: [0.042, 0.026, 0.021], radius: 0.008 },
  { name: 'pinky', base: [0.029, -0.002, -0.079], lengths: [0.033, 0.02, 0.019], radius: 0.007 },
];

// Joint bend angles (degrees) for each finger, knuckle first.
const GRIPS = {
  // Pinching a stick of chalk between thumb, index and middle finger.
  chalk: {
    curls: [
      [30, 45, 25],
      [38, 52, 28],
      [62, 82, 45],
      [68, 84, 45],
    ],
    spread: [5, 1, -3, -6],
  },
  // Flat hand resting on the eraser.
  eraser: {
    curls: [
      [26, 30, 18],
      [24, 30, 18],
      [26, 32, 18],
      [30, 34, 20],
    ],
    spread: [7, 2, -4, -10],
  },
};

const THUMB_BASE = new THREE.Vector3(-0.027, -0.014, -0.022);
const THUMB_LENGTHS = [0.038, 0.03, 0.026];
const THUMB_RADIUS = 0.0098;
const WRIST = new THREE.Vector3(0, -0.006, 0.004);

const CHALK_LENGTH = 0.078;
const CHALK_RADIUS = 0.0056;
const ERASER_SIZE = { x: 0.135, y: 0.036, z: 0.052 };

export class Hand {
  constructor({ environment = null } = {}) {
    this.scene = new THREE.Scene();
    this.scene.environment = environment;
    this.scene.environmentIntensity = 0.5;

    // Everything below `root` lives in camera space.
    this.root = new THREE.Group();
    this.root.matrixAutoUpdate = false;
    this.scene.add(this.root);

    // Soft light from above plus a key light that follows the view, so the
    // hand stays readable wherever you look.
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x9a8676, 1.5));
    const key = new THREE.DirectionalLight(0xfff2dc, 2.2);
    key.position.set(-0.5, 0.9, 0.7);
    this.root.add(key, key.target);

    // `flip` mirrors the whole arm for left-handed teachers.
    this.flip = new THREE.Group();
    this.root.add(this.flip);
    this.handGroup = new THREE.Group();
    this.armGroup = new THREE.Group();
    this.flip.add(this.handGroup, this.armGroup);

    this.skin = new THREE.MeshStandardMaterial({ color: SKIN_TONES[2], roughness: 0.62, metalness: 0 });
    this.nail = new THREE.MeshStandardMaterial({ color: 0xf3d9cf, roughness: 0.35, metalness: 0 });
    this.chalkMaterial = new THREE.MeshStandardMaterial({ color: 0xf4f1e8, roughness: 0.95, metalness: 0 });
    this.#buildArm();

    this.tool = null; // 'chalk' | 'eraser'
    this.grip = null; // { tip, axis } in hand space
    this.leftHanded = false;

    // Animation state.
    this.reach = 0; // 0 = resting at the side, 1 = at the board
    this.press = 0; // 0 = hovering just off the board, 1 = touching
    this.swayX = 0;
    this.swayY = 0;
    this.visible = true;

    this.setSkinTone(2);
    this.setTool('chalk', '#f4f1e8');
  }

  // ---- appearance ---------------------------------------------------------------

  setSkinTone(index) {
    const tone = SKIN_TONES[Math.max(0, Math.min(SKIN_TONES.length - 1, index))];
    this.skin.color.set(tone);
    // Nails: a lighter, pinker version of the skin.
    this.nail.color.set(tone).lerp(new THREE.Color(0xffe8e0), 0.45);
  }

  setLeftHanded(leftHanded) {
    this.leftHanded = leftHanded;
    this.flip.scale.x = leftHanded ? -1 : 1;
  }

  setTool(kind, color) {
    if (kind === 'chalk' && color) this.chalkMaterial.color.set(color);
    if (kind === this.tool) return;
    this.tool = kind;
    this.#buildHand(kind);
  }

  // ---- per-frame ------------------------------------------------------------------

  // target:   world-space point on the board to reach for, or null to rest
  // normal:   world-space direction pointing from the room into the board
  // touching: true while the chalk is pressed against the board
  // motion:   { bob: walk-cycle phase, moving: 0..1, lookX, lookY: recent turning }
  update(dt, camera, { target = null, normal = null, touching = false, motion = null } = {}) {
    const k = (rate) => 1 - Math.exp(-rate * dt);
    this.reach += ((target ? 1 : 0) - this.reach) * k(target ? 13 : 9);
    this.press += ((touching ? 1 : 0) - this.press) * k(touching ? 40 : 16);
    if (this.reach < 0.002 && !target) this.reach = 0;
    if (this.reach > 0.998 && target) this.reach = 1;

    const tanY = Math.tan((camera.fov * DEG) / 2);
    const tanX = tanY * camera.aspect;
    const side = this.leftHanded ? -1 : 1;

    // --- resting pose: chalk held up at the lower corner of the view ---
    const restDepth = 0.5;
    const narrow = Math.min(1, camera.aspect); // pull in on tall phone screens
    rest.tip.set(0.46 * tanX * restDepth * (0.75 + 0.25 * narrow), -0.4 * tanY * restDepth, -restDepth);
    if (motion) {
      // The hand lags a little behind quick turns and bobs with each step.
      this.swayX += ((motion.lookX || 0) - this.swayX) * k(10);
      this.swayY += ((motion.lookY || 0) - this.swayY) * k(10);
      const moving = motion.moving || 0;
      rest.tip.x += Math.cos(motion.bob) * 0.006 * moving - this.swayX * side;
      rest.tip.y += Math.abs(Math.sin(motion.bob)) * -0.012 * moving + this.swayY;
    }
    if (this.tool === 'eraser') {
      rest.axis.set(-0.15, -0.2, -1).normalize();
      rest.arm.set(0.4, -0.45, 0.4);
    } else {
      rest.axis.set(-0.42, 0.55, -0.7).normalize();
      rest.arm.set(0.5, -0.42, 0.3);
    }
    rest.elbow.set(rest.tip.x + 0.3, rest.tip.y - 0.4, -0.12);
    rest.scale = 1;

    // --- writing pose: tip on the board, arm coming up from the lower right ---
    if (target) {
      camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
      write.tip.set(target.x, target.y, target.z).applyMatrix4(camera.matrixWorldInverse);
      write.into.set(0, 0, -1);
      if (normal) write.into.copy(normal).transformDirection(camera.matrixWorldInverse);
      if (this.leftHanded) {
        write.tip.x *= -1;
        write.into.x *= -1;
      }
      // Hover a couple of centimetres off the board until the chalk is pressed.
      write.tip.addScaledVector(write.into, -0.028 * (1 - this.press));
      // Build the pose around the line of sight to the tip, so the hand never
      // hides the chalk, wherever on the screen it is.
      v1.copy(write.tip).normalize();
      qView.setFromUnitVectors(FORWARD, v1);
      write.arm.set(0.25, -0.34, 0.25).applyQuaternion(qView);
      // The elbow hangs below the view, almost straight under the hand as
      // seen on screen, so the arm covers as little of the board as it can.
      const elbowDepth = 0.3;
      write.elbow.set(
        (write.tip.x / Math.max(0.2, -write.tip.z)) * elbowDepth * 0.8 + 0.1,
        -0.52 + 0.25 * write.tip.y,
        -elbowDepth,
      );
      // Slightly larger than life at the board, so the hand reads clearly.
      write.scale = 1.22;
      if (this.tool === 'eraser') {
        write.axis.copy(write.into); // eraser lies flat on the board
      } else {
        // Chalk leans back along the arm, about 40 degrees off the board.
        write.axis
          .copy(write.arm)
          .normalize()
          .multiplyScalar(-1)
          .addScaledVector(v1, 0.36)
          .addScaledVector(write.into, 0.28)
          .normalize();
      }
      this.hasWritePose = true;
    }

    // --- blend the two poses ---
    const t = smooth(this.reach);
    const useWrite = this.hasWritePose && t > 0;
    solve(rest, this.grip);
    if (useWrite) {
      solve(write, this.grip);
      pose.scale = rest.scale + (write.scale - rest.scale) * t;
      pose.quaternion.slerpQuaternions(rest.quaternion, write.quaternion, t);
      pose.tip.lerpVectors(rest.tip, write.tip, t);
      pose.elbow.lerpVectors(rest.elbow, write.elbow, t);
    } else {
      pose.scale = rest.scale;
      pose.quaternion.copy(rest.quaternion);
      pose.tip.copy(rest.tip);
      pose.elbow.copy(rest.elbow);
    }
    // Place the hand so the tool's tip lands exactly on the blended tip point.
    pose.position.copy(this.grip.tip).multiplyScalar(pose.scale).applyQuaternion(pose.quaternion).multiplyScalar(-1).add(pose.tip);

    this.handGroup.position.copy(pose.position);
    this.handGroup.quaternion.copy(pose.quaternion);
    this.handGroup.scale.setScalar(pose.scale);

    // The forearm runs from the wrist to the elbow, which hangs just out of
    // view, so the sleeve widens towards the edge of the screen the way your
    // own arm does.
    v1.copy(WRIST).multiplyScalar(pose.scale).applyQuaternion(pose.quaternion).add(pose.position);
    this.armGroup.position.copy(v1);
    this.armGroup.quaternion.setFromUnitVectors(Z_AXIS, v2.copy(pose.elbow).sub(v1).normalize());
    this.armGroup.scale.setScalar(pose.scale);

    this.root.matrix.copy(camera.matrixWorld);
    this.root.matrixWorldNeedsUpdate = true;
    this.root.visible = this.visible;
  }

  // Where the chalk tip currently is, in world space (for dust and shadows).
  getTipWorld(out) {
    out.copy(this.grip.tip).multiplyScalar(this.handGroup.scale.x).applyQuaternion(this.handGroup.quaternion).add(this.handGroup.position);
    out.x *= this.flip.scale.x;
    return out.applyMatrix4(this.root.matrix);
  }

  render(renderer, camera) {
    if (!this.visible) return;
    renderer.clearDepth();
    renderer.render(this.scene, camera);
  }

  // ---- construction ---------------------------------------------------------------

  #buildArm() {
    const sleeve = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: makeKnitTexture(),
      roughness: 0.95,
      metalness: 0,
      side: THREE.DoubleSide,
    });
    const cuff = new THREE.MeshStandardMaterial({ color: CUFF_COLOR, roughness: 0.8, metalness: 0 });
    const rib = new THREE.MeshStandardMaterial({ color: new THREE.Color(SLEEVE_COLOR).multiplyScalar(0.7), roughness: 0.95 });

    // Geometry is built along +Y, then laid down along +Z (towards the shoulder).
    const lay = (geometry, start, length) => geometry.rotateX(Math.PI / 2).translate(0, 0, start + length / 2);

    const wrist = new THREE.Mesh(new THREE.SphereGeometry(0.0245, 20, 14), this.skin);
    wrist.scale.set(1.08, 0.8, 1.25);
    wrist.position.set(0, 0, 0.002);

    const forearm = new THREE.Mesh(lay(new THREE.CylinderGeometry(0.0285, 0.0255, 0.05, 20), 0.0, 0.05), this.skin);
    const shirt = new THREE.Mesh(lay(new THREE.CylinderGeometry(0.0335, 0.0315, 0.024, 24), 0.022, 0.024), cuff);
    const ribbing = new THREE.Mesh(lay(new THREE.CylinderGeometry(0.0385, 0.036, 0.04, 24), 0.036, 0.04), rib);
    // The sleeve swells towards the elbow and upper arm.
    const profile = [
      [0.07, 0.04],
      [0.12, 0.044],
      [0.3, 0.051],
      [0.55, 0.056],
      [1.5, 0.058],
    ].map(([z, r]) => new THREE.Vector2(r, z));
    const arm = new THREE.Mesh(new THREE.LatheGeometry(profile, 28).rotateX(Math.PI / 2), sleeve);

    // Arms are a little flatter than they are wide.
    const flat = new THREE.Group();
    flat.scale.set(1, 0.86, 1);
    flat.add(forearm, shirt, ribbing, arm);
    this.armGroup.add(wrist, flat);
  }

  #buildHand(kind) {
    // Throw away the previous pose's meshes.
    for (const child of [...this.handGroup.children]) {
      this.handGroup.remove(child);
      child.traverse((o) => o.geometry && o.geometry.dispose());
    }
    const grip = GRIPS[kind];
    const group = this.handGroup;
    const skin = this.skin;

    group.add(makePalm(skin));

    // Fingers.
    const joints = FINGERS.map((finger, i) =>
      fingerJoints(new THREE.Vector3(...finger.base), finger.lengths, grip.curls[i], grip.spread[i] * DEG),
    );
    FINGERS.forEach((finger, i) => {
      const pts = joints[i].points;
      // Knuckle.
      group.add(sphere(pts[0], finger.radius * 1.1, skin));
      for (let s = 0; s < 3; s++) {
        const r = finger.radius * (1 - s * 0.07);
        group.add(capsule(pts[s], pts[s + 1], r, skin));
      }
      // Fingernail on the back of the last segment.
      const nail = sphere(new THREE.Vector3(), finger.radius * 0.78, this.nail);
      nail.scale.set(0.95, 0.4, 1.25);
      const dir = pts[3].clone().sub(pts[2]).normalize();
      nail.position.copy(pts[2]).lerp(pts[3], 0.72).addScaledVector(joints[i].back, finger.radius * 0.62);
      nail.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(
        new THREE.Vector3().crossVectors(joints[i].back, dir).normalize(),
        joints[i].back,
        dir.clone().multiplyScalar(1),
      ));
      group.add(nail);
    });

    // The thing being held, and where the thumb presses on it.
    let tip;
    let axis;
    let thumbTarget;
    if (kind === 'chalk') {
      const index = joints[0];
      const pts = index.points;
      // The chalk rests against the pad of the index finger...
      const contact = pts[2].clone().lerp(pts[3], 0.62).addScaledVector(index.back, -(FINGERS[0].radius * 0.9 + CHALK_RADIUS));
      // ...pointing forwards and down, out past the fingertips.
      axis = new THREE.Vector3(0.1, -0.74, -0.66).normalize();
      tip = contact.clone().addScaledVector(axis, 0.047);
      const end = tip.clone().addScaledVector(axis, -CHALK_LENGTH);
      const chalk = new THREE.Mesh(new THREE.CylinderGeometry(CHALK_RADIUS, CHALK_RADIUS * 0.86, CHALK_LENGTH, 14), this.chalkMaterial);
      chalk.position.copy(tip).add(end).multiplyScalar(0.5);
      chalk.quaternion.setFromUnitVectors(UP, end.clone().sub(tip).normalize());
      group.add(chalk);
      // ...and the thumb pinches it from the other side.
      thumbTarget = contact
        .clone()
        .addScaledVector(axis, -0.006)
        .add(new THREE.Vector3(-0.5, 0.05, 0.86).normalize().multiplyScalar(THUMB_RADIUS * 0.9 + CHALK_RADIUS));
    } else {
      // A felt eraser held flat: wooden back, dark felt face.
      const centre = new THREE.Vector3(0.002, -0.058, -0.098);
      const wood = new THREE.Mesh(
        new THREE.BoxGeometry(ERASER_SIZE.x, ERASER_SIZE.y * 0.5, ERASER_SIZE.z),
        new THREE.MeshStandardMaterial({ color: 0x9c6b3f, roughness: 0.7 }),
      );
      const felt = new THREE.Mesh(
        new THREE.BoxGeometry(ERASER_SIZE.x * 0.985, ERASER_SIZE.y * 0.5, ERASER_SIZE.z * 0.97),
        new THREE.MeshStandardMaterial({ color: 0x4a4b4f, roughness: 1 }),
      );
      const block = new THREE.Group();
      wood.position.y = ERASER_SIZE.y * 0.25;
      felt.position.y = -ERASER_SIZE.y * 0.25;
      block.add(wood, felt);
      // Tilt the block to sit under the gently curled fingers.
      block.rotation.x = -32 * DEG;
      block.position.copy(centre);
      group.add(block);
      axis = new THREE.Vector3(0, -1, 0).applyEuler(block.rotation); // out of the felt face
      tip = centre.clone().addScaledVector(axis, ERASER_SIZE.y * 0.5);
      thumbTarget = centre.clone().add(new THREE.Vector3(-ERASER_SIZE.x * 0.5 - 0.004, 0.006, 0.012));
    }

    // Thumb: first bone set by hand, the other two bent to reach the target.
    const thumbA = THUMB_BASE.clone();
    const thumbB = thumbA.clone().addScaledVector(new THREE.Vector3(-0.44, -0.5, -0.75).normalize(), THUMB_LENGTHS[0]);
    const thumbC = twoBone(thumbB, thumbTarget, THUMB_LENGTHS[1], THUMB_LENGTHS[2], new THREE.Vector3(-1, -0.2, 0.1));
    const thumbD = thumbC.clone().add(thumbTarget.clone().sub(thumbC).setLength(THUMB_LENGTHS[2]));
    group.add(capsule(thumbA, thumbB, THUMB_RADIUS * 1.25, skin));
    group.add(capsule(thumbB, thumbC, THUMB_RADIUS * 1.05, skin));
    group.add(capsule(thumbC, thumbD, THUMB_RADIUS * 0.95, skin));

    this.grip = { tip, axis };
  }
}

// ---- pose solving ---------------------------------------------------------------------

// A pose is described by where the tool's tip is, which way the tool points,
// which side of it the wrist sits on (`arm`) and where the elbow is (all in
// camera space). `solve` works out the matching rotation of the hand.
function makePose() {
  return {
    tip: new THREE.Vector3(),
    axis: new THREE.Vector3(),
    arm: new THREE.Vector3(),
    elbow: new THREE.Vector3(),
    into: new THREE.Vector3(),
    scale: 1,
    position: new THREE.Vector3(),
    quaternion: new THREE.Quaternion(),
  };
}
const rest = makePose();
const write = makePose();
const pose = makePose();
const v1 = new THREE.Vector3();
const v2 = new THREE.Vector3();
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const FORWARD = new THREE.Vector3(0, 0, -1);
const qView = new THREE.Quaternion();
const mA = new THREE.Matrix4();
const mB = new THREE.Matrix4();
const e1 = new THREE.Vector3();
const e2 = new THREE.Vector3();
const e3 = new THREE.Vector3();

function basis(primary, secondary, out) {
  e1.copy(primary).normalize();
  e2.copy(secondary).addScaledVector(e1, -secondary.dot(e1)).normalize();
  e3.crossVectors(e1, e2);
  return out.makeBasis(e1, e2, e3);
}

function solve(p, grip) {
  // Rotate the hand so that the tool points along p.axis and the wrist sits
  // on the side the arm comes from.
  basis(grip.axis, v1.copy(WRIST).sub(grip.tip), mA);
  basis(p.axis, p.arm, mB);
  mB.multiply(mA.transpose());
  p.quaternion.setFromRotationMatrix(mB);
}

function smooth(t) {
  return t * t * (3 - 2 * t);
}

// ---- geometry helpers -------------------------------------------------------------------

function sphere(position, radius, material) {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 14, 10), material);
  mesh.position.copy(position);
  return mesh;
}

function capsule(a, b, radius, material) {
  const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(radius, a.distanceTo(b), 6, 14), material);
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(UP, b.clone().sub(a).normalize());
  return mesh;
}

// Joint positions of a finger that leaves `base` along -Z and curls towards
// the palm. Also returns `back`: the direction the fingernail faces.
function fingerJoints(base, lengths, curlsDeg, spread) {
  const points = [base.clone()];
  const p = base.clone();
  let angle = 0;
  for (let i = 0; i < lengths.length; i++) {
    angle += curlsDeg[i] * DEG;
    const dir = new THREE.Vector3(0, -Math.sin(angle), -Math.cos(angle)).applyAxisAngle(UP, spread);
    p.addScaledVector(dir, lengths[i]);
    points.push(p.clone());
  }
  const back = new THREE.Vector3(0, Math.cos(angle), -Math.sin(angle)).applyAxisAngle(UP, spread);
  return { points, back };
}

// Middle joint of a two-bone chain from `a` reaching towards `target`,
// bending towards `pole`.
function twoBone(a, target, l1, l2, pole) {
  const to = target.clone().sub(a);
  const d = Math.min(to.length(), (l1 + l2) * 0.999);
  to.normalize();
  const along = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const out = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  const side = pole.clone().addScaledVector(to, -pole.dot(to)).normalize();
  return a.clone().addScaledVector(to, along).addScaledVector(side, out);
}

// The palm and back of the hand: a rounded slab following the outline of the
// knuckles, plus the fleshy base of the thumb.
function makePalm(material) {
  const group = new THREE.Group();
  const outline = [
    [-0.02, 0.004],
    [0.021, 0.004],
    [0.03, 0.04],
    [0.029, 0.066],
    [0.016, 0.079],
    [-0.006, 0.084],
    [-0.026, 0.079],
    [-0.031, 0.05],
    [-0.027, 0.018],
  ];
  const shape = new THREE.Shape();
  shape.moveTo(outline[0][0], outline[0][1]);
  for (let i = 1; i < outline.length; i++) shape.lineTo(outline[i][0], outline[i][1]);
  shape.closePath();
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: 0.01,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.008,
    bevelSegments: 5,
    curveSegments: 4,
  });
  // The outline was drawn flat; stand it up so "forward" is -Z and the
  // thickness runs along Y.
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(0, -0.019, 0);
  geometry.computeVertexNormals();
  group.add(new THREE.Mesh(geometry, material));

  const thenar = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), material);
  thenar.scale.set(0.016, 0.015, 0.03);
  thenar.position.set(-0.022, -0.017, -0.036);
  thenar.rotation.y = 18 * DEG;
  group.add(thenar);
  return group;
}

// Fine ribbing for the cardigan sleeve.
function makeKnitTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = SLEEVE_COLOR;
  ctx.fillRect(0, 0, 64, 64);
  for (let x = 0; x < 64; x += 8) {
    const shade = ctx.createLinearGradient(x, 0, x + 8, 0);
    shade.addColorStop(0, 'rgba(0,0,0,0.16)');
    shade.addColorStop(0.5, 'rgba(255,255,255,0.07)');
    shade.addColorStop(1, 'rgba(0,0,0,0.16)');
    ctx.fillStyle = shade;
    ctx.fillRect(x, 0, 8, 64);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(7, 1);
  texture.anisotropy = 4;
  return texture;
}
