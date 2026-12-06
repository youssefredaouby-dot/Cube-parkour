class SoundEngine {
  private ctx: AudioContext | null = null;
  private muted = false;

  // Continuous filtered-noise wind & wall-slide channels
  private noiseBuffer: AudioBuffer | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private wallGain: GainNode | null = null;

  public setMuted(muted: boolean) {
    this.muted = muted;
    if (muted && this.ctx) {
      if (this.windGain) this.windGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
      if (this.wallGain) this.wallGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  private ensureContext(): AudioContext | null {
    if (this.muted) return null;
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
        this.initNoiseChannels(this.ctx);
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private initNoiseChannels(ctx: AudioContext) {
    // 2-second seamless noise buffer
    const len = ctx.sampleRate * 2;
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let lastOut = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      // Pink-ish smoothing for organic air rush
      data[i] = (lastOut + 0.08 * white) / 1.08;
      lastOut = data[i];
    }
    this.noiseBuffer = buffer;

    // Wind rush loop
    const windSrc = ctx.createBufferSource();
    windSrc.buffer = buffer;
    windSrc.loop = true;
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 320;
    windFilter.Q.value = 0.85;
    const windGain = ctx.createGain();
    windGain.gain.value = 0;
    windSrc.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(ctx.destination);
    windSrc.start();
    this.windFilter = windFilter;
    this.windGain = windGain;

    // Wall slide friction loop
    const wallSrc = ctx.createBufferSource();
    wallSrc.buffer = buffer;
    wallSrc.loop = true;
    const wallFilter = ctx.createBiquadFilter();
    wallFilter.type = 'highpass';
    wallFilter.frequency.value = 1100;
    const wallGain = ctx.createGain();
    wallGain.gain.value = 0;
    wallSrc.connect(wallFilter);
    wallFilter.connect(wallGain);
    wallGain.connect(ctx.destination);
    wallSrc.start();
    this.wallGain = wallGain;
  }

  public updateAmbience(totalSpeed: number, wallSliding: boolean, playing: boolean) {
    if (!this.ctx || !this.windGain || !this.windFilter || !this.wallGain) return;
    const now = this.ctx.currentTime;
    if (this.muted || !playing || this.ctx.state !== 'running') {
      this.windGain.gain.setTargetAtTime(0, now, 0.06);
      this.wallGain.gain.setTargetAtTime(0, now, 0.06);
      return;
    }

    const normalized = Math.max(0, Math.min(1, (totalSpeed - 6) / 18));
    const targetWindGain = normalized * normalized * 0.14;
    const targetCutoff = 260 + normalized * 1200;
    this.windGain.gain.setTargetAtTime(targetWindGain, now, 0.08);
    this.windFilter.frequency.setTargetAtTime(targetCutoff, now, 0.08);

    this.wallGain.gain.setTargetAtTime(wallSliding ? 0.055 : 0, now, 0.04);
  }

  private noiseBurst(duration: number, cutoff: number, gainPeak: number) {
    const ctx = this.ensureContext();
    if (!ctx || !this.noiseBuffer) return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(cutoff, now);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(gainPeak, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(now, Math.random() * 1.2, duration + 0.02);
  }

  private tone(
    freqStart: number,
    freqEnd: number,
    duration: number,
    type: OscillatorType,
    gainPeak: number,
    delay = 0,
  ) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), now + duration);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(gainPeak, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  public jump() {
    this.tone(190, 390, 0.13, 'triangle', 0.12);
    this.noiseBurst(0.1, 750, 0.07);
  }

  public doubleJump() {
    this.tone(330, 680, 0.16, 'sine', 0.13);
    this.tone(495, 740, 0.12, 'triangle', 0.07, 0.02);
    this.noiseBurst(0.12, 1200, 0.06);
  }

  public wallJump() {
    this.tone(150, 380, 0.13, 'sawtooth', 0.08);
    this.tone(270, 520, 0.11, 'triangle', 0.1);
    this.noiseBurst(0.09, 950, 0.09);
  }

  public vault() {
    this.tone(140, 260, 0.11, 'triangle', 0.11);
    this.noiseBurst(0.11, 620, 0.1);
  }

  public dash() {
    this.tone(520, 180, 0.18, 'sawtooth', 0.07);
    this.tone(760, 320, 0.15, 'sine', 0.1);
    this.noiseBurst(0.16, 1600, 0.11);
  }

  public bounce() {
    this.tone(190, 780, 0.28, 'sine', 0.17);
    this.tone(285, 920, 0.22, 'triangle', 0.09, 0.03);
  }

  public speedBoost() {
    this.tone(440, 880, 0.18, 'triangle', 0.11);
    this.tone(660, 1180, 0.16, 'sine', 0.08, 0.03);
  }

  public land(intensity = 1) {
    const vol = Math.min(0.16, 0.045 + intensity * 0.075);
    this.tone(115, 45, 0.095, 'sine', vol);
    this.noiseBurst(0.075, 520, vol * 0.8);
  }

  public step() {
    this.tone(130 + Math.random() * 30, 58, 0.045, 'triangle', 0.035);
    this.noiseBurst(0.04, 680 + Math.random() * 240, 0.035);
  }

  public checkpoint() {
    this.tone(523.25, 523.25, 0.14, 'triangle', 0.12, 0);
    this.tone(659.25, 659.25, 0.16, 'triangle', 0.12, 0.08);
    this.tone(783.99, 783.99, 0.26, 'sine', 0.14, 0.16);
  }

  public shard() {
    this.tone(880, 1174.66, 0.14, 'sine', 0.12, 0);
    this.tone(1318.5, 1567.98, 0.2, 'triangle', 0.09, 0.05);
  }

  public crumble() {
    this.tone(160, 55, 0.22, 'sawtooth', 0.07);
    this.noiseBurst(0.18, 420, 0.08);
  }

  public respawn() {
    this.tone(260, 95, 0.25, 'sawtooth', 0.08);
    this.tone(195, 110, 0.22, 'triangle', 0.08, 0.05);
  }

  public finish() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, idx) => {
      this.tone(n, n * 1.02, 0.28, 'triangle', 0.13, idx * 0.09);
    });
  }

  public upgradeBuy() {
    this.tone(440, 554.37, 0.12, 'triangle', 0.12, 0);
    this.tone(659.25, 880, 0.2, 'sine', 0.14, 0.06);
  }
}

export const sound = new SoundEngine();
