import * as THREE from 'three';
import { getSurfaceHeight } from './terrain.js';
import { clamp, getAircraftBasis } from './flightPhysics.js';

export const STAGE_DEFS = Object.freeze([
  {
    stage: 1,
    title: '1단계: 스카이 링 비행 훈련',
    subtitle: '하늘에 떠 있는 빛나는 링 5개를 통과하세요!',
    type: 'rings',
    count: 5
  },
  {
    stage: 2,
    title: '2단계: 정찰 드론 요격',
    subtitle: '적 정찰 드론 4대를 미사일이나 기관포로 격추하세요!',
    type: 'drones',
    count: 4
  },
  {
    stage: 3,
    title: '3단계: 에이스 편대 공중전',
    subtitle: '고속 적 전투기 5대를 모두 요격하세요!',
    type: 'fighters',
    count: 5
  },
  {
    stage: 4,
    title: '4단계: 공중 기함 방어전',
    subtitle: '대형 공중 지휘함과 호위 편대를 격파하세요!',
    type: 'boss',
    count: 4
  }
]);

const _tmpVec = new THREE.Vector3();
const _tmpDir = new THREE.Vector3();
const _basisOut = {
  forward: new THREE.Vector3(),
  right: new THREE.Vector3(),
  up: new THREE.Vector3()
};

let _nextEntityId = 1;
function genId(prefix) {
  return `${prefix}_${_nextEntityId++}`;
}

export function createCombatState(mode = 'mission') {
  const state = {
    mode, // 'mission' | 'free'
    stage: 1,
    stageTitle: mode === 'free' ? '자유 비행 모드' : STAGE_DEFS[0].title,
    stageSubtitle: mode === 'free' ? '푸른 바다와 화산섬 상공을 자유롭게 누비세요!' : STAGE_DEFS[0].subtitle,
    score: 0,
    combo: 0,
    comboTimer: 0,
    kills: 0,
    ringsPassed: 0,
    stageTransitionTimer: 0,
    rings: [],
    enemies: [],
    projectiles: [],
    enemyProjectiles: [],
    missiles: [],
    cannonCooldown: 0,
    missileCooldown: 0,
    missileAmmo: 12,
    maxMissileAmmo: 12,
    missileRegenTimer: 0,
    lockTargetId: null,
    lockProgress: 0, // 0..1
    wasLocked: false,
    events: []
  };

  if (mode === 'free') {
    spawnFreeFlightRings(state);
  } else {
    setupStage(state, 1);
  }
  return state;
}

function safeAlt(x, z, desiredY) {
  return Math.max(desiredY, getSurfaceHeight(x, z) + 85);
}

export function spawnFreeFlightRings(state) {
  state.rings = [];
  const coords = [
    [0, 165, -260],
    [220, 210, -780],
    [680, 260, -1250],
    [180, 320, -1820],
    [-680, 290, -1480],
    [-980, 240, -520],
    [-460, 195, 220],
    [420, 185, 360]
  ];
  coords.forEach(([x, y, z], idx) => {
    state.rings.push({
      id: genId('ring'),
      order: idx,
      position: new THREE.Vector3(x, safeAlt(x, z, y), z),
      radius: 42,
      passed: false,
      repeatable: true,
      cooldown: 0
    });
  });
}

export function setupStage(state, stageNum) {
  state.stage = stageNum;
  state.rings = [];
  state.enemies = [];
  state.projectiles = [];
  state.enemyProjectiles = [];
  state.missiles = [];
  state.lockTargetId = null;
  state.lockProgress = 0;
  state.wasLocked = false;
  state.missileAmmo = state.maxMissileAmmo;

  const defIndex = Math.min(stageNum - 1, STAGE_DEFS.length - 1);
  const baseDef = STAGE_DEFS[defIndex];
  const waveExtra = Math.max(0, stageNum - STAGE_DEFS.length);

  state.stageTitle = waveExtra > 0 ? `${stageNum}단계: 에이스 웨이브 +${waveExtra}` : baseDef.title;
  state.stageSubtitle = baseDef.subtitle;

  if (baseDef.type === 'rings') {
    const path = [
      [0, 155, -240],
      [140, 185, -680],
      [420, 230, -1120],
      [120, 275, -1580],
      [-340, 240, -1880]
    ];
    path.forEach(([x, y, z], idx) => {
      state.rings.push({
        id: genId('ring'),
        order: idx,
        position: new THREE.Vector3(x, safeAlt(x, z, y), z),
        radius: 44,
        passed: false,
        repeatable: false,
        cooldown: 0
      });
    });
  } else if (baseDef.type === 'drones') {
    const count = baseDef.count;
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + 0.4;
      const orbitCenterX = Math.cos(angle) * (360 + (i % 2) * 140);
      const orbitCenterZ = -900 + Math.sin(angle) * (360 + (i % 2) * 140);
      const orbitRadius = 340 + i * 45;
      const orbitSpeed = (i % 2 === 0 ? 1 : -1) * 0.24;
      const sx = orbitCenterX + Math.cos(angle) * orbitRadius;
      const sz = orbitCenterZ + Math.sin(angle) * orbitRadius;
      const baseAlt = 210 + i * 35;
      const sy = safeAlt(sx, sz, baseAlt + Math.sin(angle * 2.1) * 55);
      // 초기 궤도 접선 속도 설정 (스폰 첫 프레임 속도 폭주 방지)
      const vx = -Math.sin(angle) * orbitRadius * orbitSpeed;
      const vz = Math.cos(angle) * orbitRadius * orbitSpeed;
      state.enemies.push({
        id: genId('drone'),
        kind: 'drone',
        name: `정찰 드론 #${i + 1}`,
        position: new THREE.Vector3(sx, sy, sz),
        velocity: new THREE.Vector3(vx, 0, vz),
        orbitCenter: new THREE.Vector3(orbitCenterX, baseAlt, orbitCenterZ),
        orbitRadius,
        orbitAngle: angle,
        orbitSpeed,
        speed: Math.round(Math.abs(orbitRadius * orbitSpeed)),
        hp: 45,
        maxHp: 45,
        hitRadius: 22,
        fireCooldown: 99, // 드론은 사격 없음 (입문자 친화)
        canFire: false,
        points: 200,
        alive: true
      });
    }
  } else if (baseDef.type === 'fighters') {
    const count = baseDef.count + waveExtra;
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2;
      const orbitCenterX = 0;
      const orbitCenterZ = -1050;
      const orbitRadius = 640 + i * 85;
      const orbitSpeed = (i % 2 === 0 ? 1 : -1) * 0.21;
      const sx = orbitCenterX + Math.cos(angle) * orbitRadius;
      const sz = orbitCenterZ + Math.sin(angle) * orbitRadius;
      const baseAlt = 260 + (i % 3) * 70;
      const sy = safeAlt(sx, sz, baseAlt + Math.sin(angle * 2.1) * 55);
      const vx = -Math.sin(angle) * orbitRadius * orbitSpeed;
      const vz = Math.cos(angle) * orbitRadius * orbitSpeed;
      state.enemies.push({
        id: genId('fighter'),
        kind: 'fighter',
        name: `적 전투기 #${i + 1}`,
        position: new THREE.Vector3(sx, sy, sz),
        velocity: new THREE.Vector3(vx, 0, vz),
        orbitCenter: new THREE.Vector3(orbitCenterX, baseAlt, orbitCenterZ),
        orbitRadius,
        orbitAngle: angle,
        orbitSpeed,
        speed: Math.round(Math.abs(orbitRadius * orbitSpeed)),
        hp: 75,
        maxHp: 75,
        hitRadius: 24,
        fireCooldown: 2.5 + i * 0.9,
        canFire: true,
        points: 350,
        alive: true
      });
    }
  } else {
    // Boss flagship + escorts
    const bossCenterX = 0;
    const bossCenterZ = -1350;
    const bossRadius = 520;
    const bossAngle = -Math.PI * 0.5;
    const bossOrbitSpeed = 0.11;
    const bossX = bossCenterX + Math.cos(bossAngle) * bossRadius;
    const bossZ = bossCenterZ + Math.sin(bossAngle) * bossRadius;
    const bossBaseAlt = 380;
    const bossY = safeAlt(bossX, bossZ, bossBaseAlt + Math.sin(bossAngle * 2.1) * 18);
    state.enemies.push({
      id: genId('boss'),
      kind: 'flagship',
      name: '공중 지휘함 발키리',
      position: new THREE.Vector3(bossX, bossY, bossZ),
      velocity: new THREE.Vector3(
        -Math.sin(bossAngle) * bossRadius * bossOrbitSpeed,
        0,
        Math.cos(bossAngle) * bossRadius * bossOrbitSpeed
      ),
      orbitCenter: new THREE.Vector3(bossCenterX, bossBaseAlt, bossCenterZ),
      orbitRadius: bossRadius,
      orbitAngle: bossAngle,
      orbitSpeed: bossOrbitSpeed,
      speed: Math.round(Math.abs(bossRadius * bossOrbitSpeed)),
      hp: 260 + waveExtra * 60,
      maxHp: 260 + waveExtra * 60,
      hitRadius: 46,
      fireCooldown: 2.4,
      canFire: true,
      points: 1200,
      alive: true
    });

    const escorts = 3 + waveExtra;
    for (let i = 0; i < escorts; i++) {
      const angle = (i / escorts) * Math.PI * 2 + 0.5;
      const orbitRadius = 720 + i * 65;
      const orbitSpeed = (i % 2 === 0 ? 1 : -1) * 0.2;
      const ex = Math.cos(angle) * orbitRadius;
      const ez = -1350 + Math.sin(angle) * orbitRadius;
      const baseAlt = 320 + i * 40;
      const ey = safeAlt(ex, ez, baseAlt + Math.sin(angle * 2.1) * 55);
      state.enemies.push({
        id: genId('escort'),
        kind: 'fighter',
        name: `호위 전투기 #${i + 1}`,
        position: new THREE.Vector3(ex, ey, ez),
        velocity: new THREE.Vector3(
          -Math.sin(angle) * orbitRadius * orbitSpeed,
          0,
          Math.cos(angle) * orbitRadius * orbitSpeed
        ),
        orbitCenter: new THREE.Vector3(0, baseAlt, -1350),
        orbitRadius,
        orbitAngle: angle,
        orbitSpeed,
        speed: Math.round(Math.abs(orbitRadius * orbitSpeed)),
        hp: 80,
        maxHp: 80,
        hitRadius: 24,
        fireCooldown: 2.8 + i * 0.8,
        canFire: true,
        points: 400,
        alive: true
      });
    }
  }
}

/**
 * 현재 미션의 최우선 유도 목표(링 또는 가장 가까운 적기)를 반환한다.
 */
export function getActiveObjectiveTarget(combat, aircraftPos) {
  // 1) 미통과 링 우선 (순서대로)
  for (let i = 0; i < combat.rings.length; i++) {
    const r = combat.rings[i];
    if (!r.passed && r.cooldown <= 0) {
      return {
        id: r.id,
        type: 'ring',
        name: `스카이 링 #${r.order + 1}`,
        position: r.position,
        velocity: null
      };
    }
  }

  // 2) 살아있는 적기 중 가장 가까운 대상 (잠금 중인 대상 우선)
  if (combat.lockTargetId) {
    const locked = combat.enemies.find((e) => e.alive && e.id === combat.lockTargetId);
    if (locked) {
      return {
        id: locked.id,
        type: 'enemy',
        name: locked.name,
        position: locked.position,
        velocity: locked.velocity,
        kind: locked.kind,
        hp: locked.hp,
        maxHp: locked.maxHp
      };
    }
  }

  let best = null;
  let bestDistSq = Infinity;
  for (let i = 0; i < combat.enemies.length; i++) {
    const e = combat.enemies[i];
    if (!e.alive) continue;
    const dSq = e.position.distanceToSquared(aircraftPos);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      best = e;
    }
  }

  if (best) {
    return {
      id: best.id,
      type: 'enemy',
      name: best.name,
      position: best.position,
      velocity: best.velocity,
      kind: best.kind,
      hp: best.hp,
      maxHp: best.maxHp
    };
  }

  return null;
}

/**
 * 발칸 기관포 발사
 */
export function fireCannon(combat, aircraft) {
  if (!aircraft.alive || combat.cannonCooldown > 0) return false;

  const basis = getAircraftBasis(aircraft.quaternion, _basisOut);
  const speed = aircraft.speed + 560;

  // 양쪽 날개 하부에서 교차 발사
  const side = (combat.projectiles.length % 2 === 0 ? 1 : -1) * 3.4;
  const origin = aircraft.position
    .clone()
    .addScaledVector(basis.forward, 8)
    .addScaledVector(basis.right, side)
    .addScaledVector(basis.up, -1.2);

  combat.projectiles.push({
    id: genId('bolt'),
    position: origin,
    velocity: basis.forward.clone().multiplyScalar(speed),
    life: 1.65,
    damage: 16
  });

  combat.cannonCooldown = 0.085;
  combat.events.push({ type: 'cannon_fired' });
  return true;
}

/**
 * 유도 미사일 발사 (잠금 완료 시 자동 유도, 미잠금 시 전방 직진 발사)
 */
export function fireMissile(combat, aircraft) {
  if (!aircraft.alive || combat.missileCooldown > 0 || combat.missileAmmo <= 0) return false;

  const basis = getAircraftBasis(aircraft.quaternion, _basisOut);
  const side = (combat.missileAmmo % 2 === 0 ? 1 : -1) * 4.2;
  const origin = aircraft.position
    .clone()
    .addScaledVector(basis.forward, 4)
    .addScaledVector(basis.right, side)
    .addScaledVector(basis.up, -1.8);

  const lockedTarget =
    combat.lockProgress >= 0.75 && combat.lockTargetId
      ? combat.enemies.find((e) => e.alive && e.id === combat.lockTargetId)
      : null;

  const speed = Math.max(aircraft.speed + 260, 420);
  combat.missiles.push({
    id: genId('msl'),
    position: origin,
    velocity: basis.forward.clone().multiplyScalar(speed),
    speed,
    targetId: lockedTarget ? lockedTarget.id : null,
    life: 6.2,
    damage: 68
  });

  combat.missileAmmo -= 1;
  combat.missileCooldown = 0.72;
  combat.events.push({ type: 'missile_fired', locked: Boolean(lockedTarget) });
  return true;
}

/**
 * 레이더 미사일 잠금(Lock-on) 갱신
 */
function updateTargetLock(combat, aircraft, dt, assistLevel) {
  const basis = getAircraftBasis(aircraft.quaternion, _basisOut);
  const maxLockRange = assistLevel === 'easy' ? 1850 : 1550;
  const maxConeCos = Math.cos(assistLevel === 'easy' ? 0.44 : 0.32); // 약 25도 / 18도
  const lockSpeed = assistLevel === 'easy' ? 1.45 : 1.05;

  let bestEnemy = null;
  let bestScore = -Infinity;

  for (let i = 0; i < combat.enemies.length; i++) {
    const e = combat.enemies[i];
    if (!e.alive) continue;

    _tmpVec.subVectors(e.position, aircraft.position);
    const dist = _tmpVec.length();
    if (dist > maxLockRange || dist < 15) continue;

    _tmpDir.copy(_tmpVec).divideScalar(dist);
    const dot = _tmpDir.dot(basis.forward);
    if (dot < maxConeCos) continue;

    // 정면에 가까울수록 높은 점수, 기존 잠금 대상에 소폭 히스테리시스
    const score = dot * 2 - dist / maxLockRange + (e.id === combat.lockTargetId ? 0.15 : 0);
    if (score > bestScore) {
      bestScore = score;
      bestEnemy = e;
    }
  }

  if (bestEnemy) {
    if (combat.lockTargetId !== bestEnemy.id) {
      combat.lockTargetId = bestEnemy.id;
      combat.lockProgress = 0.15;
      combat.wasLocked = false;
    } else {
      combat.lockProgress = clamp(combat.lockProgress + lockSpeed * dt, 0, 1);
      if (combat.lockProgress >= 1 && !combat.wasLocked) {
        combat.wasLocked = true;
        combat.events.push({ type: 'lock_acquired', targetId: bestEnemy.id });
      }
    }
  } else {
    combat.lockTargetId = null;
    combat.lockProgress = 0;
    combat.wasLocked = false;
  }
}

/**
 * 전투/미션/투사체/적 AI 시뮬레이션 1스텝 갱신
 */
export function stepCombat(combat, aircraft, dt, assistLevel = 'easy', fireInput = {}) {
  const safeDt = clamp(dt, 0.0001, 0.05);
  combat.events.length = 0;

  // 쿨다운 및 미사일 자동 재장전
  if (combat.cannonCooldown > 0) combat.cannonCooldown = Math.max(0, combat.cannonCooldown - safeDt);
  if (combat.missileCooldown > 0) combat.missileCooldown = Math.max(0, combat.missileCooldown - safeDt);

  if (combat.missileAmmo < combat.maxMissileAmmo) {
    combat.missileRegenTimer += safeDt;
    if (combat.missileRegenTimer >= 4.2) {
      combat.missileRegenTimer = 0;
      combat.missileAmmo += 1;
    }
  }

  if (combat.comboTimer > 0) {
    combat.comboTimer -= safeDt;
    if (combat.comboTimer <= 0) {
      combat.combo = 0;
    }
  }

  // 무기 발사 처리
  if (fireInput.cannon) {
    fireCannon(combat, aircraft);
  }
  if (fireInput.missile) {
    fireMissile(combat, aircraft);
  }

  // 레이더 잠금 업데이트
  updateTargetLock(combat, aircraft, safeDt, assistLevel);

  // 1. 스카이 링 통과 판정
  for (let i = 0; i < combat.rings.length; i++) {
    const r = combat.rings[i];
    if (r.cooldown > 0) {
      r.cooldown = Math.max(0, r.cooldown - safeDt);
      continue;
    }
    if (r.passed) continue;

    const dist = aircraft.position.distanceTo(r.position);
    if (dist <= r.radius + 14) {
      if (r.repeatable) {
        r.cooldown = 6.0;
      } else {
        r.passed = true;
      }
      combat.ringsPassed += 1;
      combat.combo += 1;
      combat.comboTimer = 8.0;
      combat.score += 150 + combat.combo * 25;
      aircraft.boostEnergy = Math.min(100, aircraft.boostEnergy + 35);
      combat.events.push({ type: 'ring_passed', position: r.position.clone() });
    }
  }

  // 2. 적기 비행 AI & 적 사격
  const damageScale = assistLevel === 'easy' ? 0.55 : assistLevel === 'medium' ? 0.8 : 1.0;

  for (let i = 0; i < combat.enemies.length; i++) {
    const e = combat.enemies[i];
    if (!e.alive) continue;

    e.orbitAngle += e.orbitSpeed * safeDt;
    const prevX = e.position.x;
    const prevY = e.position.y;
    const prevZ = e.position.z;

    const targetX = e.orbitCenter.x + Math.cos(e.orbitAngle) * e.orbitRadius;
    const targetZ = e.orbitCenter.z + Math.sin(e.orbitAngle) * e.orbitRadius;
    const waveY = Math.sin(e.orbitAngle * 2.1) * (e.kind === 'flagship' ? 18 : 55);
    const targetY = safeAlt(targetX, targetZ, e.orbitCenter.y + waveY);

    e.position.x += (targetX - e.position.x) * clamp(safeDt * 1.4, 0, 1);
    e.position.y += (targetY - e.position.y) * clamp(safeDt * 1.2, 0, 1);
    e.position.z += (targetZ - e.position.z) * clamp(safeDt * 1.4, 0, 1);

    e.velocity.set(
      (e.position.x - prevX) / safeDt,
      (e.position.y - prevY) / safeDt,
      (e.position.z - prevZ) / safeDt
    );

    // 적기 사격 (3단계 이상 & 일정 거리 내)
    if (e.canFire && aircraft.alive) {
      e.fireCooldown -= safeDt;
      const distToPlayer = e.position.distanceTo(aircraft.position);
      if (e.fireCooldown <= 0 && distToPlayer < 1050 && distToPlayer > 140) {
        e.fireCooldown = e.kind === 'flagship' ? 2.1 : 3.4;
        const shotDir = _tmpDir.subVectors(aircraft.position, e.position).normalize();
        // 약간의 오차를 주어 기동으로 충분히 회피 가능하도록 설계
        shotDir.x += (Math.sin(e.orbitAngle * 7.3) * 0.05);
        shotDir.y += (Math.cos(e.orbitAngle * 5.1) * 0.05);
        shotDir.normalize();

        combat.enemyProjectiles.push({
          id: genId('ebolt'),
          position: e.position.clone(),
          velocity: shotDir.clone().multiplyScalar(320),
          life: 3.2,
          damage: Math.round((e.kind === 'flagship' ? 11 : 7) * damageScale)
        });
      }
    }
  }

  // 3. 플레이어 발칸 탄환 이동 & 명중 판정
  const assistHitPad = assistLevel === 'easy' ? 16 : assistLevel === 'medium' ? 10 : 5;
  for (let i = combat.projectiles.length - 1; i >= 0; i--) {
    const p = combat.projectiles[i];
    p.position.addScaledVector(p.velocity, safeDt);
    p.life -= safeDt;

    let hit = false;
    for (let j = 0; j < combat.enemies.length; j++) {
      const e = combat.enemies[j];
      if (!e.alive) continue;
      if (p.position.distanceTo(e.position) <= e.hitRadius + assistHitPad) {
        applyEnemyDamage(combat, e, p.damage);
        hit = true;
        break;
      }
    }

    if (hit || p.life <= 0 || p.position.y < getSurfaceHeight(p.position.x, p.position.z)) {
      combat.projectiles.splice(i, 1);
    }
  }

  // 4. 플레이어 유도 미사일 이동 & 추적
  for (let i = combat.missiles.length - 1; i >= 0; i--) {
    const m = combat.missiles[i];
    m.life -= safeDt;

    if (m.targetId) {
      const target = combat.enemies.find((e) => e.alive && e.id === m.targetId);
      if (target) {
        const desiredDir = _tmpDir.subVectors(target.position, m.position).normalize();
        const curDir = _tmpVec.copy(m.velocity).normalize();
        // 부드럽지만 민첩한 비례 유도(Proportional Navigation 근사)
        curDir.lerp(desiredDir, clamp(safeDt * 7.2, 0, 1)).normalize();
        m.velocity.copy(curDir).multiplyScalar(m.speed);
      }
    }

    m.position.addScaledVector(m.velocity, safeDt);

    let hit = false;
    for (let j = 0; j < combat.enemies.length; j++) {
      const e = combat.enemies[j];
      if (!e.alive) continue;
      if (m.position.distanceTo(e.position) <= e.hitRadius + 18) {
        applyEnemyDamage(combat, e, m.damage);
        hit = true;
        break;
      }
    }

    if (hit || m.life <= 0 || m.position.y < getSurfaceHeight(m.position.x, m.position.z)) {
      combat.missiles.splice(i, 1);
    }
  }

  // 5. 적 투사체 이동 & 플레이어 피격 판정
  for (let i = combat.enemyProjectiles.length - 1; i >= 0; i--) {
    const ep = combat.enemyProjectiles[i];
    ep.position.addScaledVector(ep.velocity, safeDt);
    ep.life -= safeDt;

    if (aircraft.alive && ep.position.distanceTo(aircraft.position) <= 15) {
      aircraft.hp = Math.max(0, aircraft.hp - ep.damage);
      combat.events.push({ type: 'player_hit', damage: ep.damage });
      if (aircraft.hp <= 0) {
        aircraft.alive = false;
      }
      combat.enemyProjectiles.splice(i, 1);
      continue;
    }

    if (ep.life <= 0 || ep.position.y <= 0) {
      combat.enemyProjectiles.splice(i, 1);
    }
  }

  // 6. 미션 스테이지 클리어 검사
  if (combat.mode === 'mission') {
    const remainingRings = combat.rings.filter((r) => !r.passed).length;
    const remainingEnemies = combat.enemies.filter((e) => e.alive).length;

    if (remainingRings === 0 && remainingEnemies === 0) {
      if (combat.stageTransitionTimer <= 0) {
        combat.stageTransitionTimer = 2.6;
        combat.score += 500 * combat.stage;
        aircraft.hp = Math.min(aircraft.maxHp, aircraft.hp + 25);
        combat.events.push({ type: 'stage_clear', stage: combat.stage });
      } else {
        combat.stageTransitionTimer -= safeDt;
        if (combat.stageTransitionTimer <= 0) {
          setupStage(combat, combat.stage + 1);
        }
      }
    }
  }

  return combat;
}

function applyEnemyDamage(combat, enemy, amount) {
  enemy.hp -= amount;
  if (enemy.hp <= 0) {
    enemy.hp = 0;
    enemy.alive = false;
    combat.kills += 1;
    combat.combo += 1;
    combat.comboTimer = 9.0;
    combat.score += enemy.points + combat.combo * 50;
    combat.events.push({
      type: 'enemy_destroyed',
      kind: enemy.kind,
      name: enemy.name,
      position: enemy.position.clone()
    });
    if (combat.lockTargetId === enemy.id) {
      combat.lockTargetId = null;
      combat.lockProgress = 0;
      combat.wasLocked = false;
    }
  } else {
    combat.events.push({
      type: 'enemy_hit',
      position: enemy.position.clone()
    });
  }
}
