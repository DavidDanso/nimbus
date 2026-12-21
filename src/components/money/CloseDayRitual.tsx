import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { RotateCcw, ShieldCheck, Sparkles, Volume2, VolumeX } from 'lucide-react';
import { CoachNoteCard } from '../advice/CoachNoteCard';
import { StatusChip } from '../ui/StatusChip';
import { formatMoney } from '../../domain/currencies';
import { computeDayTotals, type WalletCheckResult } from '../../domain/money';
import type { MoneyDay } from '../../domain/types';
import { useMotionLevel } from '../../motion/MotionProvider';
import { useMatchedGsap } from '../../motion/gsap-setup';
import {
  playCloseDayRitualSound,
  primeCloseDayAudio,
  resolveCloseDayOutcome,
  type CloseDayOutcome,
} from '../../motion/close-day-sound';
import { MOTION_EASINGS } from '../../motion/tokens';

interface CloseDayRitualProps {
  day: MoneyDay;
  walletCheck?: WalletCheckResult | null;
  xpAwarded?: number;
  soundEnabled?: boolean;
  onToggleSound?: () => void;
  onDone: () => void;
}

interface CanvasParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  alpha: number;
  life: number;
  maxLife: number;
  color: string;
  shape: 'dot' | 'diamond' | 'spark';
  rotation: number;
  vRot: number;
}

interface OutcomeVisualTheme {
  eyebrow: string;
  badgeLabel: string;
  chipVariant: 'emerald' | 'spark' | 'brand' | 'rose' | 'neutral';
  ringStart: string;
  ringEnd: string;
  netColor: string;
  auraRgb: string;
  shockwaveColor: string;
  particlePalette: readonly string[];
  particleCount: number;
  particleSpeed: number;
}

const OUTCOME_THEMES: Record<CloseDayOutcome, OutcomeVisualTheme> = {
  profit: {
    eyebrow: 'PROFIT',
    badgeLabel: 'Profit day sealed',
    chipVariant: 'emerald',
    ringStart: 'var(--emerald-solid)',
    ringEnd: 'var(--spark-aqua)',
    netColor: 'var(--emerald-text)',
    auraRgb: '11, 127, 88',
    shockwaveColor: 'var(--emerald-solid)',
    particlePalette: ['#34D399', '#6EEBB8', '#35C9E8', '#F2B544', '#FFFFFF'],
    particleCount: 40,
    particleSpeed: 1.15,
  },
  nospend: {
    eyebrow: 'NO-SPEND',
    badgeLabel: 'No-spend day sealed',
    chipVariant: 'spark',
    ringStart: 'var(--accent-solid)',
    ringEnd: 'var(--spark-aqua)',
    netColor: 'var(--emerald-text)',
    auraRgb: '53, 201, 232',
    shockwaveColor: 'var(--spark-aqua)',
    particlePalette: ['#35C9E8', '#7DB2FF', '#6EEBB8', '#E0ECFD', '#FFFFFF'],
    particleCount: 42,
    particleSpeed: 1.1,
  },
  balanced: {
    eyebrow: 'BALANCED',
    badgeLabel: 'Balanced day sealed',
    chipVariant: 'brand',
    ringStart: 'var(--accent-solid)',
    ringEnd: 'var(--spark-aqua)',
    netColor: 'var(--text-primary)',
    auraRgb: '29, 99, 224',
    shockwaveColor: 'var(--accent-solid)',
    particlePalette: ['#7DB2FF', '#35C9E8', '#C6DCFF', '#FFFFFF'],
    particleCount: 24,
    particleSpeed: 0.9,
  },
  loss: {
    eyebrow: 'DEFICIT',
    badgeLabel: 'Day sealed & locked',
    chipVariant: 'neutral',
    ringStart: 'var(--crimson-solid)',
    ringEnd: 'var(--amber-solid)',
    netColor: 'var(--crimson-text)',
    auraRgb: '201, 37, 74',
    shockwaveColor: 'var(--crimson-solid)',
    particlePalette: ['#EE5575', '#F27C95', '#F2B544', '#9DB0C9'],
    particleCount: 20,
    particleSpeed: 0.72,
  },
};

// 24 machined compass tick marks around the 156x156 vault dial
const DIAL_TICKS = Array.from({ length: 24 }, (_, idx) => {
  const angleDeg = idx * 15;
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  const isMajor = idx % 6 === 0;
  const rInner = isMajor ? 66 : 69;
  const rOuter = 74;
  return {
    idx,
    isMajor,
    x1: 78 + Math.cos(rad) * rInner,
    y1: 78 + Math.sin(rad) * rInner,
    x2: 78 + Math.cos(rad) * rOuter,
    y2: 78 + Math.sin(rad) * rOuter,
  };
});

/**
 * Lazy-loaded Close-the-Day Vault Seal Ritual:
 * - Synchronized GSAP + DrawSVG multi-phase vault dial & padlock choreography
 * - High-DPI 60fps <canvas> radial particle burst (auto-terminates, full motion only)
 * - Studio Web Audio procedural soundscape (mechanical vault latch + stereo hall reverb chord)
 * - Full / Subtle / Off + prefers-reduced-motion support, skippable via Skip / Esc / Enter,
 *   and replayable on demand. Data is ALREADY persisted to IndexedDB before mount.
 */
export function CloseDayRitual({
  day,
  walletCheck = null,
  xpAwarded = 0,
  soundEnabled = true,
  onToggleSound,
  onDone,
}: CloseDayRitualProps) {
  const { level } = useMotionLevel();
  const uid = useId().replace(/:/g, '');
  const scopeRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const timelineRef = useRef<gsap.core.Timeline | null>(null);
  const rafRef = useRef<number | null>(null);
  const stopAudioRef = useRef<(() => void) | null>(null);
  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;

  const totals = useMemo(() => computeDayTotals(day), [day]);
  const outcome = useMemo(() => resolveCloseDayOutcome(day, totals.net), [day, totals.net]);
  const theme = OUTCOME_THEMES[outcome];

  const [replayNonce, setReplayNonce] = useState(0);
  const [animating, setAnimating] = useState(level !== 'off');
  const [skipped, setSkipped] = useState(level === 'off');
  const [displayNet, setDisplayNet] = useState(level === 'full' ? 0 : totals.net);

  const stopParticles = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
    }
  }, []);

  const launchCanvasBurst = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const cx = rect.width / 2;
    const cy = Math.min(rect.height * 0.44, 128);
    const particles: CanvasParticle[] = [];

    for (let i = 0; i < theme.particleCount; i += 1) {
      const baseAngle = (i / theme.particleCount) * Math.PI * 2;
      const angle = baseAngle + (Math.sin(i * 12.9898) * 0.24);
      const ringOffset = 46 + (i % 3) * 8;
      const speed = (1.6 + (i % 5) * 0.72) * theme.particleSpeed;
      const shapes: CanvasParticle['shape'][] = ['spark', 'diamond', 'dot'];
      particles.push({
        x: cx + Math.cos(angle) * ringOffset,
        y: cy + Math.sin(angle) * ringOffset,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - (outcome === 'loss' ? 0.05 : 0.35),
        size: i % 4 === 0 ? 4.4 : i % 2 === 0 ? 3.1 : 2.1,
        alpha: 1,
        life: 0,
        maxLife: 42 + (i % 6) * 5,
        color: theme.particlePalette[i % theme.particlePalette.length],
        shape: shapes[i % shapes.length],
        rotation: angle,
        vRot: ((i % 2 === 0 ? 1 : -1) * 0.09),
      });
    }

    stopParticles();

    const step = () => {
      ctx.clearRect(0, 0, rect.width, rect.height);
      let alive = false;

      for (const p of particles) {
        p.life += 1;
        if (p.life >= p.maxLife) continue;
        alive = true;

        p.x += p.vx;
        p.y += p.vy;
        p.vx *= 0.945;
        p.vy *= 0.945;
        p.vy += outcome === 'loss' ? 0.025 : -0.012;
        p.rotation += p.vRot;

        const progress = p.life / p.maxLife;
        const twinkle = 0.8 + 0.2 * Math.sin(p.life * 0.45);
        p.alpha = Math.max(0, (1 - Math.pow(progress, 1.55)) * twinkle);

        ctx.save();
        ctx.globalAlpha = p.alpha;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rotation);
        ctx.fillStyle = p.color;

        if (p.shape === 'diamond') {
          const s = p.size * (1 - progress * 0.35);
          ctx.beginPath();
          ctx.moveTo(0, -s * 1.35);
          ctx.lineTo(s * 0.78, 0);
          ctx.lineTo(0, s * 1.35);
          ctx.lineTo(-s * 0.78, 0);
          ctx.closePath();
          ctx.fill();
        } else if (p.shape === 'spark') {
          const len = p.size * 2.2 * (1 - progress * 0.4);
          const th = Math.max(1.2, p.size * 0.48);
          ctx.beginPath();
          if (typeof ctx.roundRect === 'function') {
            ctx.roundRect(-len / 2, -th / 2, len, th, th / 2);
          } else {
            ctx.rect(-len / 2, -th / 2, len, th);
          }
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.arc(0, 0, p.size * 0.65, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.restore();
      }

      if (alive) {
        rafRef.current = window.requestAnimationFrame(step);
      } else {
        rafRef.current = null;
        ctx.clearRect(0, 0, rect.width, rect.height);
      }
    };

    rafRef.current = window.requestAnimationFrame(step);
  }, [outcome, stopParticles, theme.particleCount, theme.particlePalette, theme.particleSpeed]);

  const handleSkip = useCallback(() => {
    if (timelineRef.current) {
      timelineRef.current.progress(1);
    }
    stopParticles();
    stopAudioRef.current?.();
    stopAudioRef.current = null;
    setDisplayNet(totals.net);
    setAnimating(false);
    setSkipped(true);
  }, [stopParticles, totals.net]);

  const handleReplay = useCallback(() => {
    if (level === 'off') {
      // Even when motion is off, let the user audition the studio sound on explicit Replay
      primeCloseDayAudio();
      stopAudioRef.current?.();
      stopAudioRef.current = playCloseDayRitualSound(outcome, {
        enabled: soundEnabledRef.current,
        subtle: true,
      });
      return;
    }
    primeCloseDayAudio();
    stopParticles();
    stopAudioRef.current?.();
    stopAudioRef.current = null;
    setSkipped(false);
    setAnimating(true);
    setDisplayNet(level === 'full' ? 0 : totals.net);
    setReplayNonce((n) => n + 1);
  }, [level, outcome, stopParticles, totals.net]);

  // Cleanup audio and RAF on unmount
  useEffect(() => {
    return () => {
      stopParticles();
      stopAudioRef.current?.();
      stopAudioRef.current = null;
    };
  }, [stopParticles]);

  // Play sound once on motion='off' mount if sound is enabled (visual stays static)
  useEffect(() => {
    if (level !== 'off') return;
    setDisplayNet(totals.net);
    setAnimating(false);
    setSkipped(true);
    if (soundEnabledRef.current) {
      stopAudioRef.current?.();
      stopAudioRef.current = playCloseDayRitualSound(outcome, {
        enabled: true,
        subtle: true,
      });
    }
  }, [level, outcome, totals.net]);

  useEffect(() => {
    if (!animating) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!scopeRef.current?.closest('dialog[open]')) return;
      if (e.key === 'Escape' || e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        handleSkip();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [animating, handleSkip]);

  useMatchedGsap(
    scopeRef,
    level,
    ({ gsap, level: activeLevel }) => {
      if (skipped) return;

      const isFull = activeLevel === 'full';
      const isSubtle = activeLevel === 'subtle';

      // Trigger synchronized studio soundscape
      stopAudioRef.current?.();
      stopAudioRef.current = playCloseDayRitualSound(outcome, {
        enabled: soundEnabledRef.current,
        subtle: isSubtle,
      });

      const tl = gsap.timeline({
        defaults: { ease: MOTION_EASINGS.gsapOut },
        onComplete: () => {
          setDisplayNet(totals.net);
          setAnimating(false);
        },
      });
      timelineRef.current = tl;

      if (isSubtle) {
        setDisplayNet(totals.net);
        tl.fromTo(
          '.ritual-dial-shell',
          { opacity: 0.4, scale: 0.96 },
          { opacity: 1, scale: 1, duration: 0.3 },
          0
        );
        tl.fromTo(
          '.ritual-seal-ring',
          { drawSVG: '0%' },
          { drawSVG: '100%', duration: 0.42, ease: 'power2.out' },
          0.06
        );
        tl.fromTo(
          '.ritual-seal-check',
          { drawSVG: '0%' },
          { drawSVG: '100%', duration: 0.24, ease: 'power2.out' },
          0.32
        );
        tl.fromTo(
          '.ritual-sealed-badge, .ritual-meta-pill, .ritual-entry-chip, .ritual-coach-wrap',
          { opacity: 0, y: 5 },
          { opacity: 1, y: 0, duration: 0.28, stagger: 0.05 },
          0.26
        );
        return;
      }

      // -----------------------------------------------------------------
      // FULL MOTION: 1.48s Luxury Mechanical Vault Seal Choreography
      // -----------------------------------------------------------------
      const counterProxy = { value: 0 };

      // 0. Stage ambient aura & vault dial entrance (0.00 -> 0.34s)
      tl.fromTo(
        '.ritual-aura',
        { opacity: 0, scale: 0.55 },
        { opacity: 0.85, scale: 1, duration: 0.55, ease: 'power2.out' },
        0
      );
      tl.fromTo(
        '.ritual-dial-shell',
        { opacity: 0, scale: 0.86 },
        { opacity: 1, scale: 1, duration: 0.36, ease: 'power3.out' },
        0
      );

      // 1. Ledger summary pills converge smoothly into alignment (0.04 -> 0.36s)
      tl.fromTo(
        '.ritual-entry-chip',
        { opacity: 0, y: -10, scale: 0.94 },
        { opacity: 1, y: 0, scale: 1, duration: 0.32, stagger: 0.06, ease: 'power3.out' },
        0.04
      );

      // 2. Precision dial sweep: compass ticks + inner orbital + glowing DrawSVG arc + comet tip + rolling figure (0.14 -> 0.66s)
      tl.fromTo(
        '.ritual-compass-ticks',
        { rotation: -28, transformOrigin: '78px 78px', opacity: 0.35 },
        { rotation: 0, opacity: 1, duration: 0.54, ease: 'power3.out' },
        0.12
      );
      tl.fromTo(
        '.ritual-inner-orbit',
        { rotation: 115, transformOrigin: '78px 78px', opacity: 0.2 },
        { rotation: 0, opacity: 0.65, duration: 0.56, ease: 'power2.inOut' },
        0.12
      );
      tl.fromTo(
        '.ritual-seal-ring',
        { drawSVG: '0%' },
        { drawSVG: '100%', duration: 0.52, ease: 'power2.inOut' },
        0.14
      );
      tl.fromTo(
        '.ritual-comet-arm',
        { rotation: 0, transformOrigin: '78px 78px', opacity: 0 },
        { rotation: 360, opacity: 1, duration: 0.52, ease: 'power2.inOut' },
        0.14
      );
      tl.to('.ritual-comet-arm', { opacity: 0, duration: 0.14 }, 0.63);

      // Smooth numeric roll from 0 to exact final Day Result synced to the ring sweep
      tl.to(
        counterProxy,
        {
          value: totals.net,
          duration: 0.52,
          ease: 'power2.out',
          onUpdate: () => {
            setDisplayNet(Math.round(counterProxy.value * 100) / 100);
          },
          onComplete: () => {
            setDisplayNet(totals.net);
          },
        },
        0.14
      );

      // 3. EXACT LOCK MOMENT (t = 0.66s) — synced to Mechanical Latch + Sub-Bass + Stereo Reverb Chord
      tl.call(
        () => {
          launchCanvasBurst();
        },
        [],
        0.66
      );

      // Tactile vault recoil impulse
      tl.to(
        '.ritual-dial-shell',
        { scale: 0.955, duration: 0.085, ease: 'power2.in' },
        0.65
      ).to(
        '.ritual-dial-shell',
        { scale: 1.032, duration: 0.13, ease: 'power2.out' },
        0.735
      ).to(
        '.ritual-dial-shell',
        { scale: 1, duration: 0.18, ease: 'power2.out' },
        0.865
      );

      // Dual concentric sonar shockwave rings
      tl.fromTo(
        '.ritual-shockwave-1',
        { scale: 0.78, opacity: 0.72, transformOrigin: '50% 50%' },
        { scale: 1.72, opacity: 0, duration: 0.56, ease: 'power2.out' },
        0.66
      );
      tl.fromTo(
        '.ritual-shockwave-2',
        { scale: 0.82, opacity: 0.45, transformOrigin: '50% 50%' },
        { scale: 1.98, opacity: 0, duration: 0.68, ease: 'power2.out' },
        0.73
      );

      // Single diagonal glass specular light sweep across the card
      tl.fromTo(
        '.ritual-sheen',
        { xPercent: -140, opacity: 0.55 },
        { xPercent: 180, opacity: 0, duration: 0.78, ease: 'power2.out' },
        0.66
      );

      // Aura bloom pulse settle
      tl.to(
        '.ritual-aura',
        { scale: 1.18, opacity: 1, duration: 0.18, ease: 'power2.out' },
        0.66
      ).to(
        '.ritual-aura',
        { scale: 1, opacity: 0.7, duration: 0.55, ease: 'power2.out' },
        0.84
      );

      // 4. Padlock shackle snaps shut + DrawSVG checkmark + Outcome & XP stamps (0.68 -> 1.12s)
      tl.fromTo(
        '.ritual-sealed-badge',
        { opacity: 0, y: 8, scale: 0.9 },
        { opacity: 1, y: 0, scale: 1, duration: 0.34, ease: 'back.out(2.1)' },
        0.68
      );
      tl.fromTo(
        '.ritual-lock-shackle',
        { y: -3.5 },
        { y: 0, duration: 0.24, ease: 'bounce.out' },
        0.69
      );
      tl.fromTo(
        '.ritual-seal-check',
        { drawSVG: '0%' },
        { drawSVG: '100%', duration: 0.28, ease: 'power2.out' },
        0.74
      );
      tl.fromTo(
        '.ritual-meta-pill',
        { opacity: 0, y: 6, scale: 0.92 },
        { opacity: 1, y: 0, scale: 1, duration: 0.3, stagger: 0.08, ease: 'back.out(1.7)' },
        0.82
      );

      // 5. Coach Note settles up calmly (0.94 -> 1.32s)
      tl.fromTo(
        '.ritual-coach-wrap',
        { opacity: 0, y: 12 },
        { opacity: 1, y: 0, duration: 0.36, ease: 'power3.out' },
        0.94
      );

      // Subtle breathing settle on full completion
      if (isFull) {
        tl.to({}, { duration: 0.16 });
      }
    },
    [day.date, outcome, replayNonce, skipped, totals.net]
  );

  const formattedNet = `${displayNet > 0 ? '+' : ''}${formatMoney(displayNet, day.currency)}`;
  const entryCount = day.incomes.length + day.expenses.length;
  const walletReconciled =
    walletCheck?.status === 'reconciled' || walletCheck?.status === 'baseline';

  return (
    <div ref={scopeRef} className="space-y-4">
      <div
        className="relative flex flex-col items-center overflow-hidden rounded-[var(--radius-hero)] border px-5 pt-11 pb-6 text-center"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-subtle)',
          boxShadow: 'var(--shadow-sm)',
        }}
      >
        {/* High-DPI 60fps micro-particle canvas (full motion only, auto-terminates) */}
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full"
        />

        {/* Subtle outcome-tinted radial spotlight aura */}
        <div
          aria-hidden="true"
          className="ritual-aura pointer-events-none absolute left-1/2 top-16 h-56 w-56 -translate-x-1/2 rounded-full blur-2xl"
          style={{
            background: `radial-gradient(circle, rgba(${theme.auraRgb}, 0.24) 0%, rgba(${theme.auraRgb}, 0.06) 48%, transparent 74%)`,
            opacity: level === 'off' ? 0.65 : undefined,
          }}
        />

        {/* Single diagonal glass specular sweep (fires once at vault lock) */}
        {level === 'full' && (
          <div
            aria-hidden="true"
            className="ritual-sheen pointer-events-none absolute inset-y-0 -left-1/3 w-1/2 -skew-x-12 opacity-0"
            style={{
              background:
                'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.16) 50%, transparent 100%)',
            }}
          />
        )}

        {/* Top control strip: Sound toggle + Skip */}
        <div className="absolute right-3 top-3 z-20 flex items-center gap-1.5">
          {onToggleSound && (
            <button
              type="button"
              onClick={onToggleSound}
              aria-label={soundEnabled ? 'Mute close-day sound' : 'Unmute close-day sound'}
              title={soundEnabled ? 'Sound on' : 'Sound muted'}
              className="compact-target inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: soundEnabled ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
            >
              {soundEnabled ? (
                <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">{soundEnabled ? 'Sound' : 'Muted'}</span>
            </button>
          )}
          {animating && (
            <button
              type="button"
              data-testid="skip-close-ritual"
              onClick={handleSkip}
              className="compact-target rounded-md border px-2.5 py-1 text-[11px] font-medium"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-secondary)',
              }}
            >
              Skip
            </button>
          )}
        </div>

        {/* Settling ledger summary chips */}
        <div
          className="relative z-10 mb-4 flex flex-wrap items-center justify-center gap-2 text-xs"
          style={{ color: 'var(--text-muted)' }}
        >
          <span
            className="ritual-entry-chip inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <span>In</span>
            <strong className="font-mono-num" style={{ color: 'var(--text-primary)' }}>
              {formatMoney(totals.income, day.currency)}
            </strong>
          </span>
          <span
            className="ritual-entry-chip inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <span>Out</span>
            <strong className="font-mono-num" style={{ color: 'var(--text-primary)' }}>
              {formatMoney(totals.spent, day.currency)}
            </strong>
          </span>
          {totals.savings > 0 && (
            <span
              className="ritual-entry-chip inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <span>Saved</span>
              <strong className="font-mono-num" style={{ color: 'var(--emerald-text)' }}>
                {formatMoney(totals.savings, day.currency)}
              </strong>
            </span>
          )}
        </div>

        {/* Precision Machined Vault Dial (156x156) */}
        <div className="ritual-dial-shell relative z-10 flex h-40 w-40 items-center justify-center">
          {/* Dual sonar shockwave rings (full motion impact) */}
          {level === 'full' && (
            <>
              <div
                aria-hidden="true"
                className="ritual-shockwave-1 pointer-events-none absolute inset-2 rounded-full border-2 opacity-0"
                style={{ borderColor: theme.shockwaveColor }}
              />
              <div
                aria-hidden="true"
                className="ritual-shockwave-2 pointer-events-none absolute inset-2 rounded-full border opacity-0"
                style={{ borderColor: theme.shockwaveColor }}
              />
            </>
          )}

          <svg
            width="156"
            height="156"
            viewBox="0 0 156 156"
            fill="none"
            aria-hidden="true"
            className="absolute inset-0"
          >
            <defs>
              <linearGradient id={`vault-grad-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor={theme.ringStart} />
                <stop offset="100%" stopColor={theme.ringEnd} />
              </linearGradient>
              <filter id={`vault-glow-${uid}`} x="-20%" y="-20%" width="140%" height="140%">
                <feGaussianBlur stdDeviation="2.4" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            {/* 24 precision perimeter ticks */}
            <g className="ritual-compass-ticks">
              {DIAL_TICKS.map((t) => (
                <line
                  key={t.idx}
                  x1={t.x1}
                  y1={t.y1}
                  x2={t.x2}
                  y2={t.y2}
                  stroke={t.isMajor ? 'var(--border-strong)' : 'var(--track-inactive)'}
                  strokeWidth={t.isMajor ? 1.75 : 1.1}
                  strokeLinecap="round"
                />
              ))}
            </g>

            {/* Inner counter-rotating dashed precision orbit */}
            <circle
              className="ritual-inner-orbit"
              cx="78"
              cy="78"
              r="51"
              stroke="var(--border-strong)"
              strokeWidth="1"
              strokeDasharray="3 5"
              opacity={level === 'off' ? 0.55 : undefined}
            />

            {/* Inactive ring track */}
            <circle
              cx="78"
              cy="78"
              r="60"
              stroke="var(--track-inactive)"
              strokeWidth="4.5"
            />

            {/* Main glowing DrawSVG seal arc */}
            <g transform="rotate(-90 78 78)">
              <circle
                className="ritual-seal-ring"
                cx="78"
                cy="78"
                r="60"
                stroke={`url(#vault-grad-${uid})`}
                strokeWidth="5"
                strokeLinecap="round"
                filter={`url(#vault-glow-${uid})`}
              />
            </g>

            {/* Leading comet spark orbiting the arc tip */}
            {level === 'full' && (
              <g className="ritual-comet-arm" opacity="0">
                <circle
                  cx="78"
                  cy="18"
                  r="4.2"
                  fill={theme.ringEnd}
                  filter={`url(#vault-glow-${uid})`}
                />
                <circle cx="78" cy="18" r="2" fill="#FFFFFF" />
              </g>
            )}
          </svg>

          {/* Center vault numeric readout */}
          <div className="relative z-10 flex flex-col items-center px-3">
            <span
              className="text-[10px] font-semibold uppercase tracking-[0.12em]"
              style={{ color: 'var(--text-muted)' }}
            >
              {theme.eyebrow}
            </span>
            <div
              data-testid="close-ritual-net"
              className="font-mono-num mt-0.5 text-base font-bold tracking-tight"
              style={{ color: theme.netColor }}
            >
              {formattedNet}
            </div>
            <span className="mt-0.5 text-[10px]" style={{ color: 'var(--text-muted)' }}>
              {day.isNoSpend
                ? 'Zero spent'
                : `${entryCount} ${entryCount === 1 ? 'entry' : 'entries'}`}
            </span>
          </div>
        </div>

        {/* Animated Padlock + Checkmark Seal Badge & Meta Pills */}
        <div className="relative z-10 mt-4 flex flex-wrap items-center justify-center gap-2">
          <StatusChip
            variant={theme.chipVariant}
            className="ritual-sealed-badge py-1 px-3 text-xs font-semibold"
          >
            {/* Vault padlock with animated snapping shackle */}
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                className="ritual-lock-shackle"
                d="M5 7V5.2C5 3.55 6.34 2.2 8 2.2C9.66 2.2 11 3.55 11 5.2V7"
                stroke="currentColor"
                strokeWidth="1.65"
                strokeLinecap="round"
              />
              <rect
                x="3.2"
                y="7"
                width="9.6"
                height="7.2"
                rx="2"
                stroke="currentColor"
                strokeWidth="1.65"
              />
              <path
                className="ritual-seal-check"
                d="M6.1 10.7L7.5 12L10.1 9.3"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span>{theme.badgeLabel}</span>
          </StatusChip>

          {walletReconciled && (
            <StatusChip variant="emerald" className="ritual-meta-pill py-1 px-2.5 text-[11px]">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Wallet reconciled</span>
            </StatusChip>
          )}

          {xpAwarded > 0 && (
            <StatusChip variant="brand" className="ritual-meta-pill py-1 px-2.5 text-[11px] font-mono-num">
              <Sparkles className="h-3 w-3" aria-hidden="true" />
              <span>+{xpAwarded} XP</span>
            </StatusChip>
          )}
        </div>
      </div>

      {day.advice && (
        <div className="ritual-coach-wrap">
          <CoachNoteCard note={day.advice} label="Coach note" />
        </div>
      )}

      <div className="flex items-center justify-between gap-2 pt-1">
        <button
          type="button"
          onClick={handleReplay}
          className="btn-tactile inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--radius-control)] border px-3 py-1.5 text-xs font-medium"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-secondary)',
          }}
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          Replay
        </button>

        <button
          type="button"
          onClick={onDone}
          className="btn-ink btn-primary-sheen btn-tactile min-h-[40px] px-5 py-2 text-sm font-semibold"
        >
          Done
        </button>
      </div>
    </div>
  );
}

export default CloseDayRitual;
