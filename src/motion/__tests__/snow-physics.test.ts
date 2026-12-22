import { describe, expect, it } from 'vitest';
import {
  SNOW_PHYSICS_CONFIG,
  brushSnowLedge,
  computeFlakeCount,
  cornerEnvelope,
  createSnowLedge,
  createSnowWorld,
  depositSnowOnLedge,
  relaxSnowLedge,
  sampleLedgeHeight,
  stepSnowWorld,
  syncSnowLedges,
  type PowderPuff,
} from '../snow-physics';

function makeSeededRng(seed = 42): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

describe('snow-physics real-life stacking engine', () => {
  it('tapers cornerEnvelope smoothly to 0 at edges and 1 in the interior', () => {
    expect(cornerEnvelope(0, 40, 6)).toBe(0);
    expect(cornerEnvelope(39, 40, 6)).toBe(0);
    expect(cornerEnvelope(20, 40, 6)).toBe(1);
    expect(cornerEnvelope(3, 40, 6)).toBeGreaterThan(0.2);
    expect(cornerEnvelope(3, 40, 6)).toBeLessThan(0.8);
  });

  it('piles snow at impact x and relaxes steep slopes via angle-of-repose avalanche', () => {
    const ledge = createSnowLedge(
      {
        id: 'card-1',
        left: 100,
        top: 200,
        width: 300,
        borderRadius: 12,
        maxDepth: 15,
        kind: 'card',
      },
      { initialDustingRatio: 0 }
    );

    expect(sampleLedgeHeight(ledge, 250)).toBe(0);

    // Drop repeated snow at the exact center
    for (let i = 0; i < 40; i += 1) {
      depositSnowOnLedge(ledge, 250, 1.5);
    }
    relaxSnowLedge(ledge, 4);

    const centerH = sampleLedgeHeight(ledge, 250);
    const neighborH = sampleLedgeHeight(ledge, 266);
    const farEdgeH = sampleLedgeHeight(ledge, 102);

    expect(centerH).toBeGreaterThan(6);
    expect(centerH).toBeLessThanOrEqual(15);
    // Avalanche relaxation must have spread snow smoothly to neighbors
    expect(neighborH).toBeGreaterThan(2);
    // Corners must stay smoothly tapered to near 0
    expect(farEdgeH).toBeLessThan(1.5);

    // Every adjacent bin slope must respect angle-of-repose tolerance
    for (let i = 1; i < ledge.heights.length - 1; i += 1) {
      const slope = Math.abs(ledge.heights[i] - ledge.heights[i + 1]);
      expect(slope).toBeLessThanOrEqual(SNOW_PHYSICS_CONFIG.maxSlopePerBin + 1.2);
    }
  });

  it('accumulates snow visibly on detected ledges as flakes fall in stepSnowWorld', () => {
    const rng = makeSeededRng(101);
    const world = createSnowWorld(1280, 800, 'full', rng);
    syncSnowLedges(
      world,
      [
        {
          id: 'hero-1',
          left: 100,
          top: 300,
          width: 600,
          borderRadius: 14,
          maxDepth: 17,
          kind: 'hero',
        },
        {
          id: 'ground',
          left: 0,
          top: 798,
          width: 1280,
          borderRadius: 0,
          maxDepth: 20,
          kind: 'ground',
        },
      ],
      { initialDustingRatio: 0 }
    );

    const hero = world.ledges.get('hero-1')!;
    const beforeSum = hero.heights.reduce((acc, v) => acc + v, 0);
    expect(beforeSum).toBe(0);

    let totalLanded = 0;
    for (let frame = 0; frame < 360; frame += 1) {
      const res = stepSnowWorld(world, 1 / 60, { mode: 'full', rng });
      totalLanded += res.landedCount;
    }

    const afterSum = hero.heights.reduce((acc, v) => acc + v, 0);
    expect(totalLanded).toBeGreaterThan(10);
    expect(afterSum).toBeGreaterThan(20);
  });

  it('preserves accumulated snow across scroll updates in syncSnowLedges', () => {
    const world = createSnowWorld(1000, 800, 'full', makeSeededRng(7));
    syncSnowLedges(
      world,
      [
        {
          id: 'card-a',
          left: 80,
          top: 400,
          width: 400,
          borderRadius: 12,
          maxDepth: 15,
          kind: 'card',
        },
      ],
      { initialDustingRatio: 0.3 }
    );

    const ledgeBefore = world.ledges.get('card-a')!;
    depositSnowOnLedge(ledgeBefore, 280, 8);
    const peakBefore = sampleLedgeHeight(ledgeBefore, 280);

    // Scroll up by 120px
    syncSnowLedges(world, [
      {
        id: 'card-a',
        left: 80,
        top: 280,
        width: 400,
        borderRadius: 12,
        maxDepth: 15,
        kind: 'card',
      },
    ]);

    const ledgeAfter = world.ledges.get('card-a')!;
    expect(ledgeAfter.top).toBe(280);
    expect(sampleLedgeHeight(ledgeAfter, 280)).toBeCloseTo(peakBefore, 4);
  });

  it('brushes snow into powder puffs when pointer sweeps across a snowdrift', () => {
    const rng = makeSeededRng(9);
    const ledge = createSnowLedge(
      {
        id: 'card-brush',
        left: 100,
        top: 240,
        width: 320,
        borderRadius: 12,
        maxDepth: 15,
        kind: 'card',
      },
      { initialDustingRatio: 0.7 }
    );
    const before = sampleLedgeHeight(ledge, 260);
    const puffs: PowderPuff[] = [];

    const brushed = brushSnowLedge(
      ledge,
      { active: true, x: 260, y: 234, vx: 320, vy: -40 },
      puffs,
      rng
    );

    const after = sampleLedgeHeight(ledge, 260);
    expect(brushed).toBeGreaterThan(0);
    expect(after).toBeLessThan(before);
    expect(puffs.length).toBeGreaterThan(0);
  });

  it('scales flake count down cleanly for mobile screens and subtle mode', () => {
    const desktopFull = computeFlakeCount(1440, 'full');
    const mobileFull = computeFlakeCount(390, 'full');
    const desktopSubtle = computeFlakeCount(1440, 'subtle');

    expect(mobileFull).toBeLessThan(desktopFull);
    expect(desktopSubtle).toBeLessThan(desktopFull);
    expect(mobileFull).toBeGreaterThanOrEqual(40);
  });
});
