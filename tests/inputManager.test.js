import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { InputManager } from '../src/input/inputManager.js';

function createMockTarget() {
  const listeners = new Map();
  return {
    clientWidth: 120,
    style: { transform: '' },
    classList: {
      classes: new Set(),
      add(c) {
        this.classes.add(c);
      },
      remove(c) {
        this.classes.delete(c);
      }
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 120, height: 120 };
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatch(type, event = {}) {
      const arr = listeners.get(type) || [];
      for (const fn of arr) {
        fn({
          type,
          preventDefault() {},
          ...event
        });
      }
    }
  };
}

describe('InputManager robustness & mobile/keyboard edge cases', () => {
  let prevWindow;
  let mockWin;

  beforeEach(() => {
    prevWindow = globalThis.window;
    mockWin = createMockTarget();
    mockWin.innerWidth = 390;
    mockWin.innerHeight = 844;
    mockWin.screen = { orientation: { angle: 0 } };
    mockWin.DeviceOrientationEvent = function DeviceOrientationEvent() {};
    globalThis.window = mockWin;
  });

  afterEach(() => {
    globalThis.window = prevWindow;
  });

  it('enables gyro when requestPermission resolves to prompt (Chromium) or granted, and rejects only on denied', async () => {
    const mgr = new InputManager({});

    mockWin.DeviceOrientationEvent.requestPermission = vi.fn().mockResolvedValue('prompt');
    const r1 = await mgr.toggleGyro();
    expect(r1.enabled).toBe(true);
    expect(mgr.gyroEnabled).toBe(true);

    // Disable
    const rOff = await mgr.toggleGyro();
    expect(rOff.enabled).toBe(false);

    // Explicitly denied
    mockWin.DeviceOrientationEvent.requestPermission = vi.fn().mockResolvedValue('denied');
    const rDenied = await mgr.toggleGyro();
    expect(rDenied).toEqual({ enabled: false, reason: 'denied' });
    expect(mgr.gyroEnabled).toBe(false);
  });

  it('filters small gyro tremor with deadzone and recalibrates baseline on orientation change', async () => {
    const mgr = new InputManager({});
    const res = await mgr.toggleGyro();
    expect(res.enabled).toBe(true);

    // Initial baseline in portrait
    mockWin.dispatch('deviceorientation', { beta: 45, gamma: 0 });
    // Small 3-degree tremor should stay inside deadzone and NOT cancel autopilot
    mockWin.dispatch('deviceorientation', { beta: 48, gamma: 3 });
    const sTremor = mgr.sample(1 / 60);
    expect(sTremor.pitch).toBe(0);
    expect(sTremor.roll).toBe(0);
    expect(sTremor.hasManualSteering).toBe(false);

    // Deliberate 18-degree tilt should steer and trigger manual takeover
    mockWin.dispatch('deviceorientation', { beta: 63, gamma: 18 });
    const sTilt = mgr.sample(1 / 60);
    expect(sTilt.pitch).toBeGreaterThan(0.4);
    expect(sTilt.roll).toBeGreaterThan(0.4);
    expect(sTilt.hasManualSteering).toBe(true);

    // Rotate portrait -> landscape: same sensor values must recalibrate cleanly without a spike
    mockWin.innerWidth = 844;
    mockWin.innerHeight = 390;
    mockWin.screen.orientation.angle = 90;
    mockWin.dispatch('deviceorientation', { beta: 63, gamma: 18 });
    const sRotated = mgr.sample(1 / 60);
    expect(sRotated.pitch).toBe(0);
    expect(sRotated.roll).toBe(0);
  });

  it('resets virtual joystick cleanly when lostpointercapture fires without pointerup', () => {
    const joy = createMockTarget();
    const knob = createMockTarget();
    const mgr = new InputManager({ joystickZone: joy, joystickKnob: knob });

    joy.dispatch('pointerdown', { pointerId: 7, clientX: 60, clientY: 60 });
    joy.dispatch('pointermove', { pointerId: 7, clientX: 110, clientY: 60 });
    expect(mgr.stickX).toBeGreaterThan(0.8);

    joy.dispatch('lostpointercapture', { pointerId: 7 });
    expect(mgr.stickPointerId).toBeNull();
    expect(mgr.stickX).toBe(0);
    expect(mgr.stickY).toBe(0);
    expect(knob.style.transform).toBe('translate(0.0px, 0.0px)');
  });

  it('ignores Enter/KeyF flight inputs when not playing or inside a modal screen, and prevents default on Enter in flight', () => {
    const mgr = new InputManager({});
    let playing = false;
    mgr.callbacks.isPlaying = () => playing;

    // Not playing (paused/menu): Enter must NOT queue missile
    const modalBtn = { closest: (sel) => (sel === '.modal-screen:not(.hidden)' ? {} : null) };
    let prevented = false;
    mockWin.dispatch('keydown', {
      code: 'Enter',
      target: modalBtn,
      preventDefault() {
        prevented = true;
      }
    });
    expect(prevented).toBe(false);
    expect(mgr.sample(1 / 60).missile).toBe(false);

    // Playing outside modal: Enter queues missile AND prevents default button activation
    playing = true;
    const hudBtn = { closest: () => null };
    mockWin.dispatch('keydown', {
      code: 'Enter',
      target: hudBtn,
      preventDefault() {
        prevented = true;
      }
    });
    expect(prevented).toBe(true);
    expect(mgr.sample(1 / 60).missile).toBe(true);
  });
});
