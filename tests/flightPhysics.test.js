import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  createAircraftState,
  stepFlightPhysics,
  getAircraftBasis,
  FLIGHT_CONSTANTS
} from '../src/sim/flightPhysics.js';

describe('flightPhysics 6DOF simulation', () => {
  it('flies straight north (-Z) in level flight with neutral input', () => {
    const jet = createAircraftState();
    const startZ = jet.position.z;

    for (let i = 0; i < 60; i++) {
      stepFlightPhysics(jet, { pitch: 0, roll: 0, yaw: 0, throttle: 0.65, boost: false }, 1 / 60, 'easy', false);
    }

    expect(jet.position.z).toBeLessThan(startZ - 150);
    expect(Math.abs(jet.position.x)).toBeLessThan(2);
    expect(jet.alive).toBe(true);
  });

  it('climbs on positive pitch input and accelerates in a dive', () => {
    const climber = createAircraftState();
    const startAlt = climber.position.y;

    for (let i = 0; i < 90; i++) {
      stepFlightPhysics(climber, { pitch: 0.8, roll: 0, yaw: 0, throttle: 0.8, boost: false }, 1 / 60, 'medium', false);
    }
    expect(climber.position.y).toBeGreaterThan(startAlt + 60);
    expect(climber.telemetry.pitchDeg).toBeGreaterThan(10);

    const diver = createAircraftState({ position: new THREE.Vector3(0, 900, 0), speed: 150 });
    for (let i = 0; i < 90; i++) {
      stepFlightPhysics(diver, { pitch: -0.7, roll: 0, yaw: 0, throttle: 0.5, boost: false }, 1 / 60, 'medium', false);
    }
    expect(diver.position.y).toBeLessThan(850);
    expect(diver.speed).toBeGreaterThan(165);
  });

  it('performs a coordinated rightward turn when banked right', () => {
    const jet = createAircraftState();

    // 1초간 우측 롤 입력 -> 우회전(동쪽 +X 방향, 방위각 증가)
    for (let i = 0; i < 90; i++) {
      stepFlightPhysics(jet, { pitch: 0, roll: 0.85, yaw: 0, throttle: 0.7, boost: false }, 1 / 60, 'medium', false);
    }

    const basis = getAircraftBasis(jet.quaternion);
    expect(basis.headingDeg).toBeGreaterThan(15);
    expect(basis.headingDeg).toBeLessThan(180);
    expect(jet.position.x).toBeGreaterThan(10);
  });

  it('auto-levels wings in easy assist mode when controls are released', () => {
    const jet = createAircraftState();
    // 45도 우측 기울기 강제 설정
    jet.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 4);

    for (let i = 0; i < 180; i++) {
      stepFlightPhysics(jet, { pitch: 0, roll: 0, yaw: 0, throttle: 0.65, boost: false }, 1 / 60, 'easy', false);
    }

    expect(Math.abs(jet.telemetry.bankDeg)).toBeLessThan(8);
  });

  it('prevents ocean crash with GCAS enabled in easy mode', () => {
    const jet = createAircraftState({
      position: new THREE.Vector3(0, 110, 0),
      speed: 220
    });
    // 해수면을 향해 급강하 자세 설정
    jet.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -0.65);

    let gcasSeen = false;
    for (let i = 0; i < 240; i++) {
      stepFlightPhysics(jet, { pitch: -0.8, roll: 0, yaw: 0, throttle: 0.7, boost: false }, 1 / 60, 'easy', false);
      if (jet.warnings.gcasActive) gcasSeen = true;
    }

    expect(gcasSeen).toBe(true);
    expect(jet.alive).toBe(true);
    expect(jet.position.y).toBeGreaterThan(15);
  });

  it('allows fatal ground/sea collision in expert mode when GCAS is disabled', () => {
    const jet = createAircraftState({
      position: new THREE.Vector3(0, 70, 0),
      speed: 240
    });
    jet.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -0.8);

    for (let i = 0; i < 180; i++) {
      stepFlightPhysics(jet, { pitch: -0.5, roll: 0, yaw: 0, throttle: 0.8, boost: false }, 1 / 60, 'expert', false);
      if (!jet.alive) break;
    }

    expect(jet.alive).toBe(false);
    expect(jet.hp).toBe(0);
  });

  it('breaks Mach 1.0 under afterburner and triggers sonicBoomTriggered once', () => {
    const jet = createAircraftState({ speed: 295, boostEnergy: 100 });
    let boomCount = 0;

    for (let i = 0; i < 180; i++) {
      stepFlightPhysics(jet, { pitch: 0, roll: 0, yaw: 0, throttle: 1.0, boost: true }, 1 / 60, 'easy', false);
      if (jet.sonicBoomTriggered) boomCount += 1;
    }

    expect(jet.mach).toBeGreaterThanOrEqual(1.0);
    expect(boomCount).toBe(1);
    expect(jet.speed).toBeLessThanOrEqual(FLIGHT_CONSTANTS.MAX_AFTERBURNER_SPEED);
  });

  it('remains finite and NaN-free under extreme dt spikes and invalid inputs', () => {
    const jet = createAircraftState();
    stepFlightPhysics(jet, { pitch: NaN, roll: Infinity, yaw: -Infinity, throttle: NaN, boost: true }, 10.0, 'easy', false);
    stepFlightPhysics(jet, {}, 0, 'expert', false);

    expect(Number.isFinite(jet.position.x)).toBe(true);
    expect(Number.isFinite(jet.position.y)).toBe(true);
    expect(Number.isFinite(jet.position.z)).toBe(true);
    expect(Number.isFinite(jet.speed)).toBe(true);
    expect(Number.isFinite(jet.quaternion.w)).toBe(true);
  });

  it('recovers safely from inverted low-altitude flight under GCAS without pitching into the sea', () => {
    const jet = createAircraftState({
      position: new THREE.Vector3(0, 55, 0),
      speed: 220
    });
    // 180도 배면 상태 (뒤집힘)
    jet.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI);

    let minY = Infinity;
    for (let i = 0; i < 180; i++) {
      stepFlightPhysics(jet, { pitch: 0, roll: 0, yaw: 0, throttle: 0.7, boost: false }, 1 / 60, 'expert', true);
      if (jet.position.y < minY) minY = jet.position.y;
    }

    expect(jet.alive).toBe(true);
    expect(jet.hp).toBe(100);
    expect(minY).toBeGreaterThanOrEqual(50);
    expect(jet.position.y).toBeGreaterThan(100);
  });

  it('turns back smoothly when flying straight radially outside WORLD_RADIUS', () => {
    const jet = createAircraftState({
      position: new THREE.Vector3(0, 200, -4400),
      speed: 200
    });

    for (let i = 0; i < 360; i++) {
      stepFlightPhysics(jet, { pitch: 0, roll: 0, yaw: 0, throttle: 0.7, boost: false }, 1 / 60, 'easy', false);
    }

    expect(jet.telemetry.headingDeg).not.toBe(0);
    expect(Math.abs(jet.position.x)).toBeGreaterThan(80);
  });
});
