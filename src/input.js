// Keyboard, mouse and touch input.
//
// This module only turns raw browser events into simple intents ("look by
// this much", "the chalk went down here"). What those intents do is decided
// by the game (see main.js).
//
// Two input modes:
//   'walk'  - mouse look (pointer lock, or click-drag where that is not
//             available); on touch screens a thumb-stick on the left and
//             look-drag on the right.
//   'board' - the pointer moves freely over the board: press to draw,
//             two fingers (or the middle mouse button) to slide the view.

const STICK_RADIUS = 56; // pixels of travel for full speed on the touch stick

export class Input {
  constructor({ canvas, stick, handlers }) {
    this.canvas = canvas;
    this.stick = stick;
    this.knob = stick.firstElementChild;
    this.on = handlers;
    this.mode = 'none'; // 'none' | 'walk' | 'board'

    this.keys = new Set();
    this.locked = false;
    this.lockSupported = typeof canvas.requestPointerLock === 'function';
    this.lockAttempt = 0;
    this.lockUsesPromise = false;
    this.lockedAt = 0;
    this.touch = window.matchMedia('(pointer: coarse)').matches;

    this.joy = { id: null, ox: 0, oy: 0, x: 0, y: 0 };
    this.lookTouch = { id: null, x: 0, y: 0 };
    this.dragLook = { id: null, x: 0, y: 0 };
    this.pointers = new Map(); // board mode: active touches
    // Presses that may turn out to be taps, by pointer: both thumbs can be
    // down at once (stick and look), and each may be a tap.
    this.taps = new Map();
    this.drawId = null;
    this.panMouse = null;
    this.gesture = null;
    this.buttons = { primary: false, secondary: false };

    window.addEventListener('keydown', (e) => this.#keyDown(e));
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.releaseAll());
    document.addEventListener('pointerlockchange', () => this.#lockChange());
    document.addEventListener('pointerlockerror', () => {
      // Browsers without promise support report a refusal only this way.
      if (!this.lockUsesPromise && this.on.lockError) this.on.lockError();
    });
    document.addEventListener('mousemove', (e) => this.#lockedMove(e));
    document.addEventListener('mousedown', (e) => this.#lockedButton(e, true));
    document.addEventListener('mouseup', (e) => this.#lockedButton(e, false));

    canvas.addEventListener('pointerdown', (e) => this.#pointerDown(e));
    canvas.addEventListener('pointermove', (e) => this.#pointerMove(e));
    canvas.addEventListener('pointerup', (e) => this.#pointerUp(e));
    canvas.addEventListener('pointercancel', (e) => this.#pointerUp(e));
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('wheel', (e) => this.#wheel(e), { passive: false });
    // Stop the browser from scrolling or zooming the page under the game.
    canvas.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
  }

  // ---- public ------------------------------------------------------------------

  setMode(mode) {
    if (mode === this.mode) return;
    this.releaseAll();
    this.mode = mode;
  }

  // Combined movement input: x = right, y = forward, each -1..1.
  axis() {
    const k = this.keys;
    let x = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    let y = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    x += this.joy.x;
    y -= this.joy.y;
    return { x: Math.max(-1, Math.min(1, x)), y: Math.max(-1, Math.min(1, y)) };
  }

  get hurry() {
    return this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || Math.hypot(this.joy.x, this.joy.y) > 0.96;
  }

  // Asks the browser to capture the mouse. Must be called from a click or
  // key press. Returns false when capture is not available at all; a refusal
  // is reported later through handlers.lockError.
  lock() {
    if (!this.lockSupported || this.touch) return false;
    if (this.locked) return true;
    const attempt = ++this.lockAttempt;
    const refused = () => {
      if (attempt === this.lockAttempt && !this.locked && this.on.lockError) this.on.lockError();
    };
    let request;
    try {
      // Raw input (no mouse acceleration) where the browser offers it.
      request = this.canvas.requestPointerLock({ unadjustedMovement: true });
    } catch {
      refused();
      return true;
    }
    if (request && typeof request.then === 'function') {
      // Modern browsers answer with a promise. If raw input is the problem,
      // ask again without it before giving up.
      this.lockUsesPromise = true;
      request.catch(() => {
        if (attempt !== this.lockAttempt || this.locked) return;
        let plain;
        try {
          plain = this.canvas.requestPointerLock();
        } catch {
          refused();
          return;
        }
        if (plain && typeof plain.then === 'function') plain.catch(refused);
      });
    }
    return true;
  }

  unlock() {
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
  }

  releaseAll() {
    this.keys.clear();
    this.#endJoy();
    this.lookTouch.id = null;
    this.dragLook.id = null;
    this.panMouse = null;
    this.gesture = null;
    this.pointers.clear();
    this.taps.clear();
    if (this.drawId !== null) {
      this.drawId = null;
      if (this.on.boardUp) this.on.boardUp();
    }
    if (this.buttons.primary || this.buttons.secondary) {
      this.buttons.primary = false;
      this.buttons.secondary = false;
      if (this.on.buttons) this.on.buttons(this.buttons);
    }
  }

  // ---- keyboard ------------------------------------------------------------------

  #keyDown(e) {
    if (this.mode === 'none' && e.code !== 'Escape' && e.code !== 'Enter') return;
    // Leave browser shortcuts alone (but let Ctrl/Cmd+Z through as undo).
    if ((e.ctrlKey || e.metaKey || e.altKey) && e.code !== 'KeyZ') return;
    const target = e.target;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) return;

    if (GAME_KEYS.has(e.code)) e.preventDefault();
    if (e.repeat) return;
    this.keys.add(e.code);
    if (this.on.key) this.on.key(e.code, e);
  }

  // ---- pointer lock (desktop walking) -----------------------------------------------

  #lockChange() {
    this.locked = document.pointerLockElement === this.canvas;
    if (this.locked) {
      this.lockedAt = performance.now();
      this.firstMove = true;
    }
    if (!this.locked && (this.buttons.primary || this.buttons.secondary)) {
      this.buttons.primary = false;
      this.buttons.secondary = false;
      if (this.on.buttons) this.on.buttons(this.buttons);
    }
    if (this.on.lockChange) this.on.lockChange(this.locked);
  }

  #lockedMove(e) {
    if (!this.locked || this.mode !== 'walk') return;
    // The first movement after capture often carries a stale jump from
    // wherever the pointer used to be (and on a busy device it can arrive
    // late), so ignore early movement and a large first jump.
    if (performance.now() - this.lockedAt < 120) return;
    const first = this.firstMove;
    this.firstMove = false;
    if (first && Math.abs(e.movementX || 0) + Math.abs(e.movementY || 0) > 40) return;
    // Browsers also occasionally report one huge bogus jump mid-game.
    const dx = Math.max(-200, Math.min(200, e.movementX || 0));
    const dy = Math.max(-200, Math.min(200, e.movementY || 0));
    if (dx !== 0 || dy !== 0) this.on.look(dx, dy, 'mouse');
  }

  #lockedButton(e, down) {
    if (!this.locked || this.mode !== 'walk') return;
    if (e.button === 0) this.buttons.primary = down;
    else if (e.button === 2) this.buttons.secondary = down;
    else return;
    e.preventDefault();
    if (this.on.buttons) this.on.buttons(this.buttons);
  }

  // ---- pointers -------------------------------------------------------------------------

  #pointerDown(e) {
    const isTouch = e.pointerType === 'touch';
    if (isTouch !== this.touch) {
      this.touch = isTouch;
      if (this.on.deviceChange) this.on.deviceChange(isTouch);
    }
    if (this.mode === 'none' || this.locked) return;
    e.preventDefault();
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      /* the pointer is already gone */
    }

    if (this.mode === 'walk') {
      if (isTouch) {
        const rect = this.canvas.getBoundingClientRect();
        const leftSide = e.clientX - rect.left < rect.width * 0.45;
        if (leftSide && this.joy.id === null) {
          this.joy.id = e.pointerId;
          this.joy.ox = e.clientX;
          this.joy.oy = e.clientY;
          this.#showStick(e.clientX - rect.left, e.clientY - rect.top);
          // A quick touch here may also be a tap on a raised hand. A tap
          // barely moves the stick, so walking is not disturbed.
          this.#tapStart(e);
        } else if (this.lookTouch.id === null) {
          this.lookTouch.id = e.pointerId;
          this.lookTouch.x = e.clientX;
          this.lookTouch.y = e.clientY;
          this.#tapStart(e);
        }
      } else if (e.button === 0 && this.dragLook.id === null) {
        // No pointer lock: hold the mouse button and drag to look around.
        this.dragLook.id = e.pointerId;
        this.dragLook.x = e.clientX;
        this.dragLook.y = e.clientY;
        this.#tapStart(e);
        if (this.on.walkClick) this.on.walkClick();
      }
      return;
    }

    // Board mode.
    if (isTouch) {
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pointers.size === 1) {
        this.drawId = e.pointerId;
        this.on.boardDown(e.clientX, e.clientY, false, 'touch');
      } else if (this.pointers.size === 2) {
        // A second finger means "move the view", not "draw".
        if (this.drawId !== null) {
          this.drawId = null;
          this.on.boardCancel();
        }
        this.gesture = this.#gestureState();
      }
    } else if (e.button === 1) {
      this.panMouse = { id: e.pointerId, x: e.clientX, y: e.clientY };
    } else if ((e.button === 0 || e.button === 2) && this.drawId === null) {
      this.drawId = e.pointerId;
      this.on.boardDown(e.clientX, e.clientY, e.button === 2, e.pointerType);
    }
  }

  #pointerMove(e) {
    if (this.mode === 'none' || this.locked) return;

    if (this.mode === 'walk') {
      if (e.pointerId === this.joy.id) {
        let dx = e.clientX - this.joy.ox;
        let dy = e.clientY - this.joy.oy;
        const len = Math.hypot(dx, dy);
        if (len > STICK_RADIUS) {
          dx *= STICK_RADIUS / len;
          dy *= STICK_RADIUS / len;
        }
        this.joy.x = dx / STICK_RADIUS;
        this.joy.y = dy / STICK_RADIUS;
        this.knob.style.transform = `translate(${dx}px, ${dy}px)`;
      } else if (e.pointerId === this.lookTouch.id) {
        this.on.look(e.clientX - this.lookTouch.x, e.clientY - this.lookTouch.y, 'touch');
        this.lookTouch.x = e.clientX;
        this.lookTouch.y = e.clientY;
      } else if (e.pointerId === this.dragLook.id) {
        this.on.look(e.clientX - this.dragLook.x, e.clientY - this.dragLook.y, 'drag');
        this.dragLook.x = e.clientX;
        this.dragLook.y = e.clientY;
      }
      return;
    }

    // Board mode.
    if (this.pointers.has(e.pointerId)) {
      const p = this.pointers.get(e.pointerId);
      p.x = e.clientX;
      p.y = e.clientY;
    }
    if (this.gesture && this.pointers.size >= 2) {
      const now = this.#gestureState();
      this.on.boardPan(now.x - this.gesture.x, now.y - this.gesture.y);
      if (this.gesture.spread > 10 && now.spread > 10) this.on.boardZoom(this.gesture.spread / now.spread);
      this.gesture = now;
    } else if (this.panMouse && e.pointerId === this.panMouse.id) {
      this.on.boardPan(e.clientX - this.panMouse.x, e.clientY - this.panMouse.y);
      this.panMouse.x = e.clientX;
      this.panMouse.y = e.clientY;
    } else if (e.pointerId === this.drawId) {
      // Use every sample the browser collected since the last frame, so
      // quick handwriting stays smooth.
      const samples = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null;
      if (samples && samples.length > 1) {
        for (const s of samples) this.on.boardMove(s.clientX, s.clientY, true);
      } else {
        this.on.boardMove(e.clientX, e.clientY, true);
      }
    } else if (e.pointerType !== 'touch' && this.drawId === null) {
      this.on.boardMove(e.clientX, e.clientY, false);
    }
  }

  #pointerUp(e) {
    // A quick touch or click that barely moved is a tap (e.g. on a student).
    const tap = this.taps.get(e.pointerId);
    if (tap) {
      this.taps.delete(e.pointerId);
      if (this.mode === 'walk' && performance.now() - tap.t < 350 && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < 12 && this.on.tap) {
        this.on.tap(e.clientX, e.clientY);
      }
    }
    if (e.pointerId === this.joy.id) this.#endJoy();
    if (e.pointerId === this.lookTouch.id) this.lookTouch.id = null;
    if (e.pointerId === this.dragLook.id) this.dragLook.id = null;
    if (this.panMouse && e.pointerId === this.panMouse.id) this.panMouse = null;
    this.pointers.delete(e.pointerId);
    if (this.pointers.size < 2) this.gesture = null;
    if (e.pointerId === this.drawId) {
      this.drawId = null;
      this.on.boardUp();
    }
  }

  #tapStart(e) {
    this.taps.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now() });
  }

  #wheel(e) {
    e.preventDefault();
    if (this.mode !== 'board') return;
    // Trackpad pinch arrives as ctrl+wheel with small deltas.
    const scale = e.ctrlKey ? 0.01 : e.deltaMode === 1 ? 0.05 : 0.0015;
    this.on.boardZoom(Math.exp(e.deltaY * scale));
  }

  #gestureState() {
    const pts = [...this.pointers.values()];
    const a = pts[0];
    const b = pts[1];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, spread: Math.hypot(a.x - b.x, a.y - b.y) };
  }

  // ---- touch stick -------------------------------------------------------------------------

  #showStick(x, y) {
    this.stick.style.left = `${x}px`;
    this.stick.style.top = `${y}px`;
    this.stick.classList.add('active');
    this.knob.style.transform = 'translate(0px, 0px)';
  }

  #endJoy() {
    this.joy.id = null;
    this.joy.x = 0;
    this.joy.y = 0;
    this.stick.classList.remove('active');
    this.stick.style.left = '';
    this.stick.style.top = '';
    this.knob.style.transform = 'translate(0px, 0px)';
  }
}

// Keys the game uses; their default browser action (scrolling etc.) is blocked.
const GAME_KEYS = new Set([
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
  'KeyE',
  'KeyQ',
  'KeyZ',
  'KeyC',
  'KeyN',
  'KeyL',
  'KeyM',
  'KeyF',
  'Tab',
  'Digit1',
  'Digit2',
  'Digit3',
  'Digit4',
  'Digit5',
  'Digit6',
]);
