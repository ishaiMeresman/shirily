import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Music,
  Upload,
  Play,
  Pause,
  Square,
  Download,
  SlidersHorizontal,
  Sparkles,
  Piano,
  FileMusic,
  ListMusic,
  LayoutPanelTop,
  FolderClock,
  Plus,
  Trash2,
  Wand2,
  Cpu,
  KeyRound,
  AlertCircle,
  CheckCircle2,
  Loader2,
  Volume2,
  Undo2,
  Redo2,
  Repeat,
  Timer,
  Scissors,
} from 'lucide-react';
import type {
  AISettings,
  BasicPitchRawOutput,
  ExtractionMode,
  ExtractionParams,
  InstrumentPreset,
  KeySignature,
  NoteEvent,
  SpectrogramData,
  TranscriptionProject,
} from './types/music';
import {
  computeMidiSpectrogram,
  computeWaveformPeaks,
  decodeAudioBlob,
  DEMO_TRACKS,
  renderDemoAudioBuffer,
  resampleToMono,
  sliceAudioBuffer,
  type DemoTrackSpec,
} from './lib/audioUtils';
import { extractNotesFromBasicPitchRaw, runBasicPitchInference } from './lib/basicPitchEngine';
import { extractHumNotes } from './lib/humTracker';
import {
  ALL_KEY_SIGNATURES,
  detectChords,
  detectKeySignature,
  estimateBpm,
  formatTime,
  processNotes,
  trimLeadingSilenceFromNotes,
} from './lib/musicTheory';
import { StudioPlaybackEngine } from './lib/synthEngine';
import { AI_PROVIDERS, hasConfiguredKey, runCloudAIAnalysis } from './lib/aiClient';
import {
  deleteProject,
  listSavedProjects,
  loadAISettings,
  saveAISettings,
  saveProject,
} from './lib/storage';
import { HumRecorder } from './components/HumRecorder';
import { PianoRoll } from './components/PianoRoll';
import { SheetMusicView } from './components/SheetMusicView';
import { NotesListView } from './components/NotesListView';
import { AISettingsModal } from './components/AISettingsModal';
import { ExportModal } from './components/ExportModal';

type StudioTab = 'pianoroll' | 'sheet' | 'split' | 'notes';

interface HistorySnapshot {
  notes: NoteEvent[];
  rawBaseNotes: NoteEvent[];
  params: ExtractionParams;
  bpm: number;
  keySignature: KeySignature;
  timeSignature: [number, number];
}

const DEFAULT_PARAMS: ExtractionParams = {
  onsetThreshold: 0.48,
  frameThreshold: 0.34,
  minNoteDuration: 0.10,
  melodyOnly: false,
  quantize: '1/16',
  transpose: 0,
  snapToScale: false,
  keyLocked: false,
};

const TIME_SIGNATURES: { label: string; value: [number, number] }[] = [
  { label: '4/4', value: [4, 4] },
  { label: '3/4', value: [3, 4] },
  { label: '6/8', value: [6, 8] },
  { label: '2/4', value: [2, 4] },
];

export default function App() {
  const [screen, setScreen] = useState<'capture' | 'studio'>('capture');
  const [studioTab, setStudioTab] = useState<StudioTab>('pianoroll');
  const [showRefinePanel, setShowRefinePanel] = useState(false);
  const [showLibrary, setShowLibrary] = useState(false);
  const [showAISettings, setShowAISettings] = useState(false);
  const [showExport, setShowExport] = useState(false);

  const [extractionMode, setExtractionMode] = useState<ExtractionMode>('basic-pitch');
  const [aiSettings, setAiSettings] = useState<AISettings>(() => loadAISettings());

  const [processing, setProcessing] = useState<{ active: boolean; stage: string; progress: number }>({
    active: false,
    stage: '',
    progress: 0,
  });
  const [statusBanner, setStatusBanner] = useState<{ type: 'info' | 'error' | 'success'; text: string } | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  const [project, setProject] = useState<TranscriptionProject | null>(null);
  const projectRef = useRef<TranscriptionProject | null>(null);
  projectRef.current = project;

  const [savedProjects, setSavedProjects] = useState<TranscriptionProject[]>([]);
  const [sheetSvgMarkup, setSheetSvgMarkup] = useState('');
  const [spectrogram, setSpectrogram] = useState<SpectrogramData | null>(null);
  const [bpmDraft, setBpmDraft] = useState('112');

  // Clean snapshot-based Undo / Redo stacks (outside React state updaters!)
  const [undoStack, setUndoStack] = useState<HistorySnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<HistorySnapshot[]>([]);

  const audioBufferRef = useRef<AudioBuffer | null>(null);
  const mono22kRef = useRef<Float32Array | null>(null);
  const basicPitchRawRef = useRef<BasicPitchRawOutput | null>(null);
  const rawBaseNotesRef = useRef<NoteEvent[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const tuneSeqRef = useRef(0);
  const skipNextAutoSaveRef = useRef(false);
  const scrubbingRef = useRef(false);

  // Playback state
  const playbackRef = useRef<StudioPlaybackEngine | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [mix, setMix] = useState(0.68);
  const [instrument, setInstrument] = useState<InstrumentPreset>('piano');
  const [playbackRate, setPlaybackRate] = useState(1);
  const [loopEnabled, setLoopEnabled] = useState(false);
  const [metroEnabled, setMetroEnabled] = useState(false);
  const [aiRefining, setAiRefining] = useState(false);

  // Reliable PDF printing state
  const [pendingPrint, setPendingPrint] = useState<{ prevTab: StudioTab } | null>(null);

  useEffect(() => {
    const engine = new StudioPlaybackEngine();
    engine.setCallbacks((t, playing) => {
      setCurrentTime(t);
      setIsPlaying(playing);
    });
    engine.setMix(0.68);
    playbackRef.current = engine;
    listSavedProjects().then(setSavedProjects);

    return () => {
      engine.stop();
    };
  }, []);

  // Sync BPM input draft whenever project BPM changes
  useEffect(() => {
    if (project) setBpmDraft(String(project.bpm));
  }, [project?.bpm, project?.id]);

  // Sync playback engine whenever project notes / duration / tempo / meter change
  useEffect(() => {
    if (!playbackRef.current || !project) return;
    playbackRef.current.setSource(
      audioBufferRef.current,
      project.notes,
      project.duration,
      project.bpm,
      project.timeSignature
    );
  }, [project?.notes, project?.duration, project?.bpm, project?.timeSignature]);

  // Debounced auto-save (skips redundant save when opening an unchanged library item)
  useEffect(() => {
    if (!project) return;
    if (skipNextAutoSaveRef.current) {
      skipNextAutoSaveRef.current = false;
      return;
    }
    const timer = window.setTimeout(() => {
      saveProject(project).then((res) => {
        setSavedProjects(res.projects);
        if (!res.ok && res.error) {
          setStatusBanner({ type: 'error', text: res.error });
        }
      });
    }, 900);
    return () => window.clearTimeout(timer);
  }, [project]);

  // Execute pending PDF print ONLY after SheetMusicView mounts & Bravura fonts finish loading!
  useEffect(() => {
    if (!pendingPrint) return;
    if (studioTab !== 'sheet' && studioTab !== 'split') return;
    let cancelled = false;

    const triggerPrint = async () => {
      try {
        if ('fonts' in document) await document.fonts.ready;
      } catch {
        // ignore
      }
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      if (cancelled) return;

      const restoreTab = () => {
        setPendingPrint(null);
        setStudioTab(pendingPrint.prevTab);
      };
      window.addEventListener('afterprint', restoreTab, { once: true });
      window.print();
      // Fallback cleanup if browser doesn't fire afterprint
      window.setTimeout(() => {
        window.removeEventListener('afterprint', restoreTab);
        setPendingPrint(null);
      }, 2000);
    };
    void triggerPrint();

    return () => {
      cancelled = true;
    };
  }, [pendingPrint, studioTab]);

  const effectiveDuration = useMemo(() => {
    if (!project) return 0.1;
    let maxEnd = project.duration || 0;
    for (const n of project.notes) {
      const e = n.startTime + n.duration;
      if (e > maxEnd) maxEnd = e;
    }
    return Math.max(maxEnd, 0.1);
  }, [project]);

  const activeProviderInfo = useMemo(
    () => AI_PROVIDERS.find((p) => p.id === aiSettings.activeProvider) ?? AI_PROVIDERS[0],
    [aiSettings.activeProvider]
  );
  const cloudKeyReady = hasConfiguredKey(aiSettings);

  const pushSnapshot = useCallback((p: TranscriptionProject) => {
    const snap: HistorySnapshot = {
      notes: p.notes,
      rawBaseNotes: rawBaseNotesRef.current,
      params: { ...p.params },
      bpm: p.bpm,
      keySignature: p.keySignature,
      timeSignature: [...p.timeSignature] as [number, number],
    };
    setUndoStack((s) => [...s.slice(-24), snap]);
    setRedoStack([]);
  }, []);

  const invalidateHiddenSvg = useCallback(() => {
    if (studioTab !== 'sheet' && studioTab !== 'split') {
      setSheetSvgMarkup('');
    }
  }, [studioTab]);

  const handleSaveAISettings = (next: AISettings) => {
    setAiSettings(next);
    const res = saveAISettings(next);
    if (res.ok) {
      setStatusBanner({ type: 'success', text: 'AI settings saved locally in your browser.' });
    } else {
      setStatusBanner({ type: 'error', text: res.error || 'Could not save AI settings.' });
    }
  };

  /** Commit a direct manual note edit with clean Undo snapshot & zero double-transpose bug */
  const handleNotesDirectEdit = useCallback(
    (nextNotes: NoteEvent[]) => {
      const cur = projectRef.current;
      if (!cur) return;
      pushSnapshot(cur);

      // Treat manually edited notes as the new untransposed baseline so future transpose doesn't double-apply!
      rawBaseNotesRef.current = nextNotes;
      const nextParams: ExtractionParams = { ...cur.params, transpose: 0 };
      const keySignature = nextParams.keyLocked ? cur.keySignature : detectKeySignature(nextNotes);
      const chords = detectChords(nextNotes, cur.bpm, cur.timeSignature, keySignature);

      invalidateHiddenSvg();
      setProject({ ...cur, notes: nextNotes, params: nextParams, keySignature, chords });
    },
    [pushSnapshot, invalidateHiddenSvg]
  );

  const handleUndo = useCallback(() => {
    const cur = projectRef.current;
    if (undoStack.length === 0 || !cur) return;
    const prevSnap = undoStack[undoStack.length - 1];
    const currentSnap: HistorySnapshot = {
      notes: cur.notes,
      rawBaseNotes: rawBaseNotesRef.current,
      params: { ...cur.params },
      bpm: cur.bpm,
      keySignature: cur.keySignature,
      timeSignature: [...cur.timeSignature] as [number, number],
    };

    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((r) => [...r, currentSnap]);
    rawBaseNotesRef.current = prevSnap.rawBaseNotes;
    const chords = detectChords(prevSnap.notes, prevSnap.bpm, prevSnap.timeSignature, prevSnap.keySignature);
    invalidateHiddenSvg();
    setProject({
      ...cur,
      notes: prevSnap.notes,
      params: prevSnap.params,
      bpm: prevSnap.bpm,
      keySignature: prevSnap.keySignature,
      timeSignature: prevSnap.timeSignature,
      chords,
    });
  }, [undoStack, invalidateHiddenSvg]);

  const handleRedo = useCallback(() => {
    const cur = projectRef.current;
    if (redoStack.length === 0 || !cur) return;
    const nextSnap = redoStack[redoStack.length - 1];
    const currentSnap: HistorySnapshot = {
      notes: cur.notes,
      rawBaseNotes: rawBaseNotesRef.current,
      params: { ...cur.params },
      bpm: cur.bpm,
      keySignature: cur.keySignature,
      timeSignature: [...cur.timeSignature] as [number, number],
    };

    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((s) => [...s, currentSnap]);
    rawBaseNotesRef.current = nextSnap.rawBaseNotes;
    const chords = detectChords(nextSnap.notes, nextSnap.bpm, nextSnap.timeSignature, nextSnap.keySignature);
    invalidateHiddenSvg();
    setProject({
      ...cur,
      notes: nextSnap.notes,
      params: nextSnap.params,
      bpm: nextSnap.bpm,
      keySignature: nextSnap.keySignature,
      timeSignature: nextSnap.timeSignature,
      chords,
    });
  }, [redoStack, invalidateHiddenSvg]);

  const handleTogglePlay = useCallback(() => {
    const engine = playbackRef.current;
    if (!engine) return;
    if (isPlaying) engine.pause();
    else void engine.play();
  }, [isPlaying]);

  // Global Studio keyboard shortcuts: Space = Play/Pause, Cmd/Ctrl+Z = Undo, Shift+Z / Ctrl+Y = Redo
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (screen !== 'studio' || showAISettings || showExport || showLibrary) return;
      const target = e.target as HTMLElement | null;
      const isFormEl =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.tagName === 'BUTTON');

      if (e.code === 'Space' && !isFormEl) {
        e.preventDefault();
        handleTogglePlay();
        return;
      }
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [screen, showAISettings, showExport, showLibrary, handleTogglePlay, handleUndo, handleRedo]);

  /** Core audio-to-notes pipeline */
  const runTranscription = useCallback(
    async (opts: {
      audioBuffer: AudioBuffer;
      title: string;
      sourceType: 'hum' | 'upload' | 'demo';
      modeOverride?: ExtractionMode;
    }) => {
      playbackRef.current?.stop();
      setStatusBanner(null);
      setUndoStack([]);
      setRedoStack([]);
      setSheetSvgMarkup('');
      tuneSeqRef.current++;

      // Reset mix to balanced Original+Notes whenever fresh audio is loaded!
      setMix(0.68);
      playbackRef.current?.setMix(0.68);

      const chosenMode: ExtractionMode =
        opts.modeOverride ??
        (opts.sourceType === 'hum' && extractionMode === 'basic-pitch' ? 'hum-tracker' : extractionMode);

      if (chosenMode === 'cloud-ai' && !hasConfiguredKey(aiSettings)) {
        setShowAISettings(true);
        setStatusBanner({
          type: 'info',
          text: 'Add a free Gemini/Groq/OpenRouter key (or OpenAI/Claude) to use Cloud AI mode, or switch to Free On-Device AI.',
        });
        return;
      }

      setProcessing({ active: true, stage: 'Preparing & normalizing audio…', progress: 0.08 });

      try {
        audioBufferRef.current = opts.audioBuffer;
        const { samples, sampleRate, duration, trimmed } = await resampleToMono(opts.audioBuffer);
        mono22kRef.current = samples;
        const waveformPeaks = computeWaveformPeaks(opts.audioBuffer, 160);

        setProcessing({ active: true, stage: 'Building Constant-Q spectrogram…', progress: 0.16 });
        await new Promise((r) => setTimeout(r, 20));
        const spec = computeMidiSpectrogram(samples, sampleRate, 36, 88, 140);
        setSpectrogram(spec);

        let rawNotes: NoteEvent[] = [];
        let engineLabel = '';
        const params: ExtractionParams = {
          ...DEFAULT_PARAMS,
          melodyOnly: opts.sourceType === 'hum',
        };

        if (chosenMode === 'hum-tracker') {
          basicPitchRawRef.current = null;
          engineLabel = 'Enhanced Hum Tracker (Free On-Device)';
          setProcessing({ active: true, stage: 'Filtering voice & tracking melody pitch…', progress: 0.3 });
          await new Promise((r) => setTimeout(r, 20));
          rawNotes = extractHumNotes(samples, sampleRate, {
            sensitivity: 0.56,
            minNoteDuration: params.minNoteDuration,
            onProgress: (p) =>
              setProcessing({
                active: true,
                stage: 'Filtering voice & tracking melody pitch…',
                progress: 0.3 + p * 0.55,
              }),
          });
        } else {
          engineLabel = 'Basic Pitch Neural AI (Free On-Device)';
          setProcessing({
            active: true,
            stage: 'Running Spotify Basic Pitch AI neural network…',
            progress: 0.22,
          });
          const raw = await runBasicPitchInference(samples, (pct) => {
            setProcessing({
              active: true,
              stage: `Extracting polyphonic notes (${Math.round(pct * 100)}%)…`,
              progress: 0.22 + pct * 0.58,
            });
          });
          basicPitchRawRef.current = raw;
          rawNotes = await extractNotesFromBasicPitchRaw(raw, params);

          if (rawNotes.length === 0) {
            basicPitchRawRef.current = null;
            rawNotes = extractHumNotes(samples, sampleRate, {
              sensitivity: 0.7,
              minNoteDuration: 0.08,
            });
            if (rawNotes.length > 0) {
              engineLabel = 'Enhanced Hum Fallback (Free On-Device)';
            }
          }
        }

        rawBaseNotesRef.current = rawNotes;
        setProcessing({ active: true, stage: 'Detecting tempo, key signature & chords…', progress: 0.85 });

        let bpm = estimateBpm(rawNotes);
        let keySignature = detectKeySignature(rawNotes);
        let processed = processNotes(rawNotes, bpm, {
          ...params,
          snapToKey: params.snapToScale ? keySignature : null,
        });
        keySignature = detectKeySignature(processed);
        let timeSignature: [number, number] = [4, 4];
        let chords = detectChords(processed, bpm, timeSignature, keySignature);
        let finalTitle = opts.title;
        let aiSummary: string | undefined;

        if (chosenMode === 'cloud-ai') {
          setProcessing({
            active: true,
            stage: `Listening & arranging with ${activeProviderInfo.name}…`,
            progress: 0.9,
          });
          const aiRes = await runCloudAIAnalysis({
            settings: aiSettings,
            audioBuffer: opts.audioBuffer,
            existingNotes: processed,
            duration,
            sourceType: opts.sourceType,
            detectedBpm: bpm,
            detectedKey: keySignature.label,
          });
          if (aiRes.notes && aiRes.notes.length > 0) {
            processed = aiRes.notes;
            rawBaseNotesRef.current = aiRes.notes;
          }
          if (aiRes.bpm) bpm = aiRes.bpm;
          if (aiRes.keySignature) keySignature = aiRes.keySignature;
          if (aiRes.timeSignature) timeSignature = aiRes.timeSignature;
          if (aiRes.chords && aiRes.chords.length > 0) chords = aiRes.chords;
          if (aiRes.title) finalTitle = aiRes.title;
          aiSummary = aiRes.summary;
          engineLabel = aiRes.providerLabel;
        }

        const newProject: TranscriptionProject = {
          id: `proj_${Date.now()}`,
          title: finalTitle,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          sourceType: opts.sourceType,
          engineUsed: engineLabel,
          duration,
          bpm,
          timeSignature,
          keySignature,
          notes: processed,
          chords,
          aiSummary,
          params,
          waveformPeaks,
        };

        setProject(newProject);
        setCurrentTime(0);
        setScreen('studio');
        setProcessing({ active: false, stage: '', progress: 1 });

        if (trimmed) {
          setStatusBanner({
            type: 'info',
            text: `Audio trimmed to first 75 seconds for fast browser transcription. Extracted ${processed.length} notes.`,
          });
        } else if (processed.length === 0) {
          setStatusBanner({
            type: 'error',
            text: 'Very few notes detected — try humming slightly louder or raising Sensitivity in Tune.',
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to transcribe audio';
        setProcessing({ active: false, stage: '', progress: 0 });
        setStatusBanner({ type: 'error', text: msg });
      }
    },
    [extractionMode, aiSettings, activeProviderInfo.name]
  );

  const handleFileSelected = async (file: File) => {
    setStatusBanner(null);
    setProcessing({ active: true, stage: `Decoding ${file.name}…`, progress: 0.05 });
    try {
      const audioBuffer = await decodeAudioBlob(file);
      const cleanTitle = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
      await runTranscription({
        audioBuffer,
        title: cleanTitle || 'Uploaded Track',
        sourceType: 'upload',
      });
    } catch (err) {
      setProcessing({ active: false, stage: '', progress: 0 });
      setStatusBanner({
        type: 'error',
        text: `Could not decode audio file (${err instanceof Error ? err.message : 'unsupported format'}). Try MP3, WAV, M4A, OGG, or WebM.`,
      });
    }
  };

  const handleHumComplete = async (blob: Blob) => {
    setProcessing({ active: true, stage: 'Decoding your recording…', progress: 0.05 });
    try {
      const audioBuffer = await decodeAudioBlob(blob);
      const timestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      await runTranscription({
        audioBuffer,
        title: `Hum Idea · ${timestamp}`,
        sourceType: 'hum',
      });
    } catch (err) {
      setProcessing({ active: false, stage: '', progress: 0 });
      setStatusBanner({
        type: 'error',
        text: `Could not decode recording (${err instanceof Error ? err.message : 'unknown error'}).`,
      });
    }
  };

  const handleDemoTrack = async (demo: DemoTrackSpec) => {
    setProcessing({ active: true, stage: `Synthesizing "${demo.title}"…`, progress: 0.05 });
    try {
      const buf = await renderDemoAudioBuffer(demo);
      await runTranscription({
        audioBuffer: buf,
        title: demo.title,
        sourceType: demo.sourceType,
        modeOverride: extractionMode === 'cloud-ai' ? 'cloud-ai' : demo.recommendedEngine,
      });
    } catch (err) {
      setProcessing({ active: false, stage: '', progress: 0 });
      setStatusBanner({ type: 'error', text: err instanceof Error ? err.message : 'Demo failed' });
    }
  };

  /** Race-safe AnthemScore-style live tuning with monotonic sequence guard */
  const updateStudioParams = async (patch: Partial<ExtractionParams>) => {
    const startProj = projectRef.current;
    if (!startProj) return;
    const seq = ++tuneSeqRef.current;
    const nextParams: ExtractionParams = { ...startProj.params, ...patch };

    let baseNotes = rawBaseNotesRef.current;
    if (
      basicPitchRawRef.current &&
      (patch.onsetThreshold !== undefined ||
        patch.frameThreshold !== undefined ||
        patch.minNoteDuration !== undefined)
    ) {
      baseNotes = await extractNotesFromBasicPitchRaw(basicPitchRawRef.current, nextParams);
      if (seq !== tuneSeqRef.current) return; // Discard stale out-of-order async tick!
      rawBaseNotesRef.current = baseNotes;
    } else if (
      !basicPitchRawRef.current &&
      mono22kRef.current &&
      (patch.onsetThreshold !== undefined || patch.minNoteDuration !== undefined)
    ) {
      baseNotes = extractHumNotes(mono22kRef.current, 22050, {
        sensitivity: 1 - nextParams.onsetThreshold,
        minNoteDuration: nextParams.minNoteDuration,
      });
      if (seq !== tuneSeqRef.current) return;
      rawBaseNotesRef.current = baseNotes;
    }

    const latest = projectRef.current;
    if (!latest || seq !== tuneSeqRef.current) return;
    pushSnapshot(latest);

    const activeKey = nextParams.keyLocked ? latest.keySignature : detectKeySignature(baseNotes);
    const processed = processNotes(baseNotes, latest.bpm, {
      ...nextParams,
      snapToKey: nextParams.snapToScale ? activeKey : null,
    });
    const finalKey = nextParams.keyLocked ? latest.keySignature : detectKeySignature(processed);
    const chords = detectChords(processed, latest.bpm, latest.timeSignature, finalKey);

    invalidateHiddenSvg();
    setProject((prev) =>
      prev
        ? {
            ...prev,
            params: nextParams,
            notes: processed,
            keySignature: finalKey,
            chords,
          }
        : prev
    );
  };

  const handleManualKeyChange = (label: string) => {
    const cur = projectRef.current;
    if (!cur) return;
    const chosen: KeySignature | undefined = ALL_KEY_SIGNATURES.find((k) => k.label === label);
    if (!chosen) return;
    pushSnapshot(cur);

    const nextParams: ExtractionParams = { ...cur.params, keyLocked: true };
    const nextNotes = nextParams.snapToScale
      ? processNotes(rawBaseNotesRef.current, cur.bpm, { ...nextParams, snapToKey: chosen })
      : cur.notes;
    const chords = detectChords(nextNotes, cur.bpm, cur.timeSignature, chosen);
    invalidateHiddenSvg();
    setProject({ ...cur, keySignature: chosen, params: nextParams, notes: nextNotes, chords });
  };

  const handleTimeSigChange = (valStr: string) => {
    const cur = projectRef.current;
    if (!cur) return;
    const found = TIME_SIGNATURES.find((ts) => ts.label === valStr);
    if (!found) return;
    pushSnapshot(cur);
    const nextTs: [number, number] = [...found.value] as [number, number];
    const chords = detectChords(cur.notes, cur.bpm, nextTs, cur.keySignature);
    playbackRef.current?.setMetronome(metroEnabled, cur.bpm, nextTs);
    invalidateHiddenSvg();
    setProject({ ...cur, timeSignature: nextTs, chords });
  };

  const commitBpm = () => {
    const cur = projectRef.current;
    if (!cur) return;
    const clamped = Math.max(45, Math.min(220, parseInt(bpmDraft, 10) || cur.bpm));
    setBpmDraft(String(clamped));
    if (clamped === cur.bpm) return;
    pushSnapshot(cur);
    const processed =
      cur.params.quantize !== 'off'
        ? processNotes(rawBaseNotesRef.current, clamped, {
            ...cur.params,
            snapToKey: cur.params.snapToScale ? cur.keySignature : null,
          })
        : cur.notes;
    const chords = detectChords(processed, clamped, cur.timeSignature, cur.keySignature);
    playbackRef.current?.setMetronome(metroEnabled, clamped, cur.timeSignature);
    invalidateHiddenSvg();
    setProject({ ...cur, bpm: clamped, notes: processed, chords });
  };

  /** Trim leading silence so Bar 1 starts cleanly on the first note */
  const handleTrimLeadingSilence = () => {
    const cur = projectRef.current;
    if (!cur || cur.notes.length === 0) return;
    const { notes: shifted, trimmedSec } = trimLeadingSilenceFromNotes(cur.notes);
    if (trimmedSec <= 0.04) {
      setStatusBanner({ type: 'info', text: 'Your track already starts cleanly at Bar 1!' });
      return;
    }
    pushSnapshot(cur);
    rawBaseNotesRef.current = rawBaseNotesRef.current.map((n) => ({
      ...n,
      startTime: Math.max(0, n.startTime - trimmedSec),
    }));

    let nextPeaks = cur.waveformPeaks;
    let nextDuration = Math.max(0.5, cur.duration - trimmedSec);
    if (audioBufferRef.current) {
      const sliced = sliceAudioBuffer(audioBufferRef.current, trimmedSec);
      audioBufferRef.current = sliced;
      nextDuration = sliced.duration;
      nextPeaks = computeWaveformPeaks(sliced, 160);
      if (mono22kRef.current) {
        const dropSamples = Math.min(mono22kRef.current.length - 1, Math.floor(trimmedSec * 22050));
        mono22kRef.current = mono22kRef.current.subarray(dropSamples);
        setSpectrogram(computeMidiSpectrogram(mono22kRef.current, 22050, 36, 88, 140));
      }
    }

    const chords = detectChords(shifted, cur.bpm, cur.timeSignature, cur.keySignature);
    playbackRef.current?.stop();
    invalidateHiddenSvg();
    setProject({
      ...cur,
      duration: nextDuration,
      notes: shifted,
      chords,
      waveformPeaks: nextPeaks,
    });
    setStatusBanner({
      type: 'success',
      text: `Trimmed ${trimmedSec.toFixed(2)}s of leading silence — aligned to Bar 1.`,
    });
  };

  const handleEnhanceWithCloudAI = async () => {
    const cur = projectRef.current;
    if (!cur) return;
    if (!hasConfiguredKey(aiSettings)) {
      setShowAISettings(true);
      setStatusBanner({
        type: 'info',
        text: 'Add an API key for Gemini (free tier!), OpenAI, Claude, Groq, or OpenRouter to enhance with Cloud AI.',
      });
      return;
    }
    setAiRefining(true);
    setStatusBanner(null);
    try {
      const res = await runCloudAIAnalysis({
        settings: aiSettings,
        audioBuffer: audioBufferRef.current,
        existingNotes: cur.notes,
        duration: cur.duration,
        sourceType: cur.sourceType,
        detectedBpm: cur.bpm,
        detectedKey: cur.keySignature.label,
      });

      const latest = projectRef.current;
      if (!latest) return;
      pushSnapshot(latest);

      const updatedNotes = res.notes && res.notes.length > 0 ? res.notes : latest.notes;
      rawBaseNotesRef.current = updatedNotes;
      const updatedKey = res.keySignature ?? detectKeySignature(updatedNotes);
      const updatedBpm = res.bpm ?? latest.bpm;
      const updatedTimeSig = res.timeSignature ?? latest.timeSignature;
      const updatedChords =
        res.chords && res.chords.length > 0
          ? res.chords
          : detectChords(updatedNotes, updatedBpm, updatedTimeSig, updatedKey);

      invalidateHiddenSvg();
      setProject({
        ...latest,
        title: res.title || latest.title,
        bpm: updatedBpm,
        keySignature: updatedKey,
        timeSignature: updatedTimeSig,
        notes: updatedNotes,
        chords: updatedChords,
        aiSummary: res.summary,
        engineUsed: res.providerLabel,
      });
      setStatusBanner({
        type: 'success',
        text: `Enhanced with ${res.providerLabel} — refined ${updatedNotes.length} notes & chords!`,
      });
    } catch (err) {
      setStatusBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Cloud AI enhancement failed',
      });
    } finally {
      setAiRefining(false);
    }
  };

  const handleSwitchLocalEngine = async (mode: 'basic-pitch' | 'hum-tracker') => {
    const cur = projectRef.current;
    if (!cur || !audioBufferRef.current) return;
    await runTranscription({
      audioBuffer: audioBufferRef.current,
      title: cur.title,
      sourceType: cur.sourceType,
      modeOverride: mode,
    });
  };

  const openSavedProject = (saved: TranscriptionProject) => {
    playbackRef.current?.stop();
    audioBufferRef.current = null;
    mono22kRef.current = null;
    basicPitchRawRef.current = null;
    rawBaseNotesRef.current = saved.notes;
    setUndoStack([]);
    setRedoStack([]);
    setSpectrogram(null);
    setSheetSvgMarkup('');
    skipNextAutoSaveRef.current = true;
    setProject(saved);
    setMix(1);
    playbackRef.current?.setMix(1);
    setCurrentTime(0);
    setScreen('studio');
    setShowLibrary(false);
  };

  const handleDeleteSavedProject = (id: string) => {
    deleteProject(id).then((nextList) => {
      setSavedProjects(nextList);
      if (projectRef.current?.id === id) {
        playbackRef.current?.stop();
        skipNextAutoSaveRef.current = true;
        setProject(null);
        setScreen('capture');
      }
    });
  };

  const handleRequestPrintPdf = () => {
    const prevTab = studioTab;
    setPendingPrint({ prevTab });
    if (studioTab !== 'sheet' && studioTab !== 'split') {
      setStudioTab('sheet');
    }
  };

  const scrubToClientX = (el: HTMLDivElement, clientX: number) => {
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    playbackRef.current?.seek(ratio * effectiveDuration);
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#0d0f14] text-zinc-100">
      {/* Top Studio Header */}
      <header className="no-print sticky top-0 z-30 border-b border-zinc-800/80 bg-[#0d0f14]/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-2 px-3 sm:px-5">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => {
                playbackRef.current?.stop();
                setScreen('capture');
              }}
              className="flex items-center gap-2 rounded-xl pr-2 hover:opacity-90 transition"
            >
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-amber-400 to-orange-500 text-zinc-950 shadow-md shadow-amber-500/20">
                <Music className="h-4 w-4 stroke-[2.5]" />
              </div>
              <span className="font-serif-display text-2xl tracking-tight text-white">Shirily</span>
            </button>

            {screen === 'studio' && project && (
              <div className="hidden md:flex items-center gap-2 border-l border-zinc-800 pl-3 min-w-0">
                <input
                  type="text"
                  value={project.title}
                  onChange={(e) => setProject({ ...project, title: e.target.value })}
                  className="bg-transparent text-sm font-medium text-zinc-200 focus:text-white focus:outline-none border-b border-transparent focus:border-amber-400/60 truncate max-w-[220px]"
                  aria-label="Transcription title"
                />
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2">
            {screen === 'studio' && (
              <>
                <div className="hidden sm:inline-flex items-center rounded-xl border border-zinc-800 bg-zinc-900 p-0.5">
                  <button
                    type="button"
                    disabled={undoStack.length === 0}
                    onClick={handleUndo}
                    className="rounded-lg p-1.5 text-zinc-300 hover:bg-zinc-800 disabled:opacity-30"
                    title="Undo (Ctrl/Cmd+Z)"
                  >
                    <Undo2 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={redoStack.length === 0}
                    onClick={handleRedo}
                    className="rounded-lg p-1.5 text-zinc-300 hover:bg-zinc-800 disabled:opacity-30"
                    title="Redo (Ctrl/Cmd+Shift+Z)"
                  >
                    <Redo2 className="h-3.5 w-3.5" />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    playbackRef.current?.stop();
                    setScreen('capture');
                  }}
                  className="inline-flex items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">New</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => setShowLibrary((v) => !v)}
              className="relative inline-flex items-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
              title="Saved Transcriptions"
            >
              <FolderClock className="h-3.5 w-3.5 text-zinc-400" />
              <span className="hidden sm:inline">Library</span>
              {savedProjects.length > 0 && (
                <span className="rounded-full bg-zinc-800 px-1.5 text-[10px] font-mono-tech text-amber-300">
                  {savedProjects.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setShowAISettings(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:border-amber-400/40 transition"
            >
              {cloudKeyReady ? (
                <KeyRound className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Cpu className="h-3.5 w-3.5 text-amber-400" />
              )}
              <span className="hidden sm:inline">
                {cloudKeyReady ? `${activeProviderInfo.name}` : 'AI Models'}
              </span>
            </button>

            {screen === 'studio' && project && (
              <button
                type="button"
                onClick={() => setShowExport(true)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-3 sm:px-3.5 py-1.5 text-xs font-semibold text-zinc-950 shadow-md shadow-amber-500/15 hover:bg-amber-300 transition"
              >
                <Download className="h-3.5 w-3.5" />
                Export
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Status Banner */}
      {statusBanner && (
        <div className="no-print mx-auto mt-3 w-full max-w-6xl px-3 sm:px-5">
          <div
            className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs sm:text-sm ${
              statusBanner.type === 'error'
                ? 'border-rose-500/30 bg-rose-500/10 text-rose-200'
                : statusBanner.type === 'success'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                : 'border-amber-500/30 bg-amber-500/10 text-amber-100'
            }`}
          >
            <div className="flex items-center gap-2">
              {statusBanner.type === 'error' ? (
                <AlertCircle className="h-4 w-4 shrink-0" />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              )}
              <span>{statusBanner.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setStatusBanner(null)}
              className="text-xs opacity-70 hover:opacity-100"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="mx-auto flex-1 w-full max-w-7xl px-3 sm:px-5 py-5 sm:py-7">
        {screen === 'capture' ? (
          <div className="mx-auto max-w-5xl space-y-6">
            <div className="text-center space-y-2.5 pt-1 sm:pt-3">
              <div className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/25 bg-amber-500/10 px-3 py-1 text-xs font-medium text-amber-300">
                <Sparkles className="h-3.5 w-3.5" />
                Free On-Device AI + Bring Your Own AI Key
              </div>
              <h1 className="font-serif-display text-4xl sm:text-5xl md:text-6xl text-white tracking-tight leading-[1.05]">
                Hum a tune or drop a track.
                <span className="block bg-gradient-to-r from-amber-300 via-orange-300 to-rose-300 bg-clip-text text-transparent">
                  Get instant notes &amp; sheet music.
                </span>
              </h1>
              <p className="mx-auto max-w-xl text-xs sm:text-sm text-zinc-400 leading-relaxed">
                AnthemScore-style polyphonic piano roll, spectrogram, chords, and printable sheet music—right in your phone or desktop browser. Export to MIDI, MusicXML, ABC, or PDF in one tap.
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-2">
              {(
                [
                  {
                    id: 'basic-pitch' as ExtractionMode,
                    label: 'Auto Best (Free)',
                    sub: 'Basic Pitch for songs · Smart YIN for hums',
                  },
                  {
                    id: 'hum-tracker' as ExtractionMode,
                    label: 'Solo Melody / Hum (Free)',
                    sub: 'Clean vocal & single-instrument tracker',
                  },
                  {
                    id: 'cloud-ai' as ExtractionMode,
                    label: cloudKeyReady ? `Cloud AI (${activeProviderInfo.name})` : 'Cloud AI (Add Key)',
                    sub: 'Gemini, OpenAI, Claude, Groq…',
                  },
                ]
              ).map((m) => {
                const active = extractionMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setExtractionMode(m.id);
                      if (m.id === 'cloud-ai' && !cloudKeyReady) {
                        setShowAISettings(true);
                      }
                    }}
                    className={`flex flex-col items-start rounded-xl border px-3.5 py-2 text-left transition ${
                      active
                        ? 'border-amber-400/70 bg-amber-500/12 text-white shadow-sm shadow-amber-500/10'
                        : 'border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                    }`}
                  >
                    <span className="text-xs font-semibold">{m.label}</span>
                    <span className="text-[10px] opacity-75">{m.sub}</span>
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-5">
              <HumRecorder onRecordingComplete={handleHumComplete} disabled={processing.active} />

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDraggingFile(true);
                }}
                onDragLeave={() => setIsDraggingFile(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDraggingFile(false);
                  const file = e.dataTransfer.files?.[0];
                  if (file) handleFileSelected(file);
                }}
                className={`relative flex flex-col justify-between overflow-hidden rounded-2xl border p-5 sm:p-6 shadow-xl transition ${
                  isDraggingFile
                    ? 'border-amber-400 bg-amber-500/10'
                    : 'border-zinc-800/80 bg-gradient-to-b from-zinc-900/90 to-[#12151d]'
                }`}
              >
                <div className="pointer-events-none absolute -bottom-20 -left-20 h-52 w-52 rounded-full bg-sky-500/10 blur-3xl" />

                <div>
                  <div className="inline-flex items-center gap-1.5 rounded-full bg-sky-500/10 px-2.5 py-0.5 text-[11px] font-medium text-sky-300 ring-1 ring-sky-500/20">
                    MP3 · WAV · M4A · OGG · WebM · FLAC
                  </div>
                  <h2 className="mt-2 text-lg sm:text-xl font-semibold text-white">Upload a Song or Recording</h2>
                  <p className="mt-0.5 text-xs sm:text-sm text-zinc-400">
                    Drop any audio track or voice memo from your phone or computer.
                  </p>
                </div>

                <div className="mt-6 flex flex-col items-center justify-center rounded-xl border border-dashed border-zinc-700/80 bg-[#0d1017]/80 px-4 py-7 text-center">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="audio/*,.mp3,.wav,.m4a,.ogg,.webm,.flac"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleFileSelected(f);
                      e.target.value = '';
                    }}
                  />
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-zinc-800/90 text-amber-400 mb-3">
                    <Upload className="h-6 w-6" />
                  </div>
                  <button
                    type="button"
                    disabled={processing.active}
                    onClick={() => fileInputRef.current?.click()}
                    className="rounded-xl bg-zinc-100 px-5 py-2.5 text-sm font-semibold text-zinc-950 hover:bg-amber-300 transition active:scale-[0.98] disabled:opacity-50"
                  >
                    Choose Audio File
                  </button>
                  <p className="mt-2.5 text-[11px] text-zinc-500">
                    or drag &amp; drop here · 100% private in-browser decoding
                  </p>
                </div>
              </div>
            </div>

            <div className="rounded-2xl border border-zinc-800/70 bg-[#11141c] p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div className="flex items-center gap-2">
                  <Wand2 className="h-4 w-4 text-amber-400" />
                  <h3 className="text-sm font-semibold text-zinc-200">Try a Live Demo Track in 1 Click</h3>
                </div>
                <span className="text-xs text-zinc-500">Runs the real AI transcription right now</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {DEMO_TRACKS.map((demo) => (
                  <button
                    key={demo.id}
                    type="button"
                    disabled={processing.active}
                    onClick={() => handleDemoTrack(demo)}
                    className="group flex items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-900/75 px-4 py-3 text-left hover:border-amber-400/50 hover:bg-zinc-900 transition disabled:opacity-50"
                  >
                    <div>
                      <div className="text-sm font-semibold text-white group-hover:text-amber-300 transition">
                        {demo.title}
                      </div>
                      <div className="text-xs text-zinc-400">{demo.subtitle}</div>
                    </div>
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-amber-400/15 text-amber-300 group-hover:bg-amber-400 group-hover:text-zinc-950 transition">
                      <Play className="h-3.5 w-3.5 fill-current ml-0.5" />
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {savedProjects.length > 0 && (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
                    Your Recent Transcriptions
                  </h3>
                  {project && (
                    <button
                      type="button"
                      onClick={() => setScreen('studio')}
                      className="text-xs font-medium text-amber-400 hover:text-amber-300"
                    >
                      Return to active studio →
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {savedProjects.slice(0, 3).map((sp) => (
                    <button
                      key={sp.id}
                      type="button"
                      onClick={() => openSavedProject(sp)}
                      className="flex items-center justify-between rounded-xl border border-zinc-800/80 bg-zinc-900/60 px-3.5 py-2.5 text-left hover:border-zinc-700 transition"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium text-zinc-200">{sp.title}</div>
                        <div className="text-[11px] font-mono-tech text-zinc-500">
                          {sp.keySignature.label} · {sp.bpm} BPM · {sp.notes.length} notes
                        </div>
                      </div>
                      <FileMusic className="h-4 w-4 text-zinc-500 shrink-0 ml-2" />
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : project ? (
          /* ===================== STUDIO WORKSPACE ===================== */
          <div className="space-y-4">
            <div className="no-print flex md:hidden items-center justify-between gap-2">
              <input
                type="text"
                value={project.title}
                onChange={(e) => setProject({ ...project, title: e.target.value })}
                className="flex-1 bg-transparent font-serif-display text-2xl text-white focus:outline-none border-b border-zinc-800 focus:border-amber-400 pb-0.5"
                aria-label="Transcription title"
              />
              <div className="inline-flex items-center rounded-xl border border-zinc-800 bg-zinc-900 p-0.5 shrink-0">
                <button
                  type="button"
                  disabled={undoStack.length === 0}
                  onClick={handleUndo}
                  className="rounded-lg p-1.5 text-zinc-300 disabled:opacity-30"
                  aria-label="Undo"
                >
                  <Undo2 className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  disabled={redoStack.length === 0}
                  onClick={handleRedo}
                  className="rounded-lg p-1.5 text-zinc-300 disabled:opacity-30"
                  aria-label="Redo"
                >
                  <Redo2 className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Transport & Playback Control Bar */}
            <div className="no-print rounded-2xl border border-zinc-800/90 bg-[#12151e] p-3.5 sm:p-4 shadow-xl space-y-3">
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleTogglePlay}
                    className="flex h-11 w-11 items-center justify-center rounded-xl bg-amber-400 text-zinc-950 shadow-md shadow-amber-500/20 hover:bg-amber-300 active:scale-95 transition"
                    aria-label={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
                    title="Play / Pause (Space)"
                  >
                    {isPlaying ? (
                      <Pause className="h-5 w-5 fill-current" />
                    ) : (
                      <Play className="h-5 w-5 fill-current ml-0.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => playbackRef.current?.stop()}
                    className="flex h-11 w-10 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800"
                    aria-label="Stop"
                  >
                    <Square className="h-4 w-4 fill-current" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const next = !loopEnabled;
                      setLoopEnabled(next);
                      playbackRef.current?.setLoop(next);
                    }}
                    className={`flex h-11 w-9 items-center justify-center rounded-xl border transition ${
                      loopEnabled
                        ? 'border-amber-400/50 bg-amber-500/15 text-amber-300'
                        : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
                    }`}
                    title="Toggle Loop Playback"
                    aria-label="Toggle Loop Playback"
                  >
                    <Repeat className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const next = !metroEnabled;
                      setMetroEnabled(next);
                      playbackRef.current?.setMetronome(next, project.bpm, project.timeSignature);
                    }}
                    className={`flex h-11 w-9 items-center justify-center rounded-xl border transition ${
                      metroEnabled
                        ? 'border-amber-400/50 bg-amber-500/15 text-amber-300'
                        : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
                    }`}
                    title="Toggle Playback Metronome"
                    aria-label="Toggle Playback Metronome"
                  >
                    <Timer className="h-4 w-4" />
                  </button>
                </div>

                {/* Drag-to-Scrub Waveform Bar */}
                <div className="flex-1 min-w-[200px]">
                  <div
                    onPointerDown={(e) => {
                      e.currentTarget.setPointerCapture(e.pointerId);
                      scrubbingRef.current = true;
                      scrubToClientX(e.currentTarget, e.clientX);
                    }}
                    onPointerMove={(e) => {
                      if (!scrubbingRef.current) return;
                      scrubToClientX(e.currentTarget, e.clientX);
                    }}
                    onPointerUp={() => {
                      scrubbingRef.current = false;
                    }}
                    onPointerCancel={() => {
                      scrubbingRef.current = false;
                    }}
                    className="relative flex h-11 cursor-pointer items-center gap-[2px] rounded-xl bg-[#0a0c12] px-2 overflow-hidden ring-1 ring-zinc-800/80 touch-none"
                    title="Click or drag to scrub"
                  >
                    {(project.waveformPeaks.length > 0 ? project.waveformPeaks : Array(80).fill(0.35)).map(
                      (peak, idx, arr) => {
                        const pct = idx / arr.length;
                        const played = pct <= currentTime / effectiveDuration;
                        return (
                          <div
                            key={idx}
                            className={`flex-1 rounded-full transition-colors ${
                              played ? 'bg-amber-400' : 'bg-zinc-700/70'
                            }`}
                            style={{ height: `${Math.max(14, Math.min(86, peak * 86))}%` }}
                          />
                        );
                      }
                    )}
                    <div
                      className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-rose-400"
                      style={{ left: `${Math.min(100, (currentTime / effectiveDuration) * 100)}%` }}
                    />
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[10px] font-mono-tech text-zinc-500 px-0.5">
                    <span className="text-zinc-300">{formatTime(currentTime)}</span>
                    <span className="truncate mx-2">
                      {playbackRate !== 1 ? 'Synth Solo (concert pitch)' : project.engineUsed}
                    </span>
                    <span>{formatTime(effectiveDuration)}</span>
                  </div>
                </div>

                {/* Mix, Instrument, Speed */}
                <div className="flex flex-wrap items-center gap-2.5 w-full lg:w-auto justify-between lg:justify-end border-t border-zinc-800/70 pt-2.5 lg:border-t-0 lg:pt-0">
                  <div className="flex items-center gap-2 rounded-xl bg-zinc-900/90 px-3 py-1.5 ring-1 ring-zinc-800">
                    <Volume2 className="h-3.5 w-3.5 text-zinc-400" />
                    <span className="text-[10px] text-zinc-400">Orig</span>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={playbackRate !== 1 ? 1 : mix}
                      disabled={!audioBufferRef.current || playbackRate !== 1}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setMix(v);
                        playbackRef.current?.setMix(v);
                      }}
                      className="w-20 sm:w-24 cursor-pointer disabled:opacity-45"
                      aria-label="Mix between original audio and synthesized notes"
                    />
                    <span className="text-[10px] text-amber-300 font-medium">Notes</span>
                  </div>

                  <select
                    value={instrument}
                    onChange={(e) => {
                      const val = e.target.value as InstrumentPreset;
                      setInstrument(val);
                      playbackRef.current?.setInstrument(val);
                    }}
                    className="rounded-xl border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-200 focus:border-amber-400 focus:outline-none"
                    aria-label="Synth instrument"
                  >
                    <option value="piano">Grand Piano</option>
                    <option value="epiano">Electric Piano</option>
                    <option value="guitar">Acoustic Pluck</option>
                    <option value="synth">Warm Synth</option>
                    <option value="musicbox">Music Box</option>
                  </select>

                  <select
                    value={playbackRate}
                    onChange={(e) => {
                      const r = Number(e.target.value);
                      setPlaybackRate(r);
                      playbackRef.current?.setPlaybackRate(r);
                    }}
                    className="rounded-xl border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-xs font-mono-tech text-zinc-200 focus:border-amber-400 focus:outline-none"
                    aria-label="Playback speed"
                  >
                    <option value={0.5}>0.5×</option>
                    <option value={0.75}>0.75×</option>
                    <option value={1}>1.0×</option>
                    <option value={1.25}>1.25×</option>
                  </select>
                </div>
              </div>
            </div>

            {/* View Tabs + Key/Scale + Time Signature + BPM + Tune + AI Enhance */}
            <div className="no-print flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-1 rounded-xl border border-zinc-800 bg-[#12151e] p-1">
                {(
                  [
                    { id: 'pianoroll' as StudioTab, label: 'Piano Roll', icon: Piano },
                    { id: 'sheet' as StudioTab, label: 'Sheet Music', icon: FileMusic },
                    { id: 'split' as StudioTab, label: 'Split', icon: LayoutPanelTop, desktopOnly: true },
                    { id: 'notes' as StudioTab, label: 'Chords & Notes', icon: ListMusic },
                  ]
                ).map((t) => {
                  const Icon = t.icon;
                  const active = studioTab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setStudioTab(t.id)}
                      className={`${t.desktopOnly ? 'hidden lg:inline-flex' : 'inline-flex'} items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                        active
                          ? 'bg-amber-400 text-zinc-950'
                          : 'text-zinc-400 hover:text-zinc-100'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      {t.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1.5 rounded-xl border border-zinc-800 bg-[#12151e] px-2.5 py-1 text-xs font-mono-tech">
                  <select
                    value={project.keySignature.label}
                    onChange={(e) => handleManualKeyChange(e.target.value)}
                    className="bg-transparent text-amber-300 font-semibold focus:outline-none cursor-pointer pr-1"
                    title="Change musical key / scale"
                    aria-label="Key signature / scale"
                  >
                    {ALL_KEY_SIGNATURES.map((k) => (
                      <option key={k.label} value={k.label} className="bg-zinc-900 text-zinc-100">
                        {k.label}
                      </option>
                    ))}
                  </select>
                  <span className="text-zinc-700">·</span>
                  <select
                    value={`${project.timeSignature[0]}/${project.timeSignature[1]}`}
                    onChange={(e) => handleTimeSigChange(e.target.value)}
                    className="bg-transparent text-zinc-200 focus:text-amber-300 focus:outline-none cursor-pointer"
                    title="Time Signature"
                    aria-label="Time Signature"
                  >
                    {TIME_SIGNATURES.map((ts) => (
                      <option key={ts.label} value={ts.label} className="bg-zinc-900 text-zinc-100">
                        {ts.label}
                      </option>
                    ))}
                  </select>
                  <span className="text-zinc-700">·</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={bpmDraft}
                    onChange={(e) => setBpmDraft(e.target.value.replace(/[^0-9]/g, '').slice(0, 3))}
                    onBlur={commitBpm}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitBpm();
                    }}
                    className="w-10 bg-transparent text-center text-zinc-200 focus:text-amber-300 focus:outline-none"
                    aria-label="Tempo BPM"
                  />
                  <span className="text-zinc-500">BPM</span>
                  <span className="hidden sm:inline text-zinc-700">·</span>
                  <span className="hidden sm:inline text-zinc-400">{project.notes.length} notes</span>
                </div>

                <button
                  type="button"
                  onClick={() => setShowRefinePanel((v) => !v)}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                    showRefinePanel
                      ? 'border-amber-400/60 bg-amber-500/15 text-amber-200'
                      : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
                  }`}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  Tune
                </button>

                <button
                  type="button"
                  disabled={aiRefining}
                  onClick={handleEnhanceWithCloudAI}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-violet-500/40 bg-violet-500/15 px-3 py-1.5 text-xs font-semibold text-violet-200 hover:bg-violet-500/25 transition disabled:opacity-50"
                >
                  {aiRefining ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5 text-violet-300" />
                  )}
                  {aiRefining ? 'Arranging…' : 'AI Enhance'}
                </button>
              </div>
            </div>

            {/* AnthemScore-Style Live Tuning & Refinement Drawer */}
            {showRefinePanel && (
              <div className="no-print rounded-2xl border border-zinc-800 bg-[#12151e] p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
                <div>
                  <div className="flex items-center justify-between text-xs mb-1">
                    <span className="font-medium text-zinc-300">Note Sensitivity</span>
                    <span className="font-mono-tech text-amber-300">
                      {Math.round((1 - project.params.onsetThreshold) * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.18}
                    max={0.82}
                    step={0.03}
                    value={1 - project.params.onsetThreshold}
                    onChange={(e) => {
                      const sens = Number(e.target.value);
                      void updateStudioParams({
                        onsetThreshold: Number((1 - sens).toFixed(2)),
                        frameThreshold: Number(Math.max(0.16, (1 - sens) * 0.72).toFixed(2)),
                      });
                    }}
                    className="w-full"
                  />
                  <div className="flex justify-between text-[10px] text-zinc-500">
                    <span>Fewer / Cleaner</span>
                    <span>More Notes</span>
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between text-xs mb-1">
                    <span className="font-medium text-zinc-300">Min Note Length</span>
                    <span className="font-mono-tech text-amber-300">
                      {Math.round(project.params.minNoteDuration * 1000)}ms
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.05}
                    max={0.32}
                    step={0.02}
                    value={project.params.minNoteDuration}
                    onChange={(e) => void updateStudioParams({ minNoteDuration: Number(e.target.value) })}
                    className="w-full"
                  />
                  <button
                    type="button"
                    onClick={handleTrimLeadingSilence}
                    className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-zinc-800/90 py-1 text-[11px] font-medium text-zinc-200 hover:bg-zinc-700"
                    title="Shift first note cleanly to Bar 1"
                  >
                    <Scissors className="h-3 w-3 text-amber-400" />
                    Trim Leading Silence
                  </button>
                </div>

                <div>
                  <div className="text-xs font-medium text-zinc-300 mb-1.5">Rhythm Quantize</div>
                  <div className="grid grid-cols-4 gap-1">
                    {(['off', '1/4', '1/8', '1/16'] as const).map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => void updateStudioParams({ quantize: q })}
                        className={`rounded-lg py-1 text-xs font-mono-tech transition ${
                          project.params.quantize === q
                            ? 'bg-amber-400 text-zinc-950 font-semibold'
                            : 'bg-zinc-900 text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {q === 'off' ? 'Off' : q}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between text-xs mb-1">
                    <span className="font-medium text-zinc-300">Transpose</span>
                    <span className="font-mono-tech text-amber-300">
                      {project.params.transpose >= 0 ? `+${project.params.transpose}` : project.params.transpose} st
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-12}
                    max={12}
                    step={1}
                    value={project.params.transpose}
                    onChange={(e) => void updateStudioParams({ transpose: Number(e.target.value) })}
                    className="w-full"
                  />
                </div>

                <div className="flex flex-col justify-between gap-1.5">
                  <label className="flex items-center justify-between rounded-lg bg-zinc-900 px-2.5 py-1.5 cursor-pointer">
                    <span className="text-xs font-medium text-zinc-200">
                      Snap to {project.keySignature.tonic} Scale
                    </span>
                    <input
                      type="checkbox"
                      checked={Boolean(project.params.snapToScale)}
                      onChange={(e) => void updateStudioParams({ snapToScale: e.target.checked })}
                      className="h-3.5 w-3.5 accent-emerald-400"
                    />
                  </label>
                  <label className="flex items-center justify-between rounded-lg bg-zinc-900 px-2.5 py-1.5 cursor-pointer">
                    <span className="text-xs font-medium text-zinc-200">Melody Only</span>
                    <input
                      type="checkbox"
                      checked={project.params.melodyOnly}
                      onChange={(e) => void updateStudioParams({ melodyOnly: e.target.checked })}
                      className="h-3.5 w-3.5 accent-amber-400"
                    />
                  </label>
                  {audioBufferRef.current && (
                    <div className="flex gap-1">
                      <button
                        type="button"
                        onClick={() => handleSwitchLocalEngine('basic-pitch')}
                        className="flex-1 rounded-lg bg-zinc-800 py-1 text-[11px] font-medium text-zinc-300 hover:bg-zinc-700"
                      >
                        Basic Pitch
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSwitchLocalEngine('hum-tracker')}
                        className="flex-1 rounded-lg bg-zinc-800 py-1 text-[11px] font-medium text-zinc-300 hover:bg-zinc-700"
                      >
                        Hum Tracker
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {project.aiSummary && (
              <div className="no-print flex items-start gap-2.5 rounded-xl border border-violet-500/25 bg-violet-500/10 px-4 py-2.5 text-xs text-violet-100">
                <Sparkles className="h-4 w-4 text-violet-300 shrink-0 mt-0.5" />
                <p>{project.aiSummary}</p>
              </div>
            )}

            {/* Main Visualization Area */}
            <div className="space-y-4">
              {(studioTab === 'pianoroll' || studioTab === 'split') && (
                <div className="no-print">
                  <PianoRoll
                    projectId={project.id}
                    notes={project.notes}
                    chords={project.chords}
                    duration={project.duration}
                    bpm={project.bpm}
                    timeSignature={project.timeSignature}
                    keySignature={project.keySignature}
                    currentTime={currentTime}
                    isPlaying={isPlaying}
                    instrument={instrument}
                    spectrogram={spectrogram}
                    onSeek={(t) => playbackRef.current?.seek(t)}
                    onNotesChange={handleNotesDirectEdit}
                  />
                </div>
              )}

              {(studioTab === 'sheet' || studioTab === 'split') && (
                <SheetMusicView
                  project={project}
                  currentTime={currentTime}
                  onSeek={(t) => playbackRef.current?.seek(t)}
                  onSvgReady={setSheetSvgMarkup}
                />
              )}

              {studioTab === 'notes' && (
                <div className="no-print">
                  <NotesListView
                    project={project}
                    currentTime={currentTime}
                    isPlaying={isPlaying}
                    instrument={instrument}
                    onSeek={(t) => playbackRef.current?.seek(t)}
                    onNotesChange={handleNotesDirectEdit}
                  />
                </div>
              )}
            </div>
          </div>
        ) : null}
      </main>

      {/* Processing Modal Overlay */}
      {processing.active && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-3xl border border-zinc-800 bg-[#131722] p-6 text-center shadow-2xl space-y-4">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-400/15 text-amber-400">
              <Loader2 className="h-7 w-7 animate-spin" />
            </div>
            <div>
              <h3 className="text-lg font-semibold text-white">Extracting Musical Notes</h3>
              <p className="mt-1 text-xs sm:text-sm text-zinc-400">{processing.stage}</p>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-800">
              <div
                className="h-full rounded-full bg-gradient-to-r from-amber-400 to-orange-500 transition-all duration-200"
                style={{ width: `${Math.max(8, Math.round(processing.progress * 100))}%` }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Local Library Slide-over Drawer */}
      {showLibrary && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowLibrary(false);
          }}
          className="no-print fixed inset-0 z-50 flex justify-end bg-black/65 backdrop-blur-xs"
        >
          <div className="flex h-full w-full max-w-sm flex-col border-l border-zinc-800 bg-[#12151e] shadow-2xl">
            <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
              <div>
                <h2 className="text-base font-semibold text-white">Saved Library</h2>
                <p className="text-[11px] text-zinc-500">Stored locally · Cloud DB sync coming soon</p>
              </div>
              <button
                type="button"
                onClick={() => setShowLibrary(false)}
                className="rounded-lg px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-white"
              >
                Close
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
              {savedProjects.length === 0 ? (
                <div className="py-12 text-center text-xs text-zinc-500">
                  No saved transcriptions yet. Hum a melody or upload a song to get started!
                </div>
              ) : (
                savedProjects.map((sp) => (
                  <div
                    key={sp.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-zinc-800 bg-zinc-900/80 p-3 hover:border-amber-400/40 transition"
                  >
                    <button
                      type="button"
                      onClick={() => openSavedProject(sp)}
                      className="flex-1 text-left min-w-0"
                    >
                      <div className="truncate text-sm font-semibold text-zinc-100">{sp.title}</div>
                      <div className="mt-0.5 text-[11px] font-mono-tech text-zinc-500">
                        {sp.keySignature.label} · {sp.bpm} BPM · {sp.notes.length} notes
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteSavedProject(sp.id)}
                      className="rounded-lg p-1.5 text-zinc-500 hover:bg-rose-500/15 hover:text-rose-400"
                      title="Delete saved transcription"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      <AISettingsModal
        open={showAISettings}
        settings={aiSettings}
        onSave={handleSaveAISettings}
        onClose={() => setShowAISettings(false)}
      />

      {project && (
        <ExportModal
          open={showExport}
          project={project}
          sheetSvgMarkup={sheetSvgMarkup}
          onClose={() => setShowExport(false)}
          onRequestPrintPdf={handleRequestPrintPdf}
        />
      )}

      <footer className="no-print border-t border-zinc-900 py-4 text-center text-[11px] text-zinc-600">
        Shirily · On-device Spotify Basic Pitch AI + Enhanced YIN Hum Tracker + Multi-Platform BYOK AI · Export MIDI, MusicXML, ABC &amp; PDF
      </footer>
    </div>
  );
}
