// Sound effects, all synthesised with the Web Audio API (no audio files):
// chalk scratching, the eraser, footsteps on the wooden floor, a tap when the
// chalk meets the board, and a school chime.

const NOTE = { G4: 392.0, C5: 523.25, D5: 587.33, E5: 659.25 };
// The chime heard in schools across Japan (the Westminster Quarters).
const CHIME_START = ['E5', 'C5', 'D5', 'G4'];
const CHIME_END = ['G4', 'D5', 'E5', 'C5'];

export class Sound {
  // `context` is only passed in by tests (to render the sounds offline);
  // normally the audio context is created on the first click, see unlock().
  constructor(context = null) {
    this.ctx = null;
    this.muted = false;
    this.volume = 0.9;
    this.scratch = { chalk: 0, eraser: 0 };
    if (context) {
      this.ctx = context;
      this.#build();
    }
  }

  // Browsers only allow sound after the player has clicked or tapped.
  unlock() {
    if (!this.ctx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      try {
        this.ctx = new Ctx();
        this.#build();
      } catch {
        this.ctx = null;
        return;
      }
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
  }

  setMuted(muted) {
    this.muted = muted;
    if (this.master) this.master.gain.setTargetAtTime(muted ? 0 : this.volume, this.ctx.currentTime, 0.02);
  }

  suspend() {
    if (this.ctx && this.ctx.state === 'running') this.ctx.suspend().catch(() => {});
  }

  // ---- continuous sounds --------------------------------------------------------

  // level: 0 (silent) .. 1 (fast stroke). kind: 'chalk' | 'eraser'.
  setScratch(kind, level) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const other = kind === 'chalk' ? 'eraser' : 'chalk';
    if (this.scratch[other] !== 0) {
      this.scratch[other] = 0;
      this[`${other}Gain`].gain.setTargetAtTime(0, t, 0.03);
    }
    if (Math.abs(level - this.scratch[kind]) < 0.01 && level !== 0) return;
    this.scratch[kind] = level;
    if (kind === 'chalk') {
      this.chalkGain.gain.setTargetAtTime(level * 0.34, t, level > 0 ? 0.025 : 0.05);
      this.chalkBand.frequency.setTargetAtTime(2500 + 2200 * level, t, 0.05);
      this.grit.gain.setTargetAtTime(0.3 * level, t, 0.05);
    } else {
      this.eraserGain.gain.setTargetAtTime(level * 0.3, t, level > 0 ? 0.04 : 0.08);
    }
  }

  stopScratch() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.scratch.chalk = 0;
    this.scratch.eraser = 0;
    this.chalkGain.gain.setTargetAtTime(0, t, 0.04);
    this.eraserGain.gain.setTargetAtTime(0, t, 0.06);
    this.grit.gain.setTargetAtTime(0, t, 0.04);
  }

  // ---- one-shots ----------------------------------------------------------------------

  // Chalk touching the board.
  tap() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.#burst({ type: 'bandpass', frequency: 2400 + Math.random() * 800, q: 1.2, gain: 0.3, attack: 0.001, decay: 0.035, at: t });
    this.#burst({ type: 'lowpass', frequency: 320, q: 0.7, gain: 0.16, attack: 0.001, decay: 0.05, at: t });
  }

  // The eraser landing on the board.
  thud() {
    if (!this.ctx) return;
    this.#burst({ type: 'lowpass', frequency: 300, q: 0.7, gain: 0.75, attack: 0.002, decay: 0.1, at: this.ctx.currentTime });
  }

  // A footstep on floorboards; faster walking is a little louder.
  step(speed) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const loud = 0.07 + Math.min(0.09, speed * 0.028);
    const tone = 0.85 + Math.random() * 0.3;
    this.#burst({ type: 'lowpass', frequency: 420 * tone, q: 1, gain: loud * 1.6, attack: 0.003, decay: 0.07, at: t });
    this.#burst({ type: 'bandpass', frequency: 1500 * tone, q: 0.8, gain: loud * 0.35, attack: 0.001, decay: 0.03, at: t });
    // The boards give a hollow knock.
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(105 * tone, t);
    osc.frequency.exponentialRampToValueAtTime(62 * tone, t + 0.09);
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(loud * 1.5, t + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
    osc.connect(gain).connect(this.master);
    osc.start(t);
    osc.stop(t + 0.15);
  }

  // A chair dragged across the floorboards. `level` 0..1 (distance fades it).
  scrape(level = 1) {
    if (!this.ctx || level <= 0.01) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const length = 0.32 + Math.random() * 0.18;
    // Juddering legs: noise through a resonant band whose pitch wobbles.
    const source = ctx.createBufferSource();
    source.buffer = this.noise;
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.Q.value = 6;
    const base = 520 + Math.random() * 260;
    band.frequency.setValueAtTime(base, t);
    for (let k = 1; k <= 6; k++) band.frequency.linearRampToValueAtTime(base * (k % 2 ? 1.35 : 0.85), t + (length * k) / 6);
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(0, t);
    amp.gain.linearRampToValueAtTime(0.5 * level, t + 0.04);
    amp.gain.setValueAtTime(0.42 * level, t + length * 0.8);
    amp.gain.exponentialRampToValueAtTime(0.0001, t + length);
    source.connect(band).connect(amp).connect(this.master);
    source.start(t, Math.random() * 1.5);
    source.stop(t + length + 0.05);
    this.#burst({ type: 'lowpass', frequency: 180, q: 0.8, gain: 0.25 * level, attack: 0.01, decay: length, at: t });
  }

  // The classroom door: a soft creak as it opens, a latch click as it shuts.
  door(opening, level = 1) {
    if (!this.ctx || level <= 0.01) return;
    const t = this.ctx.currentTime;
    if (opening) {
      this.#burst({ type: 'bandpass', frequency: 900, q: 8, gain: 0.12 * level, attack: 0.2, decay: 0.5, at: t });
    } else {
      this.#burst({ type: 'lowpass', frequency: 260, q: 0.8, gain: 0.55 * level, attack: 0.002, decay: 0.12, at: t + 0.02 });
      this.#burst({ type: 'bandpass', frequency: 2600, q: 3, gain: 0.18 * level, attack: 0.001, decay: 0.03, at: t + 0.03 });
    }
  }

  // Wiping the whole board.
  wipe() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    for (let i = 0; i < 2; i++) {
      this.#burst({ type: 'bandpass', frequency: 700 + i * 500, q: 0.6, gain: 0.22, attack: 0.08, decay: 0.34, at: t + i * 0.26 });
    }
  }

  // A soft tick for buttons.
  click() {
    if (!this.ctx) return;
    this.#burst({ type: 'bandpass', frequency: 1800, q: 2, gain: 0.3, attack: 0.001, decay: 0.035, at: this.ctx.currentTime });
  }

  // The school chime: `ending` plays the second half (class dismissed).
  chime(ending = false) {
    if (!this.ctx) return;
    const notes = ending ? CHIME_END : CHIME_START;
    const start = this.ctx.currentTime + 0.05;
    notes.forEach((name, i) => this.#bell(NOTE[name], start + i * 0.62, i === notes.length - 1 ? 2.6 : 1.5));
  }

  // ---- internals ------------------------------------------------------------------------

  #build() {
    const ctx = this.ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume;
    this.master.connect(ctx.destination);

    // Two seconds of white noise, shared by everything that hisses.
    const length = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;

    const loop = () => {
      const source = ctx.createBufferSource();
      source.buffer = this.noise;
      source.loop = true;
      source.start();
      return source;
    };

    // Chalk: bright, narrow hiss whose loudness jitters like grit dragging.
    this.chalkBand = ctx.createBiquadFilter();
    this.chalkBand.type = 'bandpass';
    this.chalkBand.frequency.value = 3200;
    this.chalkBand.Q.value = 0.9;
    const chalkHigh = ctx.createBiquadFilter();
    chalkHigh.type = 'highpass';
    chalkHigh.frequency.value = 1100;
    const chalkAm = ctx.createGain();
    chalkAm.gain.value = 0.75;
    this.chalkGain = ctx.createGain();
    this.chalkGain.gain.value = 0;
    loop().connect(this.chalkBand).connect(chalkHigh).connect(chalkAm).connect(this.chalkGain).connect(this.master);

    const gritSource = loop();
    gritSource.playbackRate.value = 0.37;
    const gritLow = ctx.createBiquadFilter();
    gritLow.type = 'lowpass';
    gritLow.frequency.value = 38;
    const gritBoost = ctx.createGain();
    gritBoost.gain.value = 9;
    this.grit = ctx.createGain();
    this.grit.gain.value = 0;
    gritSource.connect(gritLow).connect(gritBoost).connect(this.grit).connect(chalkAm.gain);

    // Eraser: a soft, low swish.
    const eraserLow = ctx.createBiquadFilter();
    eraserLow.type = 'lowpass';
    eraserLow.frequency.value = 950;
    const eraserHigh = ctx.createBiquadFilter();
    eraserHigh.type = 'highpass';
    eraserHigh.frequency.value = 160;
    this.eraserGain = ctx.createGain();
    this.eraserGain.gain.value = 0;
    const eraserSource = loop();
    eraserSource.playbackRate.value = 0.8;
    eraserSource.connect(eraserLow).connect(eraserHigh).connect(this.eraserGain).connect(this.master);
  }

  // A short burst of filtered noise.
  #burst({ type, frequency, q, gain, attack, decay, at }) {
    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    source.buffer = this.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = frequency;
    filter.Q.value = q;
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(0, at);
    amp.gain.linearRampToValueAtTime(gain, at + attack);
    amp.gain.exponentialRampToValueAtTime(0.0001, at + attack + decay);
    source.connect(filter).connect(amp).connect(this.master);
    source.start(at, Math.random() * 1.5);
    source.stop(at + attack + decay + 0.05);
  }

  // One struck bell note: a few detuned partials that ring out.
  #bell(frequency, at, length) {
    const ctx = this.ctx;
    const partials = [
      [1, 0.5, 1],
      [2, 0.22, 0.7],
      [2.76, 0.1, 0.45],
      [4.07, 0.05, 0.3],
    ];
    for (const [ratio, level, life] of partials) {
      const osc = ctx.createOscillator();
      const amp = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = frequency * ratio;
      amp.gain.setValueAtTime(0, at);
      amp.gain.linearRampToValueAtTime(level * 0.16, at + 0.008);
      amp.gain.exponentialRampToValueAtTime(0.0001, at + length * life);
      osc.connect(amp).connect(this.master);
      osc.start(at);
      osc.stop(at + length * life + 0.05);
    }
  }
}
