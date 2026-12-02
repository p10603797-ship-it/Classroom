// Changes to the classroom model so that people can come and go:
//
//  - a doorway cut into the wall behind the door (the model's wall is one
//    unbroken plane there),
//  - the door itself split from its frame so it can swing open (outwards,
//    into the hallway, so it never blocks the classroom),
//  - a hallway outside, built from the classroom's own materials,
//  - the seats: where every chair is, where its student sits, and how to
//    pull it out from under the desk.
//
// All measurements are in metres, taken from the model (see config.js).

import * as THREE from './three.js';
import { DOOR, HALL, CHAIR } from './config.js';

// ---- doorway ----------------------------------------------------------------------

// Removes the part of the door-side wall that lies behind the door, so the
// doorway opens onto the hallway. The cut stays inside the door frame, so its
// edges are never seen.
export function cutDoorway(root) {
  const hole = { x: DOOR.wallX, z0: DOOR.holeZ0, z1: DOOR.holeZ1, y0: -0.01, y1: DOOR.holeTop };
  root.updateMatrixWorld(true);
  let cut = 0;
  root.traverse((mesh) => {
    if (!mesh.isMesh || mesh.material.name !== 'wallConcrete') return;
    const result = cutRectangle(mesh, hole);
    if (result) {
      mesh.geometry.dispose();
      mesh.geometry = result;
      cut++;
    }
  });
  return cut > 0;
}

// Rebuilds a mesh's triangles without the rectangle `hole` (which lies in the
// plane x = hole.x). Triangles in that plane are clipped into the four
// regions around the hole; every vertex attribute is interpolated, so the
// wall's texture lines up exactly as before.
function cutRectangle(mesh, hole) {
  const source = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
  const names = Object.keys(source.attributes);
  const attrs = names.map((n) => source.attributes[n]);
  const out = names.map(() => []);
  const world = new THREE.Vector3();
  const count = source.attributes.position.count;
  let changed = false;

  // The wall around the hole, as four regions. Each is bounded by straight
  // lines (functions >= 0 inside), which is what the clipper needs.
  const leftOf = (p) => hole.z0 - p.z;
  const rightOf = (p) => p.z - hole.z1;
  const pastStart = (p) => p.z - hole.z0;
  const beforeEnd = (p) => hole.z1 - p.z;
  const above = (p) => p.y - hole.y1;
  const below = (p) => hole.y0 - p.y;

  for (let t = 0; t < count; t += 3) {
    const tri = [];
    for (let k = 0; k < 3; k++) {
      world.fromBufferAttribute(source.attributes.position, t + k).applyMatrix4(mesh.matrixWorld);
      tri.push({ x: world.x, y: world.y, z: world.z, w: [k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0] });
    }
    const inPlane = tri.every((p) => Math.abs(p.x - hole.x) < 0.01);
    const zs = tri.map((p) => p.z);
    const ys = tri.map((p) => p.y);
    const overlaps =
      inPlane &&
      Math.max(...zs) > hole.z0 &&
      Math.min(...zs) < hole.z1 &&
      Math.max(...ys) > hole.y0 &&
      Math.min(...ys) < hole.y1;

    if (!overlaps) {
      for (let k = 0; k < 3; k++) emit(t, [k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0]);
      continue;
    }
    changed = true;
    const pieces = [
      clip(tri, [leftOf]),
      clip(tri, [rightOf]),
      clip(tri, [pastStart, beforeEnd, above]),
      clip(tri, [pastStart, beforeEnd, below]),
    ];
    for (const poly of pieces) {
      if (poly.length < 3) continue;
      // Fan-triangulate the convex piece (clipping keeps the winding).
      for (let k = 1; k + 1 < poly.length; k++) {
        if (area2(poly[0], poly[k], poly[k + 1]) < 1e-10) continue;
        emit(t, poly[0].w);
        emit(t, poly[k].w);
        emit(t, poly[k + 1].w);
      }
    }
  }
  if (!changed) return null;

  const geometry = new THREE.BufferGeometry();
  names.forEach((name, i) => {
    const a = attrs[i];
    geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(out[i]), a.itemSize, a.normalized));
  });
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;

  // Appends one vertex: the original triangle starting at `t`, blended by
  // barycentric weights `w`.
  function emit(t, w) {
    attrs.forEach((a, i) => {
      for (let c = 0; c < a.itemSize; c++) {
        out[i].push(w[0] * a.getComponent(t, c) + w[1] * a.getComponent(t + 1, c) + w[2] * a.getComponent(t + 2, c));
      }
    });
  }
}

// Clips a polygon (points with y, z and barycentric weights w) to the region
// where every function in `planes` is >= 0. Each function is linear in (y, z).
function clip(poly, planes) {
  let pts = poly;
  for (const f of planes) {
    const next = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const q = pts[(i + 1) % pts.length];
      const fp = f(p);
      const fq = f(q);
      if (fp >= 0) next.push(p);
      if (fp >= 0 !== fq >= 0) {
        const s = fp / (fp - fq);
        next.push({
          x: p.x,
          y: p.y + (q.y - p.y) * s,
          z: p.z + (q.z - p.z) * s,
          w: [0, 1, 2].map((k) => p.w[k] + (q.w[k] - p.w[k]) * s),
        });
      }
    }
    pts = next;
    if (pts.length === 0) break;
  }
  return pts;
}

function area2(a, b, c) {
  return Math.abs((b.y - a.y) * (c.z - a.z) - (b.z - a.z) * (c.y - a.y));
}

// ---- door ---------------------------------------------------------------------------

// Splits the model's door into its frame (which stays) and the door leaf
// (which swings on hinges at its back edge). Returns a small controller.
export function makeDoor(root) {
  let doorMesh = null;
  let handle = null;
  root.traverse((o) => {
    if (o.isMesh && o.material.name === 'door') doorMesh = o;
    if (o.isMesh && o.material.name === 'Chrome' && /Door/i.test(o.name)) handle = o;
  });
  if (!doorMesh) return null;
  root.updateMatrixWorld(true);

  // Sort the triangles. A triangle belongs to the leaf when a point just
  // inside its surface lies within the leaf's box; the frame's faces that
  // touch the leaf face the other way, so they land outside it.
  const geometry = doorMesh.geometry.index ? doorMesh.geometry.toNonIndexed() : doorMesh.geometry.clone();
  const pos = geometry.attributes.position;
  const names = Object.keys(geometry.attributes);
  const leaf = names.map(() => []);
  const frame = names.map(() => []);
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const outward = new THREE.Vector3();
  const centre = new THREE.Vector3();
  for (let t = 0; t < pos.count; t += 3) {
    a.fromBufferAttribute(pos, t).applyMatrix4(doorMesh.matrixWorld);
    b.fromBufferAttribute(pos, t + 1).applyMatrix4(doorMesh.matrixWorld);
    c.fromBufferAttribute(pos, t + 2).applyMatrix4(doorMesh.matrixWorld);
    // The face's outward normal (glTF faces wind counter-clockwise).
    outward.crossVectors(ab.subVectors(b, a), ac.subVectors(c, a)).normalize();
    centre.copy(a).add(b).add(c).divideScalar(3).addScaledVector(outward, -0.005);
    const isLeaf = centre.z > DOOR.leafZ0 && centre.z < DOOR.leafZ1 && centre.y < DOOR.leafTop;
    const target = isLeaf ? leaf : frame;
    names.forEach((name, i) => {
      const attr = geometry.attributes[name];
      for (let k = 0; k < 3; k++) {
        for (let s = 0; s < attr.itemSize; s++) target[i].push(attr.getComponent(t + k, s));
      }
    });
  }
  const build = (parts) => {
    const g = new THREE.BufferGeometry();
    names.forEach((name, i) => {
      const attr = geometry.attributes[name];
      g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(parts[i]), attr.itemSize, attr.normalized));
    });
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  };
  if (leaf[0].length === 0) return null;

  doorMesh.geometry.dispose();
  doorMesh.geometry = build(frame);
  const leafMesh = new THREE.Mesh(build(leaf), doorMesh.material);
  leafMesh.name = 'door-leaf';
  leafMesh.castShadow = true;
  leafMesh.receiveShadow = true;

  // A hinge at the leaf's back edge, on the hallway side of the wall.
  const hinge = new THREE.Group();
  hinge.name = 'door-hinge';
  hinge.position.set(DOOR.hingeX, 0, DOOR.hingeZ);
  root.parent.add(hinge);
  hinge.updateMatrixWorld(true);
  // Keep the leaf exactly where it was: it inherits the door's transform.
  hinge.attach(leafMesh);
  leafMesh.matrix.copy(doorMesh.matrixWorld);
  leafMesh.matrix.premultiply(new THREE.Matrix4().copy(hinge.matrixWorld).invert());
  leafMesh.matrix.decompose(leafMesh.position, leafMesh.quaternion, leafMesh.scale);
  if (handle) hinge.attach(handle);
  // The collision map is built from world matrices before the first frame
  // is drawn, so bring them up to date now.
  hinge.updateMatrixWorld(true);

  // A plain handle on the hallway side too.
  const outside = new THREE.Mesh(
    new THREE.BoxGeometry(0.03, 0.025, 0.13),
    new THREE.MeshStandardMaterial({ color: 0x8a8f95, metalness: 0.8, roughness: 0.35 }),
  );
  outside.position.set(-0.045, DOOR.handleY, DOOR.handleZ - DOOR.hingeZ);
  outside.castShadow = true;
  hinge.add(outside);

  let open = 0; // 0 closed .. 1 fully open
  let target = 0;
  let speed = 0;
  return {
    hinge,
    leaf: leafMesh,
    get open() {
      return open;
    },
    get moving() {
      return open !== target;
    },
    setOpen(wanted) {
      target = wanted ? 1 : 0;
    },
    update(dt) {
      if (open === target) return false;
      // Swing with a little acceleration, and settle gently.
      const dir = Math.sign(target - open);
      speed = Math.min(1.6, speed + dt * 5);
      open += dir * speed * dt;
      if ((dir > 0 && open >= target) || (dir < 0 && open <= target)) {
        open = target;
        speed = 0;
      }
      const eased = open * open * (3 - 2 * open);
      hinge.rotation.y = -DOOR.maxAngle * eased;
      return true;
    },
  };
}

// ---- hallway ---------------------------------------------------------------------------

const Y_AXIS = new THREE.Vector3(0, 1, 0);

// A school hallway outside the door, so the doorway looks onto somewhere real.
// It reuses the classroom's floor, wall and ceiling materials, with lockers
// and ceiling lights copied from the classroom. Everything is in world space.
export function buildHallway(root) {
  const materials = {};
  const sources = {};
  root.traverse((o) => {
    if (!o.isMesh) return;
    materials[o.material.name] = materials[o.material.name] || o.material;
    if (o.material.name === 'casiers' && !sources.locker) sources.locker = o;
    if (o.material.name === 'neon' && !sources.light) sources.light = o;
  });
  const group = new THREE.Group();
  group.name = 'hallway';
  const { minX, maxX, minZ, maxZ, height, stairWidth } = HALL;

  // Texture repeats per metre, measured from the classroom's own surfaces.
  const FLOOR_UV = 0.987;
  const WALL_UV = 1.087;
  const CEILING_UV = 0.535;

  // The hallway is indoors with no windows, so the sun must not reach it.
  // Its surfaces use unlit copies of the classroom's materials, shaded by
  // hand to look like an evenly lit school corridor.
  const unlit = (source, brightness) =>
    new THREE.MeshBasicMaterial({
      map: source ? source.map : null,
      color: new THREE.Color(source ? source.color : 0xffffff).multiplyScalar(brightness),
      side: THREE.DoubleSide,
    });
  const floor = unlit(materials.ground, 0.62);
  const concrete = unlit(materials.wallConcrete, 0.74);
  const ceiling = unlit(materials.ceilling, 0.55);
  const paint = new THREE.MeshBasicMaterial({ color: new THREE.Color(0x5f786f), side: THREE.DoubleSide });
  const trim = new THREE.MeshBasicMaterial({ color: new THREE.Color(0x2f3935), side: THREE.DoubleSide });
  const lockerMat = materials.casiers ? unlit(materials.casiers, 0.8) : null;
  const lightMat = materials.neon ? unlit(materials.neon, 1.25) : null;
  materials.wallConcrete = concrete;

  // Floor and ceiling.
  group.add(quad([[minX, 0, minZ], [maxX, 0, minZ], [maxX, 0, maxZ], [minX, 0, maxZ]], [0, 1, 0], floor, (p) => [-p.z * FLOOR_UV, -p.x * FLOOR_UV]));
  group.add(quad([[minX, height, minZ], [maxX, height, minZ], [maxX, height, maxZ], [minX, height, maxZ]], [0, -1, 0], ceiling, (p) => [p.x * CEILING_UV, p.z * CEILING_UV]));

  // A wall from (x0, z0) to (x1, z1) facing `facing`, from the floor up to
  // `top`: concrete above a painted dado, with a skirting board and a rail.
  const wall = (x0, z0, x1, z1, facing, bottom = 0, top = height) => {
    const along = Math.abs(x1 - x0) > Math.abs(z1 - z0) ? (p) => p.x : (p) => p.z;
    const band = (y0, y1, material, uv) => {
      if (y1 <= y0) return;
      group.add(quad([[x0, y0, z0], [x1, y0, z1], [x1, y1, z1], [x0, y1, z0]], facing, material, uv));
    };
    band(Math.max(bottom, 1.05), top, materials.wallConcrete, (p) => [along(p) * WALL_UV, -p.y * WALL_UV]);
    if (bottom < 1.05) {
      band(Math.max(bottom, 0.12), Math.min(top, 1.05), paint, () => [0, 0]);
      band(bottom, Math.min(top, 0.12), trim, () => [0, 0]);
      const len = Math.hypot(x1 - x0, z1 - z0);
      const rail = new THREE.Mesh(new THREE.BoxGeometry(len, 0.04, 0.03), trim);
      rail.position.set((x0 + x1) / 2 + facing[0] * 0.015, 1.06, (z0 + z1) / 2 + facing[2] * 0.015);
      rail.rotation.y = -Math.atan2(z1 - z0, x1 - x0);
      group.add(rail);
    }
  };
  wall(minX, minZ, minX, maxZ, [1, 0, 0]); // the far wall, facing the classroom door
  wall(minX, minZ, maxX, minZ, [0, 0, 1]); // the end behind the classroom
  wall(maxX, HALL.classroomEndZ, maxX, maxZ, [-1, 0, 0]); // past the classroom's front wall
  wall(minX, maxZ, maxX - stairWidth, maxZ, [0, 0, -1]); // the front end, beside the stairs
  wall(maxX - stairWidth, maxZ, maxX, maxZ, [0, 0, -1], HALL.stairTop); // over the stairway

  // The stairway down: a dark opening students arrive through.
  const dark = new THREE.Mesh(new THREE.PlaneGeometry(stairWidth, HALL.stairTop), new THREE.MeshBasicMaterial({ color: 0x0b0d0e }));
  dark.position.set(maxX - stairWidth / 2, HALL.stairTop / 2, maxZ + 0.02);
  dark.rotation.y = Math.PI;
  group.add(dark);

  // Lockers along the far wall.
  if (sources.locker) {
    const size = new THREE.Box3().setFromObject(sources.locker).getSize(new THREE.Vector3());
    // Turned a quarter, the lockers' width runs along z and their depth along x.
    for (let z = HALL.lockersZ0 + size.x / 2; z + size.x / 2 <= HALL.lockersZ1; z += size.x + 0.01) {
      for (const level of [0, 1]) {
        const y = size.y / 2 + level * (size.y + 0.01);
        group.add(copyAt(sources.locker, new THREE.Vector3(minX + size.z / 2 + 0.005, y, z), Math.PI / 2, lockerMat));
      }
    }
  }

  // Ceiling lights down the middle.
  if (sources.light) {
    const size = new THREE.Box3().setFromObject(sources.light).getSize(new THREE.Vector3());
    for (let z = minZ + 1.6; z < maxZ - 0.6; z += 3.0) {
      group.add(copyAt(sources.light, new THREE.Vector3((minX + maxX) / 2, height - size.y / 2, z), 0, lightMat));
    }
  }

  group.traverse((o) => {
    if (o.isMesh) {
      o.receiveShadow = true;
      o.castShadow = false;
    }
  });
  dark.receiveShadow = false;
  return group;
}

// A copy of `source` (sharing its geometry, and its material unless another
// is given) whose bounding-box
// centre lands on `centre`, turned by `turn` radians about the vertical.
function copyAt(source, centre, turn, material = source.material) {
  source.updateWorldMatrix(true, false);
  const box = new THREE.Box3().setFromObject(source);
  const mesh = new THREE.Mesh(source.geometry, material);
  source.matrixWorld.decompose(mesh.position, mesh.quaternion, mesh.scale);
  const offset = mesh.position.clone().sub(box.getCenter(new THREE.Vector3())).applyAxisAngle(Y_AXIS, turn);
  mesh.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(Y_AXIS, turn));
  mesh.position.copy(centre).add(offset);
  return mesh;
}

// A flat four-cornered polygon facing `facing`, with UVs from `uv(point)`.
function quad(corners, facing, material, uv) {
  const p = corners.map(([x, y, z]) => new THREE.Vector3(x, y, z));
  const normal = new THREE.Vector3().crossVectors(p[1].clone().sub(p[0]), p[2].clone().sub(p[0]));
  const order = normal.dot(new THREE.Vector3(...facing)) >= 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
  const position = [];
  const uvs = [];
  const normals = [];
  for (const i of order) {
    position.push(p[i].x, p[i].y, p[i].z);
    uvs.push(...uv(p[i]));
    normals.push(...facing);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  return new THREE.Mesh(geometry, material);
}

// ---- seats ------------------------------------------------------------------------------

// Every chair in the room, with what a student needs to use it.
export function findSeats(root) {
  root.updateMatrixWorld(true);
  const chairs = [];
  root.traverse((o) => {
    // The chair nodes are the scaled parents named "chair", "chair001", ...
    if (/^chair\d*$/.test(o.name)) chairs.push(o);
  });
  const rowsZ = [...new Set(chairs.map((c) => round(worldPos(c).z)))].sort((p, q) => p - q);
  const seats = chairs.map((chair) => {
    const p = worldPos(chair);
    const row = rowsZ.indexOf(round(p.z)); // 0 = back row
    const home = chair.position.clone();
    const toLocal = 1 / chair.parent.getWorldScale(new THREE.Vector3()).z;
    // The gap behind the chair: between this chair's back and the desk of the
    // row behind (the back row has the open floor behind it instead).
    const backZ = p.z + CHAIR.backZ;
    const gapZ = row === 0 ? backZ - 0.3 : ((rowsZ[row - 1] + CHAIR.deskFrontZ) + backZ) / 2;
    let pulled = 0; // metres the chair is pulled out
    return {
      chair,
      row,
      x: p.x,
      z: p.z,
      gapZ,
      seatY: CHAIR.seatY,
      // Where the hips go when seated, with the chair pulled out.
      seatPoint: { x: p.x, z: p.z + CHAIR.seatZ - CHAIR.pullOut },
      // Standing spots beside the chair, in the gap behind it.
      side(sign) {
        return { x: p.x + sign * CHAIR.sideOffset, z: gapZ };
      },
      // Squeezed in beside the (pulled out) chair, level with its seat: where
      // a student stands just before sitting down sideways onto it.
      beside(sign) {
        return { x: p.x + sign * CHAIR.besideOffset, z: p.z + CHAIR.seatZ - CHAIR.pullOut - 0.05 };
      },
      get pulled() {
        return pulled;
      },
      // Moves the chair back from the desk (0 = tucked in).
      setPulled(metres) {
        pulled = metres;
        chair.position.z = home.z - metres * toLocal;
      },
    };
  });
  measureDesks(root, seats);
  return seats;
}

// The left and right edges of each seat's desk top, found by looking down
// on it (the desks are one instanced model): bags hang flat against the
// desk's side. seat.deskEdge(+1) is the +x edge, seat.deskEdge(-1) the -x.
function measureDesks(root, seats) {
  const desks = [];
  root.traverse((o) => {
    if (o.isMesh && /desk/i.test(o.name) && !/teacher/i.test(o.name)) desks.push(o);
  });
  const ray = new THREE.Raycaster();
  const down = new THREE.Vector3(0, -1, 0);
  const from = new THREE.Vector3();
  const onTop = (x, z) => {
    ray.set(from.set(x, 1.2, z), down);
    const hit = ray.intersectObjects(desks, false)[0];
    return !!hit && Math.abs(hit.point.y - 0.79) < 0.02;
  };
  for (const seat of seats) {
    const z = seat.z + 0.08;
    const edge = (side) => {
      if (!desks.length || !onTop(seat.x + side * 0.2, z)) return seat.x + side * 0.4;
      // Inside at 0.2 m, outside by 0.65 m: halve the gap a few times.
      let a = 0.2;
      let b = 0.65;
      if (onTop(seat.x + side * b, z)) return seat.x + side * 0.4;
      for (let i = 0; i < 7; i++) {
        const m = (a + b) / 2;
        if (onTop(seat.x + side * m, z)) a = m;
        else b = m;
      }
      return seat.x + side * a;
    };
    const lo = edge(-1);
    const hi = edge(1);
    seat.deskEdge = (side) => (side > 0 ? hi : lo);
  }
}

function worldPos(o) {
  return new THREE.Vector3().setFromMatrixPosition(o.matrixWorld);
}

function round(v) {
  return Math.round(v * 20) / 20;
}
