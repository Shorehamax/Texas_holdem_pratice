const LOOP = [
  { bass: 38, chord: [53, 57, 60, 64], lead: [69, null, 72, 76, null, 74, 72, null] },
  { bass: 43, chord: [53, 59, 64, 69], lead: [71, null, 74, null, 76, 74, 69, null] },
  { bass: 36, chord: [52, 55, 59, 62], lead: [67, null, 71, 74, null, 71, null, 67] },
  { bass: 45, chord: [55, 61, 65, 70], lead: [69, null, 70, null, 73, 70, null, 65] },
  { bass: 38, chord: [53, 57, 60, 64], lead: [69, null, 72, 76, 79, null, 76, null] },
  { bass: 43, chord: [53, 59, 64, 69], lead: [74, null, 76, null, 81, null, 79, 76] },
  { bass: 36, chord: [52, 55, 59, 62], lead: [74, null, 71, 67, null, 71, 74, null] },
  { bass: 45, chord: [55, 61, 65, 70], lead: [70, null, 73, 77, null, 76, 73, null] }
];

const BPM = 84;
const PULSE = 60 / BPM / 2;
const Hz = note => 440 * 2 ** ((note - 69) / 12);

export class TableAudio {
  constructor(settings) {
    this.settings = settings;
    this.visible = !document.hidden;
    this.step = 0;
    this.nextAt = 0;
    this.context = null;
    this.clock = null;
    document.addEventListener('visibilitychange', () => {
      this.visible = !document.hidden;
      this.updatePlayback();
    });
  }

  async unlock() {
    if (!this.settings.music && !this.settings.sound) return;
    try {
      if (!this.context) this.initialize();
      if (!this.context) return;
      if (this.context.state !== 'running') await this.context.resume();
      this.updatePlayback();
    } catch {
      // The game remains playable if the browser or device cannot play audio.
    }
  }

  initialize() {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) return;
    const context = new Context();
    this.context = context;
    this.musicBus = context.createGain();
    this.effectsBus = context.createGain();
    this.musicBus.gain.value = 0;
    this.effectsBus.gain.value = 0;
    const compressor = context.createDynamicsCompressor();
    compressor.threshold.value = -21;
    compressor.ratio.value = 3;
    this.musicBus.connect(compressor);
    this.effectsBus.connect(compressor);
    compressor.connect(context.destination);
    const frames = Math.round(context.sampleRate * .4);
    this.noise = context.createBuffer(1, frames, context.sampleRate);
    const wave = this.noise.getChannelData(0);
    let seed = 38;
    for (let i = 0; i < wave.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      wave[i] = seed / 2147483648 - 1;
    }
  }

  configure(settings) {
    this.settings = settings;
    this.updatePlayback();
  }

  updatePlayback() {
    if (!this.context || this.context.state !== 'running') return;
    const now = this.context.currentTime;
    const music = this.settings.music && this.visible;
    this.musicBus.gain.setTargetAtTime(music ? .31 : 0, now, .08);
    this.effectsBus.gain.setTargetAtTime(this.settings.sound && this.visible ? .65 : 0, now, .025);
    if (music && !this.clock) {
      this.nextAt = now + .08;
      this.scheduleMusic();
      this.clock = window.setInterval(() => this.scheduleMusic(), 85);
    }
    if (!music && this.clock) {
      window.clearInterval(this.clock);
      this.clock = null;
    }
  }

  tone(bus, start, duration, frequency, volume, wave = 'sine', endFrequency = frequency) {
    const oscillator = this.context.createOscillator();
    const envelope = this.context.createGain();
    oscillator.type = wave;
    oscillator.frequency.setValueAtTime(frequency, start);
    oscillator.frequency.exponentialRampToValueAtTime(endFrequency, start + duration);
    envelope.gain.setValueAtTime(.0001, start);
    envelope.gain.exponentialRampToValueAtTime(volume, start + Math.min(.014, duration / 4));
    envelope.gain.exponentialRampToValueAtTime(.0001, start + duration);
    oscillator.connect(envelope);
    envelope.connect(bus);
    oscillator.start(start);
    oscillator.stop(start + duration + .01);
  }

  brush(bus, start, duration, frequency, volume) {
    const source = this.context.createBufferSource();
    const filter = this.context.createBiquadFilter();
    const envelope = this.context.createGain();
    source.buffer = this.noise;
    filter.type = 'bandpass';
    filter.frequency.value = frequency;
    filter.Q.value = .8;
    envelope.gain.setValueAtTime(volume, start);
    envelope.gain.exponentialRampToValueAtTime(.0001, start + duration);
    source.connect(filter);
    filter.connect(envelope);
    envelope.connect(bus);
    source.start(start);
    source.stop(start + duration);
  }

  key(start, note, volume, duration) {
    const fundamental = Hz(note);
    this.tone(this.musicBus, start, duration, fundamental, volume, 'triangle');
    this.tone(this.musicBus, start + .002, duration * .62, fundamental * 2.002, volume * .15);
    this.tone(this.musicBus, start + .004, duration * .4, fundamental * 3.003, volume * .075);
  }

  scheduleMusic() {
    const now = this.context.currentTime;
    if (this.nextAt < now) this.nextAt = now + .03;
    while (this.nextAt < now + .25) {
      const bar = LOOP[Math.floor(this.step / 8)];
      const beat = this.step % 8;
      const at = this.nextAt + (beat % 2 ? PULSE * .12 : 0);
      if (beat === 0 || beat === 5) {
        bar.chord.forEach((note, i) => this.key(at + i * .023, note, beat ? .024 : .037, beat ? .85 : 1.4));
      }
      if (beat === 0 || beat === 4 || beat === 7) {
        const note = beat === 4 ? bar.bass + 7 : beat === 7 ? bar.bass + 12 : bar.bass;
        this.tone(this.musicBus, at, beat === 7 ? .28 : .66, Hz(note), .064, 'sine');
      }
      if (bar.lead[beat]) this.key(at, bar.lead[beat], .034, .48);
      if (beat === 2 || beat === 6) this.brush(this.musicBus, at, .13, 2450, .027);
      if (beat % 2) this.brush(this.musicBus, at, .042, 5100, .011);
      this.step = (this.step + 1) % (LOOP.length * 8);
      this.nextAt += PULSE;
    }
  }

  play(kind, delay = 0) {
    if (!this.settings.sound || !this.visible || this.context?.state !== 'running') return;
    const at = this.context.currentTime + .014 + delay;
    const out = this.effectsBus;
    switch (kind) {
      case 'deal':
        this.brush(out, at, .095, 1600, .14);
        this.brush(out, at + .075, .07, 2400, .11);
        break;
      case 'chips':
      case 'sweep':
        for (let i = 0; i < (kind === 'sweep' ? 5 : 3); i++) {
          this.brush(out, at + i * .037, .055, 2700 + i * 170, .13 / (1 + i * .25));
          this.tone(out, at + i * .037, .075, 1180 + i * 132, .038, 'triangle', 1100 + i * 132);
        }
        break;
      case 'fold':
        this.brush(out, at, .11, 780, .12);
        this.tone(out, at, .10, 390, .055, 'sine', 230);
        break;
      case 'check':
        this.tone(out, at, .06, 260, .08, 'triangle', 187);
        this.tone(out, at + .08, .06, 290, .058, 'triangle', 205);
        break;
      case 'win':
        [67, 72, 76, 79].forEach((note, i) => this.tone(out, at + i * .072, .37, Hz(note), .09, 'triangle'));
        this.brush(out, at + .18, .21, 3600, .052);
        break;
      case 'session-win':
        [57, 64, 69, 73].forEach((note, i) => this.tone(out, at + i * .068, .48, Hz(note), .076, 'triangle'));
        break;
      case 'session-loss':
        [55, 50].forEach((note, i) => this.tone(out, at + i * .11, .34, Hz(note), .068, 'triangle'));
        break;
      case 'coach':
        this.tone(out, at, .09, 420, .051, 'sine', 570);
        this.tone(out, at + .083, .15, 680, .055, 'triangle');
        break;
      default:
        this.tone(out, at, .063, 720, .088, 'triangle', 460);
    }
  }
}
