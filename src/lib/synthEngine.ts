import type { InstrumentPreset, NoteEvent } from '../types/music';
import { getAudioContext } from './audioUtils';
import { midiToFreq } from './musicTheory';

interface ScheduledVoice {
  stop: () => void;
}

let sharedPreviewMaster: GainNode | null = null;
let sharedPreviewCtx: AudioContext | null = null;

function getPreviewMaster(ctx: AudioContext): GainNode {
  if (sharedPreviewMaster && sharedPreviewCtx === ctx) {
    return sharedPreviewMaster;
  }
  const gain = ctx.createGain();
  gain.gain.value = 0.68;
  gain.connect(ctx.destination);
  sharedPreviewMaster = gain;
  sharedPreviewCtx = ctx;
  return gain;
}

/**
 * Synchronized Studio Playback Engine:
 * - Zero Web Audio node leaks (all voices & compressors disconnect cleanly on end/stop)
 * - Safe on iOS Safari ('interrupted' & 'suspended' states, async session guard)
 * - Supports Loop mode, Studio Metronome, Original <-> Synth mix, and Speed Practice
 */
export class StudioPlaybackEngine {
  private isPlaying = false;
  private playSessionId = 0;
  private startCtxTime = 0;
  private startOffset = 0;
  private currentTime = 0;
  private playbackRate = 1;
  private mix = 0.68;
  private instrument: InstrumentPreset = 'piano';
  private duration = 0;
  private loop = false;
  private metronome = false;
  private bpm = 112;
  private timeSignature: [number, number] = [4, 4];

  private audioBuffer: AudioBuffer | null = null;
  private notes: NoteEvent[] = [];

  private originalSource: AudioBufferSourceNode | null = null;
  private originalGain: GainNode | null = null;
  private synthMasterGain: GainNode | null = null;
  private synthCompressor: DynamicsCompressorNode | null = null;
  private activeVoices: ScheduledVoice[] = [];
  private rafId: number | null = null;

  private onTimeUpdate?: (time: number, playing: boolean) => void;

  setCallbacks(onTimeUpdate: (time: number, playing: boolean) => void) {
    this.onTimeUpdate = onTimeUpdate;
  }

  setSource(
    audioBuffer: AudioBuffer | null,
    notes: NoteEvent[],
    duration: number,
    bpm?: number,
    timeSignature?: [number, number]
  ) {
    const wasPlaying = this.isPlaying;
    const pos = this.getCurrentTime();
    this.audioBuffer = audioBuffer;
    this.notes = notes;
    if (bpm) this.bpm = bpm;
    if (timeSignature) this.timeSignature = timeSignature;

    let maxNoteEnd = 0;
    for (const n of notes) {
      const e = n.startTime + n.duration;
      if (e > maxNoteEnd) maxNoteEnd = e;
    }
    this.duration = Math.max(duration, maxNoteEnd, 0.1);

    if (wasPlaying) {
      void this.play(Math.min(pos, this.duration));
    }
  }

  setMix(mix: number) {
    this.mix = Math.max(0, Math.min(1, mix));
    const ctx = getAudioContext();
    const now = ctx.currentTime;
    const effectiveOrigGain = this.playbackRate !== 1 ? 0 : 1 - this.mix;
    const effectiveSynthGain = this.playbackRate !== 1 ? Math.max(0.85, this.mix) : this.mix;
    if (this.originalGain) {
      this.originalGain.gain.setTargetAtTime(effectiveOrigGain, now, 0.02);
    }
    if (this.synthMasterGain) {
      this.synthMasterGain.gain.setTargetAtTime(effectiveSynthGain, now, 0.02);
    }
  }

  setInstrument(instrument: InstrumentPreset) {
    this.instrument = instrument;
    if (this.isPlaying) {
      void this.play(this.getCurrentTime());
    }
  }

  setPlaybackRate(rate: number) {
    const pos = this.getCurrentTime();
    this.playbackRate = rate;
    if (this.isPlaying) {
      void this.play(pos);
    }
  }

  setLoop(enabled: boolean) {
    this.loop = enabled;
  }

  setMetronome(enabled: boolean, bpm: number, timeSignature: [number, number]) {
    this.metronome = enabled;
    this.bpm = bpm;
    this.timeSignature = timeSignature;
    if (this.isPlaying) {
      void this.play(this.getCurrentTime());
    }
  }

  getCurrentTime(): number {
    if (!this.isPlaying) return Math.max(0, this.currentTime);
    const ctx = getAudioContext();
    const raw = this.startOffset + (ctx.currentTime - this.startCtxTime) * this.playbackRate;
    return Math.max(0, Math.min(this.duration, raw));
  }

  getEffectiveDuration(): number {
    return this.duration;
  }

  async play(fromOffset?: number) {
    const sessionId = ++this.playSessionId;
    const ctx = getAudioContext();
    if (ctx.state !== 'running') {
      try {
        await ctx.resume();
      } catch {
        // ignore
      }
    }
    // Abort if stop/pause/another play occurred while awaiting resume
    if (sessionId !== this.playSessionId) return;

    this.stopNodes();
    const offset =
      fromOffset !== undefined
        ? fromOffset
        : this.currentTime >= this.duration - 0.05
        ? 0
        : this.currentTime;
    this.startOffset = Math.max(0, Math.min(this.duration, offset));
    this.startCtxTime = ctx.currentTime + 0.025;
    this.isPlaying = true;

    // 1. Original recording track (muted cleanly during non-1x speed so pitch never clashes with synth!)
    if (this.audioBuffer && this.playbackRate === 1) {
      const src = ctx.createBufferSource();
      src.buffer = this.audioBuffer;
      src.playbackRate.value = 1;
      const g = ctx.createGain();
      g.gain.value = 1 - this.mix;
      src.connect(g);
      g.connect(ctx.destination);
      if (this.startOffset < this.audioBuffer.duration) {
        src.start(this.startCtxTime, this.startOffset);
      }
      this.originalSource = src;
      this.originalGain = g;
    }

    // 2. Synthesized notes track with stored DynamicsCompressor (cleanly disconnected in stopNodes)
    const synthGain = ctx.createGain();
    synthGain.gain.value = this.playbackRate !== 1 ? Math.max(0.85, this.mix) : this.mix;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 18;
    comp.ratio.value = 6;
    synthGain.connect(comp);
    comp.connect(ctx.destination);
    this.synthMasterGain = synthGain;
    this.synthCompressor = comp;

    for (const note of this.notes) {
      const noteEnd = note.startTime + note.duration;
      if (noteEnd <= this.startOffset) continue;
      const relStart = Math.max(0, note.startTime - this.startOffset) / this.playbackRate;
      const remainingDur = (noteEnd - Math.max(note.startTime, this.startOffset)) / this.playbackRate;
      if (remainingDur <= 0.015) continue;

      const voice = scheduleSynthNote(
        ctx,
        synthGain,
        note.midi,
        this.startCtxTime + relStart,
        remainingDur,
        Number.isFinite(note.velocity) ? note.velocity : 0.8,
        this.instrument
      );
      this.activeVoices.push(voice);
    }

    // 3. Optional playback metronome click track synced to BPM & Time Signature
    if (this.metronome) {
      const beatSec = 60 / Math.max(40, this.bpm || 112);
      const [beatsPerBar, beatType] = this.timeSignature;
      const clickStep = beatType === 8 && beatsPerBar % 3 === 0 ? beatSec * 1.5 : beatSec * (4 / (beatType || 4));
      const clicksPerBar = beatType === 8 && beatsPerBar % 3 === 0 ? Math.max(1, beatsPerBar / 3) : beatsPerBar;
      const firstBeatIdx = Math.ceil(this.startOffset / clickStep);
      const maxClicks = 400;
      for (let b = firstBeatIdx; b < firstBeatIdx + maxClicks; b++) {
        const beatTime = b * clickStep;
        if (beatTime > this.duration) break;
        const when = this.startCtxTime + (beatTime - this.startOffset) / this.playbackRate;
        const isDownbeat = b % clicksPerBar === 0;
        this.activeVoices.push(scheduleMetronomeClick(ctx, comp, when, isDownbeat));
      }
    }

    this.onTimeUpdate?.(this.startOffset, true);
    this.tick();
  }

  pause() {
    this.playSessionId++;
    this.currentTime = this.getCurrentTime();
    this.isPlaying = false;
    this.stopNodes();
    this.onTimeUpdate?.(this.currentTime, false);
  }

  stop() {
    this.playSessionId++;
    this.currentTime = 0;
    this.isPlaying = false;
    this.stopNodes();
    this.onTimeUpdate?.(0, false);
  }

  seek(time: number) {
    const clamped = Math.max(0, Math.min(this.duration, time));
    this.currentTime = clamped;
    if (this.isPlaying) {
      void this.play(clamped);
    } else {
      this.onTimeUpdate?.(clamped, false);
    }
  }

  private tick = () => {
    if (!this.isPlaying) return;
    const t = this.getCurrentTime();
    this.currentTime = t;
    if (t >= this.duration - 0.01) {
      if (this.loop) {
        void this.play(0);
        return;
      }
      this.stop();
      return;
    }
    this.onTimeUpdate?.(t, true);
    this.rafId = requestAnimationFrame(this.tick);
  };

  private stopNodes() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.originalSource) {
      try {
        this.originalSource.stop();
      } catch {
        // ignore
      }
      this.originalSource.disconnect();
      this.originalSource = null;
    }
    if (this.originalGain) {
      this.originalGain.disconnect();
      this.originalGain = null;
    }
    for (const v of this.activeVoices) {
      v.stop();
    }
    this.activeVoices = [];
    if (this.synthMasterGain) {
      this.synthMasterGain.disconnect();
      this.synthMasterGain = null;
    }
    if (this.synthCompressor) {
      this.synthCompressor.disconnect();
      this.synthCompressor = null;
    }
  }
}

/** Play a single preview note cleanly (iOS Safari safe, zero leaked master GainNodes) */
export async function playPreviewNote(
  midi: number,
  instrument: InstrumentPreset = 'piano',
  duration = 0.42
) {
  const ctx = getAudioContext();
  if (ctx.state !== 'running') {
    try {
      await ctx.resume();
    } catch {
      return;
    }
  }
  const master = getPreviewMaster(ctx);
  scheduleSynthNote(ctx, master, midi, ctx.currentTime + 0.005, duration, 0.8, instrument);
}

function scheduleMetronomeClick(
  ctx: AudioContext,
  destination: AudioNode,
  when: number,
  accent: boolean
): ScheduledVoice {
  const osc = ctx.createOscillator();
  const env = ctx.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(accent ? 1250 : 880, when);
  env.gain.setValueAtTime(0.0001, when);
  env.gain.linearRampToValueAtTime(accent ? 0.16 : 0.09, when + 0.003);
  env.gain.exponentialRampToValueAtTime(0.0001, when + 0.04);
  osc.connect(env);
  env.connect(destination);

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    osc.disconnect();
    env.disconnect();
  };
  osc.onended = cleanup;
  osc.start(when);
  osc.stop(when + 0.045);

  return {
    stop: () => {
      try {
        osc.stop();
      } catch {
        // ignore
      }
      cleanup();
    },
  };
}

function scheduleSynthNote(
  ctx: AudioContext,
  destination: AudioNode,
  midi: number,
  startTime: number,
  duration: number,
  velocity: number,
  preset: InstrumentPreset
): ScheduledVoice {
  const freq = midiToFreq(midi);
  const osc1 = ctx.createOscillator();
  const osc2 = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const env = ctx.createGain();
  const subGain = ctx.createGain();

  const peak = Math.max(0.08, Math.min(0.45, velocity * 0.34));
  let release = 0.14;

  switch (preset) {
    case 'piano': {
      osc1.type = 'triangle';
      osc2.type = 'sine';
      osc1.frequency.setValueAtTime(freq, startTime);
      osc2.frequency.setValueAtTime(freq * 2, startTime);
      subGain.gain.setValueAtTime(0.28, startTime);
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(Math.min(5500, freq * 6), startTime);
      filter.frequency.exponentialRampToValueAtTime(
        Math.max(500, freq * 2),
        startTime + Math.max(0.15, duration)
      );
      env.gain.setValueAtTime(0.0001, startTime);
      env.gain.linearRampToValueAtTime(peak, startTime + 0.01);
      env.gain.exponentialRampToValueAtTime(peak * 0.45, startTime + Math.min(duration, 0.35));
      env.gain.exponentialRampToValueAtTime(0.0001, startTime + duration + 0.18);
      release = 0.2;
      break;
    }
    case 'epiano': {
      osc1.type = 'sine';
      osc2.type = 'triangle';
      osc1.frequency.setValueAtTime(freq, startTime);
      osc2.frequency.setValueAtTime(freq * 3, startTime);
      subGain.gain.setValueAtTime(0.12, startTime);
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(3200, startTime);
      env.gain.setValueAtTime(0.0001, startTime);
      env.gain.linearRampToValueAtTime(peak, startTime + 0.008);
      env.gain.exponentialRampToValueAtTime(peak * 0.55, startTime + duration);
      env.gain.exponentialRampToValueAtTime(0.0001, startTime + duration + 0.24);
      release = 0.26;
      break;
    }
    case 'guitar': {
      osc1.type = 'sawtooth';
      osc2.type = 'triangle';
      osc1.frequency.setValueAtTime(freq, startTime);
      osc2.frequency.setValueAtTime(freq, startTime);
      osc2.detune.setValueAtTime(4, startTime);
      subGain.gain.setValueAtTime(0.5, startTime);
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(Math.min(4500, freq * 7), startTime);
      filter.frequency.exponentialRampToValueAtTime(
        Math.max(350, freq * 1.4),
        startTime + Math.min(duration + 0.2, 0.8)
      );
      env.gain.setValueAtTime(0.0001, startTime);
      env.gain.linearRampToValueAtTime(peak * 0.85, startTime + 0.005);
      env.gain.exponentialRampToValueAtTime(0.0001, startTime + duration + 0.22);
      release = 0.24;
      break;
    }
    case 'musicbox': {
      osc1.type = 'sine';
      osc2.type = 'sine';
      osc1.frequency.setValueAtTime(freq, startTime);
      osc2.frequency.setValueAtTime(freq * 4, startTime);
      subGain.gain.setValueAtTime(0.16, startTime);
      filter.type = 'highshelf';
      filter.frequency.setValueAtTime(2000, startTime);
      filter.gain.setValueAtTime(3, startTime);
      env.gain.setValueAtTime(0.0001, startTime);
      env.gain.linearRampToValueAtTime(peak * 0.9, startTime + 0.004);
      env.gain.exponentialRampToValueAtTime(0.0001, startTime + Math.max(duration, 0.45) + 0.25);
      release = 0.3;
      break;
    }
    case 'synth':
    default: {
      osc1.type = 'sawtooth';
      osc2.type = 'sawtooth';
      osc1.frequency.setValueAtTime(freq, startTime);
      osc2.frequency.setValueAtTime(freq, startTime);
      osc1.detune.setValueAtTime(-6, startTime);
      osc2.detune.setValueAtTime(6, startTime);
      subGain.gain.setValueAtTime(0.8, startTime);
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(2200, startTime);
      env.gain.setValueAtTime(0.0001, startTime);
      env.gain.linearRampToValueAtTime(peak * 0.65, startTime + 0.03);
      env.gain.setValueAtTime(peak * 0.55, startTime + Math.max(0.04, duration - 0.03));
      env.gain.exponentialRampToValueAtTime(0.0001, startTime + duration + 0.16);
      release = 0.18;
      break;
    }
  }

  osc1.connect(filter);
  osc2.connect(subGain);
  subGain.connect(filter);
  filter.connect(env);
  env.connect(destination);

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    osc1.disconnect();
    osc2.disconnect();
    subGain.disconnect();
    filter.disconnect();
    env.disconnect();
  };
  osc1.onended = cleanup;

  osc1.start(startTime);
  osc2.start(startTime);
  const stopAt = startTime + duration + release + 0.04;
  osc1.stop(stopAt);
  osc2.stop(stopAt);

  return {
    stop: () => {
      try {
        osc1.stop();
        osc2.stop();
      } catch {
        // ignore
      }
      cleanup();
    },
  };
}
