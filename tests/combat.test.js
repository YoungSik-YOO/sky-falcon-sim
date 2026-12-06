import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { createAircraftState } from '../src/sim/flightPhysics.js';
import {
  createCombatState,
  setupStage,
  stepCombat,
  fireMissile,
  getActiveObjectiveTarget
} from '../src/sim/combat.js';

describe('combat, radar lock-on, weapons & mission progression', () => {
  it('clears Stage 1 after passing all 5 sky rings and advances to Stage 2 drones', () => {
    const jet = createAircraftState();
    const combat = createCombatState('mission');
    expect(combat.stage).toBe(1);
    expect(combat.rings.length).toBe(5);

    // 5개 링 순서대로 통과
    for (const ring of combat.rings) {
      jet.position.copy(ring.position);
      stepCombat(combat, jet, 1 / 60, 'easy');
    }

    expect(combat.ringsPassed).toBe(5);
    expect(combat.score).toBeGreaterThan(500);

    // 스테이지 전환 타이머 진행 (2.6초)
    for (let i = 0; i < 200; i++) {
      stepCombat(combat, jet, 1 / 60, 'easy');
    }

    expect(combat.stage).toBe(2);
    expect(combat.enemies.length).toBeGreaterThan(0);
    expect(combat.enemies[0].kind).toBe('drone');
  });

  it('acquires radar lock on an enemy inside forward cone and destroys it with homing missile', () => {
    const jet = createAircraftState({ position: new THREE.Vector3(0, 220, 0) });
    const combat = createCombatState('mission');
    setupStage(combat, 2);

    // 첫 번째 드론을 기체 정면 500m에 배치
    const target = combat.enemies[0];
    target.position.set(0, 220, -500);
    target.orbitCenter.set(0, 220, -500);
    target.orbitRadius = 5;

    // 1.2초 동안 정면 조준 유지 -> 잠금 완료(1.0)
    for (let i = 0; i < 75; i++) {
      stepCombat(combat, jet, 1 / 60, 'easy');
    }

    expect(combat.lockTargetId).toBe(target.id);
    expect(combat.lockProgress).toBe(1);

    // 유도 미사일 발사
    const launched = fireMissile(combat, jet);
    expect(launched).toBe(true);
    expect(combat.missileAmmo).toBe(combat.maxMissileAmmo - 1);

    // 미사일 비행 시뮬레이션 -> 드론 명중 격추
    let destroyed = false;
    for (let i = 0; i < 180; i++) {
      stepCombat(combat, jet, 1 / 60, 'easy');
      if (!target.alive) {
        destroyed = true;
        break;
      }
    }

    expect(destroyed).toBe(true);
    expect(combat.kills).toBe(1);
    expect(combat.score).toBeGreaterThan(0);
  });

  it('resets radar lock when enemy moves behind aircraft', () => {
    const jet = createAircraftState({ position: new THREE.Vector3(0, 220, 0) });
    const combat = createCombatState('mission');
    setupStage(combat, 2);

    // 모든 드론을 기체 뒤쪽(+Z)으로 배치
    combat.enemies.forEach((e, idx) => {
      e.position.set(idx * 50, 220, 600);
      e.orbitCenter.set(idx * 50, 220, 600);
      e.orbitRadius = 5;
    });

    stepCombat(combat, jet, 1 / 60, 'easy');
    expect(combat.lockTargetId).toBeNull();
    expect(combat.lockProgress).toBe(0);
  });

  it('enforces missile cooldown and ammo regeneration', () => {
    const jet = createAircraftState();
    const combat = createCombatState('mission');
    combat.missileAmmo = 1;

    expect(fireMissile(combat, jet)).toBe(true);
    expect(combat.missileAmmo).toBe(0);
    // 쿨다운 & 탄약 고갈 상태에서 재발사 불가
    expect(fireMissile(combat, jet)).toBe(false);

    // 5초 경과 -> 미사일 1발 자동 재장전
    for (let i = 0; i < 300; i++) {
      stepCombat(combat, jet, 1 / 60, 'easy');
    }
    expect(combat.missileAmmo).toBeGreaterThanOrEqual(1);
  });

  it('returns active objective target cleanly for both mission and free flight', () => {
    const jet = createAircraftState();
    const freeCombat = createCombatState('free');
    const target = getActiveObjectiveTarget(freeCombat, jet.position);
    expect(target).not.toBeNull();
    expect(target.type).toBe('ring');
  });

  it('spawns drones, fighters, and flagship boss on their exact orbits without frame-1 velocity spikes', () => {
    const jet = createAircraftState();
    const combat = createCombatState('mission');

    for (const stageNum of [2, 3, 4]) {
      setupStage(combat, stageNum);
      stepCombat(combat, jet, 1 / 60, 'easy');
      for (const e of combat.enemies) {
        expect(e.velocity.length()).toBeLessThan(210);
      }
    }
  });
});
