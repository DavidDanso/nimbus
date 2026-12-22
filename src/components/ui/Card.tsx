import { useRef, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { useMotionLevel } from '../../motion/MotionProvider';
import { MOTION_LIMITS } from '../../motion/tokens';

interface CardProps {
  children: ReactNode;
  className?: string;
  /** Enables pointer-following spotlight border glow + subtle <= 3deg tilt (Full motion & fine pointers only) */
  interactive?: boolean;
  style?: CSSProperties;
  id?: string;
  'data-testid'?: string;
}

export function Card({
  children,
  className = '',
  interactive = false,
  style,
  id,
  'data-testid': testId,
}: CardProps) {
  const { level, isCoarsePointer } = useMotionLevel();
  const cardRef = useRef<HTMLElement>(null);
  const rectRef = useRef<DOMRect | null>(null);
  const rafRef = useRef<number | null>(null);

  const depthEnabled = interactive && level === 'full' && !isCoarsePointer;

  const handlePointerEnter = () => {
    if (!depthEnabled || !cardRef.current) return;
    rectRef.current = cardRef.current.getBoundingClientRect();
    cardRef.current.style.willChange = 'transform';
  };

  const handlePointerMove = (e: PointerEvent<HTMLElement>) => {
    if (!depthEnabled || !cardRef.current) return;
    const el = cardRef.current;
    const clientX = e.clientX;
    const clientY = e.clientY;

    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
    }

    rafRef.current = requestAnimationFrame(() => {
      const rect = rectRef.current ?? el.getBoundingClientRect();
      rectRef.current = rect;
      if (rect.width <= 0 || rect.height <= 0) return;
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const nx = (x / rect.width - 0.5) * 2; // -1..1
      const ny = (y / rect.height - 0.5) * 2; // -1..1
      const maxDeg = MOTION_LIMITS.maxCardTiltDeg;
      const rotateY = Number((nx * maxDeg).toFixed(2));
      const rotateX = Number((-ny * maxDeg).toFixed(2));

      el.style.setProperty('--spot-x', `${Math.round(x)}px`);
      el.style.setProperty('--spot-y', `${Math.round(y)}px`);
      el.style.setProperty('--spot-opacity', '1');
      el.style.transform = `perspective(900px) rotateX(${rotateX}deg) rotateY(${rotateY}deg)`;
      rafRef.current = null;
    });
  };

  const handlePointerLeave = () => {
    rectRef.current = null;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (!cardRef.current) return;
    const el = cardRef.current;
    el.style.setProperty('--spot-opacity', '0');
    el.style.transform = '';
    // Remove will-change after return settles so compositor memory stays clean
    window.setTimeout(() => {
      if (cardRef.current && cardRef.current.style.transform === '') {
        cardRef.current.style.willChange = '';
      }
    }, 240);
  };

  return (
    <section
      ref={cardRef}
      id={id}
      data-testid={testId}
      data-snow-surface="card"
      onPointerEnter={depthEnabled ? handlePointerEnter : undefined}
      onPointerMove={depthEnabled ? handlePointerMove : undefined}
      onPointerLeave={depthEnabled ? handlePointerLeave : undefined}
      className={`relative rounded-[var(--radius-card)] border p-5 ${depthEnabled ? 'nimbus-depth-card' : ''} ${className}`}
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
        boxShadow: 'var(--shadow-card)',
        ...style,
      }}
    >
      {children}
    </section>
  );
}
