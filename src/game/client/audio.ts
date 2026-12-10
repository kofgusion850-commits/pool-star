/**
 * Procedurally synthesised sound effects (Web Audio). No external audio files are
 * required. Volume falls off with distance and panning follows screen position.
 */
export class GameAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private ambienceNode: AudioBufferSourceNode | null = null;
  enabled = true;
  volume = 0.8;

  ensure() {
    if (typeof window === "undefined") return;
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.volume;
      this.master.connect(this.ctx.destination);
      const len = this.ctx.sampleRate * 1.5;
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
  }

  setVolume(v: number) {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.master) this.master.gain.value = this.volume;
  }

  private out(gainValue: number, pan = 0, dist = 0) {
    if (!this.ctx || !this.master || !this.enabled) return null;
    const g = this.ctx.createGain();
    const p = this.ctx.createStereoPanner();
    const atten = 1 / (1 + dist * dist * 0.9);
    g.gain.value = gainValue * atten;
    p.pan.value = Math.max(-1, Math.min(1, pan));
    g.connect(p);
    p.connect(this.master);
    return g;
  }

  private burst(
    dur: number,
    freq: number,
    type: OscillatorType,
    gain: number,
    pan = 0,
    dist = 0,
    filterType: BiquadFilterType = "bandpass",
    q = 4,
  ) {
    if (!this.ctx || !this.noise) return;
    const out = this.out(gain, pan, dist);
    if (!out) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = filterType;
    f.frequency.value = freq;
    f.Q.value = q;
    const env = this.ctx.createGain();
    const t = this.ctx.currentTime;
    env.gain.setValueAtTime(1, t);
    env.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(f);
    f.connect(env);
    env.connect(out);
    src.start(t, Math.random() * 0.5, dur);
    void type;
  }

  private tone(freq: number, dur: number, gain: number, pan = 0, dist = 0) {
    if (!this.ctx) return;
    const out = this.out(gain, pan, dist);
    if (!out) return;
    const o = this.ctx.createOscillator();
    o.frequency.value = freq;
    const t = this.ctx.currentTime;
    const env = this.ctx.createGain();
    env.gain.setValueAtTime(1, t);
    env.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(env);
    env.connect(out);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  /** Cue ball struck by cue: sharp, woody click. strength 0..1 */
  cueHit(strength: number, pan = 0, dist = 0) {
    this.ensure();
    const s = Math.max(0.05, Math.min(1, strength));
    this.burst(0.09, 2200 + s * 900, "square", 0.9 * s, pan, dist, "bandpass", 3);
    this.tone(180 + s * 60, 0.05, 0.12 * s, pan, dist);
  }

  /** Ball-to-ball collision: ivory clack. */
  ballHit(strength: number, pan = 0, dist = 0) {
    this.ensure();
    const s = Math.max(0.03, Math.min(1, strength));
    this.burst(0.06, 3400 + s * 1400, "square", 0.7 * s, pan, dist, "highpass", 1.5);
  }

  cushion(strength: number, pan = 0, dist = 0) {
    this.ensure();
    const s = Math.max(0.03, Math.min(1, strength));
    this.burst(0.12, 350, "sine", 0.9 * s, pan, dist, "lowpass", 0.7);
  }

  pocket(pan = 0, dist = 0) {
    this.ensure();
    this.burst(0.25, 240, "sine", 0.9, pan, dist, "lowpass", 0.9);
    this.tone(70, 0.22, 0.25, pan, dist);
  }

  chalk(pan = 0, dist = 0) {
    this.ensure();
    this.burst(0.35, 5200, "sine", 0.22, pan, dist, "highpass", 0.8);
  }

  pickup(pan = 0, dist = 0) {
    this.ensure();
    this.burst(0.18, 900, "sine", 0.35, pan, dist, "bandpass", 2);
  }

  place(pan = 0, dist = 0) {
    this.ensure();
    this.burst(0.08, 1200, "sine", 0.4, pan, dist, "bandpass", 3);
  }

  footstep(pan = 0, dist = 0) {
    this.ensure();
    this.burst(0.09, 500, "sine", 0.22, pan, dist, "lowpass", 0.8);
  }

  ui() {
    this.ensure();
    this.tone(880, 0.06, 0.12);
  }

  countdown(final = false) {
    this.ensure();
    this.tone(final ? 1320 : 880, final ? 0.25 : 0.1, 0.18);
  }

  win() {
    this.ensure();
    [523, 659, 784, 1046].forEach((f, i) => setTimeout(() => this.tone(f, 0.35, 0.18), i * 130));
  }

  lose() {
    this.ensure();
    [392, 330, 262].forEach((f, i) => setTimeout(() => this.tone(f, 0.45, 0.16), i * 200));
  }

  /** Very quiet room tone. */
  startAmbience() {
    this.ensure();
    if (!this.ctx || !this.noise || this.ambienceNode) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const f = this.ctx.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.value = 240;
    const g = this.ctx.createGain();
    g.gain.value = 0.018;
    src.connect(f);
    f.connect(g);
    g.connect(this.master!);
    src.start();
    this.ambienceNode = src;
  }

  stopAmbience() {
    this.ambienceNode?.stop();
    this.ambienceNode = null;
  }
}
