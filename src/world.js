// Loads the classroom model and dresses the scene: materials, sunlight,
// soft indoor light and a sky outside the windows.

import * as THREE from './three.js';
import { MODEL_URL, MODEL_BYTES, MODEL_SCALE, ROOM, SUN_DIRECTION } from './config.js';
import { CollisionMap } from './collision.js';
import { cutDoorway, makeDoor, buildHallway, findSeats } from './building.js';

// Height band (metres) in which geometry blocks a walking person.
const BODY_MIN_Y = 0.12;
const BODY_MAX_Y = 1.75;

// Materials that never block walking: the floor and ceiling, the curtains,
// and the coat hooks and door handle (small fittings on the wall that would
// otherwise snag anyone walking alongside it).
const NOT_SOLID = new Set(['ground', 'ceilling', 'Rideau', 'Chrome', 'Chrome_0']);

// modelUrl is optional: the page can point the game at another copy of the
// model (see loadModel for the formats understood).
export async function loadWorld({ renderer, scene, quality, onProgress, modelUrl = MODEL_URL }) {
  const gltf = await loadGLTF(modelUrl, MODEL_BYTES, onProgress);
  const root = gltf.scene;
  root.scale.setScalar(MODEL_SCALE);
  root.updateMatrixWorld(true);
  scene.add(root);

  // Make the room something people can walk into: a doorway, a door that
  // opens, and a hallway outside.
  cutDoorway(root);
  const door = makeDoor(root);
  const hallway = buildHallway(root);
  scene.add(hallway);
  const seats = findSeats(root);

  const maxAnisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const seen = new Set();
  const solid = []; // meshes a person can bump into

  root.traverse((object) => {
    if (!object.isMesh) return;
    const material = object.material;
    const kind = material.name;

    object.castShadow = true;
    object.receiveShadow = true;

    if (kind === 'glass') {
      object.castShadow = false;
      object.receiveShadow = false;
      object.renderOrder = 6;
    } else if (kind === 'godray') {
      object.castShadow = false;
      object.receiveShadow = false;
      object.renderOrder = 5;
    } else if (!NOT_SOLID.has(kind)) {
      solid.push(object);
    }

    if (seen.has(material)) return;
    seen.add(material);
    tuneMaterial(material, kind, maxAnisotropy);
  });

  // The window panes use a "transmission" material, which makes three.js
  // render the whole scene a second time. A plain see-through pane looks the
  // same here and costs nothing.
  const glass = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.1,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  root.traverse((object) => {
    if (object.isMesh && object.material.name === 'glass') {
      object.material.dispose();
      object.material = glass;
    }
  });

  addLights(scene, renderer, quality);
  addSky(scene);

  // The door leaf counts as closed for walking: the teacher stays in the room.
  if (door) solid.push(door.leaf);
  const collision = buildCollision(solid);
  return { root, collision, door, hallway, seats };
}

// Downloads and parses a glTF model. Two forms of the file are understood:
//   *.glb      the model itself
//   *.glb.txt  the same bytes written out as base64 text, for hosts that
//              only serve text and images
// `expectedBytes` (the .glb's size) keeps the progress bar honest when the
// server does not say how big the file is.
export async function loadGLTF(url, expectedBytes, onProgress) {
  const base64 = /\.txt($|[?#])/.test(url);
  let bytes = await download(url, base64 ? Math.ceil(expectedBytes / 3) * 4 : expectedBytes, onProgress);
  if (base64) bytes = decodeBase64(bytes);

  const loader = new THREE.GLTFLoader();
  // Decode the model's built-in textures with ordinary image elements. The
  // loader's default route fetches "blob:" addresses, which locked-down pages
  // (strict content security policies, some embeds) refuse.
  loader.register((parser) => {
    const images = new THREE.TextureLoader(parser.options.manager);
    return {
      name: 'classroom_image_textures',
      loadTexture(index) {
        const source = parser.json.textures[index].source;
        return source === undefined ? null : parser.loadTextureImage(index, source, images);
      },
    };
  });
  return new Promise((resolve, reject) => {
    loader.parse(bytes.buffer, '', resolve, (error) =>
      reject(error instanceof Error ? error : new Error('The classroom model could not be read.')),
    );
  });
}

// Fetches a file as bytes, reporting progress (0..1) as it arrives.
async function download(url, expectedBytes, onProgress) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`The classroom model could not be downloaded (${response.status}).`);
  if (!response.body || !response.body.getReader) return new Uint8Array(await response.arrayBuffer());

  // The length header describes the bytes on the wire, which can be fewer
  // than the bytes we receive if the server compresses, so never trust it
  // to be smaller than what we expect.
  const total = Math.max(Number(response.headers.get('content-length')) || 0, expectedBytes);
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    if (onProgress) onProgress(Math.min(1, received / total));
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

// Turns base64 text (as raw ASCII bytes) back into the bytes it encodes.
function decodeBase64(text) {
  const value = new Uint8Array(128).fill(255);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) value[alphabet.charCodeAt(i)] = i;

  // Ignore padding and any trailing line break.
  let end = text.length;
  while (end > 0 && (text[end - 1] === 61 || text[end - 1] <= 32)) end--;

  const out = new Uint8Array(Math.floor((end * 3) / 4));
  let o = 0;
  let i = 0;
  for (; i + 4 <= end; i += 4) {
    const n = (value[text[i]] << 18) | (value[text[i + 1]] << 12) | (value[text[i + 2]] << 6) | value[text[i + 3]];
    out[o++] = n >>> 16;
    out[o++] = (n >>> 8) & 255;
    out[o++] = n & 255;
  }
  if (end - i >= 2) {
    const n = (value[text[i]] << 18) | (value[text[i + 1]] << 12) | (end - i === 3 ? value[text[i + 2]] << 6 : 0);
    out[o++] = n >>> 16;
    if (end - i === 3) out[o++] = (n >>> 8) & 255;
  }
  return out;
}

function tuneMaterial(material, kind, maxAnisotropy) {
  for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap']) {
    const texture = material[key];
    if (texture) texture.anisotropy = maxAnisotropy;
  }

  if (kind === 'godray') {
    // Soft shafts of light from the windows.
    material.depthWrite = false;
    material.transparent = true;
    material.side = THREE.DoubleSide;
  } else if (kind === 'Rideau') {
    // Curtains: treat as solid cloth so they sort and shade correctly.
    material.transparent = false;
    material.opacity = 1;
    material.depthWrite = true;
    material.side = THREE.DoubleSide;
    material.roughness = 0.9;
  } else if (kind === 'neon') {
    // The ceiling lights are switched on.
    material.emissive = new THREE.Color(0xfff6e0);
    material.emissiveMap = material.map;
    material.emissiveIntensity = 0.55;
  } else if (kind === 'ceilling') {
    material.color.multiplyScalar(1.5);
  }
}

function addLights(scene, renderer, quality) {
  // Soft image-based light so nothing in the room is ever pitch black and
  // shiny surfaces (door handle, chair legs) have something to reflect.
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new THREE.RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.32;
  pmrem.dispose();

  const sky = new THREE.HemisphereLight(0xdfeaff, 0x8c7a66, 0.8);
  scene.add(sky);

  // Sunlight through the windows, matched to the model's light shafts.
  const sun = new THREE.DirectionalLight(0xfff0d2, 12);
  const dir = new THREE.Vector3(SUN_DIRECTION.x, SUN_DIRECTION.y, SUN_DIRECTION.z).normalize();
  const target = new THREE.Vector3(0, 1.2, 0);
  sun.position.copy(target).addScaledVector(dir, -14);
  sun.target.position.copy(target);
  scene.add(sun, sun.target);

  if (quality.shadows) {
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    sun.castShadow = true;
    sun.shadow.mapSize.set(quality.shadowMapSize, quality.shadowMapSize);
    const cam = sun.shadow.camera;
    cam.left = -6;
    cam.right = 6;
    cam.top = 4.8;
    cam.bottom = -4;
    cam.near = 1;
    cam.far = 30;
    cam.updateProjectionMatrix();
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.03;
    sun.shadow.radius = 2.5;
    // Nothing that casts a shadow ever moves, so the shadow map is drawn once.
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = true;
  }
}

// A simple gradient sky so the windows look out onto a bright morning.
function addSky(scene) {
  const geometry = new THREE.SphereGeometry(150, 24, 48);
  const position = geometry.attributes.position;
  const colors = new Float32Array(position.count * 3);
  const zenith = new THREE.Color(0x6fa5e2);
  const horizon = new THREE.Color(0xe9f2fb);
  const ground = new THREE.Color(0xa9b9a3);
  const c = new THREE.Color();
  for (let i = 0; i < position.count; i++) {
    const h = position.getY(i) / 150; // -1 (straight down) .. 1 (straight up)
    if (h >= 0) c.copy(horizon).lerp(zenith, Math.pow(h, 0.55));
    else c.copy(horizon).lerp(ground, Math.min(1, -h * 9));
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    toneMapped: false,
  });
  const dome = new THREE.Mesh(geometry, material);
  dome.renderOrder = -10;
  dome.frustumCulled = false;
  scene.add(dome);
  scene.background = horizon.clone();
}

function buildCollision(meshes) {
  const margin = 0.4;
  const map = new CollisionMap({
    minX: ROOM.minX - margin,
    maxX: ROOM.maxX + margin,
    minZ: ROOM.minZ - margin,
    maxZ: ROOM.maxZ + margin,
    cell: 0.04,
  });
  for (const mesh of meshes) map.addMesh(mesh, BODY_MIN_Y, BODY_MAX_Y);
  map.finish();
  map.setBounds(ROOM.minX, ROOM.maxX, ROOM.minZ, ROOM.maxZ);
  return map;
}
