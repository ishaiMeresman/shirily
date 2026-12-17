export interface NoteEvent {
  id: string;
  midi: number; // 21 (A0) to 108 (C8)
  startTime: number; // seconds
  duration: number; // seconds
  velocity: number; // 0..1
  confidence?: number; // 0..1
  voice?: 'melody' | 'bass' | 'harmony';
}

export interface ChordEvent {
  time: number; // seconds
  duration: number; // seconds
  symbol: string; // e.g., "Cmaj", "Am7", "F", "G7"
  root: number; // 0..11 (C..B)
}

export interface KeySignature {
  tonic: string; // e.g. "C", "G", "Bb", "F#"
  mode: 'major' | 'minor';
  fifths: number; // -7..+7 for MusicXML & VexFlow
  label: string; // e.g. "C Major", "A Minor"
  useFlats: boolean;
}

export type ExtractionMode = 'basic-pitch' | 'hum-tracker' | 'cloud-ai';

export type QuantizeGrid = 'off' | '1/4' | '1/8' | '1/16';

export type InstrumentPreset = 'piano' | 'epiano' | 'guitar' | 'synth' | 'musicbox';

export interface ExtractionParams {
  onsetThreshold: number; // 0.15 .. 0.85 (default 0.48)
  frameThreshold: number; // 0.15 .. 0.85 (default 0.34)
  minNoteDuration: number; // seconds (default 0.10)
  melodyOnly: boolean;
  quantize: QuantizeGrid;
  transpose: number; // -12 .. +12 semitones
  snapToScale?: boolean;
  keyLocked?: boolean;
}

export interface BasicPitchRawOutput {
  frames: number[][];
  onsets: number[][];
  contours: number[][];
}

export interface TranscriptionProject {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  sourceType: 'hum' | 'upload' | 'demo';
  engineUsed: string;
  duration: number; // seconds
  bpm: number;
  timeSignature: [number, number]; // e.g. [4, 4]
  keySignature: KeySignature;
  notes: NoteEvent[];
  chords: ChordEvent[];
  aiSummary?: string;
  params: ExtractionParams;
  waveformPeaks: number[];
}

export type AIProviderId =
  | 'gemini'
  | 'openai'
  | 'anthropic'
  | 'groq'
  | 'openrouter'
  | 'custom';

export interface AIProviderInfo {
  id: AIProviderId;
  name: string;
  badge: string;
  supportsNativeAudio: boolean;
  defaultModel: string;
  models: { id: string; label: string; audioNative?: boolean; freeTier?: boolean }[];
  keyPlaceholder: string;
  keyUrl: string;
  defaultBaseUrl?: string;
  description: string;
}

export interface AISettings {
  activeProvider: AIProviderId;
  keys: Partial<Record<AIProviderId, string>>;
  models: Partial<Record<AIProviderId, string>>;
  customBaseUrl: string;
  customModel: string;
  useNativeAudioWhenAvailable: boolean;
}

export interface SpectrogramData {
  /** rows = midi notes from minMidi to maxMidi, cols = time bins */
  minMidi: number;
  maxMidi: number;
  timeBins: number;
  duration: number;
  /** Flat Float32Array of size (maxMidi - minMidi + 1) * timeBins, values 0..1 */
  magnitudes: Float32Array;
}
