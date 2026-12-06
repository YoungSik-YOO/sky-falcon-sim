/**
 * Web Audio API 기반 절차적(Procedural) 전투기 사운드 엔진.
 * 외부 오디오 파일 없이 엔진 제트 굉음, 애프터버너, 발칸포, 미사일, 레이더 잠금음, 폭발, 음속 돌파를 실시간 합성한다.
 */

export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.engineGain = null;
    this.engineFilter = null;
    this.turbineOsc = null;
    this.turbineGain = null;
    this.noiseBuffer = null;
    this.muted = false;
    this.initialized = false;
    this.lockBeepTimer = 0;
  }

  /**
   * 사용자 첫 터치/클릭 시 AudioContext 초기화 (iOS Safari / Chrome 자동재생 정책 준수)
   */
  unlock() {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    try {
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.42;
      this.masterGain.connect(this.ctx.destination);

      // 2초짜리 화이트/핑크 노이즈 버퍼 생성
      const sampleRate = this.ctx.sampleRate;
      const len = sampleRate * 2;
      this.noiseBuffer = this.ctx.createBuffer(1, len, sampleRate);
      const data = this.noiseBuffer.getChannelData(0);
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.95 * b2 + white * 0.048;
        data[i] = (b0 + b1 + b2 + white * 0.18) * 0.65;
      }

      // 1) 지속형 제트 엔진 노이즈 루프
      const noiseSource = this.ctx.createBufferSource();
      noiseSource.buffer = this.noiseBuffer;
      noiseSource.loop = true;

      this.engineFilter = this.ctx.createBiquadFilter();
      this.engineFilter.type = 'bandpass';
      this.engineFilter.frequency.value = 320;
      this.engineFilter.Q.value = 0.7;

      this.engineGain = this.ctx.createGain();
      this.engineGain.gain.value = 0.0;

      noiseSource.connect(this.engineFilter);
      this.engineFilter.connect(this.engineGain);
      this.engineGain.connect(this.masterGain);
      noiseSource.start();

      // 2) 제트 터빈 고주파 휘슬
      this.turbineOsc = this.ctx.createOscillator();
      this.turbineOsc.type = 'sawtooth';
      this.turbineOsc.frequency.value = 180;

      const turbineFilter = this.ctx.createBiquadFilter();
      turbineFilter.type = 'lowpass';
      turbineFilter.frequency.value = 900;

      this.turbineGain = this.ctx.createGain();
      this.turbineGain.gain.value = 0.0;

      this.turbineOsc.connect(turbineFilter);
      turbineFilter.connect(this.turbineGain);
      this.turbineGain.connect(this.masterGain);
      this.turbineOsc.start();

      this.initialized = true;
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
    } catch {
      // Headless 또는 AudioContext 미지원 환경에서 안전하게 무시
    }
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.42, this.ctx.currentTime, 0.04);
    }
  }

  toggleMute() {
    this.setMuted(!this.muted);
    return this.muted;
  }

  /**
   * 비행 상태에 따라 제트 엔진음 및 레이더 잠금음을 실시간 변조한다.
   */
  updateEngine(aircraft, combat, paused, dt) {
    if (!this.initialized || !this.ctx || !this.engineGain) return;

    const now = this.ctx.currentTime;
    if (paused || !aircraft.alive) {
      this.engineGain.gain.setTargetAtTime(0, now, 0.08);
      this.turbineGain.gain.setTargetAtTime(0, now, 0.08);
      return;
    }

    const speedRatio = Math.min(1, Math.max(0, (aircraft.speed - 75) / 340));
    const boostAdd = aircraft.afterburner ? 0.35 : 0;

    // 제트 노이즈 볼륨 및 필터 컷오프
    const targetRoar = 0.14 + aircraft.throttle * 0.22 + boostAdd;
    const targetFreq = 240 + speedRatio * 560 + (aircraft.afterburner ? 380 : 0);

    this.engineGain.gain.setTargetAtTime(targetRoar, now, 0.08);
    this.engineFilter.frequency.setTargetAtTime(targetFreq, now, 0.08);

    // 터빈 피치
    this.turbineOsc.frequency.setTargetAtTime(145 + aircraft.throttle * 185 + speedRatio * 120, now, 0.09);
    this.turbineGain.gain.setTargetAtTime(0.025 + aircraft.throttle * 0.032, now, 0.08);

    // 레이더 잠금 진행 비프음
    if (combat && combat.lockProgress > 0.1) {
      this.lockBeepTimer -= dt;
      if (this.lockBeepTimer <= 0) {
        const locked = combat.lockProgress >= 1.0;
        this.lockBeepTimer = locked ? 0.13 : 0.36;
        this._beep(locked ? 1320 : 880, locked ? 0.07 : 0.06, locked ? 0.09 : 0.055);
      }
    } else {
      this.lockBeepTimer = 0;
    }
  }

  _beep(freq, duration, volume = 0.12, type = 'sine', startOffset = 0) {
    if (!this.initialized || !this.ctx || this.muted) return;
    const start = this.ctx.currentTime + startOffset;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    gain.gain.setValueAtTime(volume, start);
    gain.gain.exponentialRampToValueAtTime(0.001, start + duration);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(start);
    osc.stop(start + duration + 0.01);
  }

  playCannon() {
    if (!this.initialized || !this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(210, now);
    osc.frequency.exponentialRampToValueAtTime(68, now + 0.055);
    gain.gain.setValueAtTime(0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.065);
  }

  playMissile() {
    if (!this.initialized || !this.ctx || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1400, now);
    filter.frequency.exponentialRampToValueAtTime(320, now + 0.48);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.32, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.5);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.52);
  }

  playExplosion(big = false) {
    if (!this.initialized || !this.ctx || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const dur = big ? 1.1 : 0.65;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(big ? 480 : 620, now);
    filter.frequency.exponentialRampToValueAtTime(55, now + dur);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(big ? 0.55 : 0.38, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
    src.stop(now + dur + 0.03);
  }

  playSonicBoom() {
    if (!this.initialized || !this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(130, now);
    osc.frequency.exponentialRampToValueAtTime(28, now + 0.42);
    gain.gain.setValueAtTime(0.45, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.48);
  }

  playRingPass() {
    this._beep(587.3, 0.14, 0.16, 'triangle', 0);
    this._beep(880, 0.22, 0.16, 'triangle', 0.075);
  }

  playStageClear() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, idx) => {
      this._beep(n, 0.22, 0.16, 'triangle', idx * 0.095);
    });
  }

  playWarning() {
    this._beep(740, 0.12, 0.13, 'square');
  }

  playHit() {
    this._beep(140, 0.16, 0.22, 'sawtooth');
  }
}
