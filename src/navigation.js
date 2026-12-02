// Path finding for the students, on the same grid the collision map uses.
//
// A* runs over the 4 cm cells of the collision map's distance field. A cell
// is walkable when the nearest obstacle is at least the student's radius
// away, and cells close to furniture cost a little more, so students keep to
// the middle of the aisles the way people do. The raw cell path is then
// shortened to the few corners that matter (string pulling).

const SQRT2 = Math.SQRT2;

export class Navigator {
  constructor(collision) {
    this.map = collision;
    const n = collision.nx * collision.nz;
    this.g = new Float32Array(n);
    this.came = new Int32Array(n);
    this.stamp = new Uint32Array(n); // which search last touched a cell
    this.closed = new Uint32Array(n);
    this.search = 0;
    this.heap = new MinHeap(n);
    this.blockers = []; // [{x, z, r}] circles that are off limits for this search
    this.reachable = null; // cells a body of `prepare`'s radius can get to
  }

  // Marks every cell a body of `radius` can walk to from `from`, so that
  // searches never pick a start or end point in some sealed-off pocket.
  prepare(from, radius) {
    const m = this.map;
    const { nx, nz, sdf } = m;
    const reachable = new Uint8Array(nx * nz);
    const start = this.#cell(from.x, from.z);
    if (start >= 0 && sdf[start] >= radius) {
      const stack = [start];
      reachable[start] = 1;
      while (stack.length) {
        const i = stack.pop();
        const x = i % nx;
        const z = (i - x) / nx;
        for (const j of [x > 0 ? i - 1 : -1, x < nx - 1 ? i + 1 : -1, z > 0 ? i - nx : -1, z < nz - 1 ? i + nx : -1]) {
          if (j >= 0 && !reachable[j] && sdf[j] >= radius) {
            reachable[j] = 1;
            stack.push(j);
          }
        }
      }
    }
    this.reachable = reachable;
  }

  // Finds a walkable path from `from` to `to` ({x, z} in metres) for a body of
  // the given radius. `blockers` are extra circles to keep out of (for
  // example the teacher). Returns an array of {x, z} way points, starting
  // after `from` and ending at `to` (or, if furniture covers `to`, at the
  // nearest point clear of it), or null when there is no way through at all,
  // including when a blocker stands on the goal itself.
  findPath(from, to, radius, blockers = []) {
    const m = this.map;
    const { nx, nz, sdf } = m;
    this.blockers = blockers;
    const clear = (i) => sdf[i] >= radius;
    const walkable = (i) => clear(i) && !this.#blocked(i, radius);

    let start = this.#cell(from.x, from.z);
    if (start < 0) return null;
    if (!walkable(start)) start = this.#nearestWalkable(start, radius, walkable, 0.6);
    let goal = this.#cell(to.x, to.z);
    if (goal < 0) return null;
    // Only furniture moves the goal. A blocker on it means there is no way
    // there for now, not a way to somewhere else: the caller can wait.
    const exactGoal = clear(goal);
    if (!exactGoal) goal = this.#nearestWalkable(goal, radius, clear, 0.6);
    if (start < 0 || goal < 0 || this.#blocked(goal, radius)) return null;

    const search = ++this.search;
    if (search === 0xffffffff) {
      this.stamp.fill(0);
      this.closed.fill(0);
      this.search = 1;
    }
    const s = this.search;
    const gx = goal % nx;
    const gz = (goal - gx) / nx;
    const h = (i) => {
      const x = i % nx;
      const z = (i - x) / nx;
      const dx = Math.abs(x - gx);
      const dz = Math.abs(z - gz);
      return dx + dz + (SQRT2 - 2) * Math.min(dx, dz);
    };
    const heap = this.heap;
    heap.clear();
    this.g[start] = 0;
    this.stamp[start] = s;
    this.came[start] = -1;
    heap.push(start, h(start));

    let found = false;
    let expanded = 0;
    while (heap.size) {
      const i = heap.pop();
      if (this.closed[i] === s) continue;
      this.closed[i] = s;
      if (i === goal) {
        found = true;
        break;
      }
      if (++expanded > 120000) break;
      const x = i % nx;
      const z = (i - x) / nx;
      for (let k = 0; k < 8; k++) {
        const ox = OFF_X[k];
        const oz = OFF_Z[k];
        const x2 = x + ox;
        const z2 = z + oz;
        if (x2 < 0 || z2 < 0 || x2 >= nx || z2 >= nz) continue;
        const j = z2 * nx + x2;
        if (this.closed[j] === s || !walkable(j)) continue;
        // No cutting corners past an obstacle.
        if (ox !== 0 && oz !== 0 && (!walkable(z * nx + x2) || !walkable(z2 * nx + x))) continue;
        // Prefer the middle of aisles: cells near furniture cost extra.
        const near = Math.max(0, 0.42 - sdf[j]) / 0.42;
        const cost = (ox !== 0 && oz !== 0 ? SQRT2 : 1) * (1 + 2.5 * near * near);
        const g = this.g[i] + cost;
        if (this.stamp[j] !== s || g < this.g[j]) {
          this.stamp[j] = s;
          this.g[j] = g;
          this.came[j] = i;
          heap.push(j, g + h(j));
        }
      }
    }
    if (!found) return null;

    // Walk back from the goal, then keep only the corners that matter.
    const cells = [];
    for (let i = goal; i !== -1; i = this.came[i]) cells.push(i);
    cells.reverse();
    // Already in the goal's cell: the last few centimetres, not "no way".
    if (cells.length === 1) return [exactGoal ? { x: to.x, z: to.z } : this.#centre(goal)];
    const pts = cells.map((i) => this.#centre(i));
    if (exactGoal) pts[pts.length - 1] = { x: to.x, z: to.z };
    pts[0] = { x: from.x, z: from.z };
    // Shortcuts only where a body a little wider than the walking test
    // (skirt, swinging hands) would clear the furniture.
    return this.#simplify(pts, radius + 0.05);
  }

  // True when a body of `radius` can move in a straight line from a to b
  // (keeping out of `blockers` too, by default this search's).
  clearLine(a, b, radius, blockers = this.blockers) {
    const m = this.map;
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const steps = Math.max(1, Math.ceil(len / (m.cell * 0.5)));
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const x = a.x + (b.x - a.x) * t;
      const z = a.z + (b.z - a.z) * t;
      if (m.distance(x, z) < radius - 0.01) return false;
      for (const c of blockers) {
        if (Math.hypot(x - c.x, z - c.z) < c.r + radius) return false;
      }
    }
    return true;
  }

  #simplify(pts, radius) {
    const out = [];
    let anchor = 0;
    while (anchor < pts.length - 1) {
      // The farthest point still in plain sight of the anchor.
      let lo = anchor + 1;
      let hi = pts.length - 1;
      let best = lo;
      // Visibility is not strictly monotonic along a path, so scan back from
      // the end in large steps first, then refine.
      for (let k = hi; k > lo; k -= Math.max(1, Math.floor((k - lo) / 6))) {
        if (this.clearLine(pts[anchor], pts[k], radius)) {
          best = k;
          break;
        }
      }
      while (best < hi && this.clearLine(pts[anchor], pts[best + 1], radius)) best++;
      out.push(pts[best]);
      anchor = best;
    }
    return out;
  }

  #blocked(i, radius) {
    if (this.blockers.length === 0) return false;
    const c = this.#centre(i);
    for (const b of this.blockers) {
      if (Math.hypot(c.x - b.x, c.z - b.z) < b.r + radius) return true;
    }
    return false;
  }

  #cell(x, z) {
    const m = this.map;
    const ix = Math.floor((x - m.minX) / m.cell);
    const iz = Math.floor((z - m.minZ) / m.cell);
    if (ix < 0 || iz < 0 || ix >= m.nx || iz >= m.nz) return -1;
    return iz * m.nx + ix;
  }

  #centre(i) {
    const m = this.map;
    const ix = i % m.nx;
    const iz = (i - ix) / m.nx;
    return { x: m.minX + (ix + 0.5) * m.cell, z: m.minZ + (iz + 0.5) * m.cell };
  }

  // Closest walkable cell within `reach` metres, or -1.
  #nearestWalkable(i, radius, walkable, reach) {
    const m = this.map;
    const ix = i % m.nx;
    const iz = (i - ix) / m.nx;
    const R = Math.ceil(reach / m.cell);
    let best = -1;
    let bestD = Infinity;
    for (let dz = -R; dz <= R; dz++) {
      for (let dx = -R; dx <= R; dx++) {
        const x = ix + dx;
        const z = iz + dz;
        if (x < 0 || z < 0 || x >= m.nx || z >= m.nz) continue;
        const d = dx * dx + dz * dz;
        if (d >= bestD) continue;
        const j = z * m.nx + x;
        const reach = this.reachable || m.reachable;
        if (reach && !reach[j]) continue;
        if (walkable(j)) {
          best = j;
          bestD = d;
        }
      }
    }
    return best;
  }
}

const OFF_X = [1, -1, 0, 0, 1, 1, -1, -1];
const OFF_Z = [0, 0, 1, -1, 1, -1, 1, -1];

// Binary heap of cell indices keyed by a float priority.
class MinHeap {
  constructor(capacity) {
    this.items = new Int32Array(capacity * 2 + 16);
    this.keys = new Float32Array(capacity * 2 + 16);
    this.size = 0;
  }

  clear() {
    this.size = 0;
  }

  push(item, key) {
    if (this.size >= this.items.length) {
      const items = new Int32Array(this.items.length * 2);
      const keys = new Float32Array(this.keys.length * 2);
      items.set(this.items);
      keys.set(this.keys);
      this.items = items;
      this.keys = keys;
    }
    let i = this.size++;
    const { items, keys } = this;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= key) break;
      items[i] = items[p];
      keys[i] = keys[p];
      i = p;
    }
    items[i] = item;
    keys[i] = key;
  }

  pop() {
    const { items, keys } = this;
    const top = items[0];
    const n = --this.size;
    if (n > 0) {
      const item = items[n];
      const key = keys[n];
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && keys[c + 1] < keys[c]) c++;
        if (keys[c] >= key) break;
        items[i] = items[c];
        keys[i] = keys[c];
        i = c;
      }
      items[i] = item;
      keys[i] = key;
    }
    return top;
  }
}
