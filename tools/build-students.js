// Converts the student characters for the game (runs in a browser; started
// by tools/build-students.mjs).
//
// For each character it:
//  - turns it to face +Z (VRM 0.x models face -Z),
//  - keeps only the "blink" face shape (the other 40 are not used and are
//    most of the file size),
//  - merges the pieces of each mesh that share a material (fewer draw calls),
//  - simplifies the hair and the (mostly hidden) body, which carry most of
//    the triangles; the face and clothes are left as they are,
//  - makes see-through materials cut-out instead, so they never sort wrongly,
//  - moves the walk, idle and sitting animations onto its skeleton,
//  - shrinks textures and stores them as WebP,
// and writes one .glb per character with everything the game needs to know
// (bone names, walking speed, where the hips go when seated) in its extras.

import * as THREE from '../src/three.js';
import { GLTFExporter } from '/node_modules/three/examples/jsm/exporters/GLTFExporter.js';
import { mergeGeometries } from '/node_modules/three/examples/jsm/utils/BufferGeometryUtils.js';
import { MeshoptSimplifier } from '/node_modules/three/examples/jsm/libs/meshopt_simplifier.module.js';
import { describe, retargetClip, UAL_BONES } from './retarget.js';

const loader = new THREE.GLTFLoader();

export async function build(manifest, sourcesUrl) {
  const report = { characters: [] };
  const files = {};

  // Animation sources.
  const libraries = {};
  for (const key of new Set(Object.values(manifest.clips).map((c) => c.from))) {
    const gltf = await loader.loadAsync(`${sourcesUrl}/${manifest.sources[key].file}`);
    const bones = {};
    for (const [humanoid, name] of Object.entries(UAL_BONES)) {
      const bone = gltf.scene.getObjectByName(name);
      if (bone) bones[humanoid] = bone;
    }
    libraries[key] = { gltf, rig: describe(gltf.scene, bones, 1) };
  }

  for (const character of manifest.characters) {
    const source = manifest.sources[character.source];
    const gltf = await loader.loadAsync(`${sourcesUrl}/${source.file}`);
    const json = gltf.parser.json;
    const vrm = json.extensions && json.extensions.VRM;
    if (!vrm) throw new Error(`${source.file} is not a VRM 0.x file`);
    const scene = gltf.scene;

    // Humanoid bones from the VRM's own map.
    const bones = {};
    for (const hb of vrm.humanoid.humanBones) {
      bones[hb.bone] = await gltf.parser.getDependency('node', hb.node);
    }

    // Clothes swapped in from another character (for example a school
    // uniform top instead of a hoodie), or from several in turn (a list).
    let dressed = null;
    if (character.dress) {
      dressed = [];
      const worn = new Map(); // bone name -> how the pieces on it moved, and whose they are
      for (const spec of [].concat(character.dress)) {
        const donorSource = manifest.sources[spec.from];
        const donor = await loader.loadAsync(`${sourcesUrl}/${donorSource.file}`);
        dressed.push({ from: spec.from, ...dress(scene, donor.scene, spec, worn) });
      }
    }
    // Hair that has to go (one sample model's cat ears).
    const strippedHair = character.stripHairAbove != null ? stripHair(scene, character.stripHairAbove) : null;
    // Feet painted to match the legs (where new shoes show the ankles).
    const feet = character.feetFromLegs ? feetFromLegs(scene) : null;
    // Materials given another colour (face details that should suit any hair colour).
    const recoloured = character.colours ? recolour(scene, character.colours) : null;
    // New shoes with lower soles than the old ones: back down to the floor.
    const lowered = character.standOnFloor ? standOnFloor(scene, bones.hips) : null;
    // Skin that is always under clothes (the legs in trousers) only ever
    // shows where it pokes through them, as specks along the seams.
    const hiddenSkin = character.hideSkinUnder ? hideSkinUnder(scene, new RegExp(character.hideSkinUnder)) : null;

    const blinkIndex = findBlink(vrm);
    keepOnlyBlink(scene, blinkIndex, json, gltf.parser);
    const drawCallsBefore = countMeshes(scene);
    mergeByMaterial(scene);
    await MeshoptSimplifier.ready;
    const simplified = simplify(scene, manifest.simplify || {});
    const materials = fixMaterials(scene);

    // Animation, retargeted from the libraries. Skirt panels follow the thighs.
    const target = describe(scene, bones, -1); // VRM 0.x faces -Z
    const followers = [];
    scene.traverse((o) => {
      const m = /^J_Sec_([LR])_Skirt(Front|Side|Back)\d*_01$/.exec(o.name);
      if (!m) return;
      const weight = { Front: 0.72, Side: 0.42, Back: 0.1 }[m[2]];
      followers.push({ bone: o, leader: m[1] === 'L' ? 'leftUpperLeg' : 'rightUpperLeg', weight });
    });
    const clips = [];
    for (const [name, spec] of Object.entries(manifest.clips)) {
      const lib = libraries[spec.from];
      const clip = lib.gltf.animations.find((c) => c.name === spec.clip);
      if (!clip) throw new Error(`clip ${spec.clip} missing from ${spec.from}`);
      clips.push(retargetClip(lib.rig, target, clip, { fps: 30, name, followers }));
    }

    // Measure what the game needs: height, walking speed, seated hips.
    const info = measure(target, clips);
    target.holder.remove(scene);
    scene.rotation.set(0, Math.PI, 0); // face +Z from now on
    scene.updateMatrixWorld(true);

    scene.userData = {
      student: {
        id: character.id,
        kind: character.kind,
        credit: source.credit,
        licence: source.licence,
        bones: Object.fromEntries(Object.entries(bones).map(([k, b]) => [k, b.name])),
        height: info.height,
        hipsHeight: info.hipsHeight,
        walkSpeed: info.walkSpeed,
        seatedHips: info.seatedHips,
        blink: blinkIndex >= 0,
      },
    };

    // WebP textures, shrunk.
    scene.traverse((o) => {
      if (!o.isMesh) return;
      for (const key of ['map', 'emissiveMap', 'alphaMap', 'normalMap']) {
        const t = o.material[key];
        if (t) t.userData.mimeType = 'image/webp';
      }
    });

    const exporter = new GLTFExporter();
    const glb = await exporter.parseAsync(scene, {
      binary: true,
      animations: clips,
      maxTextureSize: manifest.textureSize,
      onlyVisible: true,
    });
    files[character.id] = toBase64(glb);
    let triangles = 0;
    scene.traverse((o) => {
      if (o.isMesh) triangles += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3;
    });
    report.characters.push({
      id: character.id,
      bytes: glb.byteLength,
      triangles,
      drawCalls: countMeshes(scene),
      drawCallsBefore,
      simplified,
      dressed,
      hiddenSkin,
      strippedHair,
      feet,
      recoloured,
      lowered,
      materials,
      ...info,
      clips: clips.map((c) => `${c.name} ${c.duration.toFixed(2)}s ${c.tracks.length} tracks`),
    });
  }
  return { files, report };
}

function findBlink(vrm) {
  const group = vrm.blendShapeMaster.blendShapeGroups.find((g) => g.presetName === 'blink');
  return group && group.binds.length ? group.binds[0].index : -1;
}

// Drops every face shape except the blink (which becomes shape 0, "blink").
function keepOnlyBlink(scene, blinkIndex) {
  scene.traverse((o) => {
    if (!o.isMesh || !o.geometry.morphAttributes.position) return;
    const g = o.geometry;
    if (blinkIndex < 0 || blinkIndex >= g.morphAttributes.position.length) {
      g.morphAttributes = {};
      o.morphTargetInfluences = undefined;
      o.morphTargetDictionary = undefined;
      return;
    }
    for (const key of Object.keys(g.morphAttributes)) {
      g.morphAttributes[key] = [g.morphAttributes[key][blinkIndex]];
    }
    o.morphTargetInfluences = [0];
    o.morphTargetDictionary = { blink: 0 };
  });
}

// Takes off the pieces whose material matches `spec.remove` (if given) and
// puts on the donor's pieces whose material matches `spec.take`, skinned to this
// character's own bones (matched by name). The donor's bind pose is kept, so
// each piece sits on each bone exactly as it did on the donor. That is only
// right where the two skeletons have the same shape, so every bone the new
// pieces are weighted to must have moved by the same amount between the two
// rest poses (in practice: the same build above the hips, with only the hip
// height differing). Anything else stops the build. (With a list of donors,
// each donor's pieces are checked on their own: one donor's shoes can fit
// feet that sit at another height than a second donor's top. But where two
// donors' pieces are weighted to the same bone, they must have moved by the
// same amount there too, or they would not meet; `worn` carries that from
// one donor to the next. Pieces that share no bone are not compared, so a
// list should only combine pieces that do not touch, like shoes and a skirt.)
//
// A bone the pieces need that this character lacks (a skirt's bones, when
// her own dress used other ones) is grafted on if its name matches
// `spec.graft`: copied, with the bones below it, from the donor with the
// donor's local position, rotation and scale, under this character's bone
// that has the name of the donor bone's parent. Grafted bones are checked
// like all the others.
//
// VRoid hides the body under a character's clothes by making the body's
// texture see-through there. With `spec.bodyMask`, this character's body
// gets the donor's see-through parts instead of its own, so it neither shows
// through the new clothes nor has holes where the old ones covered more.
// (VRoid bodies share one texture layout.)
function dress(scene, donor, spec, worn = new Map()) {
  const remove = spec.remove ? new RegExp(spec.remove) : null;
  const take = new RegExp(spec.take);
  const graftable = spec.graft ? new RegExp(spec.graft) : null;
  scene.updateMatrixWorld(true);
  donor.updateMatrixWorld(true);

  const doomed = [];
  scene.traverse((o) => {
    if (remove && o.isSkinnedMesh && remove.test(o.material.name)) doomed.push(o);
  });
  if (remove && !doomed.length) throw new Error(`dress: nothing matches ${spec.remove}`);
  for (const o of doomed) o.parent.remove(o);

  let body = null;
  scene.traverse((o) => {
    if (!body && o.isSkinnedMesh && /Body_00_SKIN$/.test(o.material.name)) body = o;
  });
  if (!body) throw new Error('dress: no body mesh to dress');

  const pieces = [];
  donor.traverse((o) => {
    if (o.isSkinnedMesh && take.test(o.material.name)) pieces.push(o);
  });
  if (!pieces.length) throw new Error(`dress: the donor has nothing matching ${spec.take}`);

  const report = { removed: doomed.map((o) => o.material.name), added: [], bones: [], shift: null };
  const fallback = body.skeleton.bones[0];
  const grafted = [];
  const graft = (bone) => {
    const parent = bone.parent && scene.getObjectByName(bone.parent.name);
    if (!graftable || !graftable.test(bone.name) || !parent || !parent.isBone) return null;
    const copy = (from, to) => {
      const b = new THREE.Bone();
      b.name = from.name;
      b.position.copy(from.position);
      b.quaternion.copy(from.quaternion);
      b.scale.copy(from.scale);
      to.add(b);
      grafted.push(b.name);
      for (const child of from.children) if (child.isBone && !scene.getObjectByName(child.name)) copy(child, b);
      return b;
    };
    const b = copy(bone, parent);
    parent.updateMatrixWorld(true);
    return b;
  };
  let reference = null; // how far the first used bone moved between the rest poses
  let worst = 0;
  let across = 0; // the same, against earlier donors' pieces on the same bones
  const differ = (a, b) => {
    let d = 0;
    for (let k = 0; k < 16; k++) d = Math.max(d, Math.abs(a.elements[k] - b.elements[k]));
    return d;
  };
  for (const piece of pieces) {
    if (!piece.parent.matrixWorld.equals(body.parent.matrixWorld) || !piece.matrix.equals(body.matrix)) {
      throw new Error(`dress: ${piece.material.name} is placed differently from the body`);
    }
    const geometry = compact(piece.geometry);
    geometry.morphAttributes = {}; // clothes don't blink
    // Bones this piece really uses.
    const used = new Set();
    const si = geometry.attributes.skinIndex;
    const sw = geometry.attributes.skinWeight;
    for (let i = 0; i < si.count; i++) {
      for (let k = 0; k < 4; k++) if (sw.getComponent(i, k) > 0) used.add(si.getComponent(i, k));
    }
    const bones = piece.skeleton.bones.map((bone, i) => {
      const mine = scene.getObjectByName(bone.name);
      if (mine && mine.isBone) return mine;
      if (!used.has(i)) return fallback; // weight 0: never moves anything
      const grown = graft(bone);
      if (grown) return grown;
      throw new Error(`dress: ${piece.material.name} needs bone ${bone.name}, which this character lacks`);
    });
    // Same shift for every used bone, or the piece would stretch or tear.
    for (const i of used) {
      const shift = bones[i].matrixWorld.clone().multiply(piece.skeleton.boneInverses[i]);
      if (!reference) reference = shift;
      worst = Math.max(worst, differ(shift, reference));
      const name = piece.skeleton.bones[i].name;
      const earlier = worn.get(name);
      if (earlier && earlier.from !== spec.from) {
        const d = differ(shift, earlier.shift);
        across = Math.max(across, d);
        if (d > 0.005) {
          throw new Error(`dress: ${spec.from}'s ${piece.material.name} and ${earlier.from}'s ${earlier.piece} share bone ${name} but moved differently (by ${d.toFixed(4)})`);
        }
      }
      if (!earlier) worn.set(name, { from: spec.from, piece: piece.material.name, shift });
      report.bones.push(name);
    }
    const mesh = new THREE.SkinnedMesh(geometry, piece.material);
    mesh.name = piece.name;
    mesh.position.copy(piece.position);
    mesh.quaternion.copy(piece.quaternion);
    mesh.scale.copy(piece.scale);
    mesh.bind(new THREE.Skeleton(bones, piece.skeleton.boneInverses.map((m) => m.clone())), piece.bindMatrix.clone());
    body.parent.add(mesh);
    report.added.push(piece.material.name);
  }
  if (worst > 0.005) throw new Error(`dress: the skeletons differ where the clothes sit (by up to ${worst.toFixed(4)})`);
  report.bones = [...new Set(report.bones)].sort();
  if (grafted.length) report.grafted = grafted;
  if (spec.bodyMask) {
    let donorBody = null;
    donor.traverse((o) => {
      if (!donorBody && o.isSkinnedMesh && /Body_00_SKIN$/.test(o.material.name)) donorBody = o;
    });
    if (!donorBody || !donorBody.material.map || !body.material.map) throw new Error('dress: no body textures to copy the see-through parts between');
    report.bodyMask = copyAlpha(donorBody.material.map, body.material.map);
  }
  report.shift = new THREE.Vector3().setFromMatrixPosition(reference).toArray().map((v) => +v.toFixed(4));
  report.mismatch = +worst.toFixed(5);
  const shared = report.bones.filter((name) => worn.get(name).from !== spec.from);
  if (shared.length) report.sharedWithEarlier = { bones: shared, mismatch: +across.toFixed(5) };
  return report;
}

// Gives texture `to` the transparency of texture `from` (same layout; sizes
// may differ). Parts of `to` that were see-through and now are not have no
// colour of their own, and the half see-through texels along their edges
// are darkened: all of these take `from`'s colour, shifted to `to`'s skin
// tone. Each connected patch (a neck, a thigh) gets its own shift, measured
// along its own edge where both textures are solid, so that it meets the
// skin around it without a line. Returns the share of `to` now see-through
// and the shift of each patch.
function copyAlpha(from, to) {
  const { width, height } = to.image;
  const n = width * height;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(from.image, 0, 0, width, height);
  const donor = ctx.getImageData(0, 0, width, height).data;
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(to.image, 0, 0);
  const pixels = ctx.getImageData(0, 0, width, height);
  const px = pixels.data;
  const shows = (data, i) => data[i * 4 + 3] >= 128;
  const solid = (data, i) => data[i * 4 + 3] >= 250;
  const isUncovered = new Uint8Array(n); // showing now, but not (or only partly) before
  let clear = 0;
  let recoloured = 0;
  for (let i = 0; i < n; i++) {
    if (shows(donor, i) && !solid(px, i)) isUncovered[i] = 1;
    if (!shows(donor, i)) clear++;
  }
  const around = (i) => {
    const x = i % width;
    return [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width].filter((j) => j >= 0 && j < n);
  };
  const seen = new Uint8Array(n);
  const tones = [];
  for (let start = 0; start < n; start++) {
    if (!isUncovered[start] || seen[start]) continue;
    // One patch, and its tone: this texture against the donor's just outside it.
    const patch = [start];
    seen[start] = 1;
    const sums = [0, 0, 0, 0, 0, 0];
    for (let k = 0; k < patch.length; k++) {
      for (const j of around(patch[k])) {
        if (isUncovered[j]) {
          if (!seen[j]) {
            seen[j] = 1;
            patch.push(j);
          }
        } else if (solid(px, j) && solid(donor, j)) {
          for (let c = 0; c < 3; c++) {
            sums[c] += px[j * 4 + c];
            sums[c + 3] += donor[j * 4 + c];
          }
        }
      }
    }
    const gain = [0, 1, 2].map((c) => (sums[c + 3] ? sums[c] / sums[c + 3] : 1));
    for (const i of patch) for (let c = 0; c < 3; c++) px[i * 4 + c] = Math.min(255, donor[i * 4 + c] * gain[c]);
    recoloured += patch.length;
    if (patch.length >= 1000) tones.push({ texels: patch.length, tone: gain.map((g) => +g.toFixed(3)) });
  }
  for (let i = 0; i < n; i++) px[i * 4 + 3] = donor[i * 4 + 3];
  ctx.putImageData(pixels, 0, 0);
  to.image = canvas;
  to.needsUpdate = true;
  return { seeThrough: +(clear / n).toFixed(3), recoloured, patches: tones };
}

// Deletes the connected pieces of hair whose highest point (rest pose, model
// space) is more than `height` metres up. A piece is the triangles joined by
// shared corners, matched by position (VRoid splits vertices along texture
// seams). Hair meshes left with nothing are removed.
function stripHair(scene, height) {
  scene.updateMatrixWorld(true);
  const report = { above: height, pieces: 0, triangles: 0, materials: [] };
  const emptied = [];
  const p = new THREE.Vector3();
  scene.traverse((o) => {
    if (!o.isSkinnedMesh || !/_HAIR(_\d+)?$/.test(o.material.name) || !o.geometry.index) return;
    const index = o.geometry.index;
    const pos = o.geometry.attributes.position;
    const weld = new Map();
    const corner = new Int32Array(pos.count).fill(-1);
    const idOf = (v) => {
      if (corner[v] < 0) {
        const key = `${pos.getX(v).toFixed(5)},${pos.getY(v).toFixed(5)},${pos.getZ(v).toFixed(5)}`;
        if (!weld.has(key)) weld.set(key, weld.size);
        corner[v] = weld.get(key);
      }
      return corner[v];
    };
    for (let i = 0; i < index.count; i++) idOf(index.getX(i));
    const up = Int32Array.from({ length: weld.size }, (_, i) => i);
    const find = (a) => {
      while (up[a] !== a) a = up[a] = up[up[a]];
      return a;
    };
    for (let t = 0; t < index.count; t += 3) {
      const a = find(corner[index.getX(t)]);
      up[find(corner[index.getX(t + 1)])] = a;
      up[find(corner[index.getX(t + 2)])] = a;
    }
    const top = new Map(); // piece -> highest point
    for (let i = 0; i < index.count; i++) {
      const v = index.getX(i);
      const y = p.fromBufferAttribute(pos, v).applyMatrix4(o.matrixWorld).y;
      const piece = find(corner[v]);
      if (!(top.get(piece) >= y)) top.set(piece, y);
    }
    const doomed = new Set([...top].filter(([, y]) => y > height).map(([piece]) => piece));
    if (!doomed.size) return;
    const keep = [];
    for (let t = 0; t < index.count; t += 3) {
      if (doomed.has(find(corner[index.getX(t)]))) continue;
      keep.push(index.getX(t), index.getX(t + 1), index.getX(t + 2));
    }
    report.pieces += doomed.size;
    report.triangles += (index.count - keep.length) / 3;
    if (!report.materials.includes(o.material.name)) report.materials.push(o.material.name);
    if (keep.length) o.geometry.setIndex(keep);
    else emptied.push(o);
  });
  for (const o of emptied) o.parent.remove(o);
  return report;
}

// Repaints the feet with the legs' own texture, carried on down past the
// ankles. VRoid keeps the feet in a body piece of their own, with their own
// part of the texture; one sample model's patterned tights do not match
// across that seam, which her own shoes' ankle straps hid and lower shoes
// show. Each texel of the feet takes the colour of the leg at the same angle
// around the ankle, as far above the bottom of the leg as the texel is below
// it (the leg reflected downwards, so the two meet without a line), or at
// the same height where the foot reaches up beside the leg. Then the painted
// parts are grown by a few texels into the empty margin around them, so
// shrunk copies of the texture do not mix in the old colours.
function feetFromLegs(scene) {
  scene.updateMatrixWorld(true);
  const pieces = [];
  scene.traverse((o) => {
    if (o.isSkinnedMesh && /Body_00_SKIN$/.test(o.material.name) && o.geometry.index && o.geometry.attributes.uv) pieces.push(o);
  });
  const p = new THREE.Vector3();
  const meshes = pieces.map((o) => {
    const pos = o.geometry.attributes.position;
    const index = o.geometry.index.array;
    const world = new Float32Array(pos.count * 3);
    let top = -Infinity;
    for (let v = 0; v < pos.count; v++) p.fromBufferAttribute(pos, v).applyMatrix4(o.matrixWorld).toArray(world, v * 3);
    for (const v of index) top = Math.max(top, world[v * 3 + 1]);
    return { o, index, world, uv: o.geometry.attributes.uv, top };
  });
  const feet = meshes.reduce((a, b) => (b.top < a.top ? b : a));
  if (!(feet.top < 0.4) || feet.o.material.map !== meshes.find((m) => m !== feet).o.material.map) {
    throw new Error('feetFromLegs: no body piece that is just the feet');
  }
  const map = feet.o.material.map;
  const { width, height } = map.image;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(map.image, 0, 0);
  const pixels = ctx.getImageData(0, 0, width, height);
  const px = pixels.data;
  const source = px.slice();

  // Calls fn(x, y, a, b, c) for each texel centre inside a triangle given in
  // texel coordinates (a, b, c: its barycentric weights).
  const raster = (x0, y0, x1, y1, x2, y2, fn) => {
    const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
    if (Math.abs(area) < 1e-12) return;
    for (let y = Math.max(0, Math.floor(Math.min(y0, y1, y2))); y <= Math.min(height - 1, Math.ceil(Math.max(y0, y1, y2))); y++) {
      for (let x = Math.max(0, Math.floor(Math.min(x0, x1, x2))); x <= Math.min(width - 1, Math.ceil(Math.max(x0, x1, x2))); x++) {
        const cx = x + 0.5;
        const cy = y + 0.5;
        const a = ((x1 - cx) * (y2 - cy) - (x2 - cx) * (y1 - cy)) / area;
        const b = ((x2 - cx) * (y0 - cy) - (x0 - cx) * (y2 - cy)) / area;
        const c = 1 - a - b;
        if (a >= -1e-6 && b >= -1e-6 && c >= -1e-6) fn(x, y, a, b, c);
      }
    }
  };

  // Each leg as a cylinder around its ankle: for each angle and height above
  // the bottom of the leg, the texture coordinates of the leg's surface there.
  const SPAN = 0.2; // metres of leg looked at
  const NA = 720; // angle steps
  const NH = 400; // height steps
  const legs = [1, -1].map((side) => {
    const below = (m, v) => m.world[v * 3 + 1] < feet.top + SPAN + 0.05 && Math.sign(m.world[v * 3]) === side;
    let bottom = Infinity;
    for (const m of meshes) if (m !== feet) for (const v of m.index) if (below(m, v)) bottom = Math.min(bottom, m.world[v * 3 + 1]);
    let cx = 0;
    let cz = 0;
    let count = 0;
    for (const m of meshes) {
      if (m === feet) continue;
      for (const v of new Set(m.index)) {
        if (!below(m, v) || m.world[v * 3 + 1] > bottom + 0.02) continue;
        cx += m.world[v * 3];
        cz += m.world[v * 3 + 2];
        count++;
      }
    }
    if (!count) throw new Error('feetFromLegs: no legs above the feet');
    const leg = { side, bottom, cx: cx / count, cz: cz / count, uv: new Float32Array(NA * NH * 2).fill(-1), lowest: new Int32Array(NA).fill(-1) };
    const angleOf = (x, z) => Math.atan2(z - leg.cz, x - leg.cx);
    leg.angleOf = angleOf;
    for (const m of meshes) {
      if (m === feet) continue;
      for (let t = 0; t < m.index.length; t += 3) {
        const vs = [m.index[t], m.index[t + 1], m.index[t + 2]];
        if (!vs.every((v) => below(m, v))) continue;
        const a0 = angleOf(m.world[vs[0] * 3], m.world[vs[0] * 3 + 2]);
        const g = vs.map((v) => {
          let a = angleOf(m.world[v * 3], m.world[v * 3 + 2]);
          if (a - a0 > Math.PI) a -= 2 * Math.PI;
          if (a0 - a > Math.PI) a += 2 * Math.PI;
          return [((a + Math.PI) / (2 * Math.PI)) * NA, ((m.world[v * 3 + 1] - bottom) / SPAN) * NH];
        });
        const area = (g[1][0] - g[0][0]) * (g[2][1] - g[0][1]) - (g[2][0] - g[0][0]) * (g[1][1] - g[0][1]);
        if (Math.abs(area) < 1e-9) continue;
        for (let h = Math.max(0, Math.floor(Math.min(g[0][1], g[1][1], g[2][1]))); h <= Math.min(NH - 1, Math.ceil(Math.max(g[0][1], g[1][1], g[2][1]))); h++) {
          for (let k = Math.floor(Math.min(g[0][0], g[1][0], g[2][0])); k <= Math.ceil(Math.max(g[0][0], g[1][0], g[2][0])); k++) {
            const cx = k + 0.5;
            const cy = h + 0.5;
            const w0 = ((g[1][0] - cx) * (g[2][1] - cy) - (g[2][0] - cx) * (g[1][1] - cy)) / area;
            const w1 = ((g[2][0] - cx) * (g[0][1] - cy) - (g[0][0] - cx) * (g[2][1] - cy)) / area;
            const w2 = 1 - w0 - w1;
            if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
            const a = ((k % NA) + NA) % NA;
            const cell = (h * NA + a) * 2;
            leg.uv[cell] = w0 * m.uv.getX(vs[0]) + w1 * m.uv.getX(vs[1]) + w2 * m.uv.getX(vs[2]);
            leg.uv[cell + 1] = w0 * m.uv.getY(vs[0]) + w1 * m.uv.getY(vs[1]) + w2 * m.uv.getY(vs[2]);
            if (leg.lowest[a] < 0 || h < leg.lowest[a]) leg.lowest[a] = h;
          }
        }
      }
    }
    return leg;
  });

  // Which texels belong to any part of the body (the rest is empty margin).
  const owned = new Uint8Array(width * height);
  for (const m of meshes) {
    for (let t = 0; t < m.index.length; t += 3) {
      const [i0, i1, i2] = [m.index[t], m.index[t + 1], m.index[t + 2]];
      raster(m.uv.getX(i0) * width, m.uv.getY(i0) * height, m.uv.getX(i1) * width, m.uv.getY(i1) * height, m.uv.getX(i2) * width, m.uv.getY(i2) * height, (x, y) => {
        owned[y * width + x] = 1;
      });
    }
  }
  // The feet, texel by texel.
  const painted = new Uint8Array(width * height);
  let count = 0;
  let missed = 0;
  const { index, world, uv } = feet;
  for (let t = 0; t < index.length; t += 3) {
    const vs = [index[t], index[t + 1], index[t + 2]];
    raster(uv.getX(vs[0]) * width, uv.getY(vs[0]) * height, uv.getX(vs[1]) * width, uv.getY(vs[1]) * height, uv.getX(vs[2]) * width, uv.getY(vs[2]) * height, (x, y, a, b, c) => {
      const i = y * width + x;
      if (painted[i]) return;
      const at = [0, 1, 2].map((k) => a * world[vs[0] * 3 + k] + b * world[vs[1] * 3 + k] + c * world[vs[2] * 3 + k]);
      const leg = legs.find((l) => Math.sign(at[0]) === l.side) || legs[0];
      const angle = Math.floor(((leg.angleOf(at[0], at[2]) + Math.PI) / (2 * Math.PI)) * NA) % NA;
      // Nearest angle with leg below SPAN (the bottom edge is not quite level).
      let k = 0;
      while (k < NA / 2 && leg.lowest[(angle + k) % NA] < 0 && leg.lowest[(angle - k + NA) % NA] < 0) k++;
      const col = leg.lowest[(angle + k) % NA] >= 0 ? (angle + k) % NA : (angle - k + NA) % NA;
      const edge = leg.lowest[col];
      const h = Math.floor(((at[1] - leg.bottom) / SPAN) * NH);
      let row = Math.min(NH - 1, Math.max(edge + 1, h >= edge ? h : 2 * edge - h));
      while (row < NH - 1 && leg.uv[(row * NA + col) * 2] < 0) row++;
      const cell = (row * NA + col) * 2;
      if (leg.uv[cell] < 0) {
        missed++;
        return;
      }
      const sx = Math.min(width - 1, Math.max(0, Math.floor(leg.uv[cell] * width)));
      const sy = Math.min(height - 1, Math.max(0, Math.floor(leg.uv[cell + 1] * height)));
      const j = (sy * width + sx) * 4;
      for (let ch = 0; ch < 4; ch++) px[i * 4 + ch] = source[j + ch];
      painted[i] = 1;
      count++;
    });
  }
  // Grow into the empty margin around the feet.
  for (let step = 0; step < 4; step++) {
    const grow = [];
    for (let i = 0; i < width * height; i++) {
      if (painted[i] || owned[i]) continue;
      const x = i % width;
      const from = [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width].find((j) => j >= 0 && j < width * height && painted[j]);
      if (from !== undefined) grow.push([i, from]);
    }
    for (const [i, from] of grow) {
      for (let ch = 0; ch < 4; ch++) px[i * 4 + ch] = px[from * 4 + ch];
      painted[i] = 1;
    }
  }
  ctx.putImageData(pixels, 0, 0);
  map.image = canvas;
  map.needsUpdate = true;
  return { texels: count, missed, legBottom: legs.map((l) => +l.bottom.toFixed(4)), feetTop: +feet.top.toFixed(4) };
}

// Sets the colour of the materials whose names match each pattern
// ({ pattern: '#rrggbb' }).
function recolour(scene, colours) {
  const done = {};
  scene.traverse((o) => {
    if (!o.isMesh) return;
    for (const [pattern, colour] of Object.entries(colours)) {
      if (!new RegExp(pattern).test(o.material.name)) continue;
      done[o.material.name] = `#${o.material.color.getHexString()} -> ${colour}`;
      o.material.color.set(colour);
    }
  });
  for (const pattern of Object.keys(colours)) {
    if (!Object.keys(done).some((name) => new RegExp(pattern).test(name))) throw new Error(`colours: no material matches ${pattern}`);
  }
  return done;
}

// Moves the body down (or up) so that its lowest point in the rest pose, the
// soles of its shoes, is on the floor. VRoid lifts the whole body by the
// height of a character's soles and heels, so after a change of shoes it
// can float above the floor (or sink into it). Returns how far it moved.
function standOnFloor(scene, hips) {
  scene.updateMatrixWorld(true);
  const p = new THREE.Vector3();
  let lowest = Infinity;
  scene.traverse((o) => {
    if (!o.isSkinnedMesh || !o.geometry.index) return;
    const index = o.geometry.index; // (the vertex buffer can hold other pieces' vertices too)
    for (let i = 0; i < index.count; i++) {
      lowest = Math.min(lowest, o.getVertexPosition(index.getX(i), p).applyMatrix4(o.matrixWorld).y);
    }
  });
  const at = hips.getWorldPosition(new THREE.Vector3());
  at.y -= lowest;
  hips.position.copy(hips.parent.worldToLocal(at));
  scene.updateMatrixWorld(true);
  return +(-lowest).toFixed(4);
}

// Deletes the body-skin triangles that lie wholly inside the clothes whose
// material matches `cloth`, in the rest pose: the clothes' outline is taken
// in 2 cm slices of height, and only skin well inside it (not within 6 cm of
// the top, where a shirt may ride up) goes.
function hideSkinUnder(scene, cloth) {
  scene.updateMatrixWorld(true);
  const slices = new Map(); // slice -> {x0, x1, z0, z1}
  let y0 = Infinity;
  let y1 = -Infinity;
  const p = new THREE.Vector3();
  scene.traverse((o) => {
    if (!o.isSkinnedMesh || !cloth.test(o.material.name)) return;
    const pos = o.geometry.attributes.position;
    const used = o.geometry.index ? new Set(o.geometry.index.array) : null;
    for (let i = 0; i < pos.count; i++) {
      if (used && !used.has(i)) continue;
      p.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
      const k = Math.floor(p.y / 0.02);
      const s = slices.get(k) || { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity };
      s.x0 = Math.min(s.x0, p.x);
      s.x1 = Math.max(s.x1, p.x);
      s.z0 = Math.min(s.z0, p.z);
      s.z1 = Math.max(s.z1, p.z);
      slices.set(k, s);
      y0 = Math.min(y0, p.y);
      y1 = Math.max(y1, p.y);
    }
  });
  if (!slices.size) throw new Error(`hideSkinUnder: nothing matches ${cloth}`);
  const inside = (v) => {
    if (v.y < y0 + 0.03 || v.y > y1 - 0.06) return false;
    const s = slices.get(Math.floor(v.y / 0.02));
    return s && v.x > s.x0 + 0.004 && v.x < s.x1 - 0.004 && v.z > s.z0 + 0.004 && v.z < s.z1 - 0.004;
  };
  let removed = 0;
  let kept = 0;
  const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  scene.traverse((o) => {
    if (!o.isSkinnedMesh || !/Body_00_SKIN$/.test(o.material.name) || !o.geometry.index) return;
    const pos = o.geometry.attributes.position;
    const index = o.geometry.index.array;
    const keep = [];
    for (let t = 0; t < index.length; t += 3) {
      for (let k = 0; k < 3; k++) v[k].fromBufferAttribute(pos, index[t + k]).applyMatrix4(o.matrixWorld);
      if (inside(v[0]) && inside(v[1]) && inside(v[2])) removed += 1;
      else keep.push(index[t], index[t + 1], index[t + 2]);
    }
    kept += keep.length / 3;
    o.geometry.setIndex(keep);
  });
  return { removed, kept, from: +y0.toFixed(3), to: +(y1 - 0.06).toFixed(3) };
}

function countMeshes(scene) {
  let n = 0;
  scene.traverse((o) => {
    if (o.isMesh) n++;
  });
  return n;
}

// Keeps only the vertices a geometry's triangles actually use. (VRoid
// models share one vertex buffer between all the pieces of a mesh, so each
// piece would otherwise carry a copy of all of it.)
function compact(geometry) {
  const index = geometry.index;
  if (!index) return geometry;
  const count = geometry.attributes.position.count;
  const remap = new Int32Array(count).fill(-1);
  const order = [];
  const newIndex = new Uint32Array(index.count);
  for (let i = 0; i < index.count; i++) {
    const v = index.getX(i);
    if (remap[v] < 0) {
      remap[v] = order.length;
      order.push(v);
    }
    newIndex[i] = remap[v];
  }
  const out = new THREE.BufferGeometry();
  const pick = (attr) => {
    const size = attr.itemSize;
    const Type = attr.array.constructor;
    const arr = new Type(order.length * size);
    for (let i = 0; i < order.length; i++) {
      for (let k = 0; k < size; k++) arr[i * size + k] = attr.getComponent(order[i], k);
    }
    return new THREE.BufferAttribute(arr, size, attr.normalized);
  };
  for (const [name, attr] of Object.entries(geometry.attributes)) out.setAttribute(name, pick(attr));
  for (const [name, list] of Object.entries(geometry.morphAttributes)) out.morphAttributes[name] = list.map(pick);
  out.morphTargetsRelative = geometry.morphTargetsRelative;
  out.setIndex(new THREE.BufferAttribute(order.length > 65535 ? newIndex : Uint16Array.from(newIndex), 1));
  for (const g of geometry.groups) out.addGroup(g.start, g.count, g.materialIndex);
  out.boundingBox = null;
  out.boundingSphere = null;
  return out;
}

// Within each glTF mesh (a group of skinned meshes sharing a skeleton),
// merges the pieces that use the same material.
function mergeByMaterial(scene) {
  scene.traverse((o) => {
    if (o.isSkinnedMesh) o.geometry = compact(o.geometry);
  });
  const groups = new Map(); // parent -> material -> [meshes]
  scene.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    const parent = o.parent;
    if (!groups.has(parent)) groups.set(parent, new Map());
    const byMat = groups.get(parent);
    const key = `${o.material.uuid}|${o.skeleton.uuid}`;
    if (!byMat.has(key)) byMat.set(key, []);
    byMat.get(key).push(o);
  });
  for (const [parent, byMat] of groups) {
    for (const meshes of byMat.values()) {
      if (meshes.length < 2) continue;
      const geos = meshes.map((m) => m.geometry);
      const merged = mergeGeometries(geos, false);
      if (!merged) continue;
      // mergeGeometries drops this flag; without it the exporter takes the
      // blink's offsets for positions, and every blink flings the face away.
      merged.morphTargetsRelative = geos[0].morphTargetsRelative;
      const first = meshes[0];
      const mesh = new THREE.SkinnedMesh(merged, first.material);
      mesh.name = first.name;
      mesh.position.copy(first.position);
      mesh.quaternion.copy(first.quaternion);
      mesh.scale.copy(first.scale);
      if (first.morphTargetInfluences) {
        mesh.morphTargetInfluences = [...first.morphTargetInfluences];
        mesh.morphTargetDictionary = { ...first.morphTargetDictionary };
      }
      mesh.bind(first.skeleton, first.bindMatrix);
      parent.add(mesh);
      for (const m of meshes) {
        parent.remove(m);
        m.geometry.dispose();
      }
    }
  }
}

// Reduces the triangle count of the meshes named in `rules`
// ({ materialPattern: keepFraction }). Texture coordinates are weighed in so
// textures don't tear, and seams stay closed.
function simplify(scene, rules) {
  const done = [];
  scene.traverse((o) => {
    if (!o.isMesh || !o.geometry.index) return;
    const rule = Object.entries(rules).find(([pattern]) => new RegExp(pattern).test(o.material.name));
    if (!rule) return;
    const g = o.geometry;
    const indices = new Uint32Array(g.index.array);
    const positions = Float32Array.from(g.attributes.position.array);
    const uv = g.attributes.uv ? Float32Array.from(g.attributes.uv.array) : null;
    const target = Math.floor((indices.length * rule[1]) / 3) * 3;
    const [out, error] = uv
      ? MeshoptSimplifier.simplifyWithAttributes(indices, positions, 3, uv, 2, [0.6, 0.6], null, target, 0.012, [])
      : MeshoptSimplifier.simplify(indices, positions, 3, target, 0.012, []);
    const before = indices.length / 3;
    g.setIndex(new THREE.BufferAttribute(out, 1));
    o.geometry = compact(g);
    done.push(`${o.material.name}: ${before} -> ${out.length / 3} (error ${error.toFixed(4)})`);
  });
  return done;
}

// Cut-out instead of blended transparency (no sorting problems), and a note
// of what each material is for, so the game can tint hair and clothes.
function fixMaterials(scene) {
  const seen = new Map();
  scene.traverse((o) => {
    if (!o.isMesh) return;
    const m = o.material;
    if (seen.has(m)) return;
    if (m.transparent) {
      m.transparent = false;
      m.depthWrite = true;
      m.alphaTest = 0.5;
    }
    seen.set(m, { name: m.name, alphaTest: m.alphaTest, side: m.side, map: m.map ? `${m.map.image.width}x${m.map.image.height}` : null, color: m.color.getHexString() });
  });
  // All of a character's hair takes the colour of its main hair layer (one
  // sample model tints its under-layer purple, which shows as a bald patch).
  const mats = [...seen.keys()];
  const main = mats.find((m) => /_HAIR_01$/.test(m.name));
  if (main) {
    for (const m of mats) {
      const isHairBase = /HairBack_\d+_HAIR$/.test(m.name);
      const isTintedLayer = /_HAIR_\d+$/.test(m.name) && m.color.getHex() !== 0xffffff;
      if (isHairBase || isTintedLayer) m.color.copy(main.color);
    }
  }
  return [...seen.values()];
}

// Height, hip height, natural walking speed and seated hip position, all in
// character space (feet at the origin, facing +Z) before any scaling.
function measure(rig, clips) {
  const root = rig.holder;
  // Remember the rest pose of every bone, to put back afterwards.
  const saved = [];
  rig.root.traverse((o) => {
    if (o.isBone) saved.push([o, o.position.clone(), o.quaternion.clone(), o.scale.clone()]);
  });
  root.updateMatrixWorld(true);
  const box = new THREE.Box3();
  rig.root.traverse((o) => {
    if (o.isSkinnedMesh) {
      o.computeBoundingBox();
      box.union(o.boundingBox.clone().applyMatrix4(o.matrixWorld));
    }
  });
  const head = rig.bones.head.getWorldPosition(new THREE.Vector3());
  const hips = rig.bones.hips.getWorldPosition(new THREE.Vector3());
  const info = { height: +Math.max(box.max.y, head.y + 0.12).toFixed(3), hipsHeight: +hips.y.toFixed(3), lowest: +box.min.y.toFixed(4) };

  const mixer = new THREE.AnimationMixer(rig.root);
  const walk = clips.find((c) => c.name === 'walk');
  if (walk) {
    const action = mixer.clipAction(walk).play();
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i <= 60; i++) {
      mixer.setTime((i / 60) * walk.duration);
      root.updateMatrixWorld(true);
      const d = rig.bones.leftFoot.getWorldPosition(new THREE.Vector3()).z - rig.bones.rightFoot.getWorldPosition(new THREE.Vector3()).z;
      lo = Math.min(lo, d);
      hi = Math.max(hi, d);
    }
    info.walkSpeed = +((hi - lo) / walk.duration).toFixed(3);
    action.stop();
  }
  const sit = clips.find((c) => c.name === 'sitIdle');
  if (sit) {
    const action = mixer.clipAction(sit).play();
    mixer.setTime(0);
    root.updateMatrixWorld(true);
    const p = rig.bones.hips.getWorldPosition(new THREE.Vector3());
    info.seatedHips = p.toArray().map((v) => +v.toFixed(4));
    action.stop();
  }
  mixer.stopAllAction();
  mixer.uncacheRoot(rig.root);
  for (const [bone, p, q, sc] of saved) {
    bone.position.copy(p);
    bone.quaternion.copy(q);
    bone.scale.copy(sc);
  }
  return info;
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
