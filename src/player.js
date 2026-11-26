// The teacher's body: where they stand, where they look, and how they walk.

import { PLAYER, SPAWN } from './config.js';

const MAX_PITCH = 1.45; // just short of straight up / straight down

export class Player {
  constructor(collision) {
    this.collision = collision;
    this.position = { x: SPAWN.x, z: SPAWN.z };
    this.velocity = { x: 0, z: 0 };
    this.yaw = SPAWN.yaw; // 0 looks along -Z; positive turns left
    this.pitch = SPAWN.pitch; // positive looks up
    this.speed = 0; // metres per second actually travelled
    this.stride = 0; // walk-cycle phase; one step every PI
    this.bob = 0; // 0 standing still .. 1 walking
    this.onStep = null; // called each time a foot lands
  }

  // Turn the head by the given angles (radians).
  look(dYaw, dPitch) {
    this.yaw += dYaw;
    this.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, this.pitch + dPitch));
    // Keep yaw small so it never loses precision.
    if (this.yaw > Math.PI) this.yaw -= Math.PI * 2;
    else if (this.yaw < -Math.PI) this.yaw += Math.PI * 2;
  }

  // moveX: strafe (-1 left .. 1 right), moveY: -1 back .. 1 forward.
  // `obstacles` are moving circles ({x, z, r}) to keep out of, e.g. students.
  update(dt, moveX, moveY, hurry, obstacles = null) {
    let len = Math.hypot(moveX, moveY);
    if (len > 1) {
      moveX /= len;
      moveY /= len;
      len = 1;
    }
    const top = hurry ? PLAYER.hurrySpeed : PLAYER.walkSpeed;
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    // forward = (-sin, -cos), right = (cos, -sin)
    const wishX = (-sin * moveY + cos * moveX) * top;
    const wishZ = (-cos * moveY - sin * moveX) * top;

    // Ease towards the wanted velocity: quick to start, quick to stop.
    const k = 1 - Math.exp(-(len > 0 ? 11 : 14) * dt);
    this.velocity.x += (wishX - this.velocity.x) * k;
    this.velocity.z += (wishZ - this.velocity.z) * k;
    if (len === 0 && Math.hypot(this.velocity.x, this.velocity.z) < 0.02) {
      this.velocity.x = 0;
      this.velocity.z = 0;
    }

    const beforeX = this.position.x;
    const beforeZ = this.position.z;
    this.collision.move(this.position, this.velocity.x * dt, this.velocity.z * dt, PLAYER.radius, obstacles);
    const travelled = Math.hypot(this.position.x - beforeX, this.position.z - beforeZ);
    this.speed = dt > 0 ? travelled / dt : 0;

    // Walk cycle.
    const walking = Math.min(1, this.speed / PLAYER.walkSpeed);
    this.bob += (walking - this.bob) * (1 - Math.exp(-9 * dt));
    if (this.speed > 0.25) {
      const before = this.stride;
      this.stride += dt * Math.PI * (1.5 + this.speed * 0.5);
      // A foot lands at the bottom of each bob.
      if (Math.floor(before / Math.PI + 0.5) !== Math.floor(this.stride / Math.PI + 0.5) && this.onStep) {
        this.onStep(this.speed);
      }
    }
  }

  // Stops dead (used when stepping up to the board).
  halt() {
    this.velocity.x = 0;
    this.velocity.z = 0;
    this.speed = 0;
  }

  // Eye position including the gentle bob of walking.
  eye(out) {
    const dip = (1 - Math.cos(this.stride * 2)) * 0.5; // 0..1, twice per stride
    const sway = Math.sin(this.stride) * 0.011 * this.bob;
    out.x = this.position.x + Math.cos(this.yaw) * sway;
    out.y = PLAYER.eyeHeight - dip * 0.028 * this.bob;
    out.z = this.position.z - Math.sin(this.yaw) * sway;
    return out;
  }

  // Unit vector of the line of sight.
  forward(out) {
    const cp = Math.cos(this.pitch);
    out.x = -Math.sin(this.yaw) * cp;
    out.y = Math.sin(this.pitch);
    out.z = -Math.cos(this.yaw) * cp;
    return out;
  }

  applyTo(camera) {
    this.eye(camera.position);
    camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
  }
}
