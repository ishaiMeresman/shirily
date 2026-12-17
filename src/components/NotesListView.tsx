import React, { useEffect, useRef, useState } from 'react';
import { Play, Music2, ArrowUp, ArrowDown, Trash2, Sparkles } from 'lucide-react';
import type { InstrumentPreset, NoteEvent, TranscriptionProject } from '../types/music';
import {
  formatTime,
  isPitchInKey,
  midiToFreq,
  midiToNoteNameForKey,
  snapMidiToKey,
} from '../lib/musicTheory';
import { playPreviewNote } from '../lib/synthEngine';

interface NotesListViewProps {
  project: TranscriptionProject;
  currentTime: number;
  isPlaying: boolean;
  instrument: InstrumentPreset;
  onSeek: (time: number) => void;
  onNotesChange: (notes: NoteEvent[]) => void;
}

export const NotesListView: React.FC<NotesListViewProps> = ({
  project,
  currentTime,
  isPlaying,
  instrument,
  onSeek,
  onNotesChange,
}) => {
  const { notes, chords, keySignature } = project;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const activeCardRef = useRef<HTMLButtonElement | null>(null);
  const lastScrolledIdRef = useRef<string | null>(null);

  // Reset selection when switching projects
  useEffect(() => {
    setSelectedId(null);
    lastScrolledIdRef.current = null;
  }, [project.id]);

  const selectedNote = notes.find((n) => n.id === selectedId) ?? null;

  // Find active note during playback and auto-scroll smoothly into view
  const activeNote = isPlaying
    ? notes.find((n) => currentTime >= n.startTime && currentTime <= n.startTime + n.duration)
    : undefined;

  useEffect(() => {
    if (activeNote && activeNote.id !== lastScrolledIdRef.current && activeCardRef.current) {
      lastScrolledIdRef.current = activeNote.id;
      activeCardRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [activeNote?.id]);

  const updateNotePitch = (id: string, nextMidi: number) => {
    const clamped = Math.max(21, Math.min(108, nextMidi));
    onNotesChange(notes.map((n) => (n.id === id ? { ...n, midi: clamped } : n)));
    if (!isPlaying) void playPreviewNote(clamped, instrument, 0.35);
  };

  const deleteNote = (id: string) => {
    onNotesChange(notes.filter((n) => n.id !== id));
    if (selectedId === id) setSelectedId(null);
  };

  return (
    <div className="space-y-4">
      {chords.length > 0 && (
        <div className="rounded-2xl border border-zinc-800/80 bg-[#12151e] p-4">
          <div className="mb-2.5 flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Detected Chord Progression
            </h3>
            <span className="text-xs text-zinc-500">Tap chord to jump</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {chords.map((c, idx) => {
              const active = currentTime >= c.time && currentTime <= c.time + c.duration;
              return (
                <button
                  key={`${c.time}_${idx}`}
                  type="button"
                  onClick={() => onSeek(c.time)}
                  className={`flex flex-col items-start rounded-xl px-3.5 py-2 text-left transition ${
                    active
                      ? 'bg-amber-400 text-zinc-950 shadow-lg shadow-amber-500/20'
                      : 'bg-zinc-900 text-amber-200 ring-1 ring-zinc-800 hover:ring-amber-500/40'
                  }`}
                >
                  <span className="font-mono-tech text-base font-bold leading-none">{c.symbol}</span>
                  <span className={`mt-1 text-[10px] font-mono-tech ${active ? 'text-zinc-800' : 'text-zinc-500'}`}>
                    {formatTime(c.time)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="rounded-2xl border border-zinc-800/80 bg-[#12151e] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
            Extracted Notes ({notes.length})
          </h3>
          <span className="text-xs text-zinc-500">
            Tap any note to hear &amp; edit · <span className="text-rose-300">Rose border</span> = outside {keySignature.label}
          </span>
        </div>

        {selectedNote && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/35 bg-amber-500/10 px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-mono-tech text-sm font-bold text-amber-200 mr-1">
                {midiToNoteNameForKey(selectedNote.midi, keySignature)}
              </span>
              <span className="font-mono-tech text-[11px] text-zinc-400 mr-1">
                @ {formatTime(selectedNote.startTime)}
              </span>

              {!isPitchInKey(selectedNote.midi, keySignature) && (
                <button
                  type="button"
                  onClick={() => updateNotePitch(selectedNote.id, snapMidiToKey(selectedNote.midi, keySignature))}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/20 px-2 py-1 font-medium text-emerald-300 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30"
                >
                  <Sparkles className="h-3 w-3" />
                  Snap to {keySignature.tonic}
                </button>
              )}

              <div className="inline-flex items-center rounded-lg bg-zinc-900 p-0.5 ring-1 ring-zinc-700">
                <button
                  type="button"
                  onClick={() => updateNotePitch(selectedNote.id, selectedNote.midi - 12)}
                  className="rounded px-2 py-1 font-mono-tech text-[11px] text-zinc-200 hover:bg-zinc-800"
                >
                  -Oct
                </button>
                <button
                  type="button"
                  onClick={() => updateNotePitch(selectedNote.id, selectedNote.midi - 1)}
                  className="rounded p-1 text-zinc-200 hover:bg-zinc-800"
                  title="Down 1 semitone"
                >
                  <ArrowDown className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => updateNotePitch(selectedNote.id, selectedNote.midi + 1)}
                  className="rounded p-1 text-zinc-200 hover:bg-zinc-800"
                  title="Up 1 semitone"
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => updateNotePitch(selectedNote.id, selectedNote.midi + 12)}
                  className="rounded px-2 py-1 font-mono-tech text-[11px] text-zinc-200 hover:bg-zinc-800"
                >
                  +Oct
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={() => deleteNote(selectedNote.id)}
              className="inline-flex items-center gap-1 rounded-lg bg-rose-500/15 px-2.5 py-1 text-rose-300 ring-1 ring-rose-500/30 hover:bg-rose-500/25"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete
            </button>
          </div>
        )}

        {notes.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-zinc-500">
            <Music2 className="h-8 w-8 mb-2 opacity-40" />
            <p className="text-sm">No notes detected. Try lowering the sensitivity threshold in Tune.</p>
          </div>
        ) : (
          <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8 gap-2 max-h-[420px] overflow-y-auto pr-1">
            {notes.map((n) => {
              const active = currentTime >= n.startTime && currentTime <= n.startTime + n.duration;
              const selected = n.id === selectedId;
              const outOfScale = !isPitchInKey(n.midi, keySignature);
              const name = midiToNoteNameForKey(n.midi, keySignature);
              return (
                <button
                  key={n.id}
                  ref={activeNote?.id === n.id ? activeCardRef : undefined}
                  type="button"
                  onClick={() => {
                    setSelectedId(n.id);
                    // Avoid double-trigger audio phasing when playback engine is already running!
                    if (!isPlaying) {
                      void playPreviewNote(n.midi, instrument, Math.min(0.55, Math.max(0.22, n.duration)));
                    }
                    onSeek(n.startTime);
                  }}
                  className={`group flex flex-col items-start rounded-xl p-2.5 text-left transition ${
                    active
                      ? 'bg-emerald-400 text-zinc-950 ring-2 ring-emerald-200'
                      : selected
                      ? 'bg-amber-400/20 text-amber-100 ring-2 ring-amber-400'
                      : outOfScale
                      ? 'bg-zinc-900/90 text-rose-200 ring-1 ring-rose-500/50 hover:bg-zinc-800'
                      : 'bg-zinc-900/90 text-zinc-100 ring-1 ring-zinc-800 hover:bg-zinc-800 hover:ring-amber-400/40'
                  }`}
                >
                  <div className="flex w-full items-center justify-between">
                    <span className="font-mono-tech text-base font-bold">{name}</span>
                    <Play
                      className={`h-3 w-3 opacity-0 group-hover:opacity-100 transition ${
                        active || selected ? 'opacity-100' : ''
                      }`}
                    />
                  </div>
                  <div
                    className={`mt-1 flex w-full items-center justify-between text-[10px] font-mono-tech ${
                      active ? 'text-zinc-900' : 'text-zinc-500'
                    }`}
                  >
                    <span>{formatTime(n.startTime)}</span>
                    <span>{Math.round(midiToFreq(n.midi))}Hz</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
