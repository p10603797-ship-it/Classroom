// Everything drawn with HTML on top of the 3D view: the start/pause screen,
// the chalk tray, the lesson card, hints and messages. This module only
// shows things and reports clicks; the game decides what they mean.

import { CHALK_COLORS } from './config.js';
import { SKIN_TONES } from './hand.js';

const $ = (id) => document.getElementById(id);

export class UI {
  constructor(handlers) {
    this.on = handlers;
    this.app = $('app');
    this.hud = $('hud');
    this.menu = $('menu');
    this.hint = $('hint');
    this.toastEl = $('toast');
    this.crosshair = $('crosshair');
    this.tray = $('tray');
    this.lesson = $('lesson');
    this.chalkButtons = [];
    this.toastTimer = 0;
    this.hintText = null;
    this.wipeTimer = 0;

    this.#buildTray();
    this.#buildOptions();

    const click = (id, fn) =>
      $(id).addEventListener('click', (e) => {
        e.currentTarget.blur(); // keep Space/Enter from re-pressing it later
        fn(e);
      });

    click('btn-start', (e) => this.on.start(e));
    click('btn-retry', () => this.on.retry());
    click('btn-menu', () => this.on.pause());
    click('btn-back', () => this.on.exitBoard());
    click('btn-board', () => this.on.enterBoard());
    click('tool-eraser', () => this.on.eraser());
    click('tool-undo', () => this.on.undo());
    click('tool-wipe', () => this.on.wipe());
    click('lesson-next', () => this.on.nextProblem());
    click('lesson-toggle', () => this.toggleLesson());

    // Hold the arrows to slide along the board.
    for (const [id, dir] of [
      ['pan-left', -1],
      ['pan-right', 1],
    ]) {
      const el = $(id);
      const stop = () => this.on.pan(0);
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.on.pan(dir);
      });
      el.addEventListener('pointerup', stop);
      el.addEventListener('pointercancel', stop);
      el.addEventListener('pointerleave', stop);
    }

    // Buttons under the HUD must not also act on the 3D view behind them.
    for (const el of this.hud.querySelectorAll('button, aside')) {
      el.addEventListener('pointerdown', (e) => e.stopPropagation());
    }
  }

  // ---- loading / menu ---------------------------------------------------------

  setLoading(fraction) {
    $('loading-fill').style.width = `${Math.round(fraction * 100)}%`;
    $('loading-text').textContent = fraction >= 1 ? 'Sharpening the chalk…' : `Unlocking the classroom… ${Math.round(fraction * 100)}%`;
  }

  setReady() {
    $('loading').classList.add('done');
    $('btn-start').disabled = false;
    $('btn-start').focus({ preventScroll: true });
  }

  showMenu(kind) {
    const paused = kind === 'pause';
    $('menu-eyebrow').textContent = paused ? 'Hold that thought' : 'Room 12 · First period';
    $('menu-title').textContent = paused ? 'Class paused' : 'Math Class';
    $('menu-lead').hidden = paused;
    $('btn-start').textContent = paused ? 'Back to class' : 'Start class';
    this.menu.hidden = false;
    this.menu.classList.remove('leaving');
    this.menu.scrollTop = 0;
  }

  hideMenu() {
    this.menu.classList.add('leaving');
    window.setTimeout(() => {
      if (this.menu.classList.contains('leaving')) this.menu.hidden = true;
    }, 320);
  }

  showTrouble(message) {
    this.menu.hidden = true;
    this.hud.hidden = true;
    $('trouble-text').textContent = message;
    $('trouble').hidden = false;
  }

  fade(on) {
    $('fade').classList.toggle('on', on);
  }

  // ---- in-game state --------------------------------------------------------------

  // mode: 'walk' | 'board' | null. Flags decide which helpers are offered.
  setMode(mode, { touch = false, locked = false, nearBoard = false } = {}) {
    this.hud.hidden = mode === null;
    this.app.classList.toggle('mode-walk', mode === 'walk');
    this.app.classList.toggle('mode-board', mode === 'board');
    this.app.classList.toggle('touch', touch);
    this.app.classList.toggle('drag-look', mode === 'walk' && !locked && !touch);

    const board = mode === 'board';
    const trayOpen = board || (mode === 'walk' && nearBoard);
    this.tray.hidden = !trayOpen;
    this.app.classList.toggle('tray-open', trayOpen);
    $('btn-back').hidden = !board;
    $('pan-left').hidden = !(board && touch);
    $('pan-right').hidden = !(board && touch);
    // Without a captured mouse there is no "hold click to write" while
    // walking, so offer a button to step up to the board instead.
    $('btn-board').hidden = !(mode === 'walk' && nearBoard && !locked);
    this.crosshair.classList.toggle('on', mode === 'walk' && locked);
  }

  setAimingAtBoard(reach, cursorOnBoard) {
    this.crosshair.classList.toggle('reach', reach);
    this.app.classList.toggle('aim-board', cursorOnBoard);
  }

  setTool(tool) {
    this.chalkButtons.forEach((button, i) => {
      button.setAttribute('aria-pressed', String(tool.kind === 'chalk' && tool.colorIndex === i));
    });
    $('tool-eraser').setAttribute('aria-pressed', String(tool.kind === 'eraser'));
  }

  setCanUndo(canUndo) {
    $('tool-undo').disabled = !canUndo;
  }

  // The wipe button asks for a second press before clearing everything.
  armWipe(armed) {
    $('tool-wipe').classList.toggle('armed', armed);
  }

  // A standing hint above the tray; pass null to clear it. `html` may use <kbd>.
  setHint(html) {
    if (html === this.hintText) return;
    this.hintText = html;
    if (html) this.hint.innerHTML = html;
    this.hint.classList.toggle('on', Boolean(html));
  }

  // A short message at the top of the screen. With `wait`, a message that
  // can wait (news, not instructions) does not cut short the one showing,
  // but follows it.
  toast(text, ms = 2200, { wait = false } = {}) {
    if (wait && this.toastEl.classList.contains('on')) {
      this.toastNext = { text, ms };
      return;
    }
    this.toastEl.textContent = text;
    this.toastEl.classList.add('on');
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.remove('on');
      const next = this.toastNext;
      this.toastNext = null;
      if (next) this.toastTimer = window.setTimeout(() => this.toast(next.text, next.ms), 300);
    }, ms);
  }

  // ---- lesson card -------------------------------------------------------------------

  setLesson(problem, index, total) {
    this.lesson.hidden = false;
    $('lesson-count').textContent = `${index + 1} / ${total}`;
    $('lesson-topic').textContent = `${problem.topic} — write this on the board:`;
    $('lesson-problem').textContent = problem.write;
    $('lesson-key').hidden = false;
    $('lesson-answer').textContent = problem.answer;
    $('lesson-next-label').textContent = index + 1 < total ? 'Next problem' : 'Finish lesson';
  }

  setLessonDone(total) {
    $('lesson-count').textContent = `${total} / ${total}`;
    $('lesson-topic').textContent = 'That was the last one.';
    $('lesson-problem').textContent = 'Class dismissed!';
    $('lesson-key').hidden = true;
    $('lesson-next-label').textContent = 'New lesson';
  }

  toggleLesson(force) {
    const collapsed = force === undefined ? !this.lesson.classList.contains('collapsed') : !force;
    this.lesson.classList.toggle('collapsed', collapsed);
    $('lesson-toggle').setAttribute('aria-expanded', String(!collapsed));
  }

  // ---- options -------------------------------------------------------------------------

  setOptions({ tone, leftHanded, sensitivity, muted }) {
    this.toneButtons.forEach((button, i) => button.setAttribute('aria-checked', String(i === tone)));
    $('opt-right').setAttribute('aria-checked', String(!leftHanded));
    $('opt-left').setAttribute('aria-checked', String(leftHanded));
    $('opt-sens').value = String(sensitivity);
    $('opt-sound').setAttribute('aria-pressed', String(!muted));
    $('opt-sound').textContent = muted ? 'Sound off' : 'Sound on';
  }

  #buildTray() {
    const holder = $('tray-chalks');
    CHALK_COLORS.forEach((color, i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tool';
      button.title = `${color.name} (${i + 1})`;
      button.setAttribute('aria-label', color.name);
      button.setAttribute('aria-pressed', 'false');
      const stick = document.createElement('span');
      stick.className = 'chalk-stick';
      stick.style.setProperty('--stick', color.css);
      const key = document.createElement('kbd');
      key.textContent = String(i + 1);
      button.append(stick, key);
      button.addEventListener('click', () => {
        button.blur();
        this.on.chalk(i);
      });
      holder.append(button);
      this.chalkButtons.push(button);
    });
  }

  #buildOptions() {
    const tones = $('opt-tones');
    this.toneButtons = SKIN_TONES.map((css, i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tone';
      button.style.setProperty('--tone', css);
      button.setAttribute('role', 'radio');
      button.setAttribute('aria-label', `Skin tone ${i + 1}`);
      button.addEventListener('click', () => this.on.option('tone', i));
      tones.append(button);
      return button;
    });
    $('opt-right').addEventListener('click', () => this.on.option('leftHanded', false));
    $('opt-left').addEventListener('click', () => this.on.option('leftHanded', true));
    $('opt-sens').addEventListener('input', (e) => this.on.option('sensitivity', Number(e.target.value)));
    $('opt-sound').addEventListener('click', () => this.on.option('muted', 'toggle'));
    $('opt-fullscreen').addEventListener('click', () => this.on.option('fullscreen', 'toggle'));
  }
}
