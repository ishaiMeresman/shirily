import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ZoomIn,
  ZoomOut,
  Trash2,
  ArrowUp,
  ArrowDown,
  Flame,
  Plus,
  Copy,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Sparkles,
} from 'lucide-react';
import type {
  ChordEvent,
  InstrumentPreset,
  KeySignature,
  NoteEvent,
  SpectrogramData,
} from '../types/music';
import {
  getMeasureDurationSeconds,
  isBlackKey,
  isPitchInKey,
  midiToNoteNameForKey,
  snapMidiToKey,
} from '../lib/musicTheory';
import { playPreviewNote } from '../lib/synthEngine';

interface PianoRollProps {
  projectId: string;
  notes: NoteEvent[];
  chords: ChordEvent[];
  duration: number;
  bpm: number;
  timeSignature: [number, number];
  keySignature: KeySignature;
  currentTime: number;
  isPlaying: boolean;
  instrument: InstrumentPreset;
  spectrogram: SpectrogramData | null;
  onSeek: (time: number) => void;
  onNotesChange: (notes: NoteEvent[]) => void;
}

const KEY_WIDTH = 52;
const HEADER_HEIGHT = 36;

interface DragState {
  noteId: string;
  mode: 'move' | 'resize';
  startClientX: number;
  startClientY: number;
  origStart: number;
  origDur: number;
  origMidi: number;
  lastAuditionMidi: number;
  hasMoved: boolean;
  baseSnapshot: NoteEvent[];
}

interface EmptyTapState {
  startClientX: number;
  startClientY: number;
  worldX: number;
  worldY: number;
  moved: boolean;
}

export const PianoRoll: React.FC<PianoRollProps> = ({
  projectId,
  notes,
  chords,
  duration,
  bpm,
  timeSignature,
  keySignature,
  currentTime,
  isPlaying,
  instrument,
  spectrogram,
  onSeek,
  onNotesChange,
}) => {
  const [pxPerSec, setPxPerSec] = useState(115);
  const [rowHeight] = useState(18);
  const [showSpectrogram, setShowSpectrogram] = useState(true);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [addMode, setAddMode] = useState(false);
  const [draftNotes, setDraftNotes] = useState<NoteEvent[] | null>(null);
  const [hoverCursor, setHoverCursor] = useState<'pointer' | 'ew-resize' | 'crosshair'>('pointer');
  const [viewport, setViewport] = useState({ width: 800, scrollLeft: 0 });

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const headerCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const emptyTapRef = useRef<EmptyTapState | null>(null);
  const draftNotesRef = useRef<NoteEvent[] | null>(null);

  // Clear draft if external notes change
  useEffect(() => {
    if (!dragRef.current) {
      draftNotesRef.current = null;
      setDraftNotes(null);
    }
  }, [notes]);

  const displayNotes = draftNotes ?? notes;

  // Single-pass memoization (zero spread allocations at 60fps!)
  const { minMidi, maxMidi, totalDuration } = useMemo(() => {
    if (displayNotes.length === 0) {
      return { minMidi: 48, maxMidi: 84, totalDuration: Math.max(duration, 4) };
    }
    let lo = 127;
    let hi = 0;
    let maxEnd = duration;
    for (const n of displayNotes) {
      if (n.midi < lo) lo = n.midi;
      if (n.midi > hi) hi = n.midi;
      const e = n.startTime + n.duration;
      if (e > maxEnd) maxEnd = e;
    }
    return {
      minMidi: Math.max(21, Math.min(48, lo - 6)),
      maxMidi: Math.min(108, Math.max(76, hi + 6)),
      totalDuration: Math.max(maxEnd, 4),
    };
  }, [displayNotes, duration]);

  const numRows = maxMidi - minMidi + 1;
  const gridWidth = Math.max(660, Math.ceil((totalDuration + 1.5) * pxPerSec));
  const gridHeight = numRows * rowHeight;

  const selectedNote = useMemo(
    () => displayNotes.find((n) => n.id === selectedNoteId) ?? null,
    [displayNotes, selectedNoteId]
  );

  const centerOnNotes = useCallback(() => {
    const el = scrollRef.current;
    if (!el || displayNotes.length === 0) return;
    let sum = 0;
    for (const n of displayNotes) sum += n.midi;
    const avg = sum / displayNotes.length;
    const rowIdx = maxMidi - avg;
    const h = el.clientHeight || 380;
    el.scrollTop = Math.max(0, rowIdx * rowHeight - h / 2);
  }, [displayNotes, maxMidi, rowHeight]);

  // Reset selection & center vertically whenever switching to a new project
  useEffect(() => {
    setSelectedNoteId(null);
    const raf = requestAnimationFrame(() => centerOnNotes());
    return () => cancelAnimationFrame(raf);
  }, [projectId]);

  // Observe viewport size & horizontal scroll for virtualized canvas rendering (safe on iOS Safari!)
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const syncViewport = () => {
      const w = Math.max(260, el.clientWidth - KEY_WIDTH);
      setViewport((prev) =>
        prev.width === w && prev.scrollLeft === el.scrollLeft
          ? prev
          : { width: w, scrollLeft: el.scrollLeft }
      );
    };
    syncViewport();
    el.addEventListener('scroll', syncViewport, { passive: true });
    const ro = new ResizeObserver(syncViewport);
    ro.observe(el);
    return () => {
      el.removeEventListener('scroll', syncViewport);
      ro.disconnect();
    };
  }, []);

  // Non-passive touchmove listener: prevent native scroll ONLY while actively dragging a note!
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onTouchMove = (e: TouchEvent) => {
      if (dragRef.current) {
        e.preventDefault();
      }
    };
    canvas.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => canvas.removeEventListener('touchmove', onTouchMove);
  }, []);

  // Smooth horizontal auto-scroll during playback
  useEffect(() => {
    if (!isPlaying || !scrollRef.current) return;
    const el = scrollRef.current;
    const playX = currentTime * pxPerSec;
    const visibleStart = el.scrollLeft;
    const visibleEnd = visibleStart + el.clientWidth - KEY_WIDTH;
    if (playX > visibleEnd - 120 || playX < visibleStart) {
      el.scrollLeft = Math.max(0, playX - 100);
    }
  }, [currentTime, isPlaying, pxPerSec]);

  // Draw sticky top Bar + Chord ruler canvas (viewport-virtualized!)
  useEffect(() => {
    const canvas = headerCanvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const visW = Math.min(gridWidth, viewport.width);
    if (canvas.width !== Math.floor(visW * dpr) || canvas.height !== Math.floor(HEADER_HEIGHT * dpr)) {
      canvas.width = Math.floor(visW * dpr);
      canvas.height = Math.floor(HEADER_HEIGHT * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#151923';
    ctx.fillRect(0, 0, visW, HEADER_HEIGHT);
    ctx.strokeStyle = 'rgba(255,255,255,0.09)';
    ctx.beginPath();
    ctx.moveTo(0, HEADER_HEIGHT - 0.5);
    ctx.lineTo(visW, HEADER_HEIGHT - 0.5);
    ctx.stroke();

    ctx.translate(-viewport.scrollLeft, 0);

    const measureSec = getMeasureDurationSeconds(bpm, timeSignature);
    const totalBars = Math.ceil((totalDuration + 1.5) / measureSec);
    const startBar = Math.max(0, Math.floor(viewport.scrollLeft / (measureSec * pxPerSec)) - 1);
    const endBar = Math.min(totalBars, Math.ceil((viewport.scrollLeft + visW) / (measureSec * pxPerSec)) + 1);

    for (let bar = startBar; bar <= endBar; bar++) {
      const x = bar * measureSec * pxPerSec;
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, HEADER_HEIGHT);
      ctx.stroke();
      ctx.fillStyle = '#a1a1aa';
      ctx.font = '600 10px "JetBrains Mono", monospace';
      ctx.fillText(`Bar ${bar + 1}`, x + 4, 13);
    }

    for (const chord of chords) {
      const x = chord.time * pxPerSec;
      const w = Math.max(32, Math.min(72, chord.duration * pxPerSec - 4));
      if (x + w < viewport.scrollLeft - 20 || x > viewport.scrollLeft + visW + 20) continue;
      ctx.fillStyle = 'rgba(251, 191, 36, 0.16)';
      roundRect(ctx, x + 2, 17, w, 15, 4);
      ctx.fill();
      ctx.fillStyle = '#fcd34d';
      ctx.font = '600 10px "JetBrains Mono", monospace';
      ctx.fillText(chord.symbol, x + 6, 28);
    }

    // Playhead cap triangle
    const playX = currentTime * pxPerSec;
    if (playX >= viewport.scrollLeft - 10 && playX <= viewport.scrollLeft + visW + 10) {
      ctx.fillStyle = '#fb7185';
      ctx.beginPath();
      ctx.moveTo(playX - 6, 0);
      ctx.lineTo(playX + 6, 0);
      ctx.lineTo(playX, 9);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#fb7185';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(playX, 0);
      ctx.lineTo(playX, HEADER_HEIGHT);
      ctx.stroke();
    }

    ctx.restore();
  }, [viewport, gridWidth, bpm, timeSignature, totalDuration, pxPerSec, chords, currentTime]);

  // Draw viewport-virtualized note grid canvas (never exceeds iOS Safari pixel limit!)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const visW = Math.min(gridWidth, viewport.width);

    if (canvas.width !== Math.floor(visW * dpr) || canvas.height !== Math.floor(gridHeight * dpr)) {
      canvas.width = Math.floor(visW * dpr);
      canvas.height = Math.floor(gridHeight * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.scale(dpr, dpr);

    // Background lanes
    for (let r = 0; r < numRows; r++) {
      const midi = maxMidi - r;
      const y = r * rowHeight;
      const inScale = isPitchInKey(midi, keySignature);
      ctx.fillStyle = inScale ? (isBlackKey(midi) ? '#111622' : '#151a27') : '#0a0c12';
      ctx.fillRect(0, y, visW, rowHeight);

      ctx.strokeStyle = midi % 12 === 0 ? 'rgba(251, 191, 36, 0.22)' : 'rgba(255, 255, 255, 0.035)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, y + rowHeight);
      ctx.lineTo(visW, y + rowHeight);
      ctx.stroke();
    }

    ctx.translate(-viewport.scrollLeft, 0);

    // Spectrogram backdrop (clipped to visible time bins)
    if (showSpectrogram && spectrogram) {
      const binWidth = (spectrogram.duration / spectrogram.timeBins) * pxPerSec;
      const minBin = Math.max(0, Math.floor(viewport.scrollLeft / Math.max(0.1, binWidth)) - 1);
      const maxBin = Math.min(
        spectrogram.timeBins - 1,
        Math.ceil((viewport.scrollLeft + visW) / Math.max(0.1, binWidth)) + 1
      );
      for (let m = Math.max(minMidi, spectrogram.minMidi); m <= Math.min(maxMidi, spectrogram.maxMidi); m++) {
        const specRow = m - spectrogram.minMidi;
        const y = (maxMidi - m) * rowHeight;
        for (let t = minBin; t <= maxBin; t++) {
          const val = spectrogram.magnitudes[specRow * spectrogram.timeBins + t];
          if (val < 0.24) continue;
          const intensity = Math.min(1, (val - 0.22) * 1.25);
          ctx.fillStyle = `rgba(56, 189, 248, ${intensity * 0.25})`;
          ctx.fillRect(t * binWidth, y + 1, binWidth + 0.6, rowHeight - 2);
        }
      }
    }

    // Meter-accurate vertical beat & bar grid lines (supports 4/4, 3/4, 6/8, 2/4!)
    const [beatsPerBar, beatType] = timeSignature;
    const beatSec = (60 / Math.max(40, bpm)) * (4 / (beatType || 4));
    const startBeat = Math.max(0, Math.floor(viewport.scrollLeft / (beatSec * pxPerSec)) - 1);
    const endBeat = Math.ceil((viewport.scrollLeft + visW) / (beatSec * pxPerSec)) + 1;

    for (let b = startBeat; b <= endBeat; b++) {
      const x = b * beatSec * pxPerSec;
      const isBar = b % (beatsPerBar || 4) === 0;
      ctx.strokeStyle = isBar ? 'rgba(255, 255, 255, 0.16)' : 'rgba(255, 255, 255, 0.045)';
      ctx.lineWidth = isBar ? 1 : 0.75;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, gridHeight);
      ctx.stroke();
    }

    // Visible note blocks
    for (const note of displayNotes) {
      if (note.midi < minMidi || note.midi > maxMidi) continue;
      const x = note.startTime * pxPerSec;
      const w = Math.max(9, note.duration * pxPerSec);
      if (x + w < viewport.scrollLeft - 10 || x > viewport.scrollLeft + visW + 10) continue;

      const y = (maxMidi - note.midi) * rowHeight + 1.5;
      const h = rowHeight - 3;

      const isActive = currentTime >= note.startTime && currentTime <= note.startTime + note.duration;
      const isSelected = note.id === selectedNoteId;
      const inScale = isPitchInKey(note.midi, keySignature);

      let fill = '#f59e0b';
      if (!inScale) fill = '#fb7185';
      else if (note.voice === 'bass') fill = '#38bdf8';
      else if (note.voice === 'harmony') fill = '#a78bfa';
      if (isActive) fill = '#34d399';

      ctx.globalAlpha = isSelected || isActive ? 1 : 0.7 + note.velocity * 0.3;
      ctx.fillStyle = fill;
      roundRect(ctx, x, y, w, h, 4);
      ctx.fill();
      ctx.globalAlpha = 1;

      if (isSelected) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        roundRect(ctx, x, y, w, h, 4);
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(x + w - 4, y + 3, 2.5, h - 6);
      } else {
        ctx.strokeStyle = 'rgba(0,0,0,0.35)';
        ctx.lineWidth = 1;
        roundRect(ctx, x, y, w, h, 4);
        ctx.stroke();
      }

      if (w >= 26) {
        ctx.fillStyle = '#09090b';
        ctx.font = '700 9.5px "JetBrains Mono", monospace';
        ctx.fillText(midiToNoteNameForKey(note.midi, keySignature), x + 4, y + h - 3.5);
      }
    }

    // Playhead line
    const playX = currentTime * pxPerSec;
    if (playX >= viewport.scrollLeft - 4 && playX <= viewport.scrollLeft + visW + 4) {
      ctx.strokeStyle = '#fb7185';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(playX, 0);
      ctx.lineTo(playX, gridHeight);
      ctx.stroke();
    }

    ctx.restore();
  }, [
    displayNotes,
    minMidi,
    maxMidi,
    numRows,
    rowHeight,
    gridWidth,
    gridHeight,
    viewport,
    pxPerSec,
    bpm,
    timeSignature,
    keySignature,
    currentTime,
    selectedNoteId,
    showSpectrogram,
    spectrogram,
  ]);

  const toWorldCoords = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { worldX: 0, worldY: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      worldX: clientX - rect.left + viewport.scrollLeft,
      worldY: clientY - rect.top,
    };
  };

  const hitTestNote = (worldX: number, worldY: number): { note: NoteEvent; edge: 'resize' | 'move' } | null => {
    if (worldY < 0) return null;
    const midi = maxMidi - Math.floor(worldY / rowHeight);
    const t = worldX / pxPerSec;
    for (let i = displayNotes.length - 1; i >= 0; i--) {
      const n = displayNotes[i];
      if (n.midi !== midi) continue;
      const nx = n.startTime * pxPerSec;
      const nw = Math.max(9, n.duration * pxPerSec);
      if (worldX >= nx - 3 && worldX <= nx + nw + 4) {
        const nearRightEdge = nw >= 14 && worldX >= nx + nw - 7;
        return { note: n, edge: nearRightEdge ? 'resize' : 'move' };
      }
    }
    const fallback = displayNotes.find(
      (n) => n.midi === midi && t >= n.startTime - 0.02 && t <= n.startTime + n.duration + 0.02
    );
    return fallback ? { note: fallback, edge: 'move' } : null;
  };

  const handleHeaderClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const worldX = e.clientX - rect.left + viewport.scrollLeft;
    onSeek(Math.max(0, worldX / pxPerSec));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.detail >= 2) return; // Let double-click add cleanly without clobbering
    const { worldX, worldY } = toWorldCoords(e.clientX, e.clientY);
    const hit = hitTestNote(worldX, worldY);

    if (hit) {
      e.currentTarget.setPointerCapture(e.pointerId);
      setSelectedNoteId(hit.note.id);
      if (!isPlaying) {
        void playPreviewNote(hit.note.midi, instrument, Math.min(0.45, Math.max(0.2, hit.note.duration)));
      }
      dragRef.current = {
        noteId: hit.note.id,
        mode: hit.edge,
        startClientX: e.clientX,
        startClientY: e.clientY,
        origStart: hit.note.startTime,
        origDur: hit.note.duration,
        origMidi: hit.note.midi,
        lastAuditionMidi: hit.note.midi,
        hasMoved: false,
        baseSnapshot: notes,
      };
      emptyTapRef.current = null;
      return;
    }

    // Defer empty-space seek / add-note until pointerUp so touch scrolling never accidentally seeks!
    emptyTapRef.current = {
      startClientX: e.clientX,
      startClientY: e.clientY,
      worldX,
      worldY,
      moved: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    if (d) {
      const dx = e.clientX - d.startClientX;
      const dy = e.clientY - d.startClientY;
      if (!d.hasMoved && Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
      d.hasMoved = true;

      const next = d.baseSnapshot.map((n) => {
        if (n.id !== d.noteId) return n;
        if (d.mode === 'resize') {
          return { ...n, duration: Math.max(0.06, d.origDur + dx / pxPerSec) };
        }
        const nextStart = Math.max(0, d.origStart + dx / pxPerSec);
        const deltaMidi = Math.round(-dy / rowHeight);
        const nextMidi = Math.max(21, Math.min(108, d.origMidi + deltaMidi));
        if (nextMidi !== d.lastAuditionMidi) {
          d.lastAuditionMidi = nextMidi;
          void playPreviewNote(nextMidi, instrument, 0.2);
        }
        return { ...n, startTime: nextStart, midi: nextMidi };
      });

      draftNotesRef.current = next;
      setDraftNotes(next);
      return;
    }

    if (emptyTapRef.current) {
      const dx = Math.abs(e.clientX - emptyTapRef.current.startClientX);
      const dy = Math.abs(e.clientY - emptyTapRef.current.startClientY);
      if (dx > 6 || dy > 6) emptyTapRef.current.moved = true;
      return;
    }

    // Hover cursor feedback on desktop
    if (e.pointerType === 'mouse') {
      const { worldX, worldY } = toWorldCoords(e.clientX, e.clientY);
      const hit = hitTestNote(worldX, worldY);
      if (hit?.edge === 'resize') setHoverCursor('ew-resize');
      else setHoverCursor(addMode ? 'crosshair' : 'pointer');
    }
  };

  const handlePointerUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    if (d) {
      if (d.hasMoved && draftNotesRef.current) {
        const committed = [...draftNotesRef.current].sort((a, b) => a.startTime - b.startTime || a.midi - b.midi);
        draftNotesRef.current = null;
        setDraftNotes(null);
        onNotesChange(committed);
      } else {
        draftNotesRef.current = null;
        setDraftNotes(null);
      }
      return;
    }

    const tap = emptyTapRef.current;
    emptyTapRef.current = null;
    if (tap && !tap.moved) {
      const clickedTime = Math.max(0, tap.worldX / pxPerSec);
      const clickedMidi = Math.max(21, Math.min(108, maxMidi - Math.floor(tap.worldY / rowHeight)));
      if (addMode) {
        const beatSec = 60 / Math.max(40, bpm);
        const newNote: NoteEvent = {
          id: `user_${Date.now()}_${clickedMidi}`,
          midi: clickedMidi,
          startTime: clickedTime,
          duration: beatSec / 2,
          velocity: 0.85,
          confidence: 1,
          voice: 'melody',
        };
        onNotesChange([...notes, newNote].sort((a, b) => a.startTime - b.startTime || a.midi - b.midi));
        setSelectedNoteId(newNote.id);
        void playPreviewNote(newNote.midi, instrument, 0.35);
      } else {
        setSelectedNoteId(null);
        onSeek(clickedTime);
      }
    }
  };

  // CRITICAL: Pointer cancel MUST discard draft without committing partial drag!
  const handlePointerCancel = () => {
    dragRef.current = null;
    emptyTapRef.current = null;
    draftNotesRef.current = null;
    setDraftNotes(null);
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const { worldX, worldY } = toWorldCoords(e.clientX, e.clientY);
    if (hitTestNote(worldX, worldY)) return;

    const clickedTime = Math.max(0, worldX / pxPerSec);
    const clickedMidi = Math.max(21, Math.min(108, maxMidi - Math.floor(worldY / rowHeight)));
    const beatSec = 60 / Math.max(40, bpm);

    const newNote: NoteEvent = {
      id: `user_${Date.now()}_${clickedMidi}`,
      midi: clickedMidi,
      startTime: clickedTime,
      duration: beatSec / 2,
      velocity: 0.85,
      confidence: 1,
      voice: 'melody',
    };
    onNotesChange([...notes, newNote].sort((a, b) => a.startTime - b.startTime || a.midi - b.midi));
    setSelectedNoteId(newNote.id);
    void playPreviewNote(newNote.midi, instrument, 0.35);
  };

  const stepSec = 60 / Math.max(40, bpm) / 4;

  const nudgePitch = useCallback(
    (deltaMidi: number) => {
      if (!selectedNote) return;
      const nextMidi = Math.max(21, Math.min(108, selectedNote.midi + deltaMidi));
      onNotesChange(notes.map((n) => (n.id === selectedNote.id ? { ...n, midi: nextMidi } : n)));
      void playPreviewNote(nextMidi, instrument, 0.32);
    },
    [selectedNote, notes, onNotesChange, instrument]
  );

  const snapSelectedToScale = () => {
    if (!selectedNote) return;
    const snapped = snapMidiToKey(selectedNote.midi, keySignature);
    onNotesChange(notes.map((n) => (n.id === selectedNote.id ? { ...n, midi: snapped } : n)));
    void playPreviewNote(snapped, instrument, 0.35);
  };

  const nudgeTime = useCallback(
    (deltaSec: number) => {
      if (!selectedNote) return;
      const nextStart = Math.max(0, selectedNote.startTime + deltaSec);
      onNotesChange(
        notes
          .map((n) => (n.id === selectedNote.id ? { ...n, startTime: nextStart } : n))
          .sort((a, b) => a.startTime - b.startTime || a.midi - b.midi)
      );
    },
    [selectedNote, notes, onNotesChange]
  );

  const nudgeDuration = (deltaSec: number) => {
    if (!selectedNote) return;
    const nextDur = Math.max(0.06, selectedNote.duration + deltaSec);
    onNotesChange(notes.map((n) => (n.id === selectedNote.id ? { ...n, duration: nextDur } : n)));
  };

  const duplicateSelected = () => {
    if (!selectedNote) return;
    const copy: NoteEvent = {
      ...selectedNote,
      id: `dup_${Date.now()}_${selectedNote.midi}`,
      startTime: selectedNote.startTime + selectedNote.duration + 0.02,
    };
    onNotesChange([...notes, copy].sort((a, b) => a.startTime - b.startTime || a.midi - b.midi));
    setSelectedNoteId(copy.id);
    void playPreviewNote(copy.midi, instrument, 0.3);
  };

  const deleteSelected = useCallback(() => {
    if (!selectedNote) return;
    onNotesChange(notes.filter((n) => n.id !== selectedNote.id));
    setSelectedNoteId(null);
  }, [selectedNote, notes, onNotesChange]);

  // DAW Keyboard Shortcuts when a note is selected (Delete, ArrowUp/Down/Left/Right, Escape)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }
      if (e.key === 'Escape') {
        setSelectedNoteId(null);
        setAddMode(false);
        return;
      }
      if (!selectedNote) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        deleteSelected();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        nudgePitch(e.shiftKey ? 12 : 1);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        nudgePitch(e.shiftKey ? -12 : -1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        nudgeTime(-stepSec);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        nudgeTime(stepSec);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedNote, deleteSelected, nudgePitch, nudgeTime, stepSec]);

  const pianoKeys = useMemo(() => {
    const keys: number[] = [];
    for (let m = maxMidi; m >= minMidi; m--) keys.push(m);
    return keys;
  }, [minMidi, maxMidi]);

  const selectedOutOfScale = selectedNote ? !isPitchInKey(selectedNote.midi, keySignature) : false;

  return (
    <div className="flex flex-col rounded-2xl border border-zinc-800/90 bg-[#10131a] overflow-hidden shadow-xl">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 bg-[#141821] px-3 py-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setAddMode((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
              addMode
                ? 'bg-amber-500 text-zinc-950'
                : 'bg-zinc-800/80 text-zinc-300 hover:bg-zinc-700'
            }`}
            title="Tap grid to add a note (or double-click)"
          >
            <Plus className="h-3.5 w-3.5" />
            {addMode ? 'Drawing' : 'Add Note'}
          </button>

          {spectrogram && (
            <button
              type="button"
              onClick={() => setShowSpectrogram((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                showSpectrogram
                  ? 'bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/30'
                  : 'bg-zinc-800/80 text-zinc-400 hover:text-zinc-200'
              }`}
              title="Toggle AnthemScore frequency spectrogram"
            >
              <Flame className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Spectrogram</span>
            </button>
          )}

          <button
            type="button"
            onClick={centerOnNotes}
            className="inline-flex items-center gap-1 rounded-lg bg-zinc-800/80 px-2 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-700"
            title="Scroll vertically to center notes"
          >
            <Crosshair className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Center</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <span className="hidden lg:inline-flex items-center gap-1.5 text-[11px] text-zinc-500 mr-2">
            <span className="h-2 w-2 rounded-full bg-amber-400" /> In scale
            <span className="h-2 w-2 rounded-full bg-rose-400 ml-1" /> Out of scale · Drag notes or use ↑↓ / Del
          </span>
          <button
            type="button"
            onClick={() => setPxPerSec((z) => Math.max(55, z - 25))}
            className="rounded-lg bg-zinc-800/80 p-1.5 text-zinc-300 hover:bg-zinc-700"
            title="Zoom out"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setPxPerSec((z) => Math.min(280, z + 25))}
            className="rounded-lg bg-zinc-800/80 p-1.5 text-zinc-300 hover:bg-zinc-700"
            title="Zoom in"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Selected Note Quick-Fix Bar */}
      {selectedNote && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/25 bg-amber-500/8 px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`rounded-md px-2 py-1 font-mono-tech font-bold ${
                selectedOutOfScale
                  ? 'bg-rose-500/20 text-rose-200 ring-1 ring-rose-500/40'
                  : 'bg-amber-400/20 text-amber-200 ring-1 ring-amber-400/40'
              }`}
            >
              {midiToNoteNameForKey(selectedNote.midi, keySignature)}
            </span>

            {selectedOutOfScale && (
              <button
                type="button"
                onClick={snapSelectedToScale}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/20 px-2 py-1 font-medium text-emerald-300 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30"
              >
                <Sparkles className="h-3 w-3" />
                Snap to {keySignature.tonic}
              </button>
            )}

            <div className="inline-flex items-center rounded-lg bg-zinc-900 p-0.5 ring-1 ring-zinc-800">
              <button
                type="button"
                onClick={() => nudgePitch(-12)}
                className="rounded px-1.5 py-1 font-mono-tech text-[11px] text-zinc-300 hover:bg-zinc-800"
                title="Down 1 octave (Shift+↓)"
              >
                -Oct
              </button>
              <button
                type="button"
                onClick={() => nudgePitch(-1)}
                className="rounded p-1 text-zinc-200 hover:bg-zinc-800"
                title="Down 1 semitone (↓)"
              >
                <ArrowDown className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => nudgePitch(1)}
                className="rounded p-1 text-zinc-200 hover:bg-zinc-800"
                title="Up 1 semitone (↑)"
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => nudgePitch(12)}
                className="rounded px-1.5 py-1 font-mono-tech text-[11px] text-zinc-300 hover:bg-zinc-800"
                title="Up 1 octave (Shift+↑)"
              >
                +Oct
              </button>
            </div>

            <div className="inline-flex items-center rounded-lg bg-zinc-900 p-0.5 ring-1 ring-zinc-800">
              <button
                type="button"
                onClick={() => nudgeTime(-stepSec)}
                className="rounded p-1 text-zinc-300 hover:bg-zinc-800"
                title="Move earlier (←)"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <span className="px-1 text-[10px] text-zinc-500">Time</span>
              <button
                type="button"
                onClick={() => nudgeTime(stepSec)}
                className="rounded p-1 text-zinc-300 hover:bg-zinc-800"
                title="Move later (→)"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="inline-flex items-center rounded-lg bg-zinc-900 p-0.5 ring-1 ring-zinc-800">
              <button
                type="button"
                onClick={() => nudgeDuration(-stepSec)}
                className="rounded px-1.5 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800"
              >
                −Len
              </button>
              <button
                type="button"
                onClick={() => nudgeDuration(stepSec)}
                className="rounded px-1.5 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800"
              >
                +Len
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={duplicateSelected}
              className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 px-2 py-1 text-zinc-300 ring-1 ring-zinc-800 hover:bg-zinc-800"
            >
              <Copy className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Copy</span>
            </button>
            <button
              type="button"
              onClick={deleteSelected}
              className="inline-flex items-center gap-1 rounded-lg bg-rose-500/15 px-2 py-1 text-rose-300 ring-1 ring-rose-500/30 hover:bg-rose-500/25"
              title="Delete note (Del/Backspace)"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete
            </button>
          </div>
        </div>
      )}

      {/* Scrollable Viewport with Sticky Keys + Sticky Bar/Chord Header + Virtualized Canvas */}
      <div
        ref={scrollRef}
        className="relative max-h-[430px] sm:max-h-[490px] overflow-auto select-none"
      >
        {/* Sticky Top Header Row */}
        <div
          className="sticky top-0 z-20 flex"
          style={{ width: KEY_WIDTH + gridWidth, height: HEADER_HEIGHT }}
        >
          <div
            className="sticky left-0 z-30 flex shrink-0 items-center justify-center border-r border-b border-zinc-800 bg-[#151923] text-[10px] font-mono-tech text-zinc-500"
            style={{ width: KEY_WIDTH, height: HEADER_HEIGHT }}
          >
            KEYS
          </div>
          <div className="relative flex-1">
            <canvas
              ref={headerCanvasRef}
              onClick={handleHeaderClick}
              style={{
                position: 'sticky',
                left: KEY_WIDTH,
                width: Math.min(gridWidth, viewport.width),
                height: HEADER_HEIGHT,
              }}
              className="block cursor-pointer"
              title="Click timeline to seek"
            />
          </div>
        </div>

        {/* Body Row: Sticky Left Piano Keys + Virtualized Note Grid */}
        <div className="flex" style={{ width: KEY_WIDTH + gridWidth, height: gridHeight }}>
          <div
            className="sticky left-0 z-10 shrink-0 border-r border-zinc-700/80 bg-[#141720]"
            style={{ width: KEY_WIDTH }}
          >
            {pianoKeys.map((midi) => {
              const black = isBlackKey(midi);
              const isC = midi % 12 === 0;
              const active = displayNotes.some(
                (n) => n.midi === midi && currentTime >= n.startTime && currentTime <= n.startTime + n.duration
              );
              return (
                <button
                  key={midi}
                  type="button"
                  onClick={() => void playPreviewNote(midi, instrument, 0.4)}
                  style={{ height: rowHeight }}
                  className={`flex w-full items-center justify-end pr-1.5 text-[9.5px] font-mono-tech border-b border-zinc-900/60 transition-colors ${
                    active
                      ? 'bg-emerald-400 text-zinc-950 font-bold'
                      : black
                      ? 'bg-zinc-900 text-zinc-500 hover:bg-zinc-800'
                      : isC
                      ? 'bg-zinc-200 text-zinc-900 font-semibold hover:bg-amber-100'
                      : 'bg-zinc-300/90 text-zinc-700 hover:bg-white'
                  }`}
                >
                  {isC || active ? midiToNoteNameForKey(midi, keySignature) : ''}
                </button>
              );
            })}
          </div>

          {/* Virtualized Canvas pinned to viewport horizontally inside full-width spacer */}
          <div className="relative" style={{ width: gridWidth, height: gridHeight }}>
            <canvas
              ref={canvasRef}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerCancel}
              onDoubleClick={handleDoubleClick}
              style={{
                position: 'sticky',
                left: KEY_WIDTH,
                width: Math.min(gridWidth, viewport.width),
                height: gridHeight,
                cursor: hoverCursor,
              }}
              className="block"
            />
          </div>
        </div>
      </div>
    </div>
  );
};

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}
