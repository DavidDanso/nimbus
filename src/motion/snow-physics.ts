/**
 * Pure physics engine for real-life falling and accumulating snowdrifts.
 *
 * Models:
 * 1. Multi-depth parallax snowflakes (far / mid / near) with layered wind & sinusoidal sway.
 * 2. Discretized 1D heightfield snowdrifts along detected UI surface ledges (cards, heroes, ground).
 * 3. Angle-of-repose avalanche relaxation so landing flakes organically pile into curved drifts
 *    that hug rounded card corners and taper smoothly to zero at edges.
 * 4. Gentle pointer/touch slipstream and powder-brush scattering that carves tiny dips which
 *    refill naturally as more snow falls.
 */

export type SnowLayer = 'far' | 'mid' | 'near';
export type SnowSurfaceKind = 'card' | 'hero' | 'ground';
export type SnowFlakeShape = 'dot' | 'soft' | 'crystal';

export interface SnowSurfaceInput {
  id: string;
  left: number;
  top: number;
  width: number;
  borderRadius: number;
  maxDepth: number;
  kind: SnowSurfaceKind;
}

export interface SnowLedge {
  id: string;
  left: number;
  top: number;
  width: number;
  borderRadius: number;
  maxDepth: number;
  kind: SnowSurfaceKind;
  binSize: number;
  heights: Float32Array;
  /** Organic underside lip offset (px below top edge) for draped snow feel. */
  drapeOffsets: Float32Array;
  /** Cached visual sparkle offset seed. */
  seed: number;
  /** False when scrolled temporarily out of viewport; preserves accumulated snow until scrolled back. */
  visible: boolean;
}

export interface SnowFlake {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  opacity: number;
  layer: SnowLayer;
  shape: SnowFlakeShape;
  phase: number;
  swayFreq: number;
  swayAmp: number;
  rotation: number;
  spin: number;
  /** Controls which ledges this flake can catch on so lower cards also receive steady snowfall. */
  catchBias: number;
}

export interface PowderPuff {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  life: number;
  maxLife: number;
  opacity: number;
}

export interface SnowPointerState {
  active: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

export interface SnowWorld {
  width: number;
  height: number;
  time: number;
  wind: number;
  flakes: SnowFlake[];
  puffs: PowderPuff[];
  ledges: Map<string, SnowLedge>;
  relaxAccumulator: number;
}

export const SNOW_PHYSICS_CONFIG = {
  binSize: 4,
  /** Maximum height difference between adjacent 4px bins (~12-14 deg natural powder repose). */
  maxSlopePerBin: 0.78,
  /** Maximum snow cap thickness on standard cards (px) so content is never obscured. */
  cardMaxDepth: 15,
  /** Maximum snow cap thickness on large hero cards (px). */
  heroMaxDepth: 17,
  /** Maximum snow drift thickness along bottom viewport edge (px). */
  groundMaxDepth: 20,
  /** Subtle equilibrium compaction once a bin exceeds 88% of its ceiling. */
  compactionRatePerSec: 0.08,
  /** Max ephemeral powder puffs active simultaneously. */
  maxPuffs: 120,
} as const;

/**
 * Smooth Hermite edge envelope (0 at exact corners, 1 in the interior) so snowdrifts
 * hug rounded top corners organically without jagged step walls.
 */
export function cornerEnvelope(
  binIndex: number,
  binCount: number,
  taperBins: number
): number {
  if (binCount <= 2) return 0;
  const distFromEdge = Math.min(binIndex, binCount - 1 - binIndex);
  if (distFromEdge <= 0) return 0;
  const effectiveTaper = Math.max(2, Math.min(taperBins, Math.floor(binCount * 0.28)));
  if (distFromEdge >= effectiveTaper) return 1;
  const t = distFromEdge / effectiveTaper;
  // Smoothstep with a slightly plush shoulder
  return t * t * (3 - 2 * t);
}

/**
 * Deterministic string hash -> 0..1 seed so each surface gets a distinct organic contour.
 */
function hashSurfaceId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10_000) / 10_000;
}

/**
 * Creates a new snow heightfield ledge for a DOM surface.
 * Seeds a light, organic initial dusting so the page feels wintery immediately
 * while leaving generous headroom to visibly pile up as flakes land.
 */
export function createSnowLedge(
  surface: SnowSurfaceInput,
  options?: { initialDustingRatio?: number }
): SnowLedge {
  const binSize = SNOW_PHYSICS_CONFIG.binSize;
  const binCount = Math.max(4, Math.ceil(surface.width / binSize) + 1);
  const heights = new Float32Array(binCount);
  const drapeOffsets = new Float32Array(binCount);
  const seed = hashSurfaceId(surface.id);
  const taperBins = Math.max(3, Math.ceil((surface.borderRadius + 6) / binSize));
  const dustingRatio = options?.initialDustingRatio ?? 0.44;

  for (let i = 0; i < binCount; i += 1) {
    const u = i / Math.max(1, binCount - 1);
    const env = cornerEnvelope(i, binCount, taperBins);
    // Natural multi-harmonic snowdrift hills so the initial silhouette feels sculpted and organic
    const hill =
      0.72 +
      0.22 * Math.sin(u * Math.PI * 2.6 + seed * 12.5) +
      0.13 * Math.cos(u * Math.PI * 5.3 + seed * 21.3);
    heights[i] = Math.max(0, surface.maxDepth * dustingRatio * hill * env);

    // Subtle wavy underside drape lip (hug card border; slightly deeper in middle)
    const drapeWave =
      surface.kind === 'ground'
        ? 0
        : (2.4 + 2.0 * Math.sin(u * Math.PI * 4.5 + seed * 9.7) + 0.9 * Math.cos(u * Math.PI * 9.2 + seed * 5.3)) *
          Math.pow(env, 0.65);
    drapeOffsets[i] = Math.max(0, drapeWave);
  }

  return {
    id: surface.id,
    left: surface.left,
    top: surface.top,
    width: surface.width,
    borderRadius: surface.borderRadius,
    maxDepth: surface.maxDepth,
    kind: surface.kind,
    binSize,
    heights,
    drapeOffsets,
    seed,
    visible: true,
  };
}

/**
 * Computes maximum allowed snow height at a specific bin index (respecting corner taper).
 */
export function getBinCeiling(ledge: SnowLedge, binIndex: number): number {
  const taperBins = Math.max(3, Math.ceil((ledge.borderRadius + 8) / ledge.binSize));
  return ledge.maxDepth * cornerEnvelope(binIndex, ledge.heights.length, taperBins);
}

/**
 * Angle-of-repose avalanche relaxation:
 * Any adjacent columns exceeding `maxSlopePerBin` cascade excess snow downhill,
 * producing realistic smooth snowdrifts instead of spiky vertical bars.
 */
export function relaxSnowLedge(ledge: SnowLedge, passes: number = 2): void {
  const h = ledge.heights;
  const n = h.length;
  if (n < 3) return;
  const maxSlope = SNOW_PHYSICS_CONFIG.maxSlopePerBin;

  for (let p = 0; p < passes; p += 1) {
    // Forward sweep
    for (let i = 1; i < n - 1; i += 1) {
      const diffRight = h[i] - h[i + 1];
      if (diffRight > maxSlope) {
        const flow = (diffRight - maxSlope) * 0.45;
        h[i] -= flow;
        h[i + 1] += flow;
      }
      const diffLeft = h[i] - h[i - 1];
      if (diffLeft > maxSlope) {
        const flow = (diffLeft - maxSlope) * 0.45;
        h[i] -= flow;
        h[i - 1] += flow;
      }
    }
    // Backward sweep for symmetry
    for (let i = n - 2; i >= 1; i -= 1) {
      const diffLeft = h[i] - h[i - 1];
      if (diffLeft > maxSlope) {
        const flow = (diffLeft - maxSlope) * 0.45;
        h[i] -= flow;
        h[i - 1] += flow;
      }
      const diffRight = h[i] - h[i + 1];
      if (diffRight > maxSlope) {
        const flow = (diffRight - maxSlope) * 0.45;
        h[i] -= flow;
        h[i + 1] += flow;
      }
    }
  }

  // Clamp cleanly to corner envelope and zero endpoints
  h[0] = 0;
  h[n - 1] = 0;
  for (let i = 1; i < n - 1; i += 1) {
    const cap = getBinCeiling(ledge, i);
    if (h[i] > cap) h[i] = cap;
    else if (h[i] < 0) h[i] = 0;
  }
}

const DEPOSITION_KERNEL = [0.08, 0.22, 0.4, 0.22, 0.08] as const;

/**
 * Deposits falling snow mass onto a ledge at `worldX` using a 5-bin Gaussian kernel
 * followed by local avalanche relaxation so drifts genuinely stack up flake by flake.
 */
export function depositSnowOnLedge(
  ledge: SnowLedge,
  worldX: number,
  mass: number
): boolean {
  if (mass <= 0 || ledge.width <= 0) return false;
  const relX = worldX - ledge.left;
  if (relX < 0 || relX > ledge.width) return false;

  const center = Math.round(relX / ledge.binSize);
  const h = ledge.heights;
  const n = h.length;
  let addedAny = false;

  for (let k = -2; k <= 2; k += 1) {
    const idx = center + k;
    if (idx <= 0 || idx >= n - 1) continue;
    const cap = getBinCeiling(ledge, idx);
    if (cap <= 0.1) continue;
    const delta = mass * DEPOSITION_KERNEL[k + 2];
    const room = cap - h[idx];
    if (room > 0.01) {
      h[idx] = Math.min(cap, h[idx] + delta);
      addedAny = true;
    }
  }

  if (addedAny) {
    relaxSnowLedge(ledge, 1);
  }
  return addedAny;
}

/**
 * Samples interpolated snow height (px) on a ledge at a given `worldX`.
 */
export function sampleLedgeHeight(ledge: SnowLedge, worldX: number): number {
  const relX = worldX - ledge.left;
  if (relX <= 0 || relX >= ledge.width) return 0;
  const exact = relX / ledge.binSize;
  const i0 = Math.floor(exact);
  const i1 = Math.min(ledge.heights.length - 1, i0 + 1);
  const frac = exact - i0;
  return ledge.heights[i0] * (1 - frac) + ledge.heights[i1] * frac;
}

/**
 * Brushes snow off a ledge when the pointer sweeps through its drift, carving a
 * natural trough and launching sparkling powder puffs into the air.
 */
export function brushSnowLedge(
  ledge: SnowLedge,
  pointer: SnowPointerState,
  puffs: PowderPuff[],
  rng: () => number = Math.random
): number {
  if (!pointer.active) return 0;
  const speed = Math.hypot(pointer.vx, pointer.vy);
  if (speed < 45) return 0;

  if (pointer.x < ledge.left - 18 || pointer.x > ledge.left + ledge.width + 18) {
    return 0;
  }
  const localH = sampleLedgeHeight(ledge, Math.max(ledge.left + 2, Math.min(ledge.left + ledge.width - 2, pointer.x)));
  const crestY = ledge.top - localH * 0.55;
  if (Math.abs(pointer.y - crestY) > Math.max(20, localH + 14)) {
    return 0;
  }

  const center = Math.round((pointer.x - ledge.left) / ledge.binSize);
  const radiusBins = 5;
  const strength = Math.min(1, speed / 420);
  let brushedMass = 0;

  for (let k = -radiusBins; k <= radiusBins; k += 1) {
    const idx = center + k;
    if (idx <= 0 || idx >= ledge.heights.length - 1) continue;
    const falloff = 1 - Math.abs(k) / (radiusBins + 1);
    const remove = Math.min(ledge.heights[idx], ledge.heights[idx] * 0.28 * falloff * strength);
    if (remove > 0.08) {
      ledge.heights[idx] -= remove;
      brushedMass += remove;
    }
  }

  if (brushedMass > 0.2) {
    relaxSnowLedge(ledge, 1);
    const spawnCount = Math.min(6, Math.max(2, Math.round(brushedMass * 0.9)));
    for (let s = 0; s < spawnCount && puffs.length < SNOW_PHYSICS_CONFIG.maxPuffs; s += 1) {
      puffs.push({
        x: pointer.x + (rng() - 0.5) * 24,
        y: ledge.top - Math.max(2, localH * (0.4 + rng() * 0.6)),
        vx: pointer.vx * (0.14 + rng() * 0.16) + (rng() - 0.5) * 48,
        vy: -30 - rng() * 55 + Math.min(0, pointer.vy * 0.12),
        radius: 1.1 + rng() * 1.9,
        life: 0,
        maxLife: 0.45 + rng() * 0.55,
        opacity: 0.72 + rng() * 0.24,
      });
    }
  }

  return brushedMass;
}

/**
 * Syncs the active set of DOM surfaces into `world.ledges`, preserving accumulated
 * snow heights on existing surfaces across scrolls and minor resizes.
 */
export function syncSnowLedges(
  world: SnowWorld,
  surfaces: readonly SnowSurfaceInput[],
  options?: { initialDustingRatio?: number }
): void {
  const seen = new Set<string>();

  for (const s of surfaces) {
    if (s.width < 120) continue;
    seen.add(s.id);
    const existing = world.ledges.get(s.id);
    if (!existing) {
      world.ledges.set(s.id, createSnowLedge(s, options));
      continue;
    }

    // Preserve accumulated snow across scrolling! Only resample if width changed noticeably.
    const widthDelta = Math.abs(existing.width - s.width);
    existing.left = s.left;
    existing.top = s.top;
    existing.borderRadius = s.borderRadius;
    existing.maxDepth = s.maxDepth;
    existing.kind = s.kind;

    if (widthDelta > existing.binSize * 2) {
      const next = createSnowLedge(s, { initialDustingRatio: 0 });
      const oldLen = existing.heights.length;
      const newLen = next.heights.length;
      for (let i = 0; i < newLen; i += 1) {
        const u = i / Math.max(1, newLen - 1);
        const oldIdx = Math.min(oldLen - 1, Math.round(u * (oldLen - 1)));
        next.heights[i] = Math.min(getBinCeiling(next, i), existing.heights[oldIdx]);
      }
      relaxSnowLedge(next, 1);
      world.ledges.set(s.id, next);
    }
  }

  for (const id of world.ledges.keys()) {
    if (!seen.has(id)) {
      world.ledges.delete(id);
    }
  }
}

/**
 * Computes an adaptive snowflake budget by viewport size and motion level.
 */
export function computeFlakeCount(
  viewportWidth: number,
  mode: 'full' | 'subtle'
): number {
  const base =
    viewportWidth < 520
      ? 62
      : viewportWidth < 960
        ? 96
        : 138;
  return mode === 'subtle' ? Math.round(base * 0.42) : base;
}

export function spawnSnowFlake(
  width: number,
  height: number,
  randomY: boolean,
  rng: () => number = Math.random
): SnowFlake {
  const roll = rng();
  const layer: SnowLayer = roll < 0.34 ? 'far' : roll < 0.8 ? 'mid' : 'near';

  const radius =
    layer === 'far'
      ? 0.85 + rng() * 0.85
      : layer === 'mid'
        ? 1.55 + rng() * 1.25
        : 2.6 + rng() * 1.55;

  const vy =
    layer === 'far'
      ? 18 + rng() * 16
      : layer === 'mid'
        ? 34 + rng() * 24
        : 52 + rng() * 28;

  const opacity =
    layer === 'far'
      ? 0.32 + rng() * 0.25
      : layer === 'mid'
        ? 0.62 + rng() * 0.28
        : 0.78 + rng() * 0.22;

  const shape: SnowFlakeShape =
    layer === 'near' && rng() < 0.45
      ? 'crystal'
      : layer === 'far'
        ? 'dot'
        : 'soft';

  return {
    x: rng() * (width + 40) - 20,
    y: randomY ? rng() * height : -6 - rng() * 42,
    vx: (rng() - 0.5) * 10,
    vy,
    radius,
    opacity,
    layer,
    shape,
    phase: rng() * Math.PI * 2,
    swayFreq: 0.6 + rng() * 1.15,
    swayAmp: layer === 'far' ? 8 + rng() * 10 : layer === 'mid' ? 14 + rng() * 14 : 20 + rng() * 18,
    rotation: rng() * Math.PI * 2,
    spin: (rng() - 0.5) * 1.4,
    catchBias: rng(),
  };
}

export function createSnowWorld(
  width: number,
  height: number,
  mode: 'full' | 'subtle',
  rng: () => number = Math.random
): SnowWorld {
  const count = computeFlakeCount(width, mode);
  const flakes: SnowFlake[] = [];
  for (let i = 0; i < count; i += 1) {
    flakes.push(spawnSnowFlake(width, height, true, rng));
  }
  return {
    width,
    height,
    time: 0,
    wind: 0,
    flakes,
    puffs: [],
    ledges: new Map(),
    relaxAccumulator: 0,
  };
}

/**
 * Triggers a playful burst of fresh flakes from the top (e.g. when toggling snow ON).
 */
export function triggerSnowFlurry(
  world: SnowWorld,
  rng: () => number = Math.random
): void {
  const count = Math.min(28, world.flakes.length);
  for (let i = 0; i < count; i += 1) {
    const f = world.flakes[i];
    f.y = -4 - rng() * 64;
    f.x = rng() * world.width;
    f.vy = Math.max(f.vy, 54 + rng() * 34);
  }
}

/**
 * Advances the snowfall physics simulation by `dtSeconds` (clamped for tab-switch safety).
 */
export function stepSnowWorld(
  world: SnowWorld,
  rawDtSeconds: number,
  options?: {
    mode?: 'full' | 'subtle';
    pointer?: SnowPointerState;
    rng?: () => number;
  }
): { landedCount: number } {
  const dt = Math.min(0.05, Math.max(0.001, rawDtSeconds));
  const mode = options?.mode ?? 'full';
  const pointer = options?.pointer;
  const rng = options?.rng ?? Math.random;

  world.time += dt;

  // Smooth multi-harmonic winter breeze (px/sec)
  const targetWind =
    Math.sin(world.time * 0.26) * 15 +
    Math.sin(world.time * 0.63 + 1.4) * 8 +
    Math.cos(world.time * 0.13) * 6;
  world.wind += (targetWind - world.wind) * Math.min(1, dt * 2.5);

  // Interactive pointer brush across visible snowdrifts (full motion only)
  if (mode === 'full' && pointer?.active) {
    for (const ledge of world.ledges.values()) {
      if (!ledge.visible) continue;
      brushSnowLedge(ledge, pointer, world.puffs, rng);
    }
  }

  // Sort visible ledges top-to-bottom for deterministic landing checks
  const sortedLedges = Array.from(world.ledges.values())
    .filter((l) => l.visible)
    .sort((a, b) => a.top - b.top);
  let landedCount = 0;

  for (let i = 0; i < world.flakes.length; i += 1) {
    const f = world.flakes[i];
    const prevY = f.y;

    const layerWindScale = f.layer === 'far' ? 0.45 : f.layer === 'mid' ? 0.9 : 1.25;
    const sway = Math.sin(world.time * f.swayFreq + f.phase) * f.swayAmp;
    let targetVx = world.wind * layerWindScale + sway;

    // Gentle cursor slipstream swirl in full motion
    if (mode === 'full' && pointer?.active && f.layer !== 'far') {
      const dx = f.x - pointer.x;
      const dy = f.y - pointer.y;
      const distSq = dx * dx + dy * dy;
      const influenceRadius = 92;
      if (distSq < influenceRadius * influenceRadius && distSq > 4) {
        const dist = Math.sqrt(distSq);
        const factor = (1 - dist / influenceRadius) * 0.85;
        targetVx += (dx / dist) * 68 * factor + pointer.vx * 0.14 * factor;
        f.y += (dy / dist) * 18 * factor * dt;
      }
    }

    f.vx += (targetVx - f.vx) * Math.min(1, dt * 4);
    f.x += f.vx * dt;
    f.y += f.vy * dt;
    f.rotation += f.spin * dt;

    // Horizontal wraparound so wind never leaves empty bands
    if (f.x < -28) f.x = world.width + 24;
    else if (f.x > world.width + 28) f.x = -24;

    // Real-life collision & stacking on surface ledges (mid & near layers)
    let landed = false;
    if (f.layer !== 'far' && sortedLedges.length > 0) {
      for (let li = 0; li < sortedLedges.length; li += 1) {
        const ledge = sortedLedges[li];
        // Allow a natural fraction of flakes to drift past upper cards so lower cards & ground also stack snow
        if (ledge.kind !== 'ground' && f.catchBias > 0.64) continue;
        if (f.x < ledge.left + 4 || f.x > ledge.left + ledge.width - 4) continue;

        const currentH = sampleLedgeHeight(ledge, f.x);
        const surfaceY = ledge.top - currentH;

        if (prevY <= surfaceY + 4 && f.y >= surfaceY - 1) {
          // Larger flakes add visibly more snow mass so drifts build organically in real time
          const depositMass = (1.2 + f.radius * 1.05) * (mode === 'subtle' ? 0.55 : 1);
          depositSnowOnLedge(ledge, f.x, depositMass);
          landed = true;
          landedCount += 1;

          // Subtle micro powder sparkle on impact (full motion, larger flakes)
          if (
            mode === 'full' &&
            f.radius >= 2.2 &&
            world.puffs.length < SNOW_PHYSICS_CONFIG.maxPuffs &&
            rng() < 0.35
          ) {
            world.puffs.push({
              x: f.x,
              y: surfaceY,
              vx: f.vx * 0.25 + (rng() - 0.5) * 22,
              vy: -12 - rng() * 18,
              radius: 0.9 + rng() * 0.9,
              life: 0,
              maxLife: 0.32 + rng() * 0.25,
              opacity: 0.65,
            });
          }

          // Respawn this flake cleanly above the viewport
          const respawn = spawnSnowFlake(world.width, world.height, false, rng);
          world.flakes[i] = respawn;
          break;
        }
      }
    }

    if (!landed && f.y > world.height + 16) {
      world.flakes[i] = spawnSnowFlake(world.width, world.height, false, rng);
    }
  }

  // Update ephemeral powder puffs
  for (let i = world.puffs.length - 1; i >= 0; i -= 1) {
    const p = world.puffs[i];
    p.life += dt;
    if (p.life >= p.maxLife) {
      world.puffs.splice(i, 1);
      continue;
    }
    p.vy += 120 * dt; // soft gravity
    p.vx *= Math.max(0, 1 - 1.8 * dt);
    p.x += p.vx * dt;
    p.y += p.vy * dt;
  }

  // Periodic gentle avalanche smoothing + soft compaction equilibrium when near full
  world.relaxAccumulator += dt;
  if (world.relaxAccumulator >= 0.22) {
    const stepTime = world.relaxAccumulator;
    world.relaxAccumulator = 0;
    for (const ledge of world.ledges.values()) {
      const h = ledge.heights;
      for (let idx = 1; idx < h.length - 1; idx += 1) {
        const cap = getBinCeiling(ledge, idx);
        if (cap > 1 && h[idx] > cap * 0.88) {
          h[idx] = Math.max(cap * 0.86, h[idx] - SNOW_PHYSICS_CONFIG.compactionRatePerSec * stepTime);
        }
      }
      relaxSnowLedge(ledge, 1);
    }
  }

  return { landedCount };
}
