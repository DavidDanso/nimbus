/**
 * Subtle Web Audio API feedback synthesizer (off by default in Settings).
 * Generates soft tones with zero external audio files.
 */

let sharedCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedCtx) {
    sharedCtx = new Ctor();
  }
  if (sharedCtx.state === 'suspended') {
    void sharedCtx.resume().catch(() => {});
  }
  return sharedCtx;
}

function playToneSequence(
  notes: Array<{
    freq: number;
    delaySec: number;
    durationSec: number;
    gain: number;
    type?: OscillatorType;
  }>
): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  const base = ctx.currentTime;
  for (const n of notes) {
    const osc = ctx.createOscillator();
    const gainNode = ctx.createGain();
    osc.type = n.type ?? 'sine';
    osc.frequency.setValueAtTime(n.freq, base + n.delaySec);

    gainNode.gain.setValueAtTime(0.0001, base + n.delaySec);
    gainNode.gain.exponentialRampToValueAtTime(n.gain, base + n.delaySec + 0.012);
    gainNode.gain.exponentialRampToValueAtTime(
      0.0001,
      base + n.delaySec + n.durationSec
    );

    osc.connect(gainNode);
    gainNode.connect(ctx.destination);
    osc.start(base + n.delaySec);
    osc.stop(base + n.delaySec + n.durationSec + 0.02);
  }
}

export type SubtleSoundKind =
  | 'save'
  | 'coin'
  | 'green'
  | 'verdict-green'
  | 'verdict-red'
  | 'levelUp'
  | 'milestone'
  | 'quiz-ready'
  | 'quiz-step'
  | 'quiz-submit';

function playSoftLowThump(): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  const base = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gainNode = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(140, base);
  osc.frequency.exponentialRampToValueAtTime(86, base + 0.14);

  gainNode.gain.setValueAtTime(0.0001, base);
  gainNode.gain.exponentialRampToValueAtTime(0.026, base + 0.015);
  gainNode.gain.exponentialRampToValueAtTime(0.0001, base + 0.16);

  osc.connect(gainNode);
  gainNode.connect(ctx.destination);
  osc.start(base);
  osc.stop(base + 0.18);
}

export function playSubtleSound(
  enabled: boolean,
  kind: SubtleSoundKind
): void {
  if (!enabled) return;
  try {
    if (kind === 'save') {
      playToneSequence([{ freq: 520, delaySec: 0, durationSec: 0.08, gain: 0.03 }]);
    } else if (kind === 'coin') {
      // Soft metallic two-partial coin tick for income saves
      playToneSequence([
        { freq: 987.77, delaySec: 0, durationSec: 0.07, gain: 0.024, type: 'triangle' },
        { freq: 1318.51, delaySec: 0.045, durationSec: 0.12, gain: 0.028, type: 'sine' },
      ]);
    } else if (kind === 'green' || kind === 'verdict-green') {
      // Short rising two-note chime for green verdict (very low volume)
      playToneSequence([
        { freq: 523.25, delaySec: 0, durationSec: 0.1, gain: 0.024 },
        { freq: 659.25, delaySec: 0.085, durationSec: 0.14, gain: 0.026 },
      ]);
    } else if (kind === 'verdict-red') {
      // Soft low thump for red verdict (very low volume)
      playSoftLowThump();
    } else if (kind === 'quiz-ready') {
      // Crisp, warm two-note studio chime when tailored AI quiz questions arrive
      playToneSequence([
        { freq: 587.33, delaySec: 0, durationSec: 0.085, gain: 0.026, type: 'sine' },
        { freq: 880.0, delaySec: 0.075, durationSec: 0.14, gain: 0.03, type: 'triangle' },
      ]);
    } else if (kind === 'quiz-step') {
      // Subtle tactile click-tick when stepping to the next quiz question
      playToneSequence([
        { freq: 660, delaySec: 0, durationSec: 0.055, gain: 0.018, type: 'triangle' },
      ]);
    } else if (kind === 'quiz-submit') {
      // Confident ascending triad on submitting all quiz answers
      playToneSequence([
        { freq: 523.25, delaySec: 0, durationSec: 0.08, gain: 0.025, type: 'sine' },
        { freq: 659.25, delaySec: 0.065, durationSec: 0.085, gain: 0.027, type: 'sine' },
        { freq: 783.99, delaySec: 0.13, durationSec: 0.15, gain: 0.03, type: 'triangle' },
      ]);
    } else if (kind === 'levelUp') {
      // Short ascending chime on level-up
      playToneSequence([
        { freq: 587.33, delaySec: 0, durationSec: 0.09, gain: 0.03 },
        { freq: 739.99, delaySec: 0.075, durationSec: 0.09, gain: 0.032 },
        { freq: 880.0, delaySec: 0.15, durationSec: 0.18, gain: 0.036 },
      ]);
    } else {
      playToneSequence([
        { freq: 523.25, delaySec: 0, durationSec: 0.11, gain: 0.04 },
        { freq: 659.25, delaySec: 0.09, durationSec: 0.11, gain: 0.04 },
        { freq: 783.99, delaySec: 0.18, durationSec: 0.18, gain: 0.045 },
      ]);
    }
  } catch {
    // Ignore Web Audio restrictions cleanly
  }
}
