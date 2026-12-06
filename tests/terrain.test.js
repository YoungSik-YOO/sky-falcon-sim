import { describe, it, expect } from 'vitest';
import {
  SEA_LEVEL,
  CARRIER_POS,
  ISLANDS,
  getTerrainHeight,
  getSurfaceHeight,
  getGroundClearance
} from '../src/sim/terrain.js';

describe('terrain heightmap & surface queries', () => {
  it('returns SEA_LEVEL on open ocean away from islands', () => {
    expect(getTerrainHeight(0, 0)).toBe(SEA_LEVEL);
    expect(getTerrainHeight(0, 420)).toBe(SEA_LEVEL);
    expect(getTerrainHeight(3800, 3800)).toBe(SEA_LEVEL);
  });

  it('produces positive mountain elevation at every defined island center', () => {
    for (const island of ISLANDS) {
      const h = getTerrainHeight(island.x, island.z);
      expect(h).toBeGreaterThan(80);
      expect(h).toBeLessThanOrEqual(island.peak * 1.4);
    }
  });

  it('is strictly deterministic across repeated queries', () => {
    const samples = [
      [-1050, -900],
      [1120, -720],
      [-240, -2250],
      [123.45, -678.9]
    ];
    for (const [x, z] of samples) {
      expect(getTerrainHeight(x, z)).toBe(getTerrainHeight(x, z));
    }
  });

  it('returns aircraft carrier deck height over carrier footprint', () => {
    expect(getSurfaceHeight(CARRIER_POS.x, CARRIER_POS.z)).toBe(CARRIER_POS.deckHeight);
    expect(getGroundClearance(CARRIER_POS.x, 115, CARRIER_POS.z)).toBe(100);
  });

  it('safely handles NaN and Infinity coordinates without throwing or returning NaN', () => {
    expect(getTerrainHeight(NaN, 100)).toBe(SEA_LEVEL);
    expect(getTerrainHeight(Infinity, -Infinity)).toBe(SEA_LEVEL);
    expect(Number.isFinite(getSurfaceHeight(NaN, NaN))).toBe(true);
  });
});
