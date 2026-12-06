import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { createAircraftState, stepFlightPhysics } from '../src/sim/flightPhysics.js';
import { computeAutopilotInput, normalizeAngleDelta } from '../src/sim/autopilot.js';
import { createCombatState, stepCombat, getActiveObjectiveTarget } from '../src/sim/combat.js';
import { ISLANDS, getTerrainHeight } from '../src/sim/terrain.js';

describe('autopilot controller', () => {
  it('normalizes angle deltas cleanly into [-PI, PI]', () => {
    expect(normalizeAngleDelta(Math.PI * 1.5)).toBeCloseTo(-Math.PI * 0.5, 5);
    expect(normalizeAngleDelta(-Math.PI * 1.5)).toBeCloseTo(Math.PI * 0.5, 5);
    expect(normalizeAngleDelta(0)).toBe(0);
  });

  it('guides the aircraft smoothly to an off-axis sky ring and reaches it', () => {
    const jet = createAircraftState({ position: new THREE.Vector3(0, 160, 200) });
    const ringTarget = {
      type: 'ring',
      position: new THREE.Vector3(520, 230, -520),
      velocity: null
    };

    let minDist = Infinity;
    for (let i = 0; i < 600; i++) {
      const ap = computeAutopilotInput(jet, ringTarget, { assistLevel: 'easy' });
      stepFlightPhysics(jet, ap, 1 / 60, 'easy', true);
      const d = jet.position.distanceTo(ringTarget.position);
      if (d < minDist) minDist = d;
      if (d < 44) break;
    }

    expect(jet.alive).toBe(true);
    expect(minDist).toBeLessThan(48);
  });

  it('climbs over the tallest volcanic mountain peak safely without crashing', () => {
    const peakIsland = ISLANDS[2]; // 북방 설산열도 (peak ~410m)
    // 산 바로 남쪽 저고도에서 산 정상을 가로질러 북쪽 목표로 자동비행
    const jet = createAircraftState({
      position: new THREE.Vector3(peakIsland.x, 140, peakIsland.z + 900)
    });
    const behindMountain = {
      type: 'waypoint',
      position: new THREE.Vector3(peakIsland.x, 150, peakIsland.z - 900)
    };

    for (let i = 0; i < 720; i++) {
      const ap = computeAutopilotInput(jet, behindMountain, { assistLevel: 'easy' });
      stepFlightPhysics(jet, ap, 1 / 60, 'easy', true);
      const groundH = getTerrainHeight(jet.position.x, jet.position.z);
      expect(jet.position.y).toBeGreaterThan(groundH + 15);
    }

    expect(jet.alive).toBe(true);
  });

  it('handles edge cases: null target, coincident target, and target directly behind', () => {
    const jet = createAircraftState({ position: new THREE.Vector3(100, 200, 100) });

    const patrolCmd = computeAutopilotInput(jet, null, { patrolIndex: 0 });
    expect(Number.isFinite(patrolCmd.pitch)).toBe(true);
    expect(Number.isFinite(patrolCmd.roll)).toBe(true);

    const zeroDistCmd = computeAutopilotInput(jet, { position: jet.position.clone(), type: 'ring' });
    expect(Number.isFinite(zeroDistCmd.pitch)).toBe(true);
    expect(Number.isFinite(zeroDistCmd.roll)).toBe(true);

    const behindCmd = computeAutopilotInput(jet, {
      position: new THREE.Vector3(100, 200, 900),
      type: 'enemy'
    });
    expect(Math.abs(behindCmd.roll)).toBeGreaterThan(0.5);
  });

  it('completes Stages 1 through 4 autonomously in easy mode and engages targets in medium mode', () => {
    // Easy mode full 4-stage playthrough
    const jet = createAircraftState();
    const combat = createCombatState('mission');
    let patrolIndex = 0;
    for (let i = 0; i < 60 * 180; i++) {
      if (!jet.alive || combat.stage >= 5) break;
      const target = getActiveObjectiveTarget(combat, jet.position);
      const ap = computeAutopilotInput(jet, target, {
        assistLevel: 'easy',
        patrolIndex,
        lockProgress: combat.lockProgress
      });
      patrolIndex = ap.patrolIndex;
      stepFlightPhysics(jet, ap, 1 / 60, 'easy', true);
      stepCombat(combat, jet, 1 / 60, 'easy', { cannon: ap.autoFireCannon, missile: ap.autoFireMissile });
    }
    expect(jet.alive).toBe(true);
    expect(combat.stage).toBeGreaterThanOrEqual(5);
    expect(combat.kills).toBeGreaterThanOrEqual(13);

    // Medium mode autopilot also clears Stage 2 drones
    const medJet = createAircraftState();
    const medCombat = createCombatState('mission');
    for (let i = 0; i < 60 * 90; i++) {
      if (!medJet.alive || medCombat.stage >= 3) break;
      const target = getActiveObjectiveTarget(medCombat, medJet.position);
      const ap = computeAutopilotInput(medJet, target, {
        assistLevel: 'medium',
        lockProgress: medCombat.lockProgress
      });
      stepFlightPhysics(medJet, ap, 1 / 60, 'medium', true);
      stepCombat(medCombat, medJet, 1 / 60, 'medium', { cannon: ap.autoFireCannon, missile: ap.autoFireMissile });
    }
    expect(medJet.alive).toBe(true);
    expect(medCombat.stage).toBeGreaterThanOrEqual(3);
  });
});
