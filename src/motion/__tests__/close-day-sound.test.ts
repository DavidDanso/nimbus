import { describe, expect, it } from 'vitest';
import {
  playCloseDayRitualSound,
  primeCloseDayAudio,
  resolveCloseDayOutcome,
} from '../close-day-sound';

describe('motion/close-day-sound', () => {
  it('classifies Money close-day outcomes accurately for all four states', () => {
    expect(resolveCloseDayOutcome({ isNoSpend: true }, 0)).toBe('nospend');
    expect(resolveCloseDayOutcome({ isNoSpend: true }, 120)).toBe('nospend');
    expect(resolveCloseDayOutcome({ isNoSpend: false }, 45.5)).toBe('profit');
    expect(resolveCloseDayOutcome({ isNoSpend: false }, 0)).toBe('balanced');
    expect(resolveCloseDayOutcome({ isNoSpend: false }, -136)).toBe('loss');
  });

  it('safely no-ops when muted or when Web Audio is unavailable in Node/SSR', () => {
    expect(() => primeCloseDayAudio()).not.toThrow();
    const stopMuted = playCloseDayRitualSound('profit', { enabled: false });
    expect(typeof stopMuted).toBe('function');
    expect(() => stopMuted()).not.toThrow();

    const stopNode = playCloseDayRitualSound('loss', { enabled: true });
    expect(typeof stopNode).toBe('function');
    expect(() => stopNode()).not.toThrow();
  });
});
