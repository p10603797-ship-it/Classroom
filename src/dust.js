// Little puffs of chalk dust that fall away from the board while writing.

import * as THREE from './three.js';

const MAX = 180;

export class ChalkDust {
  constructor(scene) {
    this.positions = new Float32Array(MAX * 3);
    this.colors = new Float32Array(MAX * 4); // rgb + opacity
    this.velocities = new Float32Array(MAX * 3);
    this.life = new Float32Array(MAX); // seconds left
    this.span = new Float32Array(MAX); // seconds it started with
    this.next = 0;
    this.alive = 0;
    this.owed = 0; // fractional particles carried between frames

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(this.colors, 4));
    const material = new THREE.PointsMaterial({
      size: 0.011,
      sizeAttenuation: true,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
    });
    this.points = new THREE.Points(geometry, material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 2;
    this.points.visible = false;
    scene.add(this.points);
    this.tint = new THREE.Color();
  }

  // point: where the chalk touches the board; metres: how far it just moved.
  emit(point, color, metres, heavy = false) {
    this.owed += metres * (heavy ? 110 : 55);
    let count = Math.min(10, Math.floor(this.owed));
    this.owed -= Math.floor(this.owed);
    if (count === 0) return;
    this.tint.set(color);
    const spread = heavy ? 0.05 : 0.008;
    while (count-- > 0) {
      const i = this.next;
      this.next = (this.next + 1) % MAX;
      if (this.life[i] <= 0) this.alive++;
      this.positions[i * 3] = point.x + (Math.random() - 0.5) * spread;
      this.positions[i * 3 + 1] = point.y + (Math.random() - 0.5) * spread;
      this.positions[i * 3 + 2] = point.z - 0.006;
      // Drift out from the board (towards -Z), then sink.
      this.velocities[i * 3] = (Math.random() - 0.5) * 0.22;
      this.velocities[i * 3 + 1] = Math.random() * 0.12 - 0.02;
      this.velocities[i * 3 + 2] = -(0.04 + Math.random() * 0.2);
      this.colors[i * 4] = this.tint.r;
      this.colors[i * 4 + 1] = this.tint.g;
      this.colors[i * 4 + 2] = this.tint.b;
      this.colors[i * 4 + 3] = 0.75;
      this.span[i] = this.life[i] = 0.6 + Math.random() * 0.8;
    }
    this.points.visible = true;
  }

  update(dt) {
    if (this.alive === 0) return;
    const drag = Math.exp(-2.6 * dt);
    for (let i = 0; i < MAX; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        this.colors[i * 4 + 3] = 0;
        this.alive--;
        continue;
      }
      this.velocities[i * 3] *= drag;
      this.velocities[i * 3 + 1] = this.velocities[i * 3 + 1] * drag - 0.55 * dt;
      this.velocities[i * 3 + 2] *= drag;
      this.positions[i * 3] += this.velocities[i * 3] * dt;
      this.positions[i * 3 + 1] += this.velocities[i * 3 + 1] * dt;
      this.positions[i * 3 + 2] += this.velocities[i * 3 + 2] * dt;
      this.colors[i * 4 + 3] = 0.75 * Math.min(1, (this.life[i] / this.span[i]) * 1.6);
    }
    this.points.geometry.attributes.position.needsUpdate = true;
    this.points.geometry.attributes.color.needsUpdate = true;
    if (this.alive === 0) this.points.visible = false;
  }
}
