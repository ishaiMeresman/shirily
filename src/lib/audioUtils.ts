import type { SpectrogramData } from '../types/music';
import { midiToFreq } from './musicTheory';

export const BASIC_PITCH_SAMPLE_RATE = 22050;
export const MAX_ANALYSIS_SECONDS = 75;

let sharedDecodeCtx: AudioContext | null = null;

export function getAudioContext(): AudioContext {
  if (!sharedDecodeCtx || sharedDecodeCtx.state === 'closed') {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    sharedDecodeCtx = new AudioCtx();
  }
  return sharedDecodeCtx;
}

/** Decode any uploaded or recorded Blob/File into a Web Audio AudioBuffer */
export async function decodeAudioBlob(blob: Blob): Promise<AudioBuffer> {
  const arrayBuffer = await blob.arrayBuffer();
  const ctx = getAudioContext();
  return ctx.decodeAudioData(arrayBuffer.slice(0));
}

/**
 * Resample AudioBuffer to mono Float32Array at targetSampleRate with:
 * - DC offset removal
 * - 90th-percentile RMS normalization + soft tanh limiter (immune to single mic pops!)
 */
export async function resampleToMono(
  audioBuffer: AudioBuffer,
  targetSampleRate = BASIC_PITCH_SAMPLE_RATE,
  maxSeconds = MAX_ANALYSIS_SECONDS
): Promise<{ samples: Float32Array; sampleRate: number; duration: number; trimmed: boolean }> {
  const trimmed = audioBuffer.duration > maxSeconds;
  const duration = Math.min(audioBuffer.duration, maxSeconds);
  const length = Math.max(1, Math.ceil(duration * targetSampleRate));

  const offline = new OfflineAudioContext(1, length, targetSampleRate);
  const src = offline.createBufferSource();
  src.buffer = audioBuffer;
  src.connect(offline.destination);
  src.start(0, 0, duration);

  const rendered = await offline.startRendering();
  const channel = rendered.getChannelData(0);

  // 1. Remove DC offset
  let mean = 0;
  for (let i = 0; i < channel.length; i++) mean += channel[i];
  mean /= Math.max(1, channel.length);

  // 2. Measure 90th-percentile frame RMS (so one mic pop doesn't starve quiet humming!)
  const block = 1024;
  const rmsList: number[] = [];
  for (let i = 0; i + block <= channel.length; i += block) {
    let s = 0;
    for (let j = 0; j < block; j++) {
      const v = channel[i + j] - mean;
      s += v * v;
    }
    rmsList.push(Math.sqrt(s / block));
  }
  rmsList.sort((a, b) => a - b);
  const activeRms = rmsList.length > 0 ? rmsList[Math.floor(rmsList.length * 0.9)] : 0.1;

  // Target active RMS ~ 0.18 with soft limiter (max gain 10x)
  const targetGain = activeRms > 0.002 && activeRms < 0.16 ? Math.min(10, 0.18 / activeRms) : 1;
  const out = new Float32Array(channel.length);
  for (let i = 0; i < channel.length; i++) {
    const v = (channel[i] - mean) * targetGain;
    // Soft knee limiter above 0.88 so transients never clip harshly
    out[i] = Math.abs(v) > 0.88 ? Math.tanh(v) : v;
  }

  return { samples: out, sampleRate: targetSampleRate, duration, trimmed };
}

/** Trim leading silence from an AudioBuffer cleanly */
export function sliceAudioBuffer(buffer: AudioBuffer, startSec: number): AudioBuffer {
  const startSample = Math.min(buffer.length - 1, Math.max(0, Math.floor(startSec * buffer.sampleRate)));
  const newLen = Math.max(1, buffer.length - startSample);
  const out = new AudioBuffer({
    numberOfChannels: buffer.numberOfChannels,
    length: newLen,
    sampleRate: buffer.sampleRate,
  });
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    out.copyToChannel(buffer.getChannelData(ch).subarray(startSample), ch);
  }
  return out;
}

/** Compute normalized waveform peaks for fast UI scrubber rendering */
export function computeWaveformPeaks(buffer: AudioBuffer, bars = 180): number[] {
  const ch = buffer.getChannelData(0);
  const blockSize = Math.max(1, Math.floor(ch.length / bars));
  const peaks: number[] = [];
  let maxPeak = 0.001;
  for (let i = 0; i < bars; i++) {
    const start = i * blockSize;
    const end = Math.min(ch.length, start + blockSize);
    let max = 0;
    const stride = Math.max(1, Math.floor((end - start) / 64));
    for (let j = start; j < end; j += stride) {
      const a = Math.abs(ch[j]);
      if (a > max) max = a;
    }
    peaks.push(max);
    if (max > maxPeak) maxPeak = max;
  }
  return peaks.map((p) => Number((p / maxPeak).toFixed(3)));
}

/**
 * Constant-Q pitch-aligned MIDI spectrogram (variable Goertzel window per pitch):
 * - Crisp bass separation (longer window up to 3072 samples for low notes!)
 * - Crisp treble time resolution (shorter window down to 512 samples for high notes!)
 * - Zero dead loops and safe zero-padding for short audio!
 */
export function computeMidiSpectrogram(
  mono22k: Float32Array,
  sampleRate: number,
  minMidi = 36,
  maxMidi = 88,
  maxTimeBins = 150
): SpectrogramData {
  const duration = mono22k.length / sampleRate;
  const numRows = maxMidi - minMidi + 1;
  const timeBins = Math.max(20, Math.min(maxTimeBins, Math.ceil(duration * 10)));
  const magnitudes = new Float32Array(numRows * timeBins);
  if (mono22k.length === 0) {
    return { minMidi, maxMidi, timeBins, duration, magnitudes };
  }

  // Constant-Q parameters per MIDI row (Q ≈ 16 gives ~1-semitone resolution across octaves)
  const coeffs = new Float32Array(numRows);
  const winLens = new Int32Array(numRows);
  const hanns: Float32Array[] = new Array(numRows);
  const hannSums = new Float32Array(numRows);

  for (let r = 0; r < numRows; r++) {
    const freq = midiToFreq(minMidi + r);
    coeffs[r] = 2 * Math.cos((2 * Math.PI * freq) / sampleRate);
    const nWin = Math.max(512, Math.min(3072, Math.round((16 * sampleRate) / freq)));
    winLens[r] = nWin;
    const h = new Float32Array(nWin);
    let hSum = 0;
    for (let i = 0; i < nWin; i++) {
      const v = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (nWin - 1)));
      h[i] = v;
      hSum += v;
    }
    hanns[r] = h;
    hannSums[r] = Math.max(1, hSum);
  }

  let globalMax = 1e-6;
  for (let t = 0; t < timeBins; t++) {
    const center = Math.floor(((t + 0.5) / timeBins) * mono22k.length);
    for (let r = 0; r < numRows; r++) {
      const nWin = winLens[r];
      const half = nWin >> 1;
      const start = center - half;
      const coeff = coeffs[r];
      const hann = hanns[r];

      let s0 = 0, s1 = 0, s2 = 0;
      for (let i = 0; i < nWin; i++) {
        const idx = start + i;
        const sample = idx >= 0 && idx < mono22k.length ? mono22k[idx] * hann[i] : 0;
        s0 = sample + coeff * s1 - s2;
        s2 = s1;
        s1 = s0;
      }
      const power = Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2);
      const mag = Math.sqrt(power) / hannSums[r];
      magnitudes[r * timeBins + t] = mag;
      if (mag > globalMax) globalMax = mag;
    }
  }

  const logDenom = Math.log1p(globalMax * 18);
  for (let i = 0; i < magnitudes.length; i++) {
    magnitudes[i] = logDenom > 0 ? Math.log1p(magnitudes[i] * 18) / logDenom : 0;
  }

  return { minMidi, maxMidi, timeBins, duration, magnitudes };
}

/** Encode mono Float32Array into compact 16-bit PCM WAV Blob */
export function encodeWavBlob(samples: Float32Array, sampleRate: number): Blob {
  const numSamples = samples.length;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

/** Downsample AudioBuffer to 16kHz mono WAV base64 (capped at 28s) */
export async function encodeAudioForCloudAI(audioBuffer: AudioBuffer, maxSec = 28): Promise<string> {
  const { samples, sampleRate } = await resampleToMono(audioBuffer, 16000, maxSec);
  const wavBlob = encodeWavBlob(samples, sampleRate);
  const bytes = new Uint8Array(await wavBlob.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export interface DemoTrackSpec {
  id: string;
  title: string;
  subtitle: string;
  sourceType: 'demo' | 'hum';
  recommendedEngine: 'basic-pitch' | 'hum-tracker';
  bpm: number;
  notes: { midi: number; beat: number; len: number; vel: number }[];
  timbre: 'piano' | 'hum' | 'chords';
}

export const DEMO_TRACKS: DemoTrackSpec[] = [
  {
    id: 'demo-piano-ballad',
    title: 'Midnight Piano Chords',
    subtitle: 'Polyphonic C Major progression + melody',
    sourceType: 'demo',
    recommendedEngine: 'basic-pitch',
    bpm: 108,
    timbre: 'chords',
    notes: [
      { midi: 48, beat: 0, len: 3.8, vel: 0.72 },
      { midi: 55, beat: 0, len: 3.8, vel: 0.60 },
      { midi: 60, beat: 0, len: 1.8, vel: 0.65 },
      { midi: 64, beat: 0, len: 1.0, vel: 0.85 },
      { midi: 67, beat: 1, len: 1.0, vel: 0.85 },
      { midi: 72, beat: 2, len: 1.5, vel: 0.90 },
      { midi: 71, beat: 3.5, len: 0.5, vel: 0.78 },
      { midi: 45, beat: 4, len: 3.8, vel: 0.72 },
      { midi: 52, beat: 4, len: 3.8, vel: 0.60 },
      { midi: 60, beat: 4, len: 1.8, vel: 0.65 },
      { midi: 69, beat: 4, len: 1.5, vel: 0.88 },
      { midi: 67, beat: 5.5, len: 0.5, vel: 0.80 },
      { midi: 64, beat: 6, len: 2.0, vel: 0.86 },
      { midi: 41, beat: 8, len: 3.8, vel: 0.72 },
      { midi: 48, beat: 8, len: 3.8, vel: 0.60 },
      { midi: 57, beat: 8, len: 1.8, vel: 0.64 },
      { midi: 65, beat: 8, len: 1.0, vel: 0.88 },
      { midi: 69, beat: 9, len: 1.0, vel: 0.88 },
      { midi: 67, beat: 10, len: 1.0, vel: 0.85 },
      { midi: 65, beat: 11, len: 1.0, vel: 0.82 },
      { midi: 43, beat: 12, len: 2.0, vel: 0.72 },
      { midi: 50, beat: 12, len: 2.0, vel: 0.60 },
      { midi: 59, beat: 12, len: 2.0, vel: 0.64 },
      { midi: 62, beat: 12, len: 1.0, vel: 0.86 },
      { midi: 67, beat: 13, len: 1.0, vel: 0.88 },
      { midi: 48, beat: 14, len: 2.0, vel: 0.78 },
      { midi: 60, beat: 14, len: 2.0, vel: 0.72 },
      { midi: 64, beat: 14, len: 2.0, vel: 0.90 },
    ],
  },
  {
    id: 'demo-hum-melody',
    title: 'Hummed Folk Hook',
    subtitle: 'Solo vocal-style melody in G Major',
    sourceType: 'hum',
    recommendedEngine: 'hum-tracker',
    bpm: 116,
    timbre: 'hum',
    notes: [
      { midi: 62, beat: 0, len: 0.9, vel: 0.85 },
      { midi: 67, beat: 1, len: 1.4, vel: 0.90 },
      { midi: 69, beat: 2.5, len: 0.45, vel: 0.82 },
      { midi: 71, beat: 3, len: 0.9, vel: 0.92 },
      { midi: 74, beat: 4, len: 1.8, vel: 0.95 },
      { midi: 71, beat: 6, len: 0.9, vel: 0.85 },
      { midi: 69, beat: 7, len: 0.9, vel: 0.84 },
      { midi: 67, beat: 8, len: 1.4, vel: 0.88 },
      { midi: 64, beat: 9.5, len: 0.45, vel: 0.80 },
      { midi: 67, beat: 10, len: 0.9, vel: 0.86 },
      { midi: 69, beat: 11, len: 0.9, vel: 0.88 },
      { midi: 67, beat: 12, len: 2.8, vel: 0.92 },
    ],
  },
];

/** Render a realistic AudioBuffer for a demo track (aligned cleanly to beat 0!) */
export async function renderDemoAudioBuffer(spec: DemoTrackSpec): Promise<AudioBuffer> {
  const sr = 22050;
  const beatSec = 60 / spec.bpm;
  let maxBeat = 0;
  for (const n of spec.notes) {
    if (n.beat + n.len > maxBeat) maxBeat = n.beat + n.len;
  }
  const duration = maxBeat * beatSec + 0.6;
  const offline = new OfflineAudioContext(1, Math.ceil(duration * sr), sr);

  for (const n of spec.notes) {
    const start = 0.02 + n.beat * beatSec;
    const len = n.len * beatSec;
    const freq = midiToFreq(n.midi);

    const osc1 = offline.createOscillator();
    const osc2 = offline.createOscillator();
    const filter = offline.createBiquadFilter();
    const gain = offline.createGain();

    if (spec.timbre === 'hum') {
      osc1.type = 'triangle';
      osc2.type = 'sine';
      osc1.frequency.setValueAtTime(freq, start);
      osc2.frequency.setValueAtTime(freq * 2, start);
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(1100, start);

      const g2 = offline.createGain();
      g2.gain.setValueAtTime(0.18, start);
      osc1.connect(filter);
      osc2.connect(g2);
      g2.connect(filter);

      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(n.vel * 0.48, start + 0.04);
      gain.gain.setValueAtTime(n.vel * 0.42, start + Math.max(0.06, len - 0.05));
      gain.gain.exponentialRampToValueAtTime(0.0008, start + len + 0.04);
    } else {
      osc1.type = 'triangle';
      osc2.type = 'sawtooth';
      osc1.frequency.setValueAtTime(freq, start);
      osc2.frequency.setValueAtTime(freq * 2, start);
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(Math.min(4200, freq * 5.5), start);
      filter.frequency.exponentialRampToValueAtTime(Math.max(400, freq * 1.8), start + len);

      const g2 = offline.createGain();
      g2.gain.setValueAtTime(0.22, start);
      osc1.connect(filter);
      osc2.connect(g2);
      g2.connect(filter);

      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(n.vel * 0.28, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(n.vel * 0.14, start + len * 0.6);
      gain.gain.exponentialRampToValueAtTime(0.0008, start + len + 0.16);
    }

    filter.connect(gain);
    gain.connect(offline.destination);
    osc1.start(start);
    osc2.start(start);
    osc1.stop(start + len + 0.2);
    osc2.stop(start + len + 0.2);
  }

  return offline.startRendering();
}
