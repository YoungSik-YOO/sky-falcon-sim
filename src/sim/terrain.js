/**
 * 결정론적 지형 높이맵 및 해역 정보 모듈.
 * Three.js 지형 메쉬 생성과 비행 물리/지형 충돌 방지(GCAS)가 완전히 동일한 높이를 공유한다.
 */

export const SEA_LEVEL = 0;
export const WORLD_RADIUS = 4200;

export const CARRIER_POS = Object.freeze({
  x: 0,
  y: 0,
  z: 420,
  deckHeight: 15,
  length: 230,
  width: 52
});

/**
 * 주요 섬 지형 정의 (중심 좌표, 반경, 최대 높이, 산봉우리 특성)
 * 시작 경로(x≈0, z≈420 -> -Z)는 탁 트인 바다로 유지하고 좌우·전방 원거리에 웅장한 섬을 배치한다.
 */
export const ISLANDS = Object.freeze([
  { name: '한라 화산섬', x: -1050, z: -900, radius: 760, peak: 310, steepness: 1.55 },
  { name: '동해 바위섬', x: 1120, z: -720, radius: 680, peak: 250, steepness: 1.45 },
  { name: '북방 설산열도', x: -240, z: -2250, radius: 980, peak: 410, steepness: 1.65 },
  { name: '남서 산호섬', x: -1650, z: 980, radius: 640, peak: 175, steepness: 1.35 },
  { name: '남동 등대섬', x: 1580, z: 1050, radius: 620, peak: 210, steepness: 1.4 },
  { name: '북동 절벽섬', x: 1780, z: -2100, radius: 740, peak: 330, steepness: 1.6 },
  { name: '서쪽 쌍봉섬', x: -2350, z: -180, radius: 700, peak: 260, steepness: 1.5 }
]);

/**
 * 결정론적 다중 옥타브 파동 노이즈 (0 ~ 1 범위 근사)
 */
function ridgeNoise(x, z) {
  const n1 = Math.sin(x * 0.0041 + z * 0.0029) * Math.cos(z * 0.0037 - x * 0.0019);
  const n2 = Math.sin(x * 0.0097 - z * 0.0083 + 1.3) * 0.5;
  const n3 = Math.cos(x * 0.019 + z * 0.017 + 2.7) * 0.25;
  const raw = (n1 + n2 + n3) / 1.75; // 대략 -1 ~ 1
  return 0.5 + 0.5 * raw;
}

/**
 * 월드 (x, z) 위치의 지면 또는 해수면 높이를 반환한다.
 * 바다 영역은 0 (SEA_LEVEL)을 반환한다.
 * @param {number} x
 * @param {number} z
 * @returns {number}
 */
export function getTerrainHeight(x, z) {
  if (!Number.isFinite(x) || !Number.isFinite(z)) {
    return SEA_LEVEL;
  }

  let maxH = SEA_LEVEL;

  for (let i = 0; i < ISLANDS.length; i++) {
    const isl = ISLANDS[i];
    const dx = x - isl.x;
    const dz = z - isl.z;
    const distSq = dx * dx + dz * dz;
    const maxR = isl.radius * 1.15;
    if (distSq >= maxR * maxR) continue;

    const dist = Math.sqrt(distSq);
    const radialNorm = Math.max(0, 1 - dist / isl.radius);
    if (radialNorm <= 0) continue;

    // 부드러운 해안선 + 중앙 산봉우리 감쇠
    const smoothFalloff = Math.pow(radialNorm, isl.steepness);
    const detail = 0.68 + 0.58 * ridgeNoise(x + i * 137, z - i * 91);
    const h = isl.peak * smoothFalloff * detail - 12;

    if (h > maxH) {
      maxH = h;
    }
  }

  return maxH > SEA_LEVEL ? maxH : SEA_LEVEL;
}

/**
 * 항공모함 갑판 위인지 판별하여 유효 표면 높이를 반환한다.
 * @param {number} x
 * @param {number} z
 * @returns {number}
 */
export function getSurfaceHeight(x, z) {
  const terrainH = getTerrainHeight(x, z);
  const inCarrierX = Math.abs(x - CARRIER_POS.x) <= CARRIER_POS.width * 0.6;
  const inCarrierZ = Math.abs(z - CARRIER_POS.z) <= CARRIER_POS.length * 0.55;
  if (inCarrierX && inCarrierZ) {
    return Math.max(terrainH, CARRIER_POS.deckHeight);
  }
  return terrainH;
}

/**
 * 기체 현재 위치에서 지면/해수면까지의 수직 여유 고도(AGL)를 계산한다.
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @returns {number}
 */
export function getGroundClearance(x, y, z) {
  return y - getSurfaceHeight(x, z);
}
