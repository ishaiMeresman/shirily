import type { BasicPitchRawOutput, ExtractionParams, NoteEvent } from '../types/music';
import { BASIC_PITCH_SAMPLE_RATE } from './audioUtils';

type BasicPitchModule = typeof import('@spotify/basic-pitch');

let bpModulePromise: Promise<BasicPitchModule> | null = null;
let cachedModel: InstanceType<BasicPitchModule['BasicPitch']> | null = null;

async function loadBasicPitchModule(): Promise<BasicPitchModule> {
  if (!bpModulePromise) {
    bpModulePromise = import('@spotify/basic-pitch');
  }
  return bpModulePromise;
}

/**
 * Run Spotify's Basic Pitch neural network locally in the browser (Free AI!).
 * Drops unused contours to save ~70% RAM on mobile devices.
 */
export async function runBasicPitchInference(
  mono22k: Float32Array,
  onProgress?: (percent: number) => void
): Promise<BasicPitchRawOutput> {
  if (mono22k.length < 256) {
    onProgress?.(1);
    return { frames: [], onsets: [], contours: [] };
  }

  const mod = await loadBasicPitchModule();
  if (!cachedModel) {
    cachedModel = new mod.BasicPitch('./models/basic-pitch/model.json');
  }

  const frames: number[][] = [];
  const onsets: number[][] = [];

  // Construct AudioBuffer directly (no unnecessary OfflineAudioContext allocation)
  const audioBuffer = new AudioBuffer({
    length: mono22k.length,
    numberOfChannels: 1,
    sampleRate: BASIC_PITCH_SAMPLE_RATE,
  });
  audioBuffer.copyToChannel(new Float32Array(mono22k), 0);

  await cachedModel.evaluateModel(
    audioBuffer,
    (f, o) => {
      frames.push(...f);
      onsets.push(...o);
    },
    (pct) => {
      onProgress?.(Math.max(0, Math.min(1, pct)));
    }
  );

  return { frames, onsets, contours: [] };
}

/**
 * Conservative Harmonic Ghost Suppression:
 * - Preserves real piano/guitar octaves and open-5th voicings!
 * - Never suppresses confident notes (>= 0.48) or notes with an independent onset peak.
 * - Only filters weak upper harmonic ghosts (+12/+19/+24) that decay inside their fundamental.
 */
function suppressHarmonicGhosts(
  notes: NoteEvent[],
  onsets: number[][],
  onsetThreshold: number
): NoteEvent[] {
  if (notes.length < 2) return notes;
  const sorted = [...notes].sort((a, b) => a.startTime - b.startTime || a.midi - b.midi);

  return sorted.filter((candidate) => {
    const conf = candidate.confidence ?? candidate.velocity;
    // Never delete high-confidence notes!
    if (conf >= 0.48) return true;

    // Check if candidate has its own clear onset peak in Basic Pitch's onset matrix
    const frameIdx = Math.round(candidate.startTime * 86.13);
    const pitchBin = candidate.midi - 21;
    let peakOnset = 0;
    if (pitchBin >= 0 && pitchBin < 88) {
      for (let df = -2; df <= 2; df++) {
        const row = onsets[frameIdx + df];
        if (row && row[pitchBin] > peakOnset) peakOnset = row[pitchBin];
      }
    }
    if (peakOnset >= onsetThreshold) return true;

    const candEnd = candidate.startTime + candidate.duration;
    for (const lower of sorted) {
      if (lower.id === candidate.id) continue;
      const interval = candidate.midi - lower.midi;
      if (interval !== 12 && interval !== 19 && interval !== 24) continue;

      const startDiff = Math.abs(candidate.startTime - lower.startTime);
      const lowerEnd = lower.startTime + lower.duration;
      const overlap = Math.min(candEnd, lowerEnd) - Math.max(candidate.startTime, lower.startTime);

      // Acoustically realistic ratios: 2nd harmonic (+12) < 0.45x, 3rd/4th (+19/+24) < 0.35x,
      // and true overtones do not outlast their fundamental!
      const ratioLimit = interval === 12 ? 0.45 : 0.35;
      const isGhost =
        startDiff < 0.055 &&
        candEnd <= lowerEnd + 0.08 &&
        overlap > candidate.duration * 0.65 &&
        candidate.velocity < lower.velocity * ratioLimit;

      if (isGhost) return false;
    }
    return true;
  });
}

/**
 * Convert cached Basic Pitch raw probability matrices into NoteEvents (<15ms).
 */
export async function extractNotesFromBasicPitchRaw(
  raw: BasicPitchRawOutput,
  params: Pick<ExtractionParams, 'onsetThreshold' | 'frameThreshold' | 'minNoteDuration'>
): Promise<NoteEvent[]> {
  if (!raw.frames.length || !raw.onsets.length) return [];

  // Guard against flat/silent frames (Basic Pitch getInferredOnsets divides by frameDiffMax)
  let maxAct = 0;
  for (let i = 0; i < raw.frames.length; i += 4) {
    const row = raw.frames[i];
    for (let j = 0; j < row.length; j++) {
      if (row[j] > maxAct) maxAct = row[j];
    }
  }
  if (maxAct < 1e-3) return [];

  const { outputToNotesPoly, noteFramesToTime } = await loadBasicPitchModule();
  const minNoteFrames = Math.max(4, Math.round(params.minNoteDuration * 86.13));

  const polyNotes = outputToNotesPoly(
    raw.frames,
    raw.onsets,
    params.onsetThreshold,
    params.frameThreshold,
    minNoteFrames,
    true,
    null,
    null,
    true,
    11
  );

  const timed = noteFramesToTime(polyNotes);

  const rawEvents: NoteEvent[] = timed
    .filter((n) => n.durationSeconds >= params.minNoteDuration && n.pitchMidi >= 21 && n.pitchMidi <= 108)
    .map((n, idx) => ({
      id: `bp_${idx}_${Math.round(n.startTimeSeconds * 1000)}_${n.pitchMidi}`,
      midi: Math.round(n.pitchMidi),
      startTime: Math.max(0, n.startTimeSeconds),
      duration: Math.max(0.06, n.durationSeconds),
      velocity: Math.max(0.2, Math.min(1, n.amplitude)),
      confidence: Math.max(0.25, Math.min(1, n.amplitude)),
    }))
    .sort((a, b) => a.startTime - b.startTime || a.midi - b.midi);

  return suppressHarmonicGhosts(rawEvents, raw.onsets, params.onsetThreshold);
}
