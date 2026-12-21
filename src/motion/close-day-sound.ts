import type { MoneyDay } from '../domain/types';

export type CloseDayOutcome = 'profit' | 'nospend' | 'balanced' | 'loss';

/**
 * Pure outcome classifier for the Money Close-Day ritual (visual palette + soundscape).
 */
export function resolveCloseDayOutcome(
  day: Pick<MoneyDay, 'isNoSpend'>,
  net: number
): CloseDayOutcome {
  if (day.isNoSpend) return 'nospend';
  if (net > 0) return 'profit';
  if (net < 0) return 'loss';
  return 'balanced';
}

interface CloseDaySoundOptions {
  enabled?: boolean;
  subtle?: boolean;
}

let sharedCtx: AudioContext | null = null;
let cachedReverbBuffer: AudioBuffer | null = null;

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
  return sharedCtx;
}

/**
 * Must be called synchronously inside the user's click/submit gesture before async DB work
 * so Safari, Chrome, and Android browsers unlock AudioContext reliably.
 */
export function primeCloseDayAudio(): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    // Warm the stereo impulse response buffer ahead of the ritual start
    if (!cachedReverbBuffer || cachedReverbBuffer.sampleRate !== ctx.sampleRate) {
      cachedReverbBuffer = buildStudioHallImpulse(ctx, 1.35, 2.8);
    }
  } catch {
    // Ignore restricted audio environments cleanly
  }
}

/**
 * Synthesizes a silky, low-pass-damped stereo hall impulse response in memory
 * (zero external audio files, 100% CSP & offline safe).
 */
function buildStudioHallImpulse(
  ctx: AudioContext,
  durationSec: number,
  decayRate: number
): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.max(1, Math.floor(sampleRate * durationSec));
  const buffer = ctx.createBuffer(2, length, sampleRate);

  for (let ch = 0; ch < 2; ch += 1) {
    const data = buffer.getChannelData(ch);
    let lpState = 0;
    // Simple deterministic LCG so stereo channels are decorrelated without Math.random variance spikes
    let seed = ch === 0 ? 0x1a2b3c4d : 0x5e6f7a8b;
    for (let i = 0; i < length; i += 1) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const white = (seed / 0xffffffff) * 2 - 1;
      const t = i / length;
      // Exponential envelope with gentle 12ms pre-delay bloom
      const attack = Math.min(1, i / (sampleRate * 0.012));
      const env = attack * Math.pow(1 - t, decayRate);
      // Warm damping filter so tail feels like a velvet studio plate
      const alpha = 0.24 - t * 0.14;
      lpState = lpState + alpha * (white - lpState);
      data[i] = lpState * env * 0.85;
    }
  }

  return buffer;
}

function buildNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let seed = 0x9e3779b9;
  for (let i = 0; i < length; i += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    data[i] = (seed / 0xffffffff) * 2 - 1;
  }
  return buffer;
}

function createStereoPanner(ctx: AudioContext, pan: number): AudioNode {
  if (typeof ctx.createStereoPanner === 'function') {
    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(Math.max(-1, Math.min(1, pan)), ctx.currentTime);
    return panner;
  }
  const unity = ctx.createGain();
  unity.gain.setValueAtTime(1, ctx.currentTime);
  return unity;
}

/**
 * Plays a multi-layered, timeline-synchronized studio soundscape for Close Day:
 *  - 0.00s: Soft filtered air swell as the ledger gathers
 *  - 0.16s–0.52s: Precision mechanical chrono-dial ticks (stereo panned)
 *  - 0.66s: Tactile dual-layer mechanical vault latch + warm sub-bass lock hit
 *  - 0.70s–1.85s: Outcome-tailored stereo-reverb harmonic chord bloom
 *
 * Returns a stop() handle that cleanly fades out any remaining audio on Skip/close.
 */
export function playCloseDayRitualSound(
  outcome: CloseDayOutcome,
  options: CloseDaySoundOptions = {}
): () => void {
  if (options.enabled === false) return () => {};

  const ctx = getAudioContext();
  if (!ctx) return () => {};

  try {
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

    const base = ctx.currentTime + 0.015;
    const subtle = Boolean(options.subtle);

    // Master mastering bus: gentle compressor -> master gain -> destination
    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(subtle ? 0.58 : 0.92, base);

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-14, base);
    compressor.knee.setValueAtTime(18, base);
    compressor.ratio.setValueAtTime(4, base);
    compressor.attack.setValueAtTime(0.004, base);
    compressor.release.setValueAtTime(0.14, base);

    compressor.connect(masterGain);
    masterGain.connect(ctx.destination);

    // Dry + Stereo Studio Hall Reverb wet send
    const dryBus = ctx.createGain();
    dryBus.gain.setValueAtTime(0.86, base);
    dryBus.connect(compressor);

    const wetBus = ctx.createGain();
    wetBus.gain.setValueAtTime(subtle ? 0.22 : 0.38, base);
    if (!cachedReverbBuffer || cachedReverbBuffer.sampleRate !== ctx.sampleRate) {
      cachedReverbBuffer = buildStudioHallImpulse(ctx, 1.35, 2.8);
    }
    const convolver = ctx.createConvolver();
    convolver.buffer = cachedReverbBuffer;
    wetBus.connect(convolver);
    convolver.connect(compressor);

    const activeSources: Array<{ stop: (when?: number) => void }> = [];

    const connectToMix = (node: AudioNode, wetAmount: number, pan = 0) => {
      const panner = createStereoPanner(ctx, pan);
      node.connect(panner);
      panner.connect(dryBus);
      if (wetAmount > 0) {
        const send = ctx.createGain();
        send.gain.setValueAtTime(wetAmount, base);
        panner.connect(send);
        send.connect(wetBus);
      }
    };

    // Helper: FM-tinged silky bell / electric piano voice
    const scheduleHarmonicVoice = (params: {
      freq: number;
      startSec: number;
      durationSec: number;
      gain: number;
      detuneCents?: number;
      harmonicRatio?: number;
      harmonicGain?: number;
      lowpassHz?: number;
      pan?: number;
      wet?: number;
      wave?: OscillatorType;
    }) => {
      const t0 = base + params.startSec;
      const tEnd = t0 + params.durationSec;

      const carrier = ctx.createOscillator();
      carrier.type = params.wave ?? 'sine';
      carrier.frequency.setValueAtTime(params.freq, t0);
      if (params.detuneCents) {
        carrier.detune.setValueAtTime(params.detuneCents, t0);
      }

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.exponentialRampToValueAtTime(params.gain, t0 + 0.016);
      env.gain.exponentialRampToValueAtTime(Math.max(0.0001, params.gain * 0.42), t0 + params.durationSec * 0.35);
      env.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(params.lowpassHz ?? 4200, t0);
      filter.frequency.exponentialRampToValueAtTime(
        Math.max(500, (params.lowpassHz ?? 4200) * 0.38),
        tEnd
      );

      carrier.connect(filter);

      // Subtle upper harmonic shimmer partial (gives studio celesta/Rhodes sheen)
      if (params.harmonicRatio && params.harmonicGain) {
        const overtone = ctx.createOscillator();
        overtone.type = 'triangle';
        overtone.frequency.setValueAtTime(params.freq * params.harmonicRatio, t0);
        const overEnv = ctx.createGain();
        overEnv.gain.setValueAtTime(0.0001, t0);
        overEnv.gain.exponentialRampToValueAtTime(params.harmonicGain, t0 + 0.008);
        overEnv.gain.exponentialRampToValueAtTime(0.0001, t0 + Math.min(params.durationSec * 0.48, 0.45));
        overtone.connect(overEnv);
        overEnv.connect(filter);
        overtone.start(t0);
        overtone.stop(t0 + Math.min(params.durationSec * 0.52, 0.5));
        activeSources.push(overtone);
      }

      filter.connect(env);
      connectToMix(env, params.wet ?? 0.65, params.pan ?? 0);

      carrier.start(t0);
      carrier.stop(tEnd + 0.04);
      activeSources.push(carrier);
    };

    const lockAt = subtle ? 0.24 : 0.66;

    // ------------------------------------------------------------------
    // STAGE 1 & 2 (Full motion only): Ledger Gather Swell + Chrono Ticks
    // ------------------------------------------------------------------
    if (!subtle) {
      // Soft filtered air swell (0.00 -> 0.52s)
      const noiseBuf = buildNoiseBuffer(ctx, 0.6);
      const airSrc = ctx.createBufferSource();
      airSrc.buffer = noiseBuf;
      const airFilter = ctx.createBiquadFilter();
      airFilter.type = 'bandpass';
      airFilter.Q.setValueAtTime(1.8, base);
      airFilter.frequency.setValueAtTime(outcome === 'loss' ? 240 : 320, base);
      airFilter.frequency.exponentialRampToValueAtTime(
        outcome === 'loss' ? 950 : 2100,
        base + 0.52
      );
      const airGain = ctx.createGain();
      airGain.gain.setValueAtTime(0.0001, base);
      airGain.gain.exponentialRampToValueAtTime(0.018, base + 0.22);
      airGain.gain.exponentialRampToValueAtTime(0.0001, base + 0.58);
      airSrc.connect(airFilter);
      airFilter.connect(airGain);
      connectToMix(airGain, 0.45, 0);
      airSrc.start(base);
      airSrc.stop(base + 0.6);
      activeSources.push(airSrc);

      // Precision Swiss-dial micro-ticks tracking the orbital ring sweep
      const tickTimes = [0.16, 0.27, 0.37, 0.46, 0.54];
      const tickBaseFreq =
        outcome === 'nospend'
          ? 784
          : outcome === 'profit'
            ? 659.25
            : outcome === 'balanced'
              ? 587.33
              : 440;
      const tickRatios = [1, 1.122, 1.26, 1.498, 1.682];

      tickTimes.forEach((sec, idx) => {
        const pan = -0.35 + (idx / (tickTimes.length - 1)) * 0.7;
        scheduleHarmonicVoice({
          freq: tickBaseFreq * tickRatios[idx],
          startSec: sec,
          durationSec: 0.085,
          gain: 0.018 + idx * 0.004,
          harmonicRatio: 2,
          harmonicGain: 0.007,
          lowpassHz: outcome === 'loss' ? 1800 : 3600,
          pan,
          wet: 0.35,
          wave: 'triangle',
        });
      });
    }

    // ------------------------------------------------------------------
    // STAGE 3: Signature Mechanical Vault Lock Click + Sub-Bass Thump
    // ------------------------------------------------------------------
    const lockT = base + lockAt;

    // 3a. Crisp mechanical bolt latch transient (bandpass noise burst)
    const latchBuf = buildNoiseBuffer(ctx, 0.045);
    const latchSrc = ctx.createBufferSource();
    latchSrc.buffer = latchBuf;
    const latchFilter = ctx.createBiquadFilter();
    latchFilter.type = 'bandpass';
    latchFilter.frequency.setValueAtTime(outcome === 'loss' ? 1950 : 2650, lockT);
    latchFilter.Q.setValueAtTime(3.6, lockT);
    const latchGain = ctx.createGain();
    latchGain.gain.setValueAtTime(0.0001, lockT);
    latchGain.gain.exponentialRampToValueAtTime(subtle ? 0.045 : 0.09, lockT + 0.003);
    latchGain.gain.exponentialRampToValueAtTime(0.0001, lockT + 0.032);
    latchSrc.connect(latchFilter);
    latchFilter.connect(latchGain);
    connectToMix(latchGain, 0.2, 0);
    latchSrc.start(lockT);
    latchSrc.stop(lockT + 0.04);
    activeSources.push(latchSrc);

    // 3b. Subtle metallic clasp click ping
    scheduleHarmonicVoice({
      freq: outcome === 'loss' ? 1320 : 1864.66,
      startSec: lockAt,
      durationSec: 0.055,
      gain: subtle ? 0.018 : 0.034,
      lowpassHz: 4800,
      wet: 0.2,
      wave: 'triangle',
    });

    // 3c. Warm velvet sub-bass lock punch
    const thumpOsc = ctx.createOscillator();
    thumpOsc.type = 'sine';
    const startPitch = outcome === 'loss' ? 108 : 128;
    const endPitch = outcome === 'loss' ? 46 : 54;
    thumpOsc.frequency.setValueAtTime(startPitch, lockT);
    thumpOsc.frequency.exponentialRampToValueAtTime(endPitch, lockT + 0.11);
    const thumpGain = ctx.createGain();
    thumpGain.gain.setValueAtTime(0.0001, lockT);
    thumpGain.gain.exponentialRampToValueAtTime(subtle ? 0.07 : 0.145, lockT + 0.008);
    thumpGain.gain.exponentialRampToValueAtTime(0.0001, lockT + 0.16);
    thumpOsc.connect(thumpGain);
    connectToMix(thumpGain, 0.12, 0);
    thumpOsc.start(lockT);
    thumpOsc.stop(lockT + 0.18);
    activeSources.push(thumpOsc);

    // ------------------------------------------------------------------
    // STAGE 4: Outcome-Specific Stereo-Reverb Harmonic Chord Bloom
    // ------------------------------------------------------------------
    const chordStart = lockAt + 0.035;

    if (outcome === 'profit') {
      // Radiant warm C major 9th studio bell/Rhodes bloom
      const notes = subtle
        ? [
            { freq: 523.25, delay: 0, pan: -0.18, gain: 0.048 },
            { freq: 659.25, delay: 0.06, pan: 0.18, gain: 0.05 },
          ]
        : [
            { freq: 261.63, delay: 0.0, pan: 0.0, gain: 0.044 }, // C4 foundation
            { freq: 523.25, delay: 0.01, pan: -0.28, gain: 0.052 }, // C5
            { freq: 659.25, delay: 0.055, pan: 0.24, gain: 0.05 }, // E5
            { freq: 783.99, delay: 0.1, pan: -0.16, gain: 0.048 }, // G5
            { freq: 987.77, delay: 0.15, pan: 0.3, gain: 0.038 }, // B5
            { freq: 1174.66, delay: 0.205, pan: 0.0, gain: 0.034 }, // D6 shimmer
          ];
      notes.forEach((n, idx) => {
        scheduleHarmonicVoice({
          freq: n.freq,
          startSec: chordStart + n.delay,
          durationSec: subtle ? 0.65 : 1.05 - idx * 0.05,
          gain: n.gain,
          detuneCents: idx % 2 === 0 ? 3 : -3,
          harmonicRatio: 2,
          harmonicGain: n.gain * 0.34,
          lowpassHz: 4600,
          pan: n.pan,
          wet: 0.72,
        });
      });
    } else if (outcome === 'nospend') {
      // Pure crystalline F Lydian glass chime shimmer
      const notes = subtle
        ? [
            { freq: 698.46, delay: 0, pan: -0.18, gain: 0.046 },
            { freq: 1046.5, delay: 0.06, pan: 0.18, gain: 0.048 },
          ]
        : [
            { freq: 349.23, delay: 0.0, pan: 0.0, gain: 0.04 }, // F4
            { freq: 698.46, delay: 0.01, pan: -0.3, gain: 0.048 }, // F5
            { freq: 880.0, delay: 0.05, pan: 0.25, gain: 0.046 }, // A5
            { freq: 1046.5, delay: 0.095, pan: -0.18, gain: 0.044 }, // C6
            { freq: 1318.51, delay: 0.14, pan: 0.32, gain: 0.036 }, // E6
            { freq: 1567.98, delay: 0.19, pan: 0.0, gain: 0.028 }, // G6 crystal sparkle
          ];
      notes.forEach((n, idx) => {
        scheduleHarmonicVoice({
          freq: n.freq,
          startSec: chordStart + n.delay,
          durationSec: subtle ? 0.65 : 1.1 - idx * 0.05,
          gain: n.gain,
          detuneCents: idx % 2 === 0 ? 4 : -4,
          harmonicRatio: 3,
          harmonicGain: n.gain * 0.22,
          lowpassHz: 5400,
          pan: n.pan,
          wet: 0.78,
        });
      });
    } else if (outcome === 'balanced') {
      // Poised open-fifth G add9 equilibrium chord
      const notes = subtle
        ? [
            { freq: 392.0, delay: 0, pan: -0.15, gain: 0.045 },
            { freq: 587.33, delay: 0.06, pan: 0.15, gain: 0.045 },
          ]
        : [
            { freq: 392.0, delay: 0.0, pan: -0.22, gain: 0.048 }, // G4
            { freq: 587.33, delay: 0.05, pan: 0.22, gain: 0.046 }, // D5
            { freq: 783.99, delay: 0.1, pan: -0.12, gain: 0.04 }, // G5
            { freq: 880.0, delay: 0.155, pan: 0.18, gain: 0.034 }, // A5
          ];
      notes.forEach((n, idx) => {
        scheduleHarmonicVoice({
          freq: n.freq,
          startSec: chordStart + n.delay,
          durationSec: subtle ? 0.6 : 0.95,
          gain: n.gain,
          detuneCents: idx % 2 === 0 ? 2 : -2,
          harmonicRatio: 2,
          harmonicGain: n.gain * 0.24,
          lowpassHz: 3400,
          pan: n.pan,
          wet: 0.65,
        });
      });
    } else {
      // Loss day: dignified, warm, velvety low-passed Dsus2 -> Dadd9 lock-in
      // Never cheesy or punishing — feels solid, honest, and resolved.
      const notes = subtle
        ? [
            { freq: 293.66, delay: 0, pan: -0.14, gain: 0.046 },
            { freq: 440.0, delay: 0.06, pan: 0.14, gain: 0.042 },
          ]
        : [
            { freq: 146.83, delay: 0.0, pan: 0.0, gain: 0.048 }, // D3 warm cello bass
            { freq: 293.66, delay: 0.015, pan: -0.22, gain: 0.048 }, // D4
            { freq: 440.0, delay: 0.065, pan: 0.22, gain: 0.044 }, // A4
            { freq: 659.25, delay: 0.12, pan: -0.14, gain: 0.032 }, // E5 open ninth
            { freq: 587.33, delay: 0.18, pan: 0.16, gain: 0.028 }, // D5 calm resolve
          ];
      notes.forEach((n, idx) => {
        scheduleHarmonicVoice({
          freq: n.freq,
          startSec: chordStart + n.delay,
          durationSec: subtle ? 0.58 : 0.92,
          gain: n.gain,
          detuneCents: idx % 2 === 0 ? 2 : -2,
          harmonicRatio: 2,
          harmonicGain: n.gain * 0.14,
          lowpassHz: 1850,
          pan: n.pan,
          wet: 0.58,
          wave: 'sine',
        });
      });
    }

    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true;
      try {
        const now = ctx.currentTime;
        masterGain.gain.cancelScheduledValues(now);
        masterGain.gain.setValueAtTime(Math.max(0.0001, masterGain.gain.value), now);
        masterGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);
        for (const src of activeSources) {
          try {
            src.stop(now + 0.07);
          } catch {
            // Already stopped
          }
        }
      } catch {
        // Ignore teardown errors
      }
    };
  } catch {
    return () => {};
  }
}
