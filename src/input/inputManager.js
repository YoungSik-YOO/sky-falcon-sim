/**
 * 데스크톱(키보드) + 스마트폰(멀티터치 가상 조이스틱, 스로틀, 액션 버튼, 자이로 기울기) 통합 입력 매니저
 */

export class InputManager {
  constructor(elements) {
    this.els = elements;
    this.keys = new Set();
    this.invertPitch = false; // false = 직관 모드(위=상승, 초등학생 친화), true = 실제 조종간(아래=상승)

    // 가상 조이스틱 상태
    this.stickPointerId = null;
    this.stickX = 0; // -1..1 (롤)
    this.stickY = 0; // -1..1 (위=-1, 아래=+1)

    // 터치 액션 버튼 상태 (독립 pointerId 추적으로 멀티터치 간섭 방지)
    this.cannonPointerId = null;
    this.boostPointerId = null;
    this.touchCannon = false;
    this.touchMissileQueued = false;
    this.touchBoost = false;

    // 스로틀 목표값 (0..1)
    this.throttle = 0.62;

    // 자이로(기울기 조종) 상태
    this.gyroEnabled = false;
    this.gyroBaseBeta = null;
    this.gyroBaseGamma = null;
    this.gyroPitch = 0;
    this.gyroRoll = 0;

    // 단발 키 이벤트 콜백
    this.callbacks = {
      onToggleAutopilot: null,
      onCycleCamera: null,
      onTogglePause: null,
      onUserGesture: null
    };

    this._onKeyDown = this._handleKeyDown.bind(this);
    this._onKeyUp = this._handleKeyUp.bind(this);
    this._onBlur = this._handleBlur.bind(this);
    this._onDeviceOrientation = this._handleDeviceOrientation.bind(this);

    this._bindEvents();
  }

  _bindEvents() {
    window.addEventListener('keydown', this._onKeyDown, { passive: false });
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('blur', this._onBlur);

    // 가상 조이스틱 (Pointer Capture로 멀티터치 독립 제어)
    const zone = this.els.joystickZone;
    if (zone) {
      zone.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this._notifyGesture();
        if (this.stickPointerId !== null) return;
        this.stickPointerId = e.pointerId;
        try {
          zone.setPointerCapture?.(e.pointerId);
        } catch {
          // 비활성/합성 포인터 ID에서도 조이스틱 정상 동작 보장
        }
        this._updateStickFromPointer(e);
      });

      zone.addEventListener('pointermove', (e) => {
        if (e.pointerId !== this.stickPointerId) return;
        e.preventDefault();
        this._updateStickFromPointer(e);
      });

      const endStick = (e) => {
        if (e.pointerId !== this.stickPointerId) return;
        this.stickPointerId = null;
        this.stickX = 0;
        this.stickY = 0;
        this._renderStickKnob();
      };
      zone.addEventListener('pointerup', endStick);
      zone.addEventListener('pointercancel', endStick);
    }

    // 스로틀 슬라이더
    if (this.els.throttleSlider) {
      this.els.throttleSlider.addEventListener('input', (e) => {
        this._notifyGesture();
        const v = Number(e.target.value);
        if (Number.isFinite(v)) {
          this.throttle = Math.max(0, Math.min(1, v / 100));
        }
      });
    }

    // 기관포 버튼 (독립 Pointer Capture로 조이스틱과 동시 멀티터치 연사 보장)
    if (this.els.btnCannon) {
      const btn = this.els.btnCannon;
      const startFire = (e) => {
        e.preventDefault();
        this._notifyGesture();
        if (this.cannonPointerId !== null) return;
        this.cannonPointerId = e.pointerId;
        this.touchCannon = true;
        btn.classList.add('is-pressed');
        try {
          btn.setPointerCapture?.(e.pointerId);
        } catch {
          // 비활성/합성 포인터 ID 예외 방어
        }
      };
      const stopFire = (e) => {
        if (this.cannonPointerId !== null && e && e.pointerId !== this.cannonPointerId) return;
        this.cannonPointerId = null;
        this.touchCannon = false;
        btn.classList.remove('is-pressed');
      };
      btn.addEventListener('pointerdown', startFire);
      btn.addEventListener('pointerup', stopFire);
      btn.addEventListener('pointercancel', stopFire);
      btn.addEventListener('lostpointercapture', () => {
        this.cannonPointerId = null;
        this.touchCannon = false;
        btn.classList.remove('is-pressed');
      });
    }

    // 미사일 버튼 (탭 발사)
    if (this.els.btnMissile) {
      const btn = this.els.btnMissile;
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this._notifyGesture();
        this.touchMissileQueued = true;
        btn.classList.add('is-pressed');
      });
      const releaseMissile = () => btn.classList.remove('is-pressed');
      btn.addEventListener('pointerup', releaseMissile);
      btn.addEventListener('pointercancel', releaseMissile);
      btn.addEventListener('pointerleave', releaseMissile);
    }

    // 부스터 버튼 (독립 Pointer Capture로 멀티터치 애프터버너 유지)
    if (this.els.btnBoost) {
      const btn = this.els.btnBoost;
      const startBoost = (e) => {
        e.preventDefault();
        this._notifyGesture();
        if (this.boostPointerId !== null) return;
        this.boostPointerId = e.pointerId;
        this.touchBoost = true;
        btn.classList.add('is-pressed');
        try {
          btn.setPointerCapture?.(e.pointerId);
        } catch {
          // 비활성/합성 포인터 ID 예외 방어
        }
      };
      const stopBoost = (e) => {
        if (this.boostPointerId !== null && e && e.pointerId !== this.boostPointerId) return;
        this.boostPointerId = null;
        this.touchBoost = false;
        btn.classList.remove('is-pressed');
      };
      btn.addEventListener('pointerdown', startBoost);
      btn.addEventListener('pointerup', stopBoost);
      btn.addEventListener('pointercancel', stopBoost);
      btn.addEventListener('lostpointercapture', () => {
        this.boostPointerId = null;
        this.touchBoost = false;
        btn.classList.remove('is-pressed');
      });
    }
  }

  _notifyGesture() {
    this.callbacks.onUserGesture?.();
  }

  _updateStickFromPointer(e) {
    const zone = this.els.joystickZone;
    if (!zone) return;
    const rect = zone.getBoundingClientRect();
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    const maxR = Math.max(28, rect.width * 0.42);

    let dx = e.clientX - cx;
    let dy = e.clientY - cy;
    const dist = Math.hypot(dx, dy);
    if (dist > maxR) {
      dx = (dx / dist) * maxR;
      dy = (dy / dist) * maxR;
    }

    this.stickX = dx / maxR;
    this.stickY = dy / maxR;
    this._renderStickKnob();
  }

  _renderStickKnob() {
    const knob = this.els.joystickKnob;
    const zone = this.els.joystickZone;
    if (!knob || !zone) return;
    const maxShift = Math.max(24, zone.clientWidth * 0.34);
    knob.style.transform = `translate(${(this.stickX * maxShift).toFixed(1)}px, ${(this.stickY * maxShift).toFixed(1)}px)`;
  }

  _handleKeyDown(e) {
    this._notifyGesture();
    const code = e.code;

    // 비행 조작 키 브라우저 스크롤 방지
    if (
      code === 'Space' ||
      code === 'ArrowUp' ||
      code === 'ArrowDown' ||
      code === 'ArrowLeft' ||
      code === 'ArrowRight'
    ) {
      e.preventDefault();
    }

    if (!this.keys.has(code)) {
      if (code === 'KeyG' || code === 'KeyP') {
        this.callbacks.onToggleAutopilot?.();
      } else if (code === 'KeyC') {
        this.callbacks.onCycleCamera?.();
      } else if (code === 'Escape') {
        this.callbacks.onTogglePause?.();
      } else if (code === 'KeyF' || code === 'Enter') {
        this.touchMissileQueued = true;
      }
    }

    this.keys.add(code);
  }

  _handleKeyUp(e) {
    this.keys.delete(e.code);
  }

  reset() {
    this.keys.clear();
    this.stickPointerId = null;
    this.cannonPointerId = null;
    this.boostPointerId = null;
    this.stickX = 0;
    this.stickY = 0;
    this.touchCannon = false;
    this.touchMissileQueued = false;
    this.touchBoost = false;
    this.els.btnCannon?.classList.remove('is-pressed');
    this.els.btnMissile?.classList.remove('is-pressed');
    this.els.btnBoost?.classList.remove('is-pressed');
    this._renderStickKnob();
  }

  _handleBlur() {
    this.reset();
  }

  async toggleGyro() {
    if (this.gyroEnabled) {
      this.gyroEnabled = false;
      this.gyroPitch = 0;
      this.gyroRoll = 0;
      window.removeEventListener('deviceorientation', this._onDeviceOrientation);
      return { enabled: false, reason: 'disabled' };
    }

    if (typeof window.DeviceOrientationEvent === 'undefined') {
      return { enabled: false, reason: 'unsupported' };
    }

    // iOS 13+ 권한 요청 처리
    if (typeof window.DeviceOrientationEvent.requestPermission === 'function') {
      try {
        const res = await window.DeviceOrientationEvent.requestPermission();
        if (res !== 'granted') return { enabled: false, reason: 'denied' };
      } catch {
        return { enabled: false, reason: 'denied' };
      }
    }

    this.gyroBaseBeta = null;
    this.gyroBaseGamma = null;
    this.gyroEnabled = true;
    window.addEventListener('deviceorientation', this._onDeviceOrientation);
    return { enabled: true, reason: 'enabled' };
  }

  _handleDeviceOrientation(e) {
    if (!this.gyroEnabled) return;
    if (e.beta == null || e.gamma == null) return;

    const angle = window.screen?.orientation?.angle ?? window.orientation ?? 0;
    const isLandscape = window.innerWidth > window.innerHeight;
    let rawPitch;
    let rawRoll;
    if (isLandscape) {
      // 가로 회전 방향(90° vs 270°/-90°)에 따라 축 부호 보정
      const sign = angle === 270 || angle === -90 ? -1 : 1;
      rawPitch = e.gamma * sign;
      rawRoll = e.beta * sign;
    } else {
      rawPitch = e.beta;
      rawRoll = e.gamma;
    }

    if (this.gyroBaseBeta === null) {
      this.gyroBaseBeta = rawPitch;
      this.gyroBaseGamma = rawRoll;
    }

    const dPitch = (rawPitch - this.gyroBaseBeta) / 28;
    const dRoll = (rawRoll - this.gyroBaseGamma) / 30;
    this.gyroPitch = Math.max(-1, Math.min(1, dPitch));
    this.gyroRoll = Math.max(-1, Math.min(1, dRoll));
  }

  setThrottle(val) {
    this.throttle = Math.max(0, Math.min(1, val));
    if (this.els.throttleSlider) {
      this.els.throttleSlider.value = String(Math.round(this.throttle * 100));
    }
  }

  /**
   * 현재 프레임의 통합 비행/무장 입력 스냅샷 반환
   */
  sample(dt) {
    // 키보드 입력 합성
    let keyPitch = 0;
    let keyRoll = 0;
    let keyYaw = 0;

    const upPressed = this.keys.has('KeyW') || this.keys.has('ArrowUp');
    const downPressed = this.keys.has('KeyS') || this.keys.has('ArrowDown');
    const leftPressed = this.keys.has('KeyA') || this.keys.has('ArrowLeft');
    const rightPressed = this.keys.has('KeyD') || this.keys.has('ArrowRight');

    if (upPressed) keyPitch += 1;
    if (downPressed) keyPitch -= 1;
    if (rightPressed) keyRoll += 1;
    if (leftPressed) keyRoll -= 1;
    if (this.keys.has('KeyE')) keyYaw += 1;
    if (this.keys.has('KeyQ')) keyYaw -= 1;

    // 스로틀 키보드 증감 (Shift / Ctrl 또는 R / V)
    if (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.keys.has('Equal')) {
      this.setThrottle(this.throttle + dt * 0.55);
    }
    if (this.keys.has('ControlLeft') || this.keys.has('ControlRight') || this.keys.has('Minus')) {
      this.setThrottle(this.throttle - dt * 0.55);
    }

    // 조이스틱 입력: 위로 밀면 stickY < 0 -> 직관 모드에서 +pitch(상승)
    const stickPitch = -this.stickY;
    const stickRoll = this.stickX;

    let pitch = Math.max(-1, Math.min(1, keyPitch + stickPitch + (this.gyroEnabled ? this.gyroPitch : 0)));
    const roll = Math.max(-1, Math.min(1, keyRoll + stickRoll + (this.gyroEnabled ? this.gyroRoll : 0)));

    if (this.invertPitch) {
      pitch = -pitch;
    }

    const cannon = this.touchCannon || this.keys.has('Space');
    const missile = this.touchMissileQueued;
    this.touchMissileQueued = false;
    const boost = this.touchBoost || this.keys.has('KeyB');

    const hasManualSteering = Math.abs(pitch) > 0.08 || Math.abs(roll) > 0.08 || Math.abs(keyYaw) > 0.08;

    return {
      pitch,
      roll,
      yaw: keyYaw,
      throttle: this.throttle,
      boost,
      cannon,
      missile,
      hasManualSteering
    };
  }
}
