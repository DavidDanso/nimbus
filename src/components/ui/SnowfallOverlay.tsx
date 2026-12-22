import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useMotionLevel } from '../../motion/MotionProvider';
import {
  SNOW_PHYSICS_CONFIG,
  createSnowWorld,
  stepSnowWorld,
  syncSnowLedges,
  triggerSnowFlurry,
  type SnowLedge,
  type SnowPointerState,
  type SnowSurfaceInput,
  type SnowSurfaceKind,
  type SnowWorld,
} from '../../motion/snow-physics';

interface SnowfallOverlayProps {
  enabled: boolean;
  resolvedTheme: 'light' | 'dark';
  /** Increment to trigger a gentle flurry burst (e.g., when turning snow on). */
  flurryNonce?: number;
}

/**
 * Generates a tiny reusable offscreen canvas pattern that adds realistic matte powder
 * grain to accumulated snowdrifts (100% local procedural pixels, strict CSP safe).
 */
function createSnowGrainPattern(
  ctx: CanvasRenderingContext2D,
  theme: 'light' | 'dark'
): CanvasPattern | null {
  if (typeof document === 'undefined') return null;
  const tile = document.createElement('canvas');
  tile.width = 48;
  tile.height = 48;
  const tctx = tile.getContext('2d');
  if (!tctx) return null;

  // Deterministic pseudo-random snow grain speckles
  let seed = theme === 'dark' ? 1337 : 4242;
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let i = 0; i < 150; i += 1) {
    const x = next() * 48;
    const y = next() * 48;
    const r = 0.45 + next() * 0.9;
    const bright = next() > 0.45;
    if (theme === 'dark') {
      tctx.fillStyle = bright
        ? `rgba(255, 255, 255, ${(0.12 + next() * 0.16).toFixed(3)})`
        : `rgba(148, 174, 210, ${(0.08 + next() * 0.12).toFixed(3)})`;
    } else {
      tctx.fillStyle = bright
        ? `rgba(255, 255, 255, ${(0.25 + next() * 0.25).toFixed(3)})`
        : `rgba(116, 158, 214, ${(0.07 + next() * 0.11).toFixed(3)})`;
    }
    tctx.beginPath();
    tctx.arc(x, y, r, 0, Math.PI * 2);
    tctx.fill();
  }

  return ctx.createPattern(tile, 'repeat');
}

/**
 * Draws a delicate 6-point crystalline snowflake for select near-layer flakes.
 */
function drawCrystalFlake(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  rotation: number,
  strokeColor: string
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rotation);
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = Math.max(0.75, r * 0.26);
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let arm = 0; arm < 3; arm += 1) {
    const a = (arm * Math.PI) / 3;
    const dx = Math.cos(a) * r;
    const dy = Math.sin(a) * r;
    ctx.moveTo(-dx, -dy);
    ctx.lineTo(dx, dy);
  }
  ctx.stroke();
  ctx.restore();
}

/**
 * Renders an organic, multi-shaded snowdrift cap draped across a UI surface ledge.
 */
function drawSnowLedge(
  ctx: CanvasRenderingContext2D,
  ledge: SnowLedge,
  theme: 'light' | 'dark',
  grainPattern: CanvasPattern | null,
  time: number
): void {
  const h = ledge.heights;
  const n = h.length;
  if (n < 3) return;

  // Quick check: skip rendering if practically zero snow accumulated
  let maxH = 0;
  for (let i = 1; i < n - 1; i += 1) {
    if (h[i] > maxH) maxH = h[i];
  }
  if (maxH < 0.6) return;

  const left = ledge.left;
  const top = ledge.top;
  const binSize = ledge.binSize;
  const isGround = ledge.kind === 'ground';

  const getX = (idx: number) =>
    idx === n - 1 ? left + ledge.width : left + idx * binSize;

  // Build organic closed drift path: smooth curved snow crest on top + gently draped lip along card top border
  const traceDriftPath = () => {
    ctx.beginPath();
    const startX = getX(0);
    const startY = top + (isGround ? 2 : 1.5);
    ctx.moveTo(startX, startY);

    // Smooth quadratic spline across top crest
    for (let i = 1; i < n - 1; i += 1) {
      const cx = getX(i);
      const cy = top - h[i];
      const nx = getX(i + 1);
      const ny = top - h[i + 1];
      const midX = (cx + nx) * 0.5;
      const midY = (cy + ny) * 0.5;
      ctx.quadraticCurveTo(cx, cy, midX, midY);
    }

    const endX = getX(n - 1);
    const endY = top + (isGround ? 2 : 1.5);
    ctx.lineTo(endX, endY);

    if (isGround) {
      ctx.lineTo(endX, top + 6);
      ctx.lineTo(startX, top + 6);
    } else {
      // Gently draped underside snow lip that hugs the top border like real settled snow
      for (let i = n - 2; i >= 1; i -= 1) {
        const cx = getX(i);
        const depthFactor = Math.min(1, h[i] / 3.2);
        const cy = top + ledge.drapeOffsets[i] * depthFactor;
        const px = getX(i - 1);
        const prevFactor = Math.min(1, h[i - 1] / 3.2);
        const py = top + ledge.drapeOffsets[i - 1] * prevFactor;
        const midX = (cx + px) * 0.5;
        const midY = (cy + py) * 0.5;
        ctx.quadraticCurveTo(cx, cy, midX, midY);
      }
      ctx.lineTo(startX, startY);
    }
    ctx.closePath();
  };

  // 1. Soft contact shadow beneath the snow lip for physical 3D weight
  if (!isGround) {
    ctx.save();
    traceDriftPath();
    ctx.shadowColor =
      theme === 'dark' ? 'rgba(3, 8, 20, 0.44)' : 'rgba(14, 27, 46, 0.16)';
    ctx.shadowBlur = theme === 'dark' ? 6 : 6;
    ctx.shadowOffsetY = 2.5;
    ctx.fillStyle =
      theme === 'dark' ? 'rgba(218, 232, 248, 0.28)' : 'rgba(166, 202, 238, 0.36)';
    ctx.fill();
    ctx.restore();
  }

  // 2. Main snowdrift gradient fill
  ctx.save();
  traceDriftPath();

  const grad = ctx.createLinearGradient(0, top - maxH - 1, 0, top + 5);
  if (theme === 'dark') {
    grad.addColorStop(0, 'rgba(250, 253, 255, 0.97)');
    grad.addColorStop(0.55, 'rgba(235, 243, 252, 0.94)');
    grad.addColorStop(1, 'rgba(202, 219, 239, 0.91)');
  } else if (ledge.kind === 'hero') {
    // Pure crisp snow looks breathtaking on saturated Harbor blue / Ember orange hero cards
    grad.addColorStop(0, 'rgba(255, 255, 255, 0.99)');
    grad.addColorStop(0.62, 'rgba(241, 248, 255, 0.96)');
    grad.addColorStop(1, 'rgba(212, 230, 252, 0.93)');
  } else {
    // Cool glacier-tinted pearl snow so drifts clearly stand out on white light-mode cards
    grad.addColorStop(0, 'rgba(255, 255, 255, 0.99)');
    grad.addColorStop(0.5, 'rgba(232, 244, 255, 0.96)');
    grad.addColorStop(1, 'rgba(198, 223, 248, 0.94)');
  }

  ctx.fillStyle = grad;
  ctx.fill();

  // 3. Subtle powdery paper-grain texture clipped to the snowdrift
  if (grainPattern) {
    ctx.clip();
    ctx.fillStyle = grainPattern;
    ctx.fillRect(left - 2, top - maxH - 3, ledge.width + 4, maxH + 10);
  }
  ctx.restore();

  // 4. Specular crest highlight & light-mode contour edge
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(getX(1), top - h[1]);
  for (let i = 1; i < n - 2; i += 1) {
    const cx = getX(i);
    const cy = top - h[i];
    const nx = getX(i + 1);
    const ny = top - h[i + 1];
    ctx.quadraticCurveTo(cx, cy, (cx + nx) * 0.5, (cy + ny) * 0.5);
  }
  ctx.lineCap = 'round';
  ctx.lineWidth = theme === 'dark' ? 1.15 : 1.1;
  ctx.strokeStyle =
    theme === 'dark'
      ? 'rgba(255, 255, 255, 0.88)'
      : ledge.kind === 'hero'
        ? 'rgba(255, 255, 255, 0.95)'
        : 'rgba(112, 160, 218, 0.54)';
  ctx.stroke();

  // 5. Calm crystalline ice glints along the drift ridge (< 0.4 Hz, never flashy)
  const sparkleCount = Math.min(4, Math.max(1, Math.floor(ledge.width / 170)));
  for (let s = 0; s < sparkleCount; s += 1) {
    const u = ((ledge.seed * 7.3 + (s + 0.5) / sparkleCount) % 0.82) + 0.09;
    const binIdx = Math.min(n - 2, Math.max(1, Math.floor(u * (n - 1))));
    const localH = h[binIdx];
    if (localH < 3.5) continue;
    const shimmer = 0.5 + 0.5 * Math.sin(time * 1.4 + ledge.seed * 18 + s * 2.7);
    const alpha = (0.18 + 0.55 * shimmer * shimmer) * (theme === 'dark' ? 1 : 0.75);
    const sx = getX(binIdx);
    const sy = top - localH + 1.2;
    ctx.fillStyle =
      theme === 'dark'
        ? `rgba(255, 255, 255, ${alpha.toFixed(3)})`
        : `rgba(198, 232, 255, ${alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(sx, sy, 1.15, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

export function SnowfallOverlay({
  enabled,
  resolvedTheme,
  flurryNonce = 0,
}: SnowfallOverlayProps) {
  const { level, isTabHidden } = useMotionLevel();
  const location = useLocation();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const worldRef = useRef<SnowWorld | null>(null);
  const elementIdsRef = useRef<WeakMap<Element, string>>(new WeakMap());
  const nextIdSeqRef = useRef(1);
  const themeRef = useRef(resolvedTheme);
  const levelRef = useRef(level);
  const hiddenRef = useRef(isTabHidden);
  const grainRef = useRef<{ theme: 'light' | 'dark'; pattern: CanvasPattern | null } | null>(null);
  const pointerRef = useRef<SnowPointerState>({
    active: false,
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
  });

  themeRef.current = resolvedTheme;
  levelRef.current = level;
  hiddenRef.current = isTabHidden;

  const isActive = enabled && level !== 'off';

  // Trigger a cheerful top flurry when the user clicks Snowfall ON
  useEffect(() => {
    if (flurryNonce > 0 && worldRef.current && isActive) {
      triggerSnowFlurry(worldRef.current);
    }
  }, [flurryNonce, isActive]);

  // Reset surface ledges cleanly when navigating to a new route so snow settles on the new page's cards
  useEffect(() => {
    if (!worldRef.current) return;
    worldRef.current.ledges.clear();
  }, [location.pathname]);

  useEffect(() => {
    if (!isActive) {
      worldRef.current = null;
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const getStableId = (el: Element): string => {
      let id = elementIdsRef.current.get(el);
      if (!id) {
        id = `surf-${nextIdSeqRef.current}`;
        nextIdSeqRef.current += 1;
        elementIdsRef.current.set(el, id);
      }
      return id;
    };

    const trackedElementsRef: {
      current: Array<{ id: string; el: HTMLElement; kind: SnowSurfaceKind }>;
    } = { current: [] };

    const resizeCanvas = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const nextW = Math.max(1, Math.round(vw * dpr));
      const nextH = Math.max(1, Math.round(vh * dpr));

      // Only reallocate GPU backing store when pixel dimensions actually change (never wipe on scroll!)
      if (canvas.width !== nextW || canvas.height !== nextH) {
        canvas.width = nextW;
        canvas.height = nextH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      if (!worldRef.current) {
        worldRef.current = createSnowWorld(
          vw,
          vh,
          levelRef.current === 'subtle' ? 'subtle' : 'full'
        );
      } else {
        worldRef.current.width = vw;
        worldRef.current.height = vh;
      }
    };

    /**
     * Discovers all `[data-snow-surface]` DOM elements outside modals and registers
     * their ledges. Runs only on mount, route change, resize, and DOM mutations —
     * NEVER during scroll — so scrolling never stutters or clears the canvas.
     */
    const discoverSurfaces = () => {
      const world = worldRef.current;
      if (!world) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const isMobile = vw < 1024;

      const nodes = document.querySelectorAll<HTMLElement>('[data-snow-surface]');
      const tracked: Array<{ id: string; el: HTMLElement; kind: SnowSurfaceKind }> = [];
      const surfaces: SnowSurfaceInput[] = [];

      for (let i = 0; i < nodes.length; i += 1) {
        const el = nodes[i];
        if (el.closest('dialog')) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < 130 || rect.height < 40) continue;

        const id = getStableId(el);
        const kind: SnowSurfaceKind = el.dataset.snowSurface === 'hero' ? 'hero' : 'card';
        const maxDepth =
          kind === 'hero'
            ? SNOW_PHYSICS_CONFIG.heroMaxDepth
            : SNOW_PHYSICS_CONFIG.cardMaxDepth;

        tracked.push({ id, el, kind });
        surfaces.push({
          id,
          left: Math.max(0, rect.left),
          top: rect.top,
          width: Math.min(vw, rect.right) - Math.max(0, rect.left),
          borderRadius: kind === 'hero' ? 14 : 12,
          maxDepth,
          kind,
        });
      }

      if (!isMobile) {
        const sidebarEl = document.querySelector<HTMLElement>('[data-testid="desktop-sidebar"]');
        const sidebarRight = sidebarEl
          ? Math.max(0, Math.round(sidebarEl.getBoundingClientRect().right))
          : 0;
        surfaces.push({
          id: 'viewport-ground',
          left: sidebarRight,
          top: vh - 1,
          width: Math.max(160, vw - sidebarRight),
          borderRadius: 0,
          maxDepth: SNOW_PHYSICS_CONFIG.groundMaxDepth,
          kind: 'ground',
        });
      }

      trackedElementsRef.current = tracked;
      syncSnowLedges(world, surfaces, {
        initialDustingRatio: levelRef.current === 'subtle' ? 0.24 : 0.44,
      });
    };

    /**
     * Lightweight per-frame position sync: updates each tracked ledge's live viewport
     * coordinates inside the main RAF loop so snowdrifts stay glued 1:1 to cards while
     * scrolling without ever wiping the canvas or querying the DOM.
     */
    const updateLedgePositions = (world: SnowWorld) => {
      const vw = world.width;
      const vh = world.height;
      const isMobile = vw < 1024;
      const minTopClearance = isMobile ? 64 : 18;
      const maxBottomClearance = isMobile ? vh - 64 : vh - 18;

      const tracked = trackedElementsRef.current;
      for (let i = 0; i < tracked.length; i += 1) {
        const item = tracked[i];
        const ledge = world.ledges.get(item.id);
        if (!ledge) continue;
        if (!item.el.isConnected) {
          ledge.visible = false;
          continue;
        }
        const rect = item.el.getBoundingClientRect();
        const isVisible =
          rect.width >= 130 &&
          rect.height >= 40 &&
          rect.top >= minTopClearance &&
          rect.top <= maxBottomClearance &&
          rect.right >= 20 &&
          rect.left <= vw - 20;

        ledge.visible = isVisible;
        if (isVisible) {
          ledge.left = Math.max(0, rect.left);
          ledge.top = rect.top;
        }
      }

      const ground = world.ledges.get('viewport-ground');
      if (ground) {
        ground.visible = !isMobile;
        ground.top = vh - 1;
      }
    };

    resizeCanvas();
    discoverSurfaces();

    // Also re-discover shortly after route hydration / lazy chunk settle
    const earlyRescanTimer = window.setTimeout(discoverSurfaces, 60);
    const initialRescanTimer = window.setTimeout(discoverSurfaces, 280);
    const secondRescanTimer = window.setTimeout(discoverSurfaces, 750);

    let resizeTimer: number | null = null;
    const handleResize = () => {
      if (resizeTimer !== null) return;
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        resizeCanvas();
        discoverSurfaces();
      }, 120);
    };

    let mutationTimer: number | null = null;
    const mutationObserver = new MutationObserver(() => {
      if (mutationTimer !== null) return;
      mutationTimer = window.setTimeout(() => {
        mutationTimer = null;
        discoverSurfaces();
      }, 220);
    });
    const mainRoot = document.getElementById('root');
    if (mainRoot) {
      mutationObserver.observe(mainRoot, { childList: true, subtree: true });
    }

    let lastPointerTime = performance.now();
    const handlePointerMove = (e: PointerEvent) => {
      if (levelRef.current !== 'full') return;
      const now = performance.now();
      const dt = Math.max(0.008, (now - lastPointerTime) / 1000);
      lastPointerTime = now;
      const prev = pointerRef.current;
      const vx = prev.active ? (e.clientX - prev.x) / dt : 0;
      const vy = prev.active ? (e.clientY - prev.y) / dt : 0;
      pointerRef.current = {
        active: true,
        x: e.clientX,
        y: e.clientY,
        vx: Math.max(-900, Math.min(900, vx)),
        vy: Math.max(-900, Math.min(900, vy)),
      };
    };

    const handlePointerLeave = () => {
      pointerRef.current.active = false;
      pointerRef.current.vx = 0;
      pointerRef.current.vy = 0;
    };

    window.addEventListener('resize', handleResize, { passive: true });
    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('pointerleave', handlePointerLeave, { passive: true });

    let rafId = 0;
    let lastTs = performance.now();

    const frame = (ts: number) => {
      rafId = window.requestAnimationFrame(frame);

      if (hiddenRef.current || !worldRef.current) {
        lastTs = ts;
        return;
      }

      const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
      lastTs = ts;

      const world = worldRef.current;
      const theme = themeRef.current;
      const mode = levelRef.current === 'subtle' ? 'subtle' : 'full';

      // Keep snowdrifts locked 1:1 to scrolling cards every frame without wiping the canvas
      updateLedgePositions(world);

      // Decay pointer velocity smoothly between move events
      pointerRef.current.vx *= Math.max(0, 1 - 10 * dt);
      pointerRef.current.vy *= Math.max(0, 1 - 10 * dt);

      stepSnowWorld(world, dt, {
        mode,
        pointer: pointerRef.current,
      });

      if (!grainRef.current || grainRef.current.theme !== theme) {
        grainRef.current = {
          theme,
          pattern: createSnowGrainPattern(ctx, theme),
        };
      }

      ctx.clearRect(0, 0, world.width, world.height);

      // 1. Draw far-layer atmospheric flakes
      for (let i = 0; i < world.flakes.length; i += 1) {
        const f = world.flakes[i];
        if (f.layer !== 'far') continue;
        ctx.fillStyle =
          theme === 'dark'
            ? `rgba(226, 239, 255, ${(f.opacity * 0.85).toFixed(3)})`
            : `rgba(116, 162, 220, ${(f.opacity * 0.58).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.radius, 0, Math.PI * 2);
        ctx.fill();
      }

      // 2. Draw accumulated snowdrifts resting on visible cards, heroes, and bottom floor
      for (const ledge of world.ledges.values()) {
        if (!ledge.visible) continue;
        drawSnowLedge(ctx, ledge, theme, grainRef.current.pattern, world.time);
      }

      // 3. Draw mid & near flakes (luminous frost circles + delicate rotating crystals)
      for (let i = 0; i < world.flakes.length; i += 1) {
        const f = world.flakes[i];
        if (f.layer === 'far') continue;

        if (f.shape === 'crystal') {
          const stroke =
            theme === 'dark'
              ? `rgba(244, 250, 255, ${(f.opacity * 0.88).toFixed(3)})`
              : `rgba(118, 168, 228, ${(f.opacity * 0.72).toFixed(3)})`;
          drawCrystalFlake(ctx, f.x, f.y, f.radius * 1.12, f.rotation, stroke);
        } else {
          // Soft luminous snowflake with subtle icy core
          const r = f.radius;
          if (theme === 'dark') {
            ctx.fillStyle = `rgba(246, 251, 255, ${f.opacity.toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(f.x, f.y, r, 0, Math.PI * 2);
            ctx.fill();
          } else {
            // In light mode, draw a crisp cool-sky rim around a pearl-white core so flakes pop on white & pale blue
            ctx.fillStyle = `rgba(130, 178, 234, ${(f.opacity * 0.52).toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(f.x, f.y, r + 0.65, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = `rgba(255, 255, 255, ${Math.min(1, f.opacity + 0.1).toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(f.x, f.y, Math.max(0.7, r * 0.78), 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }

      // 4. Draw kicked-up powder puffs
      for (let i = 0; i < world.puffs.length; i += 1) {
        const p = world.puffs[i];
        const progress = p.life / p.maxLife;
        const alpha = p.opacity * (1 - progress) * (1 - progress);
        if (alpha <= 0.02) continue;
        ctx.fillStyle =
          theme === 'dark'
            ? `rgba(245, 251, 255, ${alpha.toFixed(3)})`
            : `rgba(138, 184, 238, ${(alpha * 0.78).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius * (1 - progress * 0.35), 0, Math.PI * 2);
        ctx.fill();
      }
    };

    rafId = window.requestAnimationFrame(frame);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(earlyRescanTimer);
      window.clearTimeout(initialRescanTimer);
      window.clearTimeout(secondRescanTimer);
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      if (mutationTimer !== null) window.clearTimeout(mutationTimer);
      mutationObserver.disconnect();
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerleave', handlePointerLeave);
    };
  }, [isActive, location.pathname]);

  if (!isActive) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-testid="snowfall-canvas"
      className="pointer-events-none fixed inset-0 z-[15] block h-dvh w-dvw select-none"
      style={{
        width: '100dvw',
        height: '100dvh',
        contain: 'layout style',
        transform: 'translateZ(0)',
      }}
    />
  );
}
