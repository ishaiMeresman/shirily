import type { ChordEvent, KeySignature, NoteEvent, QuantizeGrid } from '../types/music';

const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

// Temperley / Krumhansl-Schmuckler tonal profiles
const MAJOR_PROFILE = [6.35, 2.0, 3.48, 2.1, 4.38, 4.09, 2.2, 5.19, 2.15, 3.66, 2.05, 2.88];
const MINOR_PROFILE = [6.33, 2.1, 3.52, 5.38, 2.2, 3.53, 2.2, 4.75, 3.98, 2.35, 3.34, 3.17];

const MAJOR_SCALE_INTERVALS = new Set([0, 2, 4, 5, 7, 9, 11]);
const MINOR_NATURAL_INTERVALS = new Set([0, 2, 3, 5, 7, 8, 10]);
const MINOR_HARMONIC_INTERVALS = new Set([0, 2, 3, 5, 7, 8, 10, 11]);

export const ALL_KEY_SIGNATURES: KeySignature[] = [
  { tonic: 'C', mode: 'major', fifths: 0, label: 'C Major', useFlats: false },
  { tonic: 'G', mode: 'major', fifths: 1, label: 'G Major', useFlats: false },
  { tonic: 'D', mode: 'major', fifths: 2, label: 'D Major', useFlats: false },
  { tonic: 'A', mode: 'major', fifths: 3, label: 'A Major', useFlats: false },
  { tonic: 'E', mode: 'major', fifths: 4, label: 'E Major', useFlats: false },
  { tonic: 'B', mode: 'major', fifths: 5, label: 'B Major', useFlats: false },
  { tonic: 'F#', mode: 'major', fifths: 6, label: 'F# Major', useFlats: false },
  { tonic: 'Gb', mode: 'major', fifths: -6, label: 'Gb Major', useFlats: true },
  { tonic: 'F', mode: 'major', fifths: -1, label: 'F Major', useFlats: true },
  { tonic: 'Bb', mode: 'major', fifths: -2, label: 'Bb Major', useFlats: true },
  { tonic: 'Eb', mode: 'major', fifths: -3, label: 'Eb Major', useFlats: true },
  { tonic: 'Ab', mode: 'major', fifths: -4, label: 'Ab Major', useFlats: true },
  { tonic: 'Db', mode: 'major', fifths: -5, label: 'Db Major', useFlats: true },
  { tonic: 'A', mode: 'minor', fifths: 0, label: 'A Minor', useFlats: false },
  { tonic: 'E', mode: 'minor', fifths: 1, label: 'E Minor', useFlats: false },
  { tonic: 'B', mode: 'minor', fifths: 2, label: 'B Minor', useFlats: false },
  { tonic: 'F#', mode: 'minor', fifths: 3, label: 'F# Minor', useFlats: false },
  { tonic: 'C#', mode: 'minor', fifths: 4, label: 'C# Minor', useFlats: false },
  { tonic: 'G#', mode: 'minor', fifths: 5, label: 'G# Minor', useFlats: false },
  { tonic: 'D#', mode: 'minor', fifths: 6, label: 'D# Minor', useFlats: false },
  { tonic: 'D', mode: 'minor', fifths: -1, label: 'D Minor', useFlats: true },
  { tonic: 'G', mode: 'minor', fifths: -2, label: 'G Minor', useFlats: true },
  { tonic: 'C', mode: 'minor', fifths: -3, label: 'C Minor', useFlats: true },
  { tonic: 'F', mode: 'minor', fifths: -4, label: 'F Minor', useFlats: true },
  { tonic: 'Bb', mode: 'minor', fifths: -5, label: 'Bb Minor', useFlats: true },
  { tonic: 'Eb', mode: 'minor', fifths: -6, label: 'Eb Minor', useFlats: true },
];

const TONIC_TO_PC: Record<string, number> = {
  C: 0, 'B#': 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, Fb: 4,
  F: 5, 'E#': 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11, Cb: 11,
};

const SHARP_ORDER = ['F', 'C', 'G', 'D', 'A', 'E', 'B'] as const;
const FLAT_ORDER = ['B', 'E', 'A', 'D', 'G', 'C', 'F'] as const;
const LETTER_BASE_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'] as const;

export interface SpelledPitch {
  step: string; // 'C'..'B'
  alter: -1 | 0 | 1; // -1 = flat, 0 = natural, 1 = sharp
  acc: 'b' | '' | '#';
  octave: number;
  vexKey: string; // e.g. 'e#/4', 'cb/5'
  displayName: string; // e.g. 'E#4', 'Cb5'
}

export function keyTonicPc(key: KeySignature): number {
  return TONIC_TO_PC[key.tonic] ?? 0;
}

/** Return the key signature accidental map for letter names 'C'..'B' */
export function getKeyAccidentalMap(fifths: number): Record<string, -1 | 0 | 1> {
  const map: Record<string, -1 | 0 | 1> = { C: 0, D: 0, E: 0, F: 0, G: 0, A: 0, B: 0 };
  if (fifths > 0) {
    for (let i = 0; i < Math.min(7, fifths); i++) map[SHARP_ORDER[i]] = 1;
  } else if (fifths < 0) {
    for (let i = 0; i < Math.min(7, -fifths); i++) map[FLAT_ORDER[i]] = -1;
  }
  return map;
}

/**
 * Conservatory-grade key-aware enharmonic spelling:
 * - Diatonic degrees use exact letter names of the active key (e.g. E# in F# Major, Cb in Gb Major/Eb Minor)
 * - Harmonic minor leading tones spell as raised 7th (e.g. C# in Dm, F# in Gm, G# in Am, B# in C#m)
 */
export function midiToSpelledPitch(midi: number, key: KeySignature): SpelledPitch {
  const r = Math.max(21, Math.min(108, Math.round(midi)));
  const pc = ((r % 12) + 12) % 12;
  const keyMap = getKeyAccidentalMap(key.fifths);

  // 1. Check diatonic scale tones of the key signature first
  for (const letter of LETTERS) {
    const alter = keyMap[letter];
    const letterPc = (LETTER_BASE_PC[letter] + alter + 12) % 12;
    if (letterPc === pc) {
      let octave = Math.floor(r / 12) - 1;
      // Handle octave boundary enharmonics: B#4 = MIDI 72 (C5), Cb5 = MIDI 71 (B4)
      if (letter === 'B' && alter === 1) octave -= 1;
      if (letter === 'C' && alter === -1) octave += 1;
      const acc = alter === 1 ? '#' : alter === -1 ? 'b' : '';
      return {
        step: letter,
        alter,
        acc,
        octave,
        vexKey: `${letter.toLowerCase()}${acc}/${octave}`,
        displayName: `${letter}${acc}${octave}`,
      };
    }
  }

  // 2. Harmonic minor raised 7th (leading tone = tonic - 1 semitone)
  if (key.mode === 'minor') {
    const tonicPc = keyTonicPc(key);
    const leadingPc = (tonicPc + 11) % 12;
    if (pc === leadingPc) {
      const tonicLetter = key.tonic[0].toUpperCase();
      const tonicIdx = LETTERS.indexOf(tonicLetter as (typeof LETTERS)[number]);
      if (tonicIdx >= 0) {
        const seventhLetter = LETTERS[(tonicIdx + 6) % 7];
        const basePc = LETTER_BASE_PC[seventhLetter];
        const diff = ((pc - basePc) + 12) % 12;
        if (diff === 0 || diff === 1 || diff === 11) {
          const alter: -1 | 0 | 1 = diff === 1 ? 1 : diff === 11 ? -1 : 0;
          let octave = Math.floor(r / 12) - 1;
          if (seventhLetter === 'B' && alter === 1) octave -= 1;
          if (seventhLetter === 'C' && alter === -1) octave += 1;
          const acc = alter === 1 ? '#' : alter === -1 ? 'b' : '';
          return {
            step: seventhLetter,
            alter,
            acc,
            octave,
            vexKey: `${seventhLetter.toLowerCase()}${acc}/${octave}`,
            displayName: `${seventhLetter}${acc}${octave}`,
          };
        }
      }
    }
  }

  // 3. Chromatic fallback respecting key flat/sharp preference
  const name = (key.useFlats ? FLAT_NAMES : SHARP_NAMES)[pc];
  const step = name[0];
  const acc: 'b' | '' | '#' = name.length > 1 ? (name[1] as 'b' | '#') : '';
  const alter: -1 | 0 | 1 = acc === '#' ? 1 : acc === 'b' ? -1 : 0;
  const octave = Math.floor(r / 12) - 1;
  return {
    step,
    alter,
    acc,
    octave,
    vexKey: `${step.toLowerCase()}${acc}/${octave}`,
    displayName: `${step}${acc}${octave}`,
  };
}

export function isPitchInKey(midi: number, key: KeySignature, allowHarmonicMinor = true): boolean {
  const pc = ((Math.round(midi) % 12) + 12) % 12;
  const rel = (pc - keyTonicPc(key) + 12) % 12;
  if (key.mode === 'major') return MAJOR_SCALE_INTERVALS.has(rel);
  return allowHarmonicMinor ? MINOR_HARMONIC_INTERVALS.has(rel) : MINOR_NATURAL_INTERVALS.has(rel);
}

// Tonal stability ranking for Snap-to-Scale tie-breaking (higher = stronger scale degree)
const MAJOR_DEGREE_RANK: Record<number, number> = { 0: 7, 7: 6, 4: 5, 5: 4, 9: 3, 2: 2, 11: 1 };
const MINOR_DEGREE_RANK: Record<number, number> = { 0: 7, 7: 6, 3: 5, 5: 4, 8: 3, 2: 2, 10: 1.5, 11: 1.2 };

/** Snap an out-of-scale MIDI note to the musically strongest adjacent scale degree */
export function snapMidiToKey(midi: number, key: KeySignature): number {
  const r = Math.round(midi);
  if (isPitchInKey(r, key)) return r;

  const up = Math.min(108, r + 1);
  const down = Math.max(21, r - 1);
  const upOk = isPitchInKey(up, key);
  const downOk = isPitchInKey(down, key);
  if (upOk && !downOk) return up;
  if (downOk && !upOk) return down;

  // If fractional midi provided, pick closer direction
  if (Math.abs(midi - r) > 0.05) {
    return Math.abs(midi - up) < Math.abs(midi - down) ? up : down;
  }

  // Rank by tonal stability within the key (prefers tonic/5th/3rd over arbitrary flatting)
  const tonic = keyTonicPc(key);
  const rankMap = key.mode === 'major' ? MAJOR_DEGREE_RANK : MINOR_DEGREE_RANK;
  const upRank = rankMap[(up - tonic + 120) % 12] ?? 0;
  const downRank = rankMap[(down - tonic + 120) % 12] ?? 0;
  return upRank > downRank ? up : down;
}

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function freqToMidi(freq: number): number {
  if (freq <= 0) return 0;
  return 69 + 12 * Math.log2(freq / 440);
}

export function midiToNoteName(midi: number, useFlats = false): string {
  const rounded = Math.round(midi);
  const pc = ((rounded % 12) + 12) % 12;
  const octave = Math.floor(rounded / 12) - 1;
  const names = useFlats ? FLAT_NAMES : SHARP_NAMES;
  return `${names[pc]}${octave}`;
}

export function midiToNoteNameForKey(midi: number, key: KeySignature): string {
  return midiToSpelledPitch(midi, key).displayName;
}

export function isBlackKey(midi: number): boolean {
  const pc = ((Math.round(midi) % 12) + 12) % 12;
  return pc === 1 || pc === 3 || pc === 6 || pc === 8 || pc === 10;
}

export function getMeasureDurationSeconds(bpm: number, timeSig: [number, number]): number {
  const beatSec = 60 / Math.max(40, bpm || 112);
  const [beats, beatType] = timeSig;
  return beatSec * (beats || 4) * (4 / (beatType || 4));
}

function pearsonCorrelation(a: number[], b: number[]): number {
  const n = a.length;
  let sumA = 0, sumB = 0;
  for (let i = 0; i < n; i++) {
    sumA += a[i];
    sumB += b[i];
  }
  const meanA = sumA / n;
  const meanB = sumB / n;
  let num = 0, denA = 0, denB = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  const den = Math.sqrt(denA * denB);
  return den === 0 ? 0 : num / den;
}

/**
 * Balanced Key Signature Detection:
 * - Equal 7-note diatonic ratio (eliminates 8-vs-7 minor bias)
 * - Bass-rooted first/final 150ms cluster cadence detection (robust for polyphonic chords)
 */
export function detectKeySignature(notes: NoteEvent[]): KeySignature {
  if (notes.length === 0) return ALL_KEY_SIGNATURES[0];

  const sorted = [...notes].sort((a, b) => a.startTime - b.startTime || a.midi - b.midi);
  const chroma = new Array<number>(12).fill(0);
  let totalWeight = 0;

  for (const n of sorted) {
    const pc = ((Math.round(n.midi) % 12) + 12) % 12;
    const w = Math.max(0.06, Math.min(2.5, n.duration)) * (0.45 + 0.55 * n.velocity);
    chroma[pc] += w;
    totalWeight += w;
  }

  // First 150ms cluster -> pick lowest (bass/root) note
  const firstStart = sorted[0].startTime;
  const firstCluster = sorted.filter((n) => n.startTime <= firstStart + 0.15);
  const firstBass = firstCluster.reduce((lo, n) => (n.midi < lo.midi ? n : lo), firstCluster[0]);
  const firstPc = ((Math.round(firstBass.midi) % 12) + 12) % 12;

  // Last 150ms onset cluster -> pick lowest (bass/root) note
  let maxEnd = 0;
  for (const n of sorted) {
    const e = n.startTime + n.duration;
    if (e > maxEnd) maxEnd = e;
  }
  const lastCluster = sorted.filter((n) => n.startTime + n.duration >= maxEnd - 0.18);
  const lastBass = (lastCluster.length > 0 ? lastCluster : [sorted[sorted.length - 1]]).reduce(
    (lo, n) => (n.midi < lo.midi ? n : lo)
  );
  const lastPc = ((Math.round(lastBass.midi) % 12) + 12) % 12;

  let bestScore = -Infinity;
  let bestKey = ALL_KEY_SIGNATURES[0];

  for (const candidate of ALL_KEY_SIGNATURES) {
    const rootPc = keyTonicPc(candidate);
    const rotated = new Array<number>(12);
    for (let i = 0; i < 12; i++) {
      rotated[i] = chroma[(i + rootPc) % 12];
    }

    const profile = candidate.mode === 'major' ? MAJOR_PROFILE : MINOR_PROFILE;
    const corr = pearsonCorrelation(rotated, profile);

    // Equal 7-note diatonic energy ratio (+ mild 0.30 harmonic-minor credit only if minor 3rd exists)
    const scaleSet = candidate.mode === 'major' ? MAJOR_SCALE_INTERVALS : MINOR_NATURAL_INTERVALS;
    let inScaleEnergy = 0;
    for (let i = 0; i < 12; i++) {
      if (scaleSet.has(i)) inScaleEnergy += rotated[i];
    }
    if (candidate.mode === 'minor' && rotated[3] > rotated[4] * 1.15) {
      inScaleEnergy += rotated[11] * 0.30;
    }
    const diatonicRatio = totalWeight > 0 ? Math.min(1, inScaleEnergy / totalWeight) : 0;

    let cadenceBonus = 0;
    const lastRel = (lastPc - rootPc + 12) % 12;
    const firstRel = (firstPc - rootPc + 12) % 12;
    if (lastRel === 0) cadenceBonus += 0.11;
    else if (lastRel === 7) cadenceBonus += 0.03;
    if (firstRel === 0) cadenceBonus += 0.05;
    else if (firstRel === 7 || (candidate.mode === 'major' ? firstRel === 4 : firstRel === 3)) {
      cadenceBonus += 0.025;
    }

    const simplicity = -Math.abs(candidate.fifths) * 0.0045;
    const score = corr * 0.65 + diatonicRatio * 0.50 + cadenceBonus + simplicity;
    if (score > bestScore) {
      bestScore = score;
      bestKey = candidate;
    }
  }

  return bestKey;
}

/**
 * Onset-envelope autocorrelation BPM estimator with harmonic comb summation
 * and median-note-duration octave disambiguation (prevents 80->160 double-time jumps!).
 */
export function estimateBpm(notes: NoteEvent[]): number {
  if (notes.length < 4) return 110;

  const sorted = [...notes].sort((a, b) => a.startTime - b.startTime);
  const firstT = sorted[0].startTime;
  let lastT = firstT;
  for (const n of sorted) {
    if (n.startTime > lastT) lastT = n.startTime;
  }
  const span = lastT - firstT;
  if (span < 0.8) return 110;

  // Build velocity-weighted onset impulse envelope at 10ms resolution (100 Hz)
  const fs = 100;
  const len = Math.min(10000, Math.ceil(span * fs) + 20);
  const env = new Float32Array(len);
  for (const n of sorted) {
    const idx = Math.round((n.startTime - firstT) * fs);
    if (idx >= 0 && idx < len) {
      const w = 0.4 + 0.6 * (Number.isFinite(n.velocity) ? n.velocity : 0.7);
      // Small triangular kernel (+/- 15ms) absorbs natural human micro-timing
      env[idx] += w;
      if (idx > 0) env[idx - 1] += w * 0.5;
      if (idx + 1 < len) env[idx + 1] += w * 0.5;
    }
  }

  // Autocorrelation over beat lags corresponding to 55..190 BPM
  const minLag = Math.floor((60 / 190) * fs); // ~31
  const maxLag = Math.min(len - 1, Math.ceil((60 / 55) * fs)); // ~109
  const ac = new Float64Array(maxLag + 1);
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = 0; i < len - lag; i++) {
      sum += env[i] * env[i + lag];
    }
    ac[lag] = sum;
  }

  // Median inter-onset interval helps disambiguate double-time vs true tempo
  const iois: number[] = [];
  let prevOnset = sorted[0].startTime;
  for (let i = 1; i < sorted.length; i++) {
    const dt = sorted[i].startTime - prevOnset;
    if (dt >= 0.08) {
      iois.push(dt);
      prevOnset = sorted[i].startTime;
    }
  }
  iois.sort((a, b) => a - b);
  const medianIoi = iois.length > 0 ? iois[Math.floor(iois.length / 2)] : 0.5;

  let bestBpm = 112;
  let bestScore = -1;

  for (let bpm = 60; bpm <= 176; bpm++) {
    const lag = Math.round((60 / bpm) * fs);
    if (lag < minLag || lag > maxLag) continue;

    // Harmonic comb score: beat + 2x beat (half-note) + 0.5x beat (eighth-note)
    let score = ac[lag];
    const lag2 = Math.round(lag * 2);
    if (lag2 <= maxLag) score += 0.45 * ac[lag2];
    const lagHalf = Math.round(lag / 2);
    if (lagHalf >= minLag) score += 0.30 * ac[lagHalf];

    // Perceptual tempo prior centered around ~108 BPM (prevents extreme half/double time)
    const prior = 1 + 0.35 * Math.exp(-Math.pow((bpm - 108) / 36, 2));

    // Gentle penalty if bpm implies median note is way shorter than a 16th or longer than a half
    const beatSec = 60 / bpm;
    const ratio = medianIoi / beatSec;
    const rhythmFit = ratio >= 0.35 && ratio <= 1.6 ? 1.08 : 0.92;

    const total = score * prior * rhythmFit;
    if (total > bestScore) {
      bestScore = total;
      bestBpm = bpm;
    }
  }

  return bestScore > 0.05 ? bestBpm : 112;
}

/**
 * Estimate beat-grid phase offset in [0, grid) so quantization & chord windows
 * lock onto the song's real downbeat instead of shifting off-beat after leading silence!
 */
export function estimateBeatPhase(notes: NoteEvent[], bpm: number): number {
  if (notes.length === 0) return 0;
  const beatSec = 60 / Math.max(40, bpm || 112);
  const sorted = [...notes].sort((a, b) => a.startTime - b.startTime);

  // Test 24 candidate phase shifts across one beat
  const steps = 24;
  let bestPhase = sorted[0].startTime % beatSec;
  let bestErr = Infinity;

  for (let s = 0; s < steps; s++) {
    const phase = (s / steps) * beatSec;
    let err = 0;
    for (const n of sorted) {
      const rel = (((n.startTime - phase) % beatSec) + beatSec) % beatSec;
      const dist = Math.min(rel, beatSec - rel, Math.abs(rel - beatSec / 2));
      const w = 0.4 + 0.6 * n.velocity;
      err += dist * dist * w;
    }
    if (err < bestErr) {
      bestErr = err;
      bestPhase = phase;
    }
  }

  return bestPhase;
}

interface ChordTemplate {
  suffix: string;
  intervals: number[];
  bonus: number;
}

const CHORD_TEMPLATES: ChordTemplate[] = [
  { suffix: '', intervals: [0, 4, 7], bonus: 0.08 },
  { suffix: 'm', intervals: [0, 3, 7], bonus: 0.075 },
  { suffix: '7', intervals: [0, 4, 7, 10], bonus: 0.01 },
  { suffix: 'maj7', intervals: [0, 4, 7, 11], bonus: 0.005 },
  { suffix: 'm7', intervals: [0, 3, 7, 10], bonus: 0.015 },
  { suffix: 'sus4', intervals: [0, 5, 7], bonus: -0.04 },
  { suffix: 'dim', intervals: [0, 3, 6], bonus: -0.06 },
];

/**
 * Key-aware & phase-aligned chord progression detector:
 * - Respects timeSig denominator (fixes 6/8, 3/4, 2/4)
 * - Uses diatonic prior & chord-tone coverage (stops chromatic Major hallucinations on solo melodies!)
 * - Consistent harmonic rhythm (no discontinuous 108->110 BPM cliff)
 */
export function detectChords(
  notes: NoteEvent[],
  bpm: number,
  timeSig: [number, number],
  useFlatsOrKey: boolean | KeySignature = false
): ChordEvent[] {
  if (notes.length === 0) return [];

  const keySig: KeySignature | null = typeof useFlatsOrKey === 'object' ? useFlatsOrKey : null;
  const useFlats = keySig ? keySig.useFlats : Boolean(useFlatsOrKey);

  let totalDuration = 0;
  for (const n of notes) {
    const e = n.startTime + n.duration;
    if (e > totalDuration) totalDuration = e;
  }

  const measureSec = getMeasureDurationSeconds(bpm, timeSig);
  // Harmonic rhythm: half-measure in 4/4 & 6/8, full measure in 3/4 & 2/4
  const stepSec = timeSig[0] === 4 || timeSig[0] === 6 ? measureSec / 2 : measureSec;
  const phase = estimateBeatPhase(notes, bpm);
  const startOrigin = phase > stepSec * 0.5 ? 0 : phase;
  const names = useFlats ? FLAT_NAMES : SHARP_NAMES;

  const rawChords: ChordEvent[] = [];

  for (let t = startOrigin; t < totalDuration - 0.05; t += stepSec) {
    const end = t + stepSec;
    const chroma = new Array<number>(12).fill(0);
    let bassPc = -1;
    let lowestMidi = 999;

    for (const n of notes) {
      const overlap = Math.min(end, n.startTime + n.duration) - Math.max(t, n.startTime);
      if (overlap > 0.025) {
        const pc = ((Math.round(n.midi) % 12) + 12) % 12;
        chroma[pc] += overlap * (0.5 + 0.5 * n.velocity);
        // Only count as true bass note if it lasts >= 20% of the chord window
        if (overlap >= stepSec * 0.18 && n.midi < lowestMidi) {
          lowestMidi = n.midi;
          bassPc = pc;
        }
      }
    }

    const totalEnergy = chroma.reduce((a, b) => a + b, 0);
    if (totalEnergy < 0.08) continue;

    let bestScore = -Infinity;
    let bestSymbol = '';
    let bestRoot = 0;

    for (let root = 0; root < 12; root++) {
      for (const tpl of CHORD_TEMPLATES) {
        let hit = 0;
        let miss = 0;
        let matchedCount = 0;
        let allDiatonic = true;
        const inSet = new Set(tpl.intervals.map((iv) => (root + iv) % 12));

        for (const iv of tpl.intervals) {
          const pc = (root + iv) % 12;
          if (chroma[pc] > totalEnergy * 0.06) matchedCount++;
          if (keySig && !isPitchInKey(60 + pc, keySig, true)) {
            allDiatonic = false;
          }
        }
        for (let pc = 0; pc < 12; pc++) {
          if (inSet.has(pc)) hit += chroma[pc];
          else miss += chroma[pc];
        }

        const coverage = matchedCount / tpl.intervals.length;
        // Prefer diatonic chords strongly (critical for solo melodies & clean pop progressions!)
        const diatonicBonus = keySig ? (allDiatonic ? 0.22 : -0.14) : 0;
        const bassBonus = bassPc === root ? 0.14 * totalEnergy : 0;
        const rootWeight = chroma[root] * 0.22;

        const score =
          (hit - 0.65 * miss + bassBonus + rootWeight) / totalEnergy +
          coverage * 0.24 +
          diatonicBonus +
          tpl.bonus;

        if (score > bestScore) {
          bestScore = score;
          bestSymbol = `${names[root]}${tpl.suffix}`;
          bestRoot = root;
        }
      }
    }

    if (bestScore > 0.35 && bestSymbol) {
      const prev = rawChords[rawChords.length - 1];
      if (prev && prev.symbol === bestSymbol && Math.abs(prev.time + prev.duration - t) < 0.08) {
        prev.duration += stepSec;
      } else {
        rawChords.push({ time: Math.max(0, t), duration: stepSec, symbol: bestSymbol, root: bestRoot });
      }
    }
  }

  return rawChords;
}

/**
 * Apply transpose, optional scale snap, phase-aligned quantization, and sweep-line melody-only skyline filter.
 */
export function processNotes(
  rawNotes: NoteEvent[],
  bpm: number,
  options: {
    quantize: QuantizeGrid;
    transpose: number;
    melodyOnly: boolean;
    minNoteDuration: number;
    snapToKey?: KeySignature | null;
  }
): NoteEvent[] {
  let result = rawNotes
    .filter((n) => n.duration >= options.minNoteDuration)
    .map((n) => {
      let midi = Math.max(21, Math.min(108, Math.round(n.midi + options.transpose)));
      if (options.snapToKey) {
        midi = snapMidiToKey(midi, options.snapToKey);
      }
      return { ...n, midi };
    })
    .sort((a, b) => a.startTime - b.startTime || b.midi - a.midi);

  // Melody-only skyline filter (checks ALL overlapping kept notes, not just first)
  if (options.melodyOnly && result.length > 1) {
    const kept: NoteEvent[] = [];
    for (const note of result) {
      const overlapping = kept.filter(
        (k) =>
          Math.min(k.startTime + k.duration, note.startTime + note.duration) -
            Math.max(k.startTime, note.startTime) >
          Math.min(k.duration, note.duration) * 0.45
      );
      if (overlapping.length === 0) {
        kept.push({ ...note, voice: 'melody' });
      } else {
        const scoreNew = note.midi + note.velocity * 10;
        const maxOld = Math.max(...overlapping.map((k) => k.midi + k.velocity * 10));
        if (scoreNew > maxOld) {
          for (const old of overlapping) {
            const idx = kept.indexOf(old);
            if (idx >= 0) kept.splice(idx, 1);
          }
          kept.push({ ...note, voice: 'melody' });
        }
      }
    }
    result = kept.sort((a, b) => a.startTime - b.startTime);
  }

  // Phase-aligned rhythmic quantization (preserves downbeat even with leading silence!)
  if (options.quantize !== 'off' && result.length > 0) {
    const beatSec = 60 / Math.max(40, bpm);
    const divisor = options.quantize === '1/4' ? 1 : options.quantize === '1/8' ? 2 : 4;
    const grid = beatSec / divisor;
    const phase = estimateBeatPhase(result, bpm) % grid;

    result = result.map((n) => {
      const qStart = Math.max(0, phase + Math.round((n.startTime - phase) / grid) * grid);
      const qDur = Math.max(grid, Math.round(n.duration / grid) * grid);
      return { ...n, startTime: qStart, duration: qDur };
    });

    const seen = new Map<string, NoteEvent>();
    for (const n of result) {
      const k = `${n.midi}_${Math.round(n.startTime * 100)}`;
      const ex = seen.get(k);
      if (!ex || n.velocity > ex.velocity) {
        seen.set(k, n);
      }
    }
    result = Array.from(seen.values()).sort((a, b) => a.startTime - b.startTime || a.midi - b.midi);
  }

  // Run monophonic overlap clamping AFTER quantization so melodyOnly stays strictly monophonic
  if (options.melodyOnly && result.length > 1) {
    result.sort((a, b) => a.startTime - b.startTime || b.midi - a.midi);
    for (let i = 0; i < result.length - 1; i++) {
      const next = result[i + 1];
      if (result[i].startTime + result[i].duration > next.startTime) {
        result[i] = {
          ...result[i],
          duration: Math.max(0.05, next.startTime - result[i].startTime),
        };
      }
    }
  }

  return result;
}

/** Shift all notes left so leading silence is removed (aligns first note to t = 0) */
export function trimLeadingSilenceFromNotes(notes: NoteEvent[]): { notes: NoteEvent[]; trimmedSec: number } {
  if (notes.length === 0) return { notes, trimmedSec: 0 };
  let first = Infinity;
  for (const n of notes) {
    if (n.startTime < first) first = n.startTime;
  }
  if (!Number.isFinite(first) || first <= 0.04) return { notes, trimmedSec: 0 };
  return {
    trimmedSec: first,
    notes: notes.map((n) => ({ ...n, startTime: Math.max(0, n.startTime - first) })),
  };
}

export function formatTime(seconds: number): string {
  const s = Math.max(0, seconds);
  const mins = Math.floor(s / 60);
  const secs = Math.floor(s % 60);
  const tenths = Math.floor((s % 1) * 10);
  return `${mins}:${secs.toString().padStart(2, '0')}.${tenths}`;
}
