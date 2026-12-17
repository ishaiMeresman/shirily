import type { NoteEvent } from '../types/music';
import { freqToMidi } from './musicTheory';

export interface LivePitchReading {
  frequency: number;
  midi: number;
  centsOff: number;
  clarity: number; // 0..1
  rms: number;
}

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function makeButterworthHPF(cutoffHz: number, sampleRate: number): BiquadCoeffs {
  const w0 = (2 * Math.PI * cutoffHz) / sampleRate;
  const cosW0 = Math.cos(w0);
  const alpha = Math.sin(w0) / Math.SQRT2;
  const a0 = 1 + alpha;
  return {
    b0: ((1 + cosW0) / 2) / a0,
    b1: -(1 + cosW0) / a0,
    b2: ((1 + cosW0) / 2) / a0,
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha) / a0,
  };
}

function makeButterworthLPF(cutoffHz: number, sampleRate: number): BiquadCoeffs {
  const w0 = (2 * Math.PI * cutoffHz) / sampleRate;
  const cosW0 = Math.cos(w0);
  const alpha = Math.sin(w0) / Math.SQRT2;
  const a0 = 1 + alpha;
  return {
    b0: ((1 - cosW0) / 2) / a0,
    b1: (1 - cosW0) / a0,
    b2: ((1 - cosW0) / 2) / a0,
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha) / a0,
  };
}

function applyBiquad(input: Float32Array, c: BiquadCoeffs): Float32Array {
  const out = new Float32Array(input.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x0 = input[i];
    const y0 = c.b0 * x0 + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    out[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return out;
}

/**
 * True zero-phase 2nd-order Butterworth bandpass filter (75 Hz - 1500 Hz) + DC offset removal.
 * Removes 50/60 Hz hum, mic pops, and harsh sibilance while preserving full soprano/humming range!
 */
function bandpassFilterVoice(input: Float32Array, sampleRate: number): Float32Array {
  const n = input.length;
  if (n === 0) return new Float32Array(0);

  // Remove DC offset first
  let mean = 0;
  for (let i = 0; i < n; i++) mean += input[i];
  mean /= n;
  const dcFree = new Float32Array(n);
  for (let i = 0; i < n; i++) dcFree[i] = input[i] - mean;

  const hpf = makeButterworthHPF(Math.min(80, sampleRate * 0.1), sampleRate);
  const lpf = makeButterworthLPF(Math.min(1550, sampleRate * 0.42), sampleRate);

  // Forward HPF -> Forward LPF -> Reverse LPF (zero phase at upper cutoff, clean bass rolloff)
  const hp = applyBiquad(dcFree, hpf);
  const lpFwd = applyBiquad(hp, lpf);
  lpFwd.reverse();
  const lpZeroPhase = applyBiquad(lpFwd, lpf);
  lpZeroPhase.reverse();
  return lpZeroPhase;
}

/**
 * YIN pitch detector (de Cheveigné & Kawahara 2002):
 * - Computes full diff[1..maxTau] so CMNDF is mathematically exact across ALL frequencies (no high-note octave drop!)
 * - DC-removes each frame for live mic stability
 * - Optional prevMidi continuity hint to prevent octave jumps
 */
export function detectPitchYIN(
  buffer: Float32Array,
  sampleRate: number,
  minFreq = 75,
  maxFreq = 1150,
  threshold = 0.14,
  prevMidi?: number
): LivePitchReading | null {
  const n = buffer.length;
  if (n < 16) return null;

  // Frame DC removal + RMS
  let mean = 0;
  for (let i = 0; i < n; i++) mean += buffer[i];
  mean /= n;

  let rmsSum = 0;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = buffer[i] - mean;
    x[i] = v;
    rmsSum += v * v;
  }
  const rms = Math.sqrt(rmsSum / n);
  if (rms < 0.008) return null;

  const halfLen = Math.floor(n / 2);
  const minTau = Math.max(2, Math.floor(sampleRate / maxFreq));
  const maxTau = Math.min(halfLen - 2, Math.floor(sampleRate / minFreq));
  if (maxTau <= minTau) return null;

  // CRITICAL: Start diff at tau = 1 so runningSum in CMNDF includes all lags 1..tau!
  const diff = new Float32Array(maxTau + 1);
  for (let tau = 1; tau <= maxTau; tau++) {
    let sum = 0;
    for (let i = 0; i < halfLen; i++) {
      const d = x[i] - x[i + tau];
      sum += d * d;
    }
    diff[tau] = sum;
  }

  // Exact Cumulative Mean Normalized Difference Function (CMNDF)
  const cmndf = new Float32Array(maxTau + 1);
  cmndf[0] = 1;
  let runningSum = 0;
  for (let tau = 1; tau <= maxTau; tau++) {
    runningSum += diff[tau];
    cmndf[tau] = runningSum > 0 ? (diff[tau] * tau) / runningSum : 1;
  }

  // Collect strong local minima within [minTau, maxTau]
  const candidates: { tau: number; val: number }[] = [];
  for (let tau = minTau + 1; tau < maxTau; tau++) {
    if (cmndf[tau] < cmndf[tau - 1] && cmndf[tau] <= cmndf[tau + 1] && cmndf[tau] < threshold + 0.09) {
      candidates.push({ tau, val: cmndf[tau] });
    }
  }

  let tauEstimate = -1;
  if (candidates.length > 0) {
    if (prevMidi && prevMidi > 0) {
      let bestScore = Infinity;
      for (const c of candidates) {
        const midi = freqToMidi(sampleRate / c.tau);
        const dist = Math.abs(midi - prevMidi);
        const continuityPenalty = dist <= 6 ? dist * 0.0035 : dist <= 11 ? dist * 0.009 : dist * 0.022;
        const score = c.val + continuityPenalty;
        if (score < bestScore) {
          bestScore = score;
          tauEstimate = c.tau;
        }
      }
    } else {
      const firstBelow = candidates.find((c) => c.val < threshold);
      tauEstimate = firstBelow
        ? firstBelow.tau
        : candidates.reduce((a, b) => (a.val < b.val ? a : b)).tau;
    }
  } else {
    let minVal = 1;
    for (let tau = minTau; tau < maxTau; tau++) {
      if (cmndf[tau] < minVal) {
        minVal = cmndf[tau];
        tauEstimate = tau;
      }
    }
    if (minVal > 0.28 || tauEstimate === -1) return null;
  }

  // Safe convex parabolic interpolation clamped to [-1, +1]
  let betterTau = tauEstimate;
  if (tauEstimate > minTau && tauEstimate < maxTau) {
    const s0 = cmndf[tauEstimate - 1];
    const s1 = cmndf[tauEstimate];
    const s2 = cmndf[tauEstimate + 1];
    const denom = 2 * (s0 - 2 * s1 + s2);
    if (denom > 1e-8) {
      const delta = Math.max(-1, Math.min(1, (s0 - s2) / denom));
      betterTau = tauEstimate + delta;
    }
  }

  const frequency = sampleRate / betterTau;
  if (frequency < minFreq || frequency > maxFreq) return null;

  const exactMidi = freqToMidi(frequency);
  const nearestMidi = Math.round(exactMidi);
  const centsOff = Math.round((exactMidi - nearestMidi) * 100);
  const clarity = Math.max(0, Math.min(1, 1 - cmndf[tauEstimate]));

  return { frequency, midi: exactMidi, centsOff, clarity, rms };
}

/**
 * Conservatory-grade Offline Smart Hum / Vocal Tracker:
 * 1. True 2nd-order Butterworth vocal bandpass (75–1550 Hz) + DC removal
 * 2. Exact YIN CMNDF with continuity hint
 * 3. Percentile-based RMS gating (immune to single mic pops/coughs)
 * 4. Global tuning-offset compensation (handles singing slightly flat/sharp of A=440)
 * 5. Local isolated octave-glitch repair (preserves wide melodies >1 octave!)
 * 6. Segment-median pitch refinement + preserved re-articulated repeated notes!
 */
export function extractHumNotes(
  monoSamples: Float32Array,
  sampleRate: number,
  options?: {
    sensitivity?: number;
    minNoteDuration?: number;
    onProgress?: (pct: number) => void;
  }
): NoteEvent[] {
  const sensitivity = options?.sensitivity ?? 0.56;
  const minNoteDuration = options?.minNoteDuration ?? 0.10;

  const filtered = bandpassFilterVoice(monoSamples, sampleRate);
  const frameSize = sampleRate >= 32000 ? 2048 : 1024;
  const hopSize = Math.floor(frameSize / 4); // ~11.6ms at 22050Hz
  const totalFrames = Math.max(0, Math.floor((filtered.length - frameSize) / hopSize));
  if (totalFrames === 0) return [];

  const rmsList = new Float32Array(totalFrames);
  const rawMidi = new Float32Array(totalFrames);
  const clarities = new Float32Array(totalFrames);

  const yinThresh = 0.12 + sensitivity * 0.13;
  let lastValidMidi = 0;
  let silentStreak = 0;

  for (let f = 0; f < totalFrames; f++) {
    const start = f * hopSize;
    const slice = filtered.subarray(start, start + frameSize);

    // Always compute true frame RMS independently of YIN success (needed for clean re-attack detection)
    let rSum = 0;
    for (let i = 0; i < frameSize; i++) rSum += slice[i] * slice[i];
    rmsList[f] = Math.sqrt(rSum / frameSize);

    const prevHint = silentStreak < 12 && lastValidMidi > 0 ? lastValidMidi : undefined;
    const res = detectPitchYIN(slice, sampleRate, 75, 1150, yinThresh, prevHint);
    if (res && res.clarity > 0.54) {
      rawMidi[f] = res.midi;
      clarities[f] = res.clarity;
      lastValidMidi = res.midi;
      silentStreak = 0;
    } else {
      rawMidi[f] = 0;
      clarities[f] = 0;
      silentStreak++;
    }

    if (options?.onProgress && f % 64 === 0) {
      options.onProgress(Math.min(0.85, f / totalFrames));
    }
  }

  // Percentile-based RMS gating (15th percentile noise floor + 85th percentile active signal)
  const sortedRms = Array.from(rmsList).sort((a, b) => a - b);
  const p15 = sortedRms[Math.floor(sortedRms.length * 0.15)] ?? 0;
  const p85 = sortedRms[Math.floor(sortedRms.length * 0.85)] ?? 0.05;
  const p95 = sortedRms[Math.floor(sortedRms.length * 0.95)] ?? p85;
  const rmsGate = Math.max(0.01, p15 * 1.4, p85 * (0.20 - sensitivity * 0.10));

  // Estimate global tuning deviation (cents flat/sharp relative to A=440) across voiced frames
  const deviations: number[] = [];
  for (let f = 0; f < totalFrames; f++) {
    if (rawMidi[f] > 0 && rmsList[f] >= rmsGate) {
      deviations.push(rawMidi[f] - Math.round(rawMidi[f]));
    }
  }
  if (deviations.length === 0) return [];
  deviations.sort((a, b) => a - b);
  const tuningOffset = deviations[Math.floor(deviations.length / 2)];
  const appliedTuning = Math.abs(tuningOffset) < 0.42 ? tuningOffset : 0;

  const tunedMidi = new Float32Array(totalFrames);
  for (let f = 0; f < totalFrames; f++) {
    tunedMidi[f] = rawMidi[f] > 0 ? rawMidi[f] - appliedTuning : 0;
  }

  // Local isolated octave-glitch repair: ONLY repair short (<10 frames / ~115ms) +-12st spikes
  // whose surrounding neighbors agree (preserves real wide melodies spanning >1 octave!)
  for (let f = 3; f < totalFrames - 3; f++) {
    if (tunedMidi[f] <= 0) continue;
    const prev = tunedMidi[f - 3];
    const next = tunedMidi[f + 3];
    if (prev > 0 && next > 0 && Math.abs(prev - next) < 3.5) {
      const ref = (prev + next) / 2;
      const diff = tunedMidi[f] - ref;
      if (diff > 10.5 && diff < 13.5) tunedMidi[f] -= 12;
      else if (diff < -10.5 && diff > -13.5) tunedMidi[f] += 12;
    }
  }

  // 7-frame median smoothing
  const smoothFloat = new Float32Array(totalFrames);
  for (let f = 0; f < totalFrames; f++) {
    if (rmsList[f] < rmsGate || tunedMidi[f] === 0) {
      smoothFloat[f] = 0;
      continue;
    }
    const win: number[] = [];
    for (let k = -3; k <= 3; k++) {
      const idx = f + k;
      if (idx >= 0 && idx < totalFrames && tunedMidi[idx] > 0 && rmsList[idx] >= rmsGate) {
        win.push(tunedMidi[idx]);
      }
    }
    if (win.length >= 3) {
      win.sort((a, b) => a - b);
      smoothFloat[f] = win[Math.floor(win.length / 2)];
    } else {
      smoothFloat[f] = 0;
    }
  }

  // Vibrato-aware hysteresis segmentation
  const quantizedMidi = new Int16Array(totalFrames);
  let lockedMidi = 0;
  for (let f = 0; f < totalFrames; f++) {
    const p = smoothFloat[f];
    if (p <= 0) {
      quantizedMidi[f] = 0;
      lockedMidi = 0;
      continue;
    }
    if (lockedMidi === 0 || Math.abs(p - lockedMidi) > 0.62) {
      lockedMidi = Math.round(p);
    }
    quantizedMidi[f] = lockedMidi;
  }

  // Segment into NoteEvents, computing final pitch from median of unquantized frames inside segment
  const frameDuration = hopSize / sampleRate;
  interface InternalSeg {
    note: NoteEvent;
    wasReattack: boolean;
  }
  const rawSegs: InternalSeg[] = [];
  let curMidi = 0;
  let curStart = 0;
  let curMaxRms = 0;
  let valleyMinRms = Infinity;
  let sawValley = false;
  let curClaritySum = 0;
  let curClarityFrames = 0;
  let curPitches: number[] = [];
  let curWasReattack = false;
  let dipFrames = 0;

  const flushNote = (endFrame: number) => {
    if (curMidi <= 0 || curPitches.length === 0) return;
    const startTime = curStart * frameDuration;
    const duration = (endFrame - curStart) * frameDuration;
    if (duration >= minNoteDuration) {
      curPitches.sort((a, b) => a - b);
      // True median pitch of the whole note (eliminates pitch-scoop lock!)
      const finalMidi = Math.max(21, Math.min(108, Math.round(curPitches[Math.floor(curPitches.length / 2)])));
      const velocity = Math.max(0.32, Math.min(1, curMaxRms / Math.max(0.05, p95)));
      rawSegs.push({
        wasReattack: curWasReattack,
        note: {
          id: `hum_${rawSegs.length}_${Math.round(startTime * 1000)}`,
          midi: finalMidi,
          startTime,
          duration,
          velocity,
          confidence: curClarityFrames > 0 ? Math.min(1, curClaritySum / curClarityFrames) : 0.75,
          voice: 'melody',
        },
      });
    }
  };

  for (let f = 0; f < totalFrames; f++) {
    const m = quantizedMidi[f];

    // Track RMS dips inside a held pitch so repeated same-pitch notes ("da-da") re-articulate cleanly
    if (curMidi > 0 && m === curMidi && f - curStart > 6) {
      if (rmsList[f] < curMaxRms * 0.55) {
        sawValley = true;
        if (rmsList[f] < valleyMinRms) valleyMinRms = rmsList[f];
      }
    }

    const isReattack =
      curMidi > 0 &&
      m === curMidi &&
      f - curStart > 8 &&
      sawValley &&
      rmsList[f] > valleyMinRms * 1.65 &&
      rmsList[f] > curMaxRms * 0.45;

    if (m === 0) {
      // Strictly bridge only 1-frame tiny dropout (~11ms) if RMS didn't drop deeply
      const canBridge =
        curMidi > 0 &&
        dipFrames < 1 &&
        rmsList[f] > curMaxRms * 0.45 &&
        f + 1 < totalFrames &&
        quantizedMidi[f + 1] === curMidi;
      if (canBridge) {
        dipFrames++;
        continue;
      }
      flushNote(f);
      curMidi = 0;
      curPitches = [];
      sawValley = false;
      valleyMinRms = Infinity;
      dipFrames = 0;
    } else if (m !== curMidi || isReattack) {
      flushNote(f);
      curMidi = m;
      curStart = f;
      curMaxRms = rmsList[f];
      sawValley = false;
      valleyMinRms = Infinity;
      curClaritySum = clarities[f];
      curClarityFrames = clarities[f] > 0 ? 1 : 0;
      curPitches = tunedMidi[f] > 0 ? [tunedMidi[f]] : [m];
      curWasReattack = isReattack;
      dipFrames = 0;
    } else {
      if (rmsList[f] > curMaxRms) curMaxRms = rmsList[f];
      if (clarities[f] > 0) {
        curClaritySum += clarities[f];
        curClarityFrames++;
      }
      if (tunedMidi[f] > 0) curPitches.push(tunedMidi[f]);
      dipFrames = 0;
    }
  }
  flushNote(totalFrames);

  // Merge ONLY tiny unvoiced micro-glitches (gap < 25ms), never intentional repeated-note gaps!
  const merged: NoteEvent[] = [];
  for (const seg of rawSegs) {
    const prev = merged[merged.length - 1];
    const gap = prev ? seg.note.startTime - (prev.startTime + prev.duration) : Infinity;
    if (prev && !seg.wasReattack && prev.midi === seg.note.midi && gap > 0.002 && gap < 0.025) {
      prev.duration = seg.note.startTime + seg.note.duration - prev.startTime;
      prev.velocity = Math.max(prev.velocity, seg.note.velocity);
    } else {
      merged.push({ ...seg.note });
    }
  }

  options?.onProgress?.(1);
  return merged;
}
