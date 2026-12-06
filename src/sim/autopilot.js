import * as THREE from 'three';
import { getSurfaceHeight } from './terrain.js';
import { clamp, getAircraftBasis } from './flightPhysics.js';

const _basisOut = {
  forward: new THREE.Vector3(),
  right: new THREE.Vector3(),
  up: new THREE.Vector3()
};

const PATROL_WAYPOINTS = Object.freeze([
  { x: 0, y: 240, z: -750 },
  { x: 1050, y: 310, z: -1250 },
  { x: 450, y: 380, z: -2050 },
  { x: -950, y: 340, z: -1550 },
  { x: -1350, y: 260, z: 120 },
  { x: -450, y: 210, z: 750 },
  { x: 650, y: 220, z: 580 }
]);

/**
 * 두 방위각(라디안) 사이의 최단 각도 차이를 [-PI, PI] 범위로 정규화한다.
 * 양수 = 목표가 오른쪽, 음수 = 목표가 왼쪽
 */
export function normalizeAngleDelta(angle) {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/**
 * 자유 비행 순찰 웨이포인트 반환 (시간 또는 위치 기반 순환)
 */
export function getPatrolWaypoint(position, currentIndex = 0) {
  const idx = ((currentIndex % PATROL_WAYPOINTS.length) + PATROL_WAYPOINTS.length) % PATROL_WAYPOINTS.length;
  const wp = PATROL_WAYPOINTS[idx];
  const dist = Math.hypot(wp.x - position.x, wp.z - position.z);
  const nextIndex = dist < 240 ? (idx + 1) % PATROL_WAYPOINTS.length : idx;
  return {
    waypoint: PATROL_WAYPOINTS[nextIndex],
    index: nextIndex
  };
}

/**
 * 자동 비행(Autopilot) 조종 입력을 계산한다.
 * @param {object} aircraft - flightPhysics 상태 객체
 * @param {object|null} target - { position: {x,y,z}, velocity?: {x,y,z}, type?: 'ring'|'enemy'|'waypoint' }
 * @param {object} options - { assistLevel?: string, patrolIndex?: number, lockProgress?: number }
 * @returns {{ pitch: number, roll: number, yaw: number, throttle: number, boost: boolean, autoFireCannon: boolean, autoFireMissile: boolean, patrolIndex: number, targetPosition: {x:number,y:number,z:number}, statusText: string }}
 */
export function computeAutopilotInput(aircraft, target, options = {}) {
  const assistLevel = options.assistLevel || 'easy';
  let patrolIndex = options.patrolIndex ?? 0;
  const lockProgress = options.lockProgress ?? 0;

  let goalX;
  let goalY;
  let goalZ;
  let targetType = 'waypoint';

  if (target && target.position && Number.isFinite(target.position.x)) {
    targetType = target.type || 'enemy';
    goalX = target.position.x;
    goalY = target.position.y;
    goalZ = target.position.z;

    // 이동하는 적기일 경우 가벼운 리드(선행 조준) 적용
    if (target.velocity && targetType === 'enemy') {
      const dist = Math.hypot(
        goalX - aircraft.position.x,
        goalY - aircraft.position.y,
        goalZ - aircraft.position.z
      );
      const leadTime = clamp(dist / Math.max(aircraft.speed * 1.4, 180), 0, 1.1);
      goalX += (target.velocity.x || 0) * leadTime;
      goalY += (target.velocity.y || 0) * leadTime;
      goalZ += (target.velocity.z || 0) * leadTime;
    }
  } else {
    const patrol = getPatrolWaypoint(aircraft.position, patrolIndex);
    patrolIndex = patrol.index;
    goalX = patrol.waypoint.x;
    goalY = patrol.waypoint.y;
    goalZ = patrol.waypoint.z;
    targetType = 'patrol';
  }

  const basis = getAircraftBasis(aircraft.quaternion, _basisOut);

  const dx = goalX - aircraft.position.x;
  const dz = goalZ - aircraft.position.z;
  const horizDist = Math.hypot(dx, dz);

  // 전방 지형 고도 검사하여 안전한 목표 고도 및 필요 상승각 확보 (산악 충돌 방지)
  const clearanceMargin = targetType === 'ring' ? 42 : 95;
  let maxTerrainAhead = getSurfaceHeight(aircraft.position.x, aircraft.position.z);
  let requiredTerrainPitch = -Math.PI / 2;
  const sampleDists = [120, 260, 440, 680, 960];
  const dirX = horizDist > 1 ? dx / horizDist : basis.forward.x;
  const dirZ = horizDist > 1 ? dz / horizDist : basis.forward.z;

  for (let i = 0; i < sampleDists.length; i++) {
    const d = sampleDists[i];
    const h1 = getSurfaceHeight(aircraft.position.x + basis.forward.x * d, aircraft.position.z + basis.forward.z * d);
    const h2 = getSurfaceHeight(aircraft.position.x + dirX * Math.min(d, horizDist), aircraft.position.z + dirZ * Math.min(d, horizDist));
    const peakH = Math.max(h1, h2);
    if (peakH > maxTerrainAhead) maxTerrainAhead = peakH;

    const neededAlt = peakH + clearanceMargin;
    if (neededAlt > aircraft.position.y) {
      const climbAngle = Math.atan2(neededAlt - aircraft.position.y, d);
      if (climbAngle > requiredTerrainPitch) {
        requiredTerrainPitch = climbAngle;
      }
    }
  }

  const safeMinAlt = maxTerrainAhead + clearanceMargin;
  const desiredAlt = clamp(Math.max(goalY, safeMinAlt), 55, 1900);

  // 목표 방위각과 현재 기체 방위각 차이 계산
  // headingRad: 0 = -Z(북), +PI/2 = +X(동)
  let yawError = 0;
  if (horizDist > 12) {
    const desiredHeading = Math.atan2(dx, -dz);
    yawError = normalizeAngleDelta(desiredHeading - basis.headingRad);
  }

  // 부드러운 뱅크-선회(Bank-to-Turn) 제어
  const maxBank = assistLevel === 'easy' ? 0.92 : 1.05;
  const desiredBank = clamp(yawError * 1.45, -maxBank, maxBank);
  const bankError = desiredBank - basis.bankRad;
  const rollCmd = clamp(bankError * 2.2, -1, 1);

  // 미세 방향 보정용 러더(Yaw)
  const yawCmd = clamp(yawError * 0.55, -0.45, 0.45);

  // 목표 고도까지 필요한 피치각과 전방 산악 회피 상승각 중 큰 값 선택
  const altDiff = desiredAlt - aircraft.position.y;
  const waypointPitch = Math.atan2(altDiff, Math.max(horizDist, 180));
  const desiredPitch = clamp(Math.max(waypointPitch, requiredTerrainPitch), -0.42, 0.65);
  // 선회 중 고도 유지 보정 (배면 상태에서는 정자세 회복 전까지 피치 반전 방지)
  const turnLiftComp = Math.abs(Math.sin(basis.bankRad)) * 0.08;
  const pitchError = desiredPitch + turnLiftComp - basis.pitchRad;
  const rawPitchCmd = clamp(pitchError * 2.5, -1, 1);
  const pitchCmd = basis.up.y < 0 ? -rawPitchCmd * 0.5 : rawPitchCmd;

  // 거리 및 정렬 상태에 따른 스로틀 자동 조절
  const totalDist = Math.hypot(dx, desiredAlt - aircraft.position.y, dz);
  let throttle = 0.65;
  let boost = false;

  if (totalDist > 1350 && Math.abs(yawError) < 0.35 && aircraft.boostEnergy > 45) {
    throttle = 0.95;
    boost = true;
  } else if (totalDist > 750) {
    throttle = 0.82;
  } else if (totalDist < 280) {
    throttle = 0.48;
  } else if (Math.abs(yawError) > 1.0) {
    // 급선회 시 속도를 약간 낮춰 선회 반경 축소
    throttle = 0.52;
  }

  // 지형 회피 급상승 시 출력 확보
  if (desiredAlt - aircraft.position.y > 70) {
    throttle = Math.max(throttle, 0.86);
  }

  // 자동 사격 서포트 판정 (쉬움/보통 모드 자동비행 중 적기 조준 정렬 시)
  let autoFireCannon = false;
  let autoFireMissile = false;
  if (targetType === 'enemy' && (assistLevel === 'easy' || assistLevel === 'medium')) {
    const absYaw = Math.abs(yawError);
    const absPitch = Math.abs(desiredPitch - basis.pitchRad);
    const cannonCone = assistLevel === 'easy' ? 0.14 : 0.1;
    const missileCone = assistLevel === 'easy' ? 0.25 : 0.18;
    if (totalDist < 720 && absYaw < cannonCone && absPitch < cannonCone) {
      autoFireCannon = true;
    }
    if (lockProgress >= 1.0 && totalDist < 1350 && absYaw < missileCone) {
      autoFireMissile = true;
    }
  }

  let statusText = '자동 순항 비행 중';
  if (targetType === 'ring') {
    statusText = '자동 비행: 스카이 링 유도 중';
  } else if (targetType === 'enemy') {
    statusText = lockProgress >= 1.0 ? '자동 비행: 목표 잠금 완료!' : '자동 비행: 적기 추적 중';
  }

  return {
    pitch: pitchCmd,
    roll: rollCmd,
    yaw: yawCmd,
    throttle,
    boost,
    autoFireCannon,
    autoFireMissile,
    patrolIndex,
    targetPosition: { x: goalX, y: desiredAlt, z: goalZ },
    statusText
  };
}
