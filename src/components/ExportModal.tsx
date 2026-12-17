import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  Download,
  FileMusic,
  FileCode2,
  Printer,
  Copy,
  Check,
  Share2,
  Table,
  Image,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import type { TranscriptionProject } from '../types/music';
import {
  exportToABC,
  exportToCSV,
  exportToJSON,
  exportToMidi,
  exportToMusicXML,
  sanitizeFilename,
  triggerDownload,
} from '../lib/exporters';

interface ExportModalProps {
  open: boolean;
  project: TranscriptionProject;
  sheetSvgMarkup: string;
  onClose: () => void;
  onRequestPrintPdf: () => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  open,
  project,
  sheetSvgMarkup,
  onClose,
  onRequestPrintPdf,
}) => {
  const [copiedAbc, setCopiedAbc] = useState(false);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (open) {
      setToast(null);
      setCopiedAbc(false);
    }
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const abcText = useMemo(() => (open ? exportToABC(project) : ''), [open, project]);

  if (!open) return null;

  const baseName = sanitizeFilename(project.title);

  const showFeedback = (type: 'success' | 'error', text: string) => {
    setToast({ type, text });
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setToast(null), 3200);
  };

  const runExport = (label: string, fn: () => void) => {
    try {
      fn();
      showFeedback('success', `Downloaded ${label}`);
    } catch (err) {
      showFeedback('error', `Export failed: ${err instanceof Error ? err.message : 'unknown error'}`);
    }
  };

  const handleMidi = () =>
    runExport(`${baseName}.mid`, () => {
      const bytes = exportToMidi(project);
      triggerDownload(bytes, `${baseName}.mid`, 'audio/midi');
    });

  const handleMusicXml = () =>
    runExport(`${baseName}.musicxml`, () => {
      const xml = exportToMusicXML(project);
      triggerDownload(xml, `${baseName}.musicxml`, 'application/vnd.recordare.musicxml+xml');
    });

  const handleAbcDownload = () =>
    runExport(`${baseName}.abc`, () => {
      triggerDownload(abcText, `${baseName}.abc`, 'text/vnd.abc');
    });

  const handleCopyAbc = async () => {
    try {
      await navigator.clipboard.writeText(abcText);
      setCopiedAbc(true);
      showFeedback('success', 'Copied ABC notation to clipboard!');
      setTimeout(() => setCopiedAbc(false), 1800);
    } catch {
      showFeedback('error', 'Clipboard blocked—select and copy the ABC text below.');
    }
  };

  const handleSvg = () => {
    if (!sheetSvgMarkup) {
      showFeedback('error', 'Open the Sheet Music tab once to render SVG before downloading.');
      return;
    }
    runExport(`${baseName}-sheet.svg`, () => {
      triggerDownload(sheetSvgMarkup, `${baseName}-sheet.svg`, 'image/svg+xml');
    });
  };

  const handleCsv = () =>
    runExport(`${baseName}-notes.csv`, () => {
      triggerDownload(exportToCSV(project), `${baseName}-notes.csv`, 'text/csv');
    });

  const handleJson = () =>
    runExport(`${baseName}-notes.json`, () => {
      triggerDownload(exportToJSON(project), `${baseName}-notes.json`, 'application/json');
    });

  const handleNativeShare = async () => {
    if (!navigator.share) {
      await handleCopyAbc();
      return;
    }
    try {
      const midiBytes = exportToMidi(project);
      const midiFile = new File([midiBytes], `${baseName}.mid`, { type: 'audio/midi' });
      if (navigator.canShare && navigator.canShare({ files: [midiFile] })) {
        await navigator.share({
          title: `${project.title} — Shirily Notes`,
          text: `Transcribed with Shirily (${project.keySignature.label}, ${project.bpm} BPM, ${project.notes.length} notes)`,
          files: [midiFile],
        });
      } else {
        await navigator.share({
          title: `${project.title} — Shirily Notes`,
          text: `${project.title} (${project.keySignature.label}, ${project.bpm} BPM)\n\n${abcText}`,
        });
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      showFeedback('error', 'Share unavailable on this browser—try downloading MIDI or copying ABC.');
    }
  };

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="no-print fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-4"
    >
      <div className="relative flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-t-3xl sm:rounded-3xl border border-zinc-800 bg-[#12151e] shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
          <div>
            <h2 className="text-base sm:text-lg font-semibold text-white">Export Notes &amp; Sheet Music</h2>
            <p className="text-xs text-zinc-400">
              {project.title} · {project.notes.length} notes · {project.keySignature.label} · {project.bpm} BPM
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl p-2 text-zinc-400 hover:bg-zinc-800 hover:text-white"
            aria-label="Close export modal"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="overflow-y-auto p-5 space-y-4">
          {toast && (
            <div
              className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs ${
                toast.type === 'success'
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                  : 'border-rose-500/35 bg-rose-500/10 text-rose-200'
              }`}
            >
              {toast.type === 'success' ? (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              ) : (
                <AlertCircle className="h-4 w-4 shrink-0" />
              )}
              <span>{toast.text}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={handleMidi}
              className="flex items-center gap-3 rounded-2xl border border-amber-500/35 bg-amber-500/10 p-3.5 text-left hover:bg-amber-500/20 transition"
            >
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-400 text-zinc-950">
                <FileMusic className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-white">MIDI File (.mid)</div>
                <div className="text-[11px] text-amber-200/75">GarageBand, Logic, Ableton, MuseScore</div>
              </div>
            </button>

            <button
              type="button"
              onClick={handleMusicXml}
              className="flex items-center gap-3 rounded-2xl border border-zinc-700/80 bg-zinc-900/90 p-3.5 text-left hover:border-amber-400/50 transition"
            >
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-500/20 text-sky-300">
                <FileCode2 className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-white">MusicXML (.musicxml)</div>
                <div className="text-[11px] text-zinc-400">MuseScore, Finale, Sibelius, Flat.io</div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                onClose();
                onRequestPrintPdf();
              }}
              className="flex items-center gap-3 rounded-2xl border border-zinc-700/80 bg-zinc-900/90 p-3.5 text-left hover:border-amber-400/50 transition"
            >
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-300">
                <Printer className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-white">PDF / Print Sheet Music</div>
                <div className="text-[11px] text-zinc-400">Clean A4 printable score</div>
              </div>
            </button>

            <button
              type="button"
              onClick={handleSvg}
              className={`flex items-center gap-3 rounded-2xl border border-zinc-700/80 bg-zinc-900/90 p-3.5 text-left hover:border-amber-400/50 transition ${
                !sheetSvgMarkup ? 'opacity-65' : ''
              }`}
            >
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-500/20 text-violet-300">
                <Image className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-white">Sheet Music SVG</div>
                <div className="text-[11px] text-zinc-400">
                  {sheetSvgMarkup ? 'Crisp vector score' : 'Switch to Sheet tab first'}
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={handleCsv}
              className="flex items-center gap-3 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-3 text-left hover:border-zinc-600 transition"
            >
              <Table className="h-4 w-4 text-zinc-400 shrink-0" />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-zinc-200">Notes Table (.csv)</div>
                <div className="text-[10px] text-zinc-500">Excel / Google Sheets</div>
              </div>
            </button>

            <button
              type="button"
              onClick={handleJson}
              className="flex items-center gap-3 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-3 text-left hover:border-zinc-600 transition"
            >
              <Download className="h-4 w-4 text-zinc-400 shrink-0" />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-zinc-200">Raw Data (.json)</div>
                <div className="text-[10px] text-zinc-500">Notes, chords &amp; timing</div>
              </div>
            </button>
          </div>

          <div className="rounded-2xl border border-zinc-800 bg-[#0b0d13] p-3.5">
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="text-xs font-semibold text-zinc-300">ABC Notation (.abc)</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleCopyAbc}
                  className="inline-flex items-center gap-1 rounded-lg bg-zinc-800 px-2.5 py-1 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
                >
                  {copiedAbc ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedAbc ? 'Copied!' : 'Copy'}
                </button>
                <button
                  type="button"
                  onClick={handleAbcDownload}
                  className="inline-flex items-center gap-1 rounded-lg bg-zinc-800 px-2.5 py-1 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
                >
                  <Download className="h-3.5 w-3.5" />
                  .abc
                </button>
              </div>
            </div>
            <pre className="max-h-32 overflow-auto rounded-lg bg-zinc-950 p-2.5 text-[11px] font-mono-tech text-amber-200/90 leading-relaxed">
              {abcText}
            </pre>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-zinc-800 bg-[#0e1118] px-5 py-3.5">
          <button
            type="button"
            onClick={handleNativeShare}
            className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs sm:text-sm font-medium text-zinc-200 hover:bg-zinc-800"
          >
            <Share2 className="h-4 w-4 text-amber-400" />
            Share Notes
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-zinc-800 px-4 py-2 text-xs sm:text-sm font-medium text-zinc-200 hover:bg-zinc-700"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
