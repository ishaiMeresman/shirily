import React, { useEffect, useRef, useState } from 'react';
import { Mic, Square, Volume2, VolumeX, Sparkles, X } from 'lucide-react';
import { detectPitchYIN, type LivePitchReading } from '../lib/humTracker';
import { midiToNoteName } from '../lib/musicTheory';

interface HumRecorderProps {
  onRecordingComplete: (blob: Blob, duration: number, sourceType: 'hum') => void;
  disabled?: boolean;
}

const HISTORY_SLOTS = 140;

export const HumRecorder: React.FC<HumRecorderProps> = ({ onRecordingComplete, disabled }) => {
  const [isRecording, setIsRecording] = useState(false);
  const [countIn, setCountIn] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [livePitch, setLivePitch] = useState<LivePitchReading | null>(null);
  const [metronomeOn, setMetronomeOn] = useState(false);
  const [metronomeBpm, setMetronomeBpm] = useState(110);
  const [bpmDraft, setBpmDraft] = useState('110');

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const startTimeRef = useRef<number>(0);
  const pitchHistoryRef = useRef<(number | null)[]>([]);
  const recentMidisRef = useRef<number[]>([]);
  const lastStableMidiRef = useRef<number | undefined>(undefined);
  const lastUiSyncRef = useRef<number>(0);
  const lastVoicedMsRef = useRef<number>(0);
  const metroTimerRef = useRef<number | null>(null);
  const countInTimerRef = useRef<number | null>(null);
  const nextClickTimeRef = useRef<number>(0);
  const clickBeatRef = useRef<number>(0);
  const cancelledRef = useRef(false);
  const isMountedRef = useRef(true);

  const cleanup = () => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    if (metroTimerRef.current !== null) window.clearInterval(metroTimerRef.current);
    metroTimerRef.current = null;
    if (countInTimerRef.current !== null) window.clearTimeout(countInTimerRef.current);
    countInTimerRef.current = null;

    if (recorderRef.current) {
      recorderRef.current.onstop = null;
      if (recorderRef.current.state !== 'inactive') {
        try {
          recorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      recorderRef.current = null;
    }

    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
      audioCtxRef.current.close().catch(() => {});
    }
    audioCtxRef.current = null;
    analyserRef.current = null;
  };

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      cleanup();
    };
  }, []);

  const scheduleOneClick = (ctx: AudioContext, when: number, accent: boolean) => {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(accent ? 1200 : 820, when);
    g.gain.setValueAtTime(0.0001, when);
    g.gain.linearRampToValueAtTime(accent ? 0.11 : 0.065, when + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, when + 0.045);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.onended = () => {
      osc.disconnect();
      g.disconnect();
    };
    osc.start(when);
    osc.stop(when + 0.05);
  };

  // Sample-accurate Web Audio lookahead metronome scheduler (zero setInterval drift!)
  useEffect(() => {
    if (metroTimerRef.current !== null) {
      window.clearInterval(metroTimerRef.current);
      metroTimerRef.current = null;
    }
    if (!isRecording || !metronomeOn || !audioCtxRef.current) return;

    const ctx = audioCtxRef.current;
    const beatSec = 60 / Math.max(60, Math.min(180, metronomeBpm));
    nextClickTimeRef.current = ctx.currentTime + 0.04;
    clickBeatRef.current = 0;

    metroTimerRef.current = window.setInterval(() => {
      if (!audioCtxRef.current || audioCtxRef.current.state !== 'running') return;
      const horizon = audioCtxRef.current.currentTime + 0.12;
      while (nextClickTimeRef.current < horizon) {
        scheduleOneClick(audioCtxRef.current, nextClickTimeRef.current, clickBeatRef.current % 4 === 0);
        nextClickTimeRef.current += beatSec;
        clickBeatRef.current++;
      }
    }, 25);

    return () => {
      if (metroTimerRef.current !== null) window.clearInterval(metroTimerRef.current);
    };
  }, [isRecording, metronomeOn, metronomeBpm]);

  const commitBpmDraft = () => {
    const parsed = Math.max(60, Math.min(180, parseInt(bpmDraft, 10) || 110));
    setMetronomeBpm(parsed);
    setBpmDraft(String(parsed));
  };

  const startRecording = async () => {
    setError(null);
    cancelledRef.current = false;
    pitchHistoryRef.current = [];
    recentMidisRef.current = [];
    lastStableMidiRef.current = undefined;

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('Microphone recording is not supported in this browser. Try uploading an audio file instead.');
      return;
    }

    // CRITICAL for iOS Safari: create & resume AudioContext synchronously INSIDE click gesture BEFORE await!
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    audioCtxRef.current = ctx;
    if (ctx.state !== 'running') {
      ctx.resume().catch(() => {});
    }

    try {
      // Disable noiseSuppression & autoGainControl so browsers don't gate sustained humming as "stationary noise"!
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: metronomeOn,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });

      if (!isMountedRef.current || cancelledRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        ctx.close().catch(() => {});
        return;
      }

      streamRef.current = stream;
      if (ctx.state !== 'running') {
        await ctx.resume();
      }

      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.2;
      source.connect(analyser);
      analyserRef.current = analyser;

      // Optional 4-beat count-in when Metronome is enabled so hums align with beat 1
      if (metronomeOn) {
        const beatMs = (60 / Math.max(60, Math.min(180, metronomeBpm))) * 1000;
        for (let i = 4; i >= 1; i--) {
          if (!isMountedRef.current || cancelledRef.current) {
            cleanup();
            setCountIn(null);
            return;
          }
          setCountIn(i);
          scheduleOneClick(ctx, ctx.currentTime + 0.01, i === 4);
          await new Promise<void>((resolve) => {
            countInTimerRef.current = window.setTimeout(resolve, beatMs);
          });
        }
        setCountIn(null);
        if (!isMountedRef.current || cancelledRef.current) {
          cleanup();
          return;
        }
      }

      const mimeCandidates = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/mp4',
        'audio/ogg;codecs=opus',
      ];
      const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m));
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorderRef.current = recorder;
      chunksRef.current = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = () => {
        const dur = (Date.now() - startTimeRef.current) / 1000;
        const resolvedType = recorder.mimeType || mimeType || chunksRef.current[0]?.type || 'audio/mp4';
        const blob = new Blob(chunksRef.current, { type: resolvedType });
        const wasCancelled = cancelledRef.current;
        cleanup();
        if (!isMountedRef.current) return;
        setIsRecording(false);
        setLivePitch(null);
        if (wasCancelled) return;
        if (blob.size <= 500 || dur < 0.45) {
          setError('Recording was too short—hum or sing for at least 1 second.');
          return;
        }
        onRecordingComplete(blob, dur, 'hum');
      };

      // CRITICAL for iOS Safari: omit timeslice on audio/mp4 to avoid fragmented undecodable MP4 blobs!
      const isMp4 = (recorder.mimeType || mimeType || '').includes('mp4');
      if (isMp4) recorder.start();
      else recorder.start(250);

      startTimeRef.current = Date.now();
      lastUiSyncRef.current = 0;
      setElapsed(0);
      setIsRecording(true);

      const timeBuf = new Float32Array(analyser.fftSize);
      const drawLoop = () => {
        if (!analyserRef.current || !audioCtxRef.current || !isMountedRef.current) return;
        const nowMs = Date.now();
        const nowSec = (nowMs - startTimeRef.current) / 1000;

        if (nowSec >= 60) {
          stopRecording();
          return;
        }

        analyserRef.current.getFloatTimeDomainData(timeBuf);
        const reading = detectPitchYIN(
          timeBuf,
          audioCtxRef.current.sampleRate,
          75,
          1100,
          0.15,
          lastStableMidiRef.current
        );

        let displayReading: LivePitchReading | null = null;
        if (reading && reading.clarity > 0.56) {
          lastVoicedMsRef.current = nowMs;
          const recent = recentMidisRef.current;
          recent.push(reading.midi);
          if (recent.length > 5) recent.shift();
          const sorted = [...recent].sort((a, b) => a - b);
          const medMidi = sorted[Math.floor(sorted.length / 2)];
          lastStableMidiRef.current = medMidi;
          const rounded = Math.round(medMidi);
          displayReading = {
            ...reading,
            midi: medMidi,
            centsOff: Math.round((medMidi - rounded) * 100),
          };
        } else if (nowMs - lastVoicedMsRef.current > 160) {
          recentMidisRef.current = [];
          lastStableMidiRef.current = undefined;
        }

        const hist = pitchHistoryRef.current;
        hist.push(displayReading ? displayReading.midi : null);
        if (hist.length > HISTORY_SLOTS) hist.shift();

        // Throttle React UI state updates to ~14Hz while canvas draws smoothly at 60fps
        if (nowMs - lastUiSyncRef.current >= 70) {
          lastUiSyncRef.current = nowMs;
          setElapsed(nowSec);
          setLivePitch(displayReading);
        }

        drawCanvas(canvasRef.current, timeBuf, hist);
        rafRef.current = requestAnimationFrame(drawLoop);
      };
      rafRef.current = requestAnimationFrame(drawLoop);
    } catch (err) {
      cleanup();
      setCountIn(null);
      const msg = err instanceof Error ? err.message : 'Microphone access denied';
      setError(`Could not access microphone (${msg}). Check browser permissions or upload a track instead.`);
    }
  };

  const stopRecording = () => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
  };

  const cancelRecording = () => {
    cancelledRef.current = true;
    setCountIn(null);
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    } else {
      cleanup();
      setIsRecording(false);
    }
  };

  return (
    <div className="relative overflow-hidden rounded-2xl border border-zinc-800/80 bg-gradient-to-b from-zinc-900/90 to-[#12151d] p-5 sm:p-6 shadow-xl">
      <div className="pointer-events-none absolute -top-20 -right-20 h-52 w-52 rounded-full bg-amber-500/10 blur-3xl" />

      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-1.5 rounded-full bg-rose-500/10 px-2.5 py-0.5 text-[11px] font-medium text-rose-300 ring-1 ring-rose-500/20">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isRecording || countIn !== null ? 'bg-rose-400 animate-ping' : 'bg-rose-400'
              }`}
            />
            {countIn !== null
              ? `Count-in: ${countIn}…`
              : isRecording
              ? 'Listening live…'
              : 'Voice · Hum · Instrument'}
          </div>
          <h2 className="mt-2 text-lg sm:text-xl font-semibold text-white">Hum, Sing, or Record Live</h2>
          <p className="mt-0.5 text-xs sm:text-sm text-zinc-400">
            Hum a melody into your mic and watch the notes lock in real time.
          </p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setMetronomeOn((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
              metronomeOn
                ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/40'
                : 'bg-zinc-800/80 text-zinc-400 hover:text-zinc-200'
            }`}
            title="Toggle Metronome Click + 4-Beat Count-In"
          >
            {metronomeOn ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
            <span className="hidden sm:inline">{metronomeBpm} BPM</span>
          </button>
          {metronomeOn && (
            <input
              type="text"
              inputMode="numeric"
              value={bpmDraft}
              onChange={(e) => setBpmDraft(e.target.value.replace(/[^0-9]/g, '').slice(0, 3))}
              onBlur={commitBpmDraft}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitBpmDraft();
              }}
              className="w-12 rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1 text-center text-xs font-mono-tech text-amber-200 focus:border-amber-400 focus:outline-none"
              aria-label="Metronome BPM"
            />
          )}
        </div>
      </div>

      {countIn !== null ? (
        <div className="mt-6 flex flex-col items-center justify-center py-6 space-y-3">
          <div className="flex h-24 w-24 items-center justify-center rounded-full bg-amber-400/15 ring-2 ring-amber-400 text-5xl font-mono-tech font-bold text-amber-300 animate-pulse">
            {countIn}
          </div>
          <p className="text-xs text-zinc-400">Get ready to hum on beat 1…</p>
          <button
            type="button"
            onClick={cancelRecording}
            className="rounded-lg border border-zinc-700 px-3 py-1 text-xs text-zinc-400 hover:text-white"
          >
            Cancel
          </button>
        </div>
      ) : isRecording ? (
        <div className="mt-5 space-y-4">
          <div className="relative rounded-xl border border-zinc-800 bg-[#0a0c10] p-3">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="flex h-11 w-16 items-center justify-center rounded-lg bg-zinc-900 ring-1 ring-zinc-700/80">
                  <span
                    className={`font-mono-tech text-lg font-bold ${
                      livePitch ? 'text-amber-300' : 'text-zinc-600'
                    }`}
                  >
                    {livePitch ? midiToNoteName(livePitch.midi) : '—'}
                  </span>
                </div>
                <div>
                  <div className="text-xs font-medium text-zinc-300">
                    {livePitch ? `${Math.round(livePitch.frequency)} Hz` : 'Hum steadily…'}
                  </div>
                  <div className="mt-1 flex items-center gap-1.5">
                    <div className="h-1.5 w-24 overflow-hidden rounded-full bg-zinc-800">
                      <div
                        className={`h-full transition-all duration-75 ${
                          livePitch && Math.abs(livePitch.centsOff) < 18 ? 'bg-emerald-400' : 'bg-amber-400'
                        }`}
                        style={{
                          width: '18%',
                          marginLeft: `${
                            livePitch ? Math.max(0, Math.min(82, 41 + livePitch.centsOff * 0.8)) : 41
                          }%`,
                        }}
                      />
                    </div>
                    <span className="font-mono-tech text-[10px] text-zinc-500">
                      {livePitch ? `${livePitch.centsOff >= 0 ? '+' : ''}${livePitch.centsOff}¢` : 'tuner'}
                    </span>
                  </div>
                </div>
              </div>
              <div className="font-mono-tech text-sm font-semibold text-rose-400">
                {elapsed.toFixed(1)}s <span className="text-xs text-zinc-500">/ 60s</span>
              </div>
            </div>

            <canvas ref={canvasRef} className="h-28 w-full rounded-lg bg-[#0d1017]" />
          </div>

          <div className="flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={cancelRecording}
              className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-3 text-sm font-medium text-zinc-300 hover:bg-zinc-800 transition"
            >
              <X className="h-4 w-4" />
              Cancel
            </button>
            <button
              type="button"
              onClick={stopRecording}
              className="inline-flex flex-1 sm:flex-initial items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-rose-500 to-amber-500 px-6 py-3 text-sm font-semibold text-zinc-950 shadow-lg shadow-rose-500/20 hover:brightness-110 active:scale-[0.99] transition"
            >
              <Square className="h-4 w-4 fill-current" />
              Stop &amp; Extract Notes
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-6 flex flex-col items-center justify-center py-3">
          <button
            type="button"
            disabled={disabled}
            onClick={startRecording}
            className="group relative flex h-24 w-24 items-center justify-center rounded-full bg-gradient-to-br from-amber-400 via-orange-500 to-rose-500 text-zinc-950 shadow-[0_0_40px_rgba(245,158,11,0.28)] transition hover:scale-105 hover:shadow-[0_0_52px_rgba(245,158,11,0.42)] active:scale-95 disabled:opacity-50"
            aria-label="Start humming or recording"
          >
            <span className="absolute inset-0 rounded-full ring-2 ring-amber-300/40 animate-pulse" />
            <Mic className="h-10 w-10 stroke-[2.2]" />
          </button>
          <span className="mt-3 text-sm font-medium text-zinc-200">Tap to start humming or recording</span>
          <span className="mt-1 inline-flex items-center gap-1 text-xs text-zinc-500">
            <Sparkles className="h-3 w-3 text-amber-400" />
            {metronomeOn ? `Includes 4-beat count-in at ${metronomeBpm} BPM` : 'Works on mobile & desktop microphones'}
          </span>
        </div>
      )}

      {error && (
        <div className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
          {error}
        </div>
      )}
    </div>
  );
};

function drawCanvas(
  canvas: HTMLCanvasElement | null,
  waveform: Float32Array,
  pitchHistory: (number | null)[]
) {
  if (!canvas) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cssW = canvas.clientWidth || 560;
  const cssH = canvas.clientHeight || 112;
  const targetW = Math.floor(cssW * dpr);
  const targetH = Math.floor(cssH * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, cssW, cssH);

  // Pitch guides
  ctx.strokeStyle = 'rgba(255,255,255,0.05)';
  ctx.lineWidth = 1;
  for (let i = 1; i < 4; i++) {
    const y = (cssH / 4) * i;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(cssW, y);
    ctx.stroke();
  }

  // Waveform
  ctx.strokeStyle = 'rgba(161, 161, 170, 0.28)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  const step = Math.max(1, Math.floor(waveform.length / cssW));
  for (let x = 0; x < cssW; x++) {
    const sample = waveform[x * step] ?? 0;
    const y = cssH / 2 + sample * (cssH * 0.42);
    if (x === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  // Fixed-scale right-aligned live pitch ribbon (never stretches early samples!)
  ctx.strokeStyle = '#fbbf24';
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  let drawing = false;
  const minMidi = 45;
  const maxMidi = 84;
  const len = pitchHistory.length;
  const offsetSlots = HISTORY_SLOTS - len;
  for (let i = 0; i < len; i++) {
    const m = pitchHistory[i];
    const x = ((offsetSlots + i) / Math.max(1, HISTORY_SLOTS - 1)) * cssW;
    if (m === null) {
      drawing = false;
      continue;
    }
    const norm = Math.max(0, Math.min(1, (m - minMidi) / (maxMidi - minMidi)));
    const y = cssH - 10 - norm * (cssH - 20);
    if (!drawing) {
      ctx.moveTo(x, y);
      drawing = true;
    } else {
      ctx.lineTo(x, y);
    }
  }
  ctx.stroke();
  ctx.restore();
}
