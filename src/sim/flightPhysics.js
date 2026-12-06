import * as THREE from 'three';
import { getSurfaceHeight, WORLD_RADIUS } from './terrain.js';

export const ASSIST_PRESETS = Object.freeze({
  easy: {
    id: 'easy',
    label: '쉬움 (자동 서포트)',
    maxPitchRate: 1.35,
    maxRollRate: 2.15,
    maxYawRate: 0.95,
    autoLevelStrength: 2.4,
    maxBankLimit: 1.15, // 약 66도까지 안정 제한
    maxPitchLimit: 0.95, // 약 54도까지 제한
    gcasEnabled: true,
    stallProtection: true,
    bankTurnGain: 0.88,
    damageMultiplier: 0.65
  },
  medium: {
    id: 'medium',
    label: '보통 (보조 조종)',
    maxPitchRate: 1.65,
    maxRollRate: 2.65,
    maxYawRate: 1.05,
    autoLevelStrength: 1.1,
    maxBankLimit: 1.45,
    maxPitchLimit: 1.25,
    gcasEnabled: true,
    stallProtection: true,
    bankTurnGain: 0.92,
    damageMultiplier: 0.85
  },
  expert: {
    id: 'expert',
    label: '전문가 (수동 조종)',
    maxPitchRate: 2.05,
    maxRollRate: 3.35,
    maxYawRate: 1.2,
    autoLevelStrength: 0,
    maxBankLimit: Math.PI, // 풀 루프/배럴롤 허용
    maxPitchLimit: Math.PI,
    gcasEnabled: false,
    stallProtection: false,
    bankTurnGain: 0.95,
    damageMultiplier: 1.0
  }
});

export const FLIGHT_CONSTANTS = Object.freeze({
  MIN_SPEED: 78, // m/s (~280 km/h)
  STALL_SPEED: 92, // m/s (~331 km/h)
  CRUISE_SPEED: 195, // m/s (~702 km/h)
  MAX_MILITARY_SPEED: 305, // m/s (~1098 km/h)
  MAX_AFTERBURNER_SPEED: 430, // m/s (~1548 km/h, Mach 1.26)
  SPEED_OF_SOUND: 340.3, // m/s
  MAX_ALTITUDE: 2400, // m
  MIN_SAFE_CLEARANCE: 32, // m
  GCAS_TRIGGER_CLEARANCE: 75 // m
});

const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _worldUp = new THREE.Vector3(0, 1, 0);
const _qDelta = new THREE.Quaternion();
const _qWorldYaw = new THREE.Quaternion();
const _axisX = new THREE.Vector3(1, 0, 0);
const _axisY = new THREE.Vector3(0, 1, 0);
const _axisZ = new THREE.Vector3(0, 0, 1);

export function clamp(val, min, max) {
  if (!Number.isFinite(val)) return min;
  return val < min ? min : val > max ? max : val;
}

/**
 * 초기 전투기 비행 상태 생성 (항공모함 상공 북쪽 방향 출격)
 */
export function createAircraftState(overrides = {}) {
  return {
    position: new THREE.Vector3(0, 145, 290),
    quaternion: new THREE.Quaternion(), // 기본값: -Z(북쪽) 정면, 수평
    velocity: new THREE.Vector3(0, 0, -185),
    speed: 185, // m/s
    throttle: 0.62, // 0..1
    afterburner: false,
    boostEnergy: 100, // 0..100
    pitchRate: 0,
    rollRate: 0,
    yawRate: 0,
    gForce: 1.0,
    mach: 185 / FLIGHT_CONSTANTS.SPEED_OF_SOUND,
    wasSupersonic: false,
    sonicBoomTriggered: false,
    hp: 100,
    maxHp: 100,
    alive: true,
    // 현재 조종면 시각적 각도 (-1..1)
    controlSurface: {
      aileron: 0,
      elevator: 0,
      rudder: 0
    },
    // 경보 및 서포트 상태
    warnings: {
      gcasActive: false,
      lowAltitude: false,
      stall: false,
      outOfBounds: false,
      highG: false
    },
    // 텔레메트리 파생 값
    telemetry: {
      altitude: 145,
      agl: 145,
      speedKmh: Math.round(185 * 3.6),
      headingDeg: 0,
      pitchDeg: 0,
      bankDeg: 0,
      headingRad: 0,
      pitchRad: 0,
      bankRad: 0
    },
    ...overrides
  };
}

/**
 * 기체 쿼터니언으로부터 로컬 기저 벡터(전방, 우측, 상단)와 자세 각도(피치/뱅크/방위각)를 추출한다.
 */
export function getAircraftBasis(quaternion, out = {}) {
  const forward = (out.forward || new THREE.Vector3()).set(0, 0, -1).applyQuaternion(quaternion).normalize();
  const right = (out.right || new THREE.Vector3()).set(1, 0, 0).applyQuaternion(quaternion).normalize();
  const up = (out.up || new THREE.Vector3()).set(0, 1, 0).applyQuaternion(quaternion).normalize();

  const pitchRad = Math.asin(clamp(forward.y, -1, 1));
  const headingRad = Math.atan2(forward.x, -forward.z);
  const headingDeg = ((headingRad * 180) / Math.PI + 360) % 360;
  // 우측 날개가 아래로 기울면(right.y < 0) 양의 뱅크(우측 선회)
  const bankRad = Math.atan2(-right.y, up.y);

  return {
    forward,
    right,
    up,
    pitchRad,
    bankRad,
    headingRad,
    headingDeg
  };
}

/**
 * 지형 충돌 방지(GCAS) 전방 예측 검사.
 * 현재 위치 및 전방 1.4초, 2.8초 지점의 지면/해수면 높이를 검사하여 긴급 상승 필요도를 반환한다.
 */
export function evaluateGCAS(state, forward) {
  const speed = Math.max(state.speed, FLIGHT_CONSTANTS.MIN_SPEED);
  const lookTimes = [0, 1.2, 2.5];
  let worstDeficit = 0;

  for (let i = 0; i < lookTimes.length; i++) {
    const t = lookTimes[i];
    const px = state.position.x + forward.x * speed * t;
    const py = state.position.y + forward.y * speed * t;
    const pz = state.position.z + forward.z * speed * t;
    const surfH = getSurfaceHeight(px, pz);
    const requiredY = surfH + (t === 0 ? FLIGHT_CONSTANTS.MIN_SAFE_CLEARANCE + 24 : FLIGHT_CONSTANTS.GCAS_TRIGGER_CLEARANCE);
    const deficit = requiredY - py;
    if (deficit > worstDeficit) {
      worstDeficit = deficit;
    }
  }

  return {
    active: worstDeficit > 0,
    urgency: clamp(worstDeficit / 90, 0, 1)
  };
}

/**
 * 한 프레임의 전투기 물리 업데이트를 수행한다.
 * @param {object} state - createAircraftState()로 생성된 상태 객체 (in-place 갱신)
 * @param {object} input - { pitch: -1..1 (+기수상승), roll: -1..1 (+우측롤), yaw: -1..1 (+우측요), throttle: 0..1, boost: boolean }
 * @param {number} dt - 경과 시간(초)
 * @param {string} assistLevel - 'easy' | 'medium' | 'expert'
 * @param {boolean} autopilotActive - 풀 오토파일럿 활성 여부
 * @returns {object} 갱신된 state
 */
export function stepFlightPhysics(state, input, dt, assistLevel = 'easy', autopilotActive = false) {
  if (!state.alive) return state;

  // 비정상 프레임 델타 방어 (탭 전환 등)
  const safeDt = clamp(dt, 0.0001, 0.05);
  const preset = ASSIST_PRESETS[assistLevel] || ASSIST_PRESETS.easy;

  let pitchCmd = clamp(input.pitch ?? 0, -1, 1);
  let rollCmd = clamp(input.roll ?? 0, -1, 1);
  let yawCmd = clamp(input.yaw ?? 0, -1, 1);
  let targetThrottle = clamp(input.throttle ?? state.throttle, 0, 1);
  const wantsBoost = Boolean(input.boost);

  const basis = getAircraftBasis(state.quaternion, {
    forward: _forward,
    right: _right,
    up: _up
  });

  // 1. 지형 충돌 방지 (GCAS) 및 저고도 경보
  const surfaceHere = getSurfaceHeight(state.position.x, state.position.z);
  const agl = state.position.y - surfaceHere;
  const gcas = evaluateGCAS(state, basis.forward);

  state.warnings.lowAltitude = agl < 58;
  state.warnings.gcasActive = false;

  const gcasProtectionOn = preset.gcasEnabled || autopilotActive;
  if (gcasProtectionOn && gcas.active) {
    state.warnings.gcasActive = true;
    // 날개 수평 회복(배면 상태에서는 먼저 정자세 롤 회복 후 기수 상승!)
    const isInverted = basis.up.y < 0.25;
    if (isInverted) {
      const rollSign = basis.bankRad >= 0 ? -1 : 1;
      rollCmd = rollSign;
      // 뒤집힌 상태에서 양의 로컬 피치를 주면 지면으로 처박히므로 수평 회복 전까지 상승 피치 억제
      pitchCmd = basis.up.y < 0 ? -0.35 : 0;
    } else {
      const levelRoll = clamp(-basis.bankRad * 2.2, -1, 1);
      const pullUpPitch = clamp(0.55 + gcas.urgency * 0.45, 0.55, 1.0);
      rollCmd = rollCmd * (1 - Math.max(0.7, gcas.urgency)) + levelRoll * Math.max(0.7, gcas.urgency);
      pitchCmd = Math.max(pitchCmd, pullUpPitch);
    }
    targetThrottle = Math.max(targetThrottle, 0.82);
  }

  // 2. 고고도 상한선 부드러운 제어
  if (state.position.y > FLIGHT_CONSTANTS.MAX_ALTITUDE - 180) {
    const excess = clamp((state.position.y - (FLIGHT_CONSTANTS.MAX_ALTITUDE - 180)) / 180, 0, 1);
    if (basis.pitchRad > -0.05) {
      pitchCmd = Math.min(pitchCmd, -0.35 * excess);
    }
  }

  // 3. 자동 수평 유지(Auto-Level) — 초등학생/보조 모드에서 조종간을 놓으면 수평 안정화
  const stickIdleRoll = Math.abs(rollCmd) < 0.06;
  const stickIdlePitch = Math.abs(pitchCmd) < 0.06;
  if (!autopilotActive && preset.autoLevelStrength > 0) {
    if (stickIdleRoll) {
      rollCmd += clamp(-basis.bankRad * 0.75 * preset.autoLevelStrength, -0.65, 0.65);
    }
    if (stickIdlePitch && !state.warnings.gcasActive) {
      pitchCmd += clamp(-basis.pitchRad * 0.65 * preset.autoLevelStrength, -0.5, 0.5);
    }
  }

  // 4. Easy/Medium 자세각 소프트 리미트 (뒤집힘 방지)
  if (preset.maxBankLimit < Math.PI) {
    if (basis.bankRad > preset.maxBankLimit && rollCmd > 0) rollCmd = 0;
    if (basis.bankRad < -preset.maxBankLimit && rollCmd < 0) rollCmd = 0;
    // 혹시 초과했을 때 부드럽게 복귀
    if (Math.abs(basis.bankRad) > preset.maxBankLimit + 0.08) {
      rollCmd = clamp(-Math.sign(basis.bankRad) * 0.85, -1, 1);
    }
  }
  if (preset.maxPitchLimit < Math.PI) {
    if (basis.pitchRad > preset.maxPitchLimit && pitchCmd > 0) pitchCmd = 0;
    if (basis.pitchRad < -preset.maxPitchLimit && pitchCmd < 0) pitchCmd = 0;
  }

  // 5. 작전 반경 외곽 경보 및 자동 선회 유도
  const radialDist = Math.hypot(state.position.x, state.position.z);
  state.warnings.outOfBounds = radialDist > WORLD_RADIUS * 0.88;
  if (radialDist > WORLD_RADIUS) {
    // 중심을 향하는 벡터로 부드럽게 선회 유도 (정반대 탈출 시에도 강제 선회 보장)
    const toCenterX = -state.position.x / radialDist;
    const toCenterZ = -state.position.z / radialDist;
    const crossY = basis.forward.x * toCenterZ - basis.forward.z * toCenterX;
    const dotCenter = basis.forward.x * toCenterX + basis.forward.z * toCenterZ;
    // crossY > 0 -> 중심이 오른쪽, crossY < 0 -> 중심이 왼쪽
    let returnTurn;
    if (dotCenter < 0 && Math.abs(crossY) < 0.45) {
      returnTurn = (crossY >= 0 ? 1 : -1) * 0.9;
    } else {
      returnTurn = clamp(crossY * 1.5, -0.9, 0.9);
    }
    rollCmd = clamp(rollCmd * 0.25 + returnTurn * 0.85, -1, 1);
  }

  // 6. 스로틀, 애프터버너, 속도 및 중력/항력 계산
  if (wantsBoost && state.boostEnergy > 4) {
    state.afterburner = true;
    state.boostEnergy = Math.max(0, state.boostEnergy - 24 * safeDt);
    targetThrottle = 1.0;
  } else {
    state.afterburner = false;
    state.boostEnergy = Math.min(100, state.boostEnergy + 13 * safeDt);
  }

  // 실속 방지 (Easy / Medium / Autopilot)
  const stallGuard = preset.stallProtection || autopilotActive;
  if (stallGuard && state.speed < FLIGHT_CONSTANTS.STALL_SPEED + 15) {
    targetThrottle = Math.max(targetThrottle, 0.65);
  }

  state.throttle += (targetThrottle - state.throttle) * clamp(safeDt * 4.5, 0, 1);

  const maxSpeedForThrottle = state.afterburner
    ? FLIGHT_CONSTANTS.MAX_AFTERBURNER_SPEED
    : FLIGHT_CONSTANTS.MIN_SPEED +
      state.throttle * (FLIGHT_CONSTANTS.MAX_MILITARY_SPEED - FLIGHT_CONSTANTS.MIN_SPEED);

  // 상승 시 중력으로 감속, 강하 시 가속 (실제 비행기 감각)
  const gravityAccel = -basis.forward.y * 36;
  // 선회 시 유도 항력(G-load drag)
  const turnDrag = Math.abs(Math.sin(basis.bankRad)) * 12 + Math.abs(state.pitchRate) * 8;
  const thrustAccel = (maxSpeedForThrottle - state.speed) * (state.afterburner ? 1.55 : 0.92);

  state.speed += (thrustAccel + gravityAccel - turnDrag) * safeDt;
  const minAllowedSpeed = stallGuard ? FLIGHT_CONSTANTS.STALL_SPEED + 6 : FLIGHT_CONSTANTS.MIN_SPEED;
  state.speed = clamp(state.speed, minAllowedSpeed, FLIGHT_CONSTANTS.MAX_AFTERBURNER_SPEED);

  state.warnings.stall = !stallGuard && state.speed < FLIGHT_CONSTANTS.STALL_SPEED + 8;

  // 7. 각속도 스무딩 및 쿼터니언 회전 적용
  // 공기 밀도/속도에 따른 조종면 응답성 (너무 느리면 묵직, 적당히 빠르면 민첩)
  const aeroAuthority = clamp((state.speed - 55) / 140, 0.55, 1.15);

  const desiredPitchRate = pitchCmd * preset.maxPitchRate * aeroAuthority;
  const desiredRollRate = rollCmd * preset.maxRollRate * aeroAuthority;
  const desiredYawRate = yawCmd * preset.maxYawRate * aeroAuthority;

  const rateBlend = clamp(safeDt * 8.5, 0, 1);
  state.pitchRate += (desiredPitchRate - state.pitchRate) * rateBlend;
  state.rollRate += (desiredRollRate - state.rollRate) * rateBlend;
  state.yawRate += (desiredYawRate - state.yawRate) * rateBlend;

  // 실속 시 기수가 아래로 처지는 효과 (Expert 모드)
  let stallNoseDrop = 0;
  if (state.warnings.stall) {
    stallNoseDrop = -0.35;
  }

  // 로컬 회전 (Pitch: +X, Roll: -Z, Yaw: -Y)
  _qDelta.setFromAxisAngle(_axisX, (state.pitchRate + stallNoseDrop) * safeDt);
  state.quaternion.multiply(_qDelta);

  _qDelta.setFromAxisAngle(_axisZ, -state.rollRate * safeDt);
  state.quaternion.multiply(_qDelta);

  _qDelta.setFromAxisAngle(_axisY, -state.yawRate * safeDt);
  state.quaternion.multiply(_qDelta);

  // 뱅크 연동 선회 (Coordinated Bank Turn): 날개를 기울이면 수평으로 부드럽게 선회!
  // 양의 bankRad(우측 날개 하강) -> 월드 +Y 축 기준 음의 각도로 우회전
  const bankTurnRate = Math.sin(basis.bankRad) * preset.bankTurnGain * clamp(190 / Math.max(state.speed, 110), 0.55, 1.15);
  if (Math.abs(bankTurnRate) > 0.0001) {
    _qWorldYaw.setFromAxisAngle(_worldUp, -bankTurnRate * safeDt);
    state.quaternion.premultiply(_qWorldYaw);
  }

  state.quaternion.normalize();

  // 8. 위치 및 속도 벡터 갱신
  const newBasis = getAircraftBasis(state.quaternion, {
    forward: _forward,
    right: _right,
    up: _up
  });

  state.velocity.copy(newBasis.forward).multiplyScalar(state.speed);
  state.position.addScaledVector(state.velocity, safeDt);

  // 고도 상한 클램프
  if (state.position.y > FLIGHT_CONSTANTS.MAX_ALTITUDE) {
    state.position.y = FLIGHT_CONSTANTS.MAX_ALTITUDE;
  }

  // 9. 지면/해수면 충돌 판정
  const newSurfaceH = getSurfaceHeight(state.position.x, state.position.z);
  const newAgl = state.position.y - newSurfaceH;
  if (newAgl < 7) {
    if (gcasProtectionOn) {
      // 서포트 모드: 추락 대신 안전 바운스 상승 + 약간의 경고 데미지
      state.position.y = newSurfaceH + 22;
      // 기수를 수평 이상으로 즉시 보정
      if (newBasis.pitchRad < 0.15) {
        _qDelta.setFromAxisAngle(_axisX, (0.25 - newBasis.pitchRad) * 0.7);
        state.quaternion.multiply(_qDelta).normalize();
      }
      state.hp = Math.max(15, state.hp - 6 * preset.damageMultiplier);
      state.warnings.gcasActive = true;
    } else {
      // 전문가 모드: 치명적 충돌
      state.position.y = newSurfaceH + 4;
      state.hp = 0;
      state.alive = false;
    }
  }

  // 10. 마하, G-Force, 음속 돌파(Sonic Boom), 조종면 애니메이션 값 갱신
  state.mach = state.speed / FLIGHT_CONSTANTS.SPEED_OF_SOUND;
  const isSupersonic = state.mach >= 1.0;
  state.sonicBoomTriggered = !state.wasSupersonic && isSupersonic;
  state.wasSupersonic = isSupersonic;

  const pitchG = (state.pitchRate * state.speed) / 9.81;
  const turnG = Math.abs(bankTurnRate * state.speed) / 9.81;
  const rawG = clamp(1.0 + pitchG * 0.45 + turnG * 0.55, -2.5, 9.0);
  state.gForce += (rawG - state.gForce) * clamp(safeDt * 6, 0, 1);
  state.warnings.highG = state.gForce > 6.2;

  state.controlSurface.aileron = clamp(rollCmd, -1, 1);
  state.controlSurface.elevator = clamp(pitchCmd, -1, 1);
  state.controlSurface.rudder = clamp(yawCmd, -1, 1);

  const finalBasis = getAircraftBasis(state.quaternion, {
    forward: _forward,
    right: _right,
    up: _up
  });

  state.telemetry.altitude = Math.round(state.position.y);
  state.telemetry.agl = Math.max(0, Math.round(state.position.y - getSurfaceHeight(state.position.x, state.position.z)));
  state.telemetry.speedKmh = Math.round(state.speed * 3.6);
  state.telemetry.headingDeg = Math.round(finalBasis.headingDeg) % 360;
  state.telemetry.pitchDeg = Math.round((finalBasis.pitchRad * 180) / Math.PI);
  state.telemetry.bankDeg = Math.round((finalBasis.bankRad * 180) / Math.PI);
  state.telemetry.headingRad = finalBasis.headingRad;
  state.telemetry.pitchRad = finalBasis.pitchRad;
  state.telemetry.bankRad = finalBasis.bankRad;

  return state;
}
