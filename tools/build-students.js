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
    // uniform top instead of a hoodie).
    let dressed = null;
    if (character.dress) {
      const donorSource = manifest.sources[character.dress.from];
      const donor = await loader.loadAsync(`${sourcesUrl}/${donorSource.file}`);
      dressed = dress(scene, donor.scene, character.dress);
    }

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

// Takes off the pieces whose material matches `spec.remove` and puts on the
// donor's pieces whose material matches `spec.take`, skinned to this
// character's own bones (matched by name). The donor's bind pose is kept, so
// each piece sits on each bone exactly as it did on the donor. That is only
// right where the two skeletons have the same shape, so every bone the new
// pieces are weighted to must have moved by the same amount between the two
// rest poses (in practice: the same build above the hips, with only the hip
// height differing). Anything else stops the build.
function dress(scene, donor, spec) {
  const remove = new RegExp(spec.remove);
  const take = new RegExp(spec.take);
  scene.updateMatrixWorld(true);
  donor.updateMatrixWorld(true);

  const doomed = [];
  scene.traverse((o) => {
    if (o.isSkinnedMesh && remove.test(o.material.name)) doomed.push(o);
  });
  if (!doomed.length) throw new Error(`dress: nothing matches ${spec.remove}`);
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
  let reference = null; // how far the first used bone moved between the rest poses
  let worst = 0;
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
      if (used.has(i)) throw new Error(`dress: ${piece.material.name} needs bone ${bone.name}, which this character lacks`);
      return fallback; // weight 0: never moves anything
    });
    // Same shift for every used bone, or the piece would stretch or tear.
    for (const i of used) {
      const shift = bones[i].matrixWorld.clone().multiply(piece.skeleton.boneInverses[i]);
      if (!reference) reference = shift;
      const a = shift.elements;
      const b = reference.elements;
      for (let k = 0; k < 16; k++) worst = Math.max(worst, Math.abs(a[k] - b[k]));
      report.bones.push(piece.skeleton.bones[i].name);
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
  report.shift = new THREE.Vector3().setFromMatrixPosition(reference).toArray().map((v) => +v.toFixed(4));
  report.mismatch = +worst.toFixed(5);
  return report;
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
  const info = { height: +Math.max(box.max.y, head.y + 0.12).toFixed(3), hipsHeight: +hips.y.toFixed(3) };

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
