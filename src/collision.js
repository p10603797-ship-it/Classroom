// Collision for a person walking on a flat floor.
//
// Instead of hand-placing collision boxes, the map is built from the model
// itself: every triangle that sits at body height is flattened onto a 2D grid
// (walls, desks, chairs, lockers...). A distance field is then computed from
// that grid, which makes "how close is the nearest obstacle?" a cheap lookup
// and lets the player slide smoothly along walls and around furniture.

import { Vector3 } from './three.js';

const INF = 1e20;

export class CollisionMap {
  constructor({ minX, maxX, minZ, maxZ, cell = 0.04 }) {
    this.cell = cell;
    this.minX = minX;
    this.minZ = minZ;
    this.nx = Math.ceil((maxX - minX) / cell);
    this.nz = Math.ceil((maxZ - minZ) / cell);
    this.occupied = new Uint8Array(this.nx * this.nz);
    this.sdf = null; // signed distance to the nearest obstacle, in metres
    this.reachable = null; // cells the player can actually get to
    this.bounds = null; // optional hard limits, see setBounds()
    this.circles = null; // moving obstacles during a move() call
    this.from = null;
  }

  // Hard outer limits. The distance field already keeps the player inside the
  // walls; this is a safety net so nothing can ever push them out of the room.
  setBounds(minX, maxX, minZ, maxZ) {
    this.bounds = { minX, maxX, minZ, maxZ };
  }

  // ---- building -----------------------------------------------------------

  // Adds every triangle of `mesh` that overlaps the height band [yMin, yMax].
  addMesh(mesh, yMin, yMax) {
    const geometry = mesh.geometry;
    const position = geometry.attributes.position;
    if (!position) return;
    const index = geometry.index;
    const matrix = mesh.matrixWorld;
    const a = new Vector3();
    const b = new Vector3();
    const c = new Vector3();
    const count = index ? index.count : position.count;
    for (let i = 0; i + 2 < count; i += 3) {
      const i0 = index ? index.getX(i) : i;
      const i1 = index ? index.getX(i + 1) : i + 1;
      const i2 = index ? index.getX(i + 2) : i + 2;
      a.fromBufferAttribute(position, i0).applyMatrix4(matrix);
      b.fromBufferAttribute(position, i1).applyMatrix4(matrix);
      c.fromBufferAttribute(position, i2).applyMatrix4(matrix);
      this.#addTriangle(a, b, c, yMin, yMax);
    }
  }

  #addTriangle(a, b, c, yMin, yMax) {
    const lo = Math.min(a.y, b.y, c.y);
    const hi = Math.max(a.y, b.y, c.y);
    if (hi < yMin || lo > yMax) return;

    // Clip the triangle to the height band so that only the part a person
    // could actually bump into leaves a footprint.
    let poly = [
      [a.x, a.y, a.z],
      [b.x, b.y, b.z],
      [c.x, c.y, c.z],
    ];
    if (lo < yMin) poly = clipY(poly, yMin, 1);
    if (hi > yMax) poly = clipY(poly, yMax, -1);
    if (poly.length === 0) return;

    this.#rasterize(poly.map((p) => [p[0], p[2]]));
  }

  // Conservative rasterisation of a convex 2D polygon: marks every cell the
  // polygon touches, including for paper-thin footprints such as walls.
  #rasterize(pts) {
    const { cell, minX, minZ, nx, nz } = this;
    let x0 = Infinity;
    let x1 = -Infinity;
    let z0 = Infinity;
    let z1 = -Infinity;
    for (const [x, z] of pts) {
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
    }
    const ix0 = Math.max(0, Math.floor((x0 - minX) / cell));
    const ix1 = Math.min(nx - 1, Math.floor((x1 - minX) / cell));
    const iz0 = Math.max(0, Math.floor((z0 - minZ) / cell));
    const iz1 = Math.min(nz - 1, Math.floor((z1 - minZ) / cell));
    if (ix0 > ix1 || iz0 > iz1) return;

    // Separating axes: one per polygon edge (the grid axes are already
    // covered by walking only the polygon's bounding box).
    const axes = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const q = pts[(i + 1) % pts.length];
      const ax = q[1] - p[1];
      const az = -(q[0] - p[0]);
      if (ax === 0 && az === 0) continue;
      let lo = Infinity;
      let hi = -Infinity;
      for (const [x, z] of pts) {
        const d = x * ax + z * az;
        if (d < lo) lo = d;
        if (d > hi) hi = d;
      }
      axes.push([ax, az, lo, hi]);
    }

    for (let iz = iz0; iz <= iz1; iz++) {
      const cz0 = minZ + iz * cell;
      const cz1 = cz0 + cell;
      for (let ix = ix0; ix <= ix1; ix++) {
        const cx0 = minX + ix * cell;
        const cx1 = cx0 + cell;
        let separated = false;
        for (const [ax, az, lo, hi] of axes) {
          const d0 = cx0 * ax + cz0 * az;
          const d1 = cx1 * ax + cz0 * az;
          const d2 = cx0 * ax + cz1 * az;
          const d3 = cx1 * ax + cz1 * az;
          if (Math.max(d0, d1, d2, d3) < lo || Math.min(d0, d1, d2, d3) > hi) {
            separated = true;
            break;
          }
        }
        if (!separated) this.occupied[iz * nx + ix] = 1;
      }
    }
  }

  // Call once after all meshes are added.
  finish() {
    const { nx, nz, cell, occupied } = this;
    const outside = distanceTransform(occupied, nx, nz, 1); // free cell -> nearest obstacle
    const inside = distanceTransform(occupied, nx, nz, 0); // obstacle cell -> nearest free cell
    const sdf = new Float32Array(nx * nz);
    for (let i = 0; i < sdf.length; i++) {
      // Distances are measured between cell centres; the obstacle's surface
      // lies half a cell closer.
      sdf[i] = occupied[i] ? -(inside[i] - 0.5) * cell : (outside[i] - 0.5) * cell;
    }
    this.sdf = sdf;
  }

  // Flood-fills the area a player of the given radius can walk to from (x, z).
  computeReachable(x, z, radius) {
    const { nx, nz, sdf } = this;
    const reachable = new Uint8Array(nx * nz);
    const start = this.#cellIndex(x, z);
    this.reachable = reachable;
    if (start < 0 || sdf[start] < radius) return 0;
    const stack = [start];
    reachable[start] = 1;
    let count = 0;
    while (stack.length) {
      const i = stack.pop();
      count++;
      const ix = i % nx;
      const iz = (i - ix) / nx;
      if (ix > 0) visit(i - 1);
      if (ix < nx - 1) visit(i + 1);
      if (iz > 0) visit(i - nx);
      if (iz < nz - 1) visit(i + nx);
    }
    return count;

    function visit(j) {
      if (!reachable[j] && sdf[j] >= radius) {
        reachable[j] = 1;
        stack.push(j);
      }
    }
  }

  // ---- queries --------------------------------------------------------------

  #cellIndex(x, z) {
    const ix = Math.floor((x - this.minX) / this.cell);
    const iz = Math.floor((z - this.minZ) / this.cell);
    if (ix < 0 || iz < 0 || ix >= this.nx || iz >= this.nz) return -1;
    return iz * this.nx + ix;
  }

  // Distance (metres) from the point to the nearest obstacle surface.
  // Negative inside an obstacle. Smoothly interpolated between cells.
  distance(x, z) {
    const { nx, nz, sdf, cell } = this;
    const gx = (x - this.minX) / cell - 0.5;
    const gz = (z - this.minZ) / cell - 0.5;
    let ix = Math.floor(gx);
    let iz = Math.floor(gz);
    let fx = gx - ix;
    let fz = gz - iz;
    if (ix < 0) {
      ix = 0;
      fx = 0;
    } else if (ix >= nx - 1) {
      ix = nx - 2;
      fx = 1;
    }
    if (iz < 0) {
      iz = 0;
      fz = 0;
    } else if (iz >= nz - 1) {
      iz = nz - 2;
      fz = 1;
    }
    const i = iz * nx + ix;
    const top = sdf[i] + (sdf[i + 1] - sdf[i]) * fx;
    const bottom = sdf[i + nx] + (sdf[i + nx + 1] - sdf[i + nx]) * fx;
    return top + (bottom - top) * fz;
  }

  // Pushes `pos` ({x, z}) out of anything it overlaps. Returns true when it
  // ends up in a valid spot.
  resolve(pos, radius) {
    const h = this.cell;
    for (let i = 0; i < 6; i++) {
      const d = this.distance(pos.x, pos.z);
      if (d >= radius) return true;
      let gx = this.distance(pos.x + h, pos.z) - this.distance(pos.x - h, pos.z);
      let gz = this.distance(pos.x, pos.z + h) - this.distance(pos.x, pos.z - h);
      const len = Math.hypot(gx, gz);
      if (len < 1e-6) return false;
      gx /= len;
      gz /= len;
      const push = radius - d + 0.002;
      pos.x += gx * push;
      pos.z += gz * push;
    }
    return this.distance(pos.x, pos.z) >= radius - 0.01;
  }

  // Moves `pos` by (dx, dz), sliding along whatever is in the way.
  // `circles` ([{x, z, r}]) are moving obstacles such as students: `pos` may
  // not move deeper into one, though it can always back out of one.
  move(pos, dx, dz, radius, circles = null) {
    const dist = Math.hypot(dx, dz);
    if (dist === 0) return;
    const steps = Math.max(1, Math.ceil(dist / (this.cell * 1.5)));
    const sx = dx / steps;
    const sz = dz / steps;
    const trial = { x: 0, z: 0 };
    this.circles = circles && circles.length ? circles : null;
    for (let i = 0; i < steps; i++) {
      this.from = pos;
      trial.x = pos.x + sx;
      trial.z = pos.z + sz;
      if (this.#accept(trial, radius)) {
        pos.x = trial.x;
        pos.z = trial.z;
        continue;
      }
      // Blocked: try each axis on its own so we still slide.
      trial.x = pos.x + sx;
      trial.z = pos.z;
      if (sx !== 0 && this.#accept(trial, radius)) {
        pos.x = trial.x;
        pos.z = trial.z;
        continue;
      }
      trial.x = pos.x;
      trial.z = pos.z + sz;
      if (sz !== 0 && this.#accept(trial, radius)) {
        pos.x = trial.x;
        pos.z = trial.z;
        continue;
      }
      break;
    }
    this.circles = null;
  }

  // Overlap with the moving obstacles: how far `p` is inside the deepest one
  // (0 when clear of them all).
  #circleDepth(p, radius) {
    let deepest = 0;
    for (const c of this.circles) {
      const depth = c.r + radius - Math.hypot(p.x - c.x, p.z - c.z);
      if (depth > deepest) deepest = depth;
    }
    return deepest;
  }

  #accept(trial, radius) {
    if (!this.resolve(trial, radius)) return false;
    const b = this.bounds;
    if (b) {
      const x = Math.min(b.maxX - radius, Math.max(b.minX + radius, trial.x));
      const z = Math.min(b.maxZ - radius, Math.max(b.minZ + radius, trial.z));
      if (x !== trial.x || z !== trial.z) {
        trial.x = x;
        trial.z = z;
        if (this.distance(x, z) < radius - 0.01) return false;
      }
    }
    if (this.circles) {
      const start = this.#circleDepth(this.from, radius);
      if (start <= 0.001) {
        // Slide round the outside of any circle the step would enter.
        for (let k = 0; k < 3 && this.#circleDepth(trial, radius) > 0.001; k++) {
          for (const c of this.circles) {
            const dx = trial.x - c.x;
            const dz = trial.z - c.z;
            const d = Math.hypot(dx, dz);
            const want = c.r + radius + 0.002;
            if (d >= want) continue;
            if (d < 1e-6) return false;
            trial.x = c.x + (dx / d) * want;
            trial.z = c.z + (dz / d) * want;
          }
          if (this.distance(trial.x, trial.z) < radius - 0.01) return false;
        }
        // Never let the slide carry the body further than the step itself.
        if (Math.hypot(trial.x - this.from.x, trial.z - this.from.z) > this.cell * 2) return false;
      }
      const depth = this.#circleDepth(trial, radius);
      if (depth > 0.001 && depth >= start - 1e-6) return false;
    }
    return true;
  }

  // The closest spot to (x, z) where the player can stand (and walk away from).
  nearestFree(x, z, radius) {
    const { nx, nz, cell, sdf, reachable } = this;
    let best = -1;
    let bestD = Infinity;
    for (let iz = 0; iz < nz; iz++) {
      const cz = this.minZ + (iz + 0.5) * cell;
      const dz2 = (cz - z) * (cz - z);
      if (dz2 >= bestD) continue;
      for (let ix = 0; ix < nx; ix++) {
        const i = iz * nx + ix;
        if (sdf[i] < radius + 0.01) continue;
        if (reachable && !reachable[i]) continue;
        const cx = this.minX + (ix + 0.5) * cell;
        const d = (cx - x) * (cx - x) + dz2;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
    }
    if (best < 0) return { x, z };
    const ix = best % nx;
    const iz = (best - ix) / nx;
    return { x: this.minX + (ix + 0.5) * cell, z: this.minZ + (iz + 0.5) * cell };
  }

  // A picture of the map, for debugging (obstacles dark, walkable area green).
  debugCanvas(radius, scale = 3) {
    const { nx, nz, sdf, occupied, reachable } = this;
    const canvas = document.createElement('canvas');
    canvas.width = nx * scale;
    canvas.height = nz * scale;
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(nx, nz);
    for (let i = 0; i < nx * nz; i++) {
      // Flip so the board (+Z) is at the top and +X (the windows) on the left,
      // i.e. the view of someone standing at the back of the class.
      const ix = i % nx;
      const iz = (i - ix) / nx;
      const o = ((nz - 1 - iz) * nx + (nx - 1 - ix)) * 4;
      let r = 235;
      let g = 232;
      let b = 220;
      if (occupied[i]) {
        r = 40;
        g = 44;
        b = 52;
      } else if (sdf[i] < radius) {
        r = 214;
        g = 150;
        b = 120;
      } else if (reachable && reachable[i]) {
        r = 170;
        g = 214;
        b = 160;
      }
      img.data[o] = r;
      img.data[o + 1] = g;
      img.data[o + 2] = b;
      img.data[o + 3] = 255;
    }
    const small = document.createElement('canvas');
    small.width = nx;
    small.height = nz;
    small.getContext('2d').putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(small, 0, 0, canvas.width, canvas.height);
    return canvas;
  }
}

// Sutherland-Hodgman clip of a 3D polygon against the plane y = limit.
// keep = 1 keeps the part above the plane, keep = -1 the part below.
function clipY(poly, limit, keep) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const pIn = (p[1] - limit) * keep >= 0;
    const qIn = (q[1] - limit) * keep >= 0;
    if (pIn) out.push(p);
    if (pIn !== qIn) {
      const t = (limit - p[1]) / (q[1] - p[1]);
      out.push([p[0] + (q[0] - p[0]) * t, limit, p[2] + (q[2] - p[2]) * t]);
    }
  }
  return out;
}

// Exact Euclidean distance transform (Felzenszwalb & Huttenlocher).
// Returns, for every cell, the distance in cells to the nearest cell whose
// `mask` value equals `target`.
function distanceTransform(mask, nx, nz, target) {
  const size = Math.max(nx, nz);
  const f = new Float64Array(size);
  const d = new Float64Array(size);
  const v = new Int32Array(size);
  const zb = new Float64Array(size + 1);
  const grid = new Float64Array(nx * nz);
  for (let i = 0; i < grid.length; i++) grid[i] = mask[i] === target ? 0 : INF;

  // Columns, then rows.
  for (let x = 0; x < nx; x++) {
    for (let z = 0; z < nz; z++) f[z] = grid[z * nx + x];
    transform1d(f, d, v, zb, nz);
    for (let z = 0; z < nz; z++) grid[z * nx + x] = d[z];
  }
  for (let z = 0; z < nz; z++) {
    for (let x = 0; x < nx; x++) f[x] = grid[z * nx + x];
    transform1d(f, d, v, zb, nx);
    for (let x = 0; x < nx; x++) grid[z * nx + x] = Math.sqrt(d[x]);
  }
  return grid;
}

function transform1d(f, d, v, z, n) {
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s;
    for (;;) {
      const p = v[k];
      s = (f[q] + q * q - (f[p] + p * p)) / (2 * q - 2 * p);
      if (s > z[k]) break;
      k--;
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const p = v[k];
    d[q] = (q - p) * (q - p) + f[p];
  }
}
