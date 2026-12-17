import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Accidental,
  Annotation,
  Barline,
  Beam,
  Dot,
  Formatter,
  Renderer,
  Stave,
  StaveNote,
  StaveTie,
  Voice,
} from 'vexflow';
import { Music2 } from 'lucide-react';
import type { TranscriptionProject } from '../types/music';
import {
  getKeyAccidentalMap,
  getMeasureDurationSeconds,
  midiToSpelledPitch,
} from '../lib/musicTheory';

interface SheetMusicViewProps {
  project: TranscriptionProject;
  currentTime: number;
  onSeek?: (time: number) => void;
  onSvgReady?: (svgMarkup: string) => void;
}

interface MeasureRect {
  measureIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Beat-aware rhythmic duration splitter (16th-note divisions).
 * Uses VexFlow numeric strings ('1', '2', '4', '8', '16') so VexFlow 5.12 Beam.generateBeams works accurately!
 */
function splitIntoValidDurations(
  divs: number,
  isRest = false,
  isCompound = false
): { base: string; dots: number; consumed: number }[] {
  const units: { base: string; dots: number; consumed: number }[] = [];
  let rem = Math.max(0, Math.round(divs));
  // Avoid dotted rests in simple meters per classical engraving rules
  const table = isRest && !isCompound
    ? [
        { consumed: 16, base: '1', dots: 0 },
        { consumed: 8, base: '2', dots: 0 },
        { consumed: 4, base: '4', dots: 0 },
        { consumed: 2, base: '8', dots: 0 },
        { consumed: 1, base: '16', dots: 0 },
      ]
    : [
        { consumed: 16, base: '1', dots: 0 },
        { consumed: 12, base: '2', dots: 1 },
        { consumed: 8, base: '2', dots: 0 },
        { consumed: 6, base: '4', dots: 1 },
        { consumed: 4, base: '4', dots: 0 },
        { consumed: 3, base: '8', dots: 1 },
        { consumed: 2, base: '8', dots: 0 },
        { consumed: 1, base: '16', dots: 0 },
      ];

  while (rem > 0) {
    const pick = table.find((t) => t.consumed <= rem) ?? table[table.length - 1];
    units.push(pick);
    rem -= pick.consumed;
  }
  return units;
}

export const SheetMusicView: React.FC<SheetMusicViewProps> = ({
  project,
  currentTime,
  onSeek,
  onSvgReady,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onSvgReadyRef = useRef(onSvgReady);
  onSvgReadyRef.current = onSvgReady;

  const [containerWidth, setContainerWidth] = useState(820);
  const [fontsVersion, setFontsVersion] = useState(0);
  // Sol Key (Treble Clef 𝄞) is ALWAYS default!
  const [clef, setClef] = useState<'treble' | 'bass'>('treble');
  const [displayOctaveShift, setDisplayOctaveShift] = useState<number>(0);
  const [layoutMeta, setLayoutMeta] = useState<{
    viewW: number;
    viewH: number;
    rects: MeasureRect[];
  }>({ viewW: 820, viewH: 200, rects: [] });

  // Wait for VexFlow Bravura font to load before engraving so Sol Key & noteheads are crisp
  useEffect(() => {
    let active = true;
    if (typeof document !== 'undefined' && 'fonts' in document) {
      document.fonts.ready.then(() => {
        if (active) setFontsVersion((v) => v + 1);
      });
      const onLoaded = () => {
        if (active) setFontsVersion((v) => v + 1);
      };
      document.fonts.addEventListener?.('loadingdone', onLoaded);
      return () => {
        active = false;
        document.fonts.removeEventListener?.('loadingdone', onLoaded);
      };
    }
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const initialW = el.getBoundingClientRect().width;
    if (initialW > 180) setContainerWidth(Math.floor(initialW));

    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w && w > 180) {
        setContainerWidth((prev) => (Math.abs(prev - Math.floor(w)) > 6 ? Math.floor(w) : prev));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const [beatsPerMeasure, beatType] = project.timeSignature;
  const beatSec = 60 / Math.max(40, project.bpm || 112);
  const measureSec = getMeasureDurationSeconds(project.bpm, project.timeSignature);
  const activeMeasure = Math.floor(Math.max(0, currentTime) / Math.max(0.1, measureSec));
  const isCompound = beatType === 8 && beatsPerMeasure % 3 === 0;

  const avgMidi = useMemo(() => {
    if (project.notes.length === 0) return 64;
    let sum = 0;
    for (const n of project.notes) sum += n.midi;
    return sum / project.notes.length;
  }, [project.notes]);

  const isLowForTreble = clef === 'treble' && project.notes.length > 0 && avgMidi < 56 && displayOctaveShift === 0;

  // Engrave SVG cleanly — decoupled from currentTime / activeMeasure so playback NEVER flickers!
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    el.innerHTML = '';

    const notes = project.notes;
    if (notes.length === 0) {
      setLayoutMeta({ viewW: containerWidth, viewH: 180, rects: [] });
      onSvgReadyRef.current?.('');
      return;
    }

    const divisions = 4; // 16th notes per quarter note
    const divsPerMeasure = Math.max(4, Math.round(beatsPerMeasure * divisions * (4 / beatType)));

    let lastNoteEnd = 0;
    for (const n of notes) {
      const e = n.startTime + n.duration;
      if (e > lastNoteEnd) lastNoteEnd = e;
    }
    const totalSec = Math.max(project.duration, lastNoteEnd, measureSec);
    const totalDivs = Math.ceil((totalSec / beatSec) * divisions);
    const numMeasures = Math.max(1, Math.min(240, Math.ceil(totalDivs / divsPerMeasure)));

    const renderWidth = Math.max(300, containerWidth - 16);
    const paddingX = 14;
    const usableWidth = renderWidth - paddingX * 2;
    const keyWidthEst = Math.abs(project.keySignature.fifths) * 10;
    const firstBarExtra = 60 + keyWidthEst;

    // Pick responsive measuresPerRow so Bar 1 is ALWAYS wider than Bar 2 (never cramped on mobile!)
    let measuresPerRow = renderWidth < 520 ? 2 : renderWidth < 860 ? 3 : 4;
    while (measuresPerRow > 1 && (usableWidth - firstBarExtra) / measuresPerRow < 135) {
      measuresPerRow--;
    }

    const rowHeight = 144;
    const topMargin = 32;
    const numRows = Math.ceil(numMeasures / measuresPerRow);
    const totalHeight = numRows * rowHeight + topMargin + 24;

    const renderer = new Renderer(el, Renderer.Backends.SVG);
    renderer.resize(renderWidth, totalHeight);
    const context = renderer.getContext();

    const svgEl = el.querySelector('svg');
    if (svgEl) {
      svgEl.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      svgEl.setAttribute('viewBox', `0 0 ${renderWidth} ${totalHeight}`);
      svgEl.setAttribute('width', String(renderWidth));
      svgEl.setAttribute('height', String(totalHeight));
      svgEl.style.width = '100%';
      svgEl.style.height = 'auto';
      svgEl.style.display = 'block';
    }

    // Pre-slice notes across barlines so long notes tie cleanly instead of getting truncated!
    interface BarSlice {
      midi: number;
      dur: number;
      tieFromPrev: boolean;
      tieToNext: boolean;
    }
    const measureMaps: Map<number, BarSlice[]>[] = Array.from({ length: numMeasures }, () => new Map());

    const sorted = [...notes].sort((a, b) => a.startTime - b.startTime || a.midi - b.midi);
    for (const n of sorted) {
      const startDivAbs = Math.max(0, Math.round((n.startTime / beatSec) * divisions));
      let remDivs = Math.max(1, Math.round((n.duration / beatSec) * divisions));
      const shiftedMidi = Math.max(21, Math.min(108, Math.round(n.midi + displayOctaveShift * 12)));

      let curAbs = startDivAbs;
      let isContinuation = false;
      while (remDivs > 0) {
        const mIdx = Math.floor(curAbs / divsPerMeasure);
        if (mIdx >= numMeasures) break;
        const localSlot = curAbs - mIdx * divsPerMeasure;
        const spaceInBar = divsPerMeasure - localSlot;
        const chunk = Math.min(remDivs, spaceInBar);
        const continuesNext = remDivs > spaceInBar && mIdx + 1 < numMeasures;

        const list = measureMaps[mIdx].get(localSlot) ?? [];
        if (list.length < 4 && !list.some((item) => item.midi === shiftedMidi)) {
          list.push({
            midi: shiftedMidi,
            dur: chunk,
            tieFromPrev: isContinuation,
            tieToNext: continuesNext,
          });
          measureMaps[mIdx].set(localSlot, list);
        }

        curAbs += chunk;
        remDivs -= chunk;
        isContinuation = true;
      }
    }

    const vfKeySpec = `${project.keySignature.tonic}${project.keySignature.mode === 'minor' ? 'm' : ''}`;
    const keyDefaultAcc = getKeyAccidentalMap(project.keySignature.fifths);
    const beamGroups = Beam.getDefaultBeamGroups(`${beatsPerMeasure}/${beatType}`);

    const rects: MeasureRect[] = [];
    const pendingTies: StaveTie[] = [];
    let prevBarLastNote: { staveNote: StaveNote; midis: number[]; row: number } | null = null;

    for (let m = 0; m < numMeasures; m++) {
      const row = Math.floor(m / measuresPerRow);
      const col = m % measuresPerRow;
      const isFirstInRow = col === 0;
      const isVeryFirst = m === 0;

      const rowExtra = (row === 0 ? 60 : 38) + keyWidthEst;
      const otherColW =
        measuresPerRow === 1 ? usableWidth : (usableWidth - rowExtra) / measuresPerRow;
      const firstColW = measuresPerRow === 1 ? usableWidth : otherColW + rowExtra;
      const measureW = col === 0 ? firstColW : otherColW;
      const x = col === 0 ? paddingX : paddingX + firstColW + (col - 1) * otherColW;
      const y = topMargin + row * rowHeight;

      rects.push({ measureIndex: m, x, y: y + 18, width: measureW, height: 80 });

      const stave = new Stave(x, y, measureW);
      if (isFirstInRow) {
        stave.addClef(clef);
        if (project.keySignature.fifths !== 0) {
          try {
            stave.addKeySignature(vfKeySpec);
          } catch {
            // fallback
          }
        }
      }
      if (isVeryFirst) {
        stave.addTimeSignature(`${beatsPerMeasure}/${beatType}`);
      }
      if (m === numMeasures - 1) {
        stave.setEndBarType(Barline.type.END);
      }
      stave.setContext(context).draw();

      // Bar number above top-left
      context.save();
      context.setFont('Plus Jakarta Sans', 10, 'normal');
      context.setFillStyle('#71717a');
      context.fillText(String(m + 1), x + 4, y + 18);
      context.restore();

      const slotMap = measureMaps[m];
      const mStartSec = m * measureSec;
      const mEndSec = (m + 1) * measureSec;
      const chordsInMeasure = project.chords.filter(
        (c) => c.time >= mStartSec - 0.1 && c.time < mEndSec - 0.05
      );
      const usedChords = new Set<number>();

      // Per-measure accidental state (resets every bar!)
      const measureAccState: Record<string, -1 | 0 | 1> = {};
      const vfNotes: StaveNote[] = [];
      const slots = Array.from(slotMap.keys()).sort((a, b) => a - b);

      let firstNoteInBar: { staveNote: StaveNote; midis: number[]; tieFromPrev: boolean[] } | null = null;
      let lastNoteInBar: { staveNote: StaveNote; midis: number[]; tieToNext: boolean[] } | null = null;

      if (slots.length === 0) {
        // Proper centered whole-measure rest on staff line 4!
        const wholeRest = new StaveNote({
          clef,
          keys: ['r/4'],
          duration: '1r',
          alignCenter: true,
        });
        vfNotes.push(wholeRest);
      } else {
        let cursor = 0;

        const pushRests = (gapDivs: number) => {
          if (gapDivs <= 0) return;
          for (const u of splitIntoValidDurations(gapDivs, true, isCompound)) {
            const durStr = u.dots > 0 ? `${u.base}dr` : `${u.base}r`;
            const rn = new StaveNote({ clef, keys: ['r/4'], duration: durStr });
            if (u.dots > 0) Dot.buildAndAttach([rn], { all: true });
            vfNotes.push(rn);
          }
        };

        for (let si = 0; si < slots.length; si++) {
          const slot = slots[si];
          if (slot < cursor) continue;
          if (slot > cursor) {
            pushRests(slot - cursor);
            cursor = slot;
          }

          const nextSlot = si + 1 < slots.length ? slots[si + 1] : divsPerMeasure;
          const maxAvail = Math.max(1, nextSlot - cursor);
          const group = slotMap.get(slot)!.sort((a, b) => a.midi - b.midi);
          const desired = Math.min(maxAvail, Math.max(...group.map((g) => g.dur)));

          // Emit ALL valid duration units and tie consecutive segments together!
          const units = splitIntoValidDurations(desired, false, isCompound);
          let prevSegmentSn: StaveNote | null = null;

          for (let uIdx = 0; uIdx < units.length; uIdx++) {
            const unit = units[uIdx];
            const durStr = unit.dots > 0 ? `${unit.base}d` : unit.base;
            const spelled = group.map((g) => midiToSpelledPitch(g.midi, project.keySignature));

            const sn = new StaveNote({
              clef,
              keys: spelled.map((p) => p.vexKey),
              duration: durStr,
              autoStem: true,
            });

            // Only draw accidentals on initial onset (or after system break), never on intra-bar tied continuations
            spelled.forEach((p, idx) => {
              const isTiedCont = uIdx > 0 || (group[idx].tieFromPrev && col > 0);
              const stateKey = `${p.step}_${p.octave}`;
              const activeAlter = measureAccState[stateKey] ?? keyDefaultAcc[p.step] ?? 0;
              if (!isTiedCont && p.alter !== activeAlter) {
                const sym = p.alter === 1 ? '#' : p.alter === -1 ? 'b' : 'n';
                sn.addModifier(new Accidental(sym), idx);
                measureAccState[stateKey] = p.alter;
              }
            });

            if (unit.dots > 0) {
              Dot.buildAndAttach([sn], { all: true });
            }

            // Attach matching chord symbol(s) at their beat slot
            if (uIdx === 0 && chordsInMeasure.length > 0) {
              const slotSec = mStartSec + (slot / divisions) * beatSec;
              const cIdx = chordsInMeasure.findIndex(
                (c, ci) => !usedChords.has(ci) && Math.abs(c.time - slotSec) < measureSec * 0.45
              );
              if (cIdx >= 0) {
                usedChords.add(cIdx);
                const ann = new Annotation(chordsInMeasure[cIdx].symbol)
                  .setFont('Plus Jakarta Sans', 11, 'bold')
                  .setVerticalJustification(Annotation.VerticalJustify.TOP);
                sn.addModifier(ann, 0);
              }
            }

            vfNotes.push(sn);

            if (prevSegmentSn) {
              const indexes = group.map((_, idx) => idx);
              pendingTies.push(
                new StaveTie({
                  firstNote: prevSegmentSn,
                  lastNote: sn,
                  firstIndexes: indexes,
                  lastIndexes: indexes,
                })
              );
            }
            prevSegmentSn = sn;

            if (!firstNoteInBar && slot === 0 && uIdx === 0) {
              firstNoteInBar = {
                staveNote: sn,
                midis: group.map((g) => g.midi),
                tieFromPrev: group.map((g) => g.tieFromPrev),
              };
            }
            if (uIdx === units.length - 1 && cursor + desired >= divsPerMeasure) {
              lastNoteInBar = {
                staveNote: sn,
                midis: group.map((g) => g.midi),
                tieToNext: group.map((g) => g.tieToNext),
              };
            }
          }

          cursor += desired;
        }

        if (cursor < divsPerMeasure) {
          pushRests(divsPerMeasure - cursor);
        }
      }

      // Connect barline tie from previous measure if pitches continue across barline
      if (prevBarLastNote && firstNoteInBar) {
        const prevIndices: number[] = [];
        const nextIndices: number[] = [];
        firstNoteInBar.midis.forEach((midi, ni) => {
          if (!firstNoteInBar!.tieFromPrev[ni]) return;
          const pi = prevBarLastNote!.midis.indexOf(midi);
          if (pi >= 0) {
            prevIndices.push(pi);
            nextIndices.push(ni);
          }
        });
        if (prevIndices.length > 0) {
          if (prevBarLastNote.row === row) {
            pendingTies.push(
              new StaveTie({
                firstNote: prevBarLastNote.staveNote,
                lastNote: firstNoteInBar.staveNote,
                firstIndexes: prevIndices,
                lastIndexes: nextIndices,
              })
            );
          } else {
            // Split tie cleanly across system break
            pendingTies.push(
              new StaveTie({
                firstNote: prevBarLastNote.staveNote,
                lastNote: null,
                firstIndexes: prevIndices,
                lastIndexes: prevIndices,
              }),
              new StaveTie({
                firstNote: null,
                lastNote: firstNoteInBar.staveNote,
                firstIndexes: nextIndices,
                lastIndexes: nextIndices,
              })
            );
          }
        }
      }

      if (vfNotes.length > 0) {
        try {
          const voice = new Voice({ numBeats: beatsPerMeasure, beatValue: beatType }).setStrict(false);
          voice.addTickables(vfNotes);

          let beams: Beam[] = [];
          try {
            beams = Beam.generateBeams(vfNotes, { groups: beamGroups });
          } catch {
            beams = [];
          }

          const availNoteW = Math.max(55, stave.getNoteEndX() - stave.getNoteStartX() - 14);
          new Formatter().joinVoices([voice]).format([voice], availNoteW);
          voice.draw(context, stave);
          beams.forEach((b) => b.setContext(context).draw());
        } catch (err) {
          console.warn('Measure render fallback:', m + 1, err);
        }
      }

      prevBarLastNote =
        lastNoteInBar && lastNoteInBar.tieToNext.some(Boolean)
          ? { staveNote: lastNoteInBar.staveNote, midis: lastNoteInBar.midis, row }
          : null;
    }

    // Draw all intra-bar and cross-barline ties cleanly after voices are formatted
    for (const tie of pendingTies) {
      try {
        tie.setContext(context).draw();
      } catch {
        // ignore degenerate tie geometry
      }
    }

    setLayoutMeta({ viewW: renderWidth, viewH: totalHeight, rects });

    // Produce clean standalone SVG markup with explicit XML header, xmlns, and warm ivory background
    if (svgEl) {
      try {
        const clone = svgEl.cloneNode(true) as SVGSVGElement;
        clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
        const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        bg.setAttribute('width', '100%');
        bg.setAttribute('height', '100%');
        bg.setAttribute('fill', '#fbfaf5');
        clone.insertBefore(bg, clone.firstChild);
        const serialized = new XMLSerializer().serializeToString(clone);
        onSvgReadyRef.current?.(`<?xml version="1.0" encoding="UTF-8"?>\n${serialized}`);
      } catch {
        onSvgReadyRef.current?.(svgEl.outerHTML);
      }
    }
  }, [
    project,
    containerWidth,
    beatSec,
    beatsPerMeasure,
    beatType,
    measureSec,
    isCompound,
    clef,
    displayOctaveShift,
    fontsVersion,
  ]);

  // Exact hit-testing using recorded measure rects
  const handleSvgClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!onSeek || !containerRef.current || layoutMeta.rects.length === 0) return;
    const svg = containerRef.current.querySelector('svg');
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const clickX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * layoutMeta.viewW;
    const clickY = ((e.clientY - rect.top) / Math.max(1, rect.height)) * layoutMeta.viewH;

    const hit = layoutMeta.rects.find(
      (r) => clickX >= r.x && clickX <= r.x + r.width && clickY >= r.y - 16 && clickY <= r.y + r.height + 24
    );
    if (hit) {
      onSeek(hit.measureIndex * measureSec);
    }
  };

  const activeRect =
    currentTime >= 0 && project.notes.length > 0
      ? layoutMeta.rects.find((r) => r.measureIndex === activeMeasure)
      : undefined;

  return (
    <div className="print-only-sheet rounded-2xl border border-zinc-200/20 bg-[#fbfaf5] text-zinc-900 shadow-2xl overflow-hidden">
      {/* Header + Clef & Octave Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 px-4 sm:px-7 pt-4 pb-3">
        <div>
          <h3 className="font-serif-display text-2xl sm:text-3xl text-zinc-900 leading-tight">
            {project.title || 'Untitled Melody'}
          </h3>
          <p className="mt-0.5 text-xs text-zinc-600">
            {project.keySignature.label} · ♩ = {project.bpm} BPM · {beatsPerMeasure}/{beatType} · {project.notes.length} notes
            {displayOctaveShift !== 0 ? ` · Display ${displayOctaveShift > 0 ? '+1' : '-1'} Oct` : ''}
          </p>
        </div>

        <div className="no-print flex flex-wrap items-center gap-1.5 text-xs">
          <div className="inline-flex rounded-lg border border-zinc-300 bg-white p-0.5">
            <button
              type="button"
              onClick={() => setClef('treble')}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                clef === 'treble' ? 'bg-zinc-900 text-amber-300' : 'text-zinc-600 hover:text-zinc-900'
              }`}
              title="Sol Key (Treble Clef)"
            >
              𝄞 Sol (Treble)
            </button>
            <button
              type="button"
              onClick={() => setClef('bass')}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                clef === 'bass' ? 'bg-zinc-900 text-amber-300' : 'text-zinc-600 hover:text-zinc-900'
              }`}
              title="Fa Key (Bass Clef)"
            >
              𝄢 Fa (Bass)
            </button>
          </div>

          <div className="inline-flex items-center rounded-lg border border-zinc-300 bg-white p-0.5">
            {([-1, 0, 1] as const).map((oct) => (
              <button
                key={oct}
                type="button"
                onClick={() => setDisplayOctaveShift(oct)}
                className={`rounded-md px-2 py-1 font-mono-tech text-[11px] transition ${
                  displayOctaveShift === oct
                    ? 'bg-amber-500 text-zinc-950 font-semibold'
                    : 'text-zinc-600 hover:text-zinc-900'
                }`}
                title="Shift written octave on staff (does not change audio pitch)"
              >
                {oct === 0 ? '8va:0' : oct > 0 ? '+1 Oct' : '-1 Oct'}
              </button>
            ))}
          </div>

          <span className="rounded-full bg-amber-100 px-2.5 py-1 font-mono-tech font-semibold text-amber-900">
            Bar {activeMeasure + 1}
          </span>
        </div>
      </div>

      {isLowForTreble && (
        <div className="no-print flex items-center justify-between gap-2 bg-amber-50 border-b border-amber-200/70 px-5 py-2 text-xs text-amber-900">
          <span>
            Your recording sits in a lower vocal register—tap <strong>+1 Oct View</strong> to sit higher on the Sol staff, or switch to Bass clef.
          </span>
          <button
            type="button"
            onClick={() => setDisplayOctaveShift(1)}
            className="shrink-0 rounded-md bg-amber-500 px-2.5 py-1 font-semibold text-zinc-950 hover:bg-amber-400"
          >
            +1 Oct View
          </button>
        </div>
      )}

      {project.notes.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-zinc-500">
          <Music2 className="h-9 w-9 mb-2 opacity-40" />
          <p className="text-sm font-medium text-zinc-700">No notes to engrave yet</p>
          <p className="text-xs text-zinc-500 mt-1">Lower the Note Sensitivity threshold in Tune, or draw notes in Piano Roll.</p>
        </div>
      ) : (
        <div className="relative px-2 sm:px-4 py-3">
          {/* Lightweight playback measure highlight overlay (zero SVG re-render, excluded from PDF/SVG export!) */}
          {activeRect && layoutMeta.viewW > 0 && layoutMeta.viewH > 0 && (
            <div
              className="no-print pointer-events-none absolute rounded-md bg-amber-400/15 ring-1 ring-amber-500/35 transition-all duration-150"
              style={{
                left: `calc(${(activeRect.x / layoutMeta.viewW) * 100}% + 8px)`,
                top: `calc(${(activeRect.y / layoutMeta.viewH) * 100}% + 10px)`,
                width: `${(activeRect.width / layoutMeta.viewW) * 100}%`,
                height: `${(activeRect.height / layoutMeta.viewH) * 100}%`,
              }}
            />
          )}
          <div
            ref={containerRef}
            onClick={handleSvgClick}
            className="w-full cursor-pointer"
            title="Click any bar to jump playback there"
          />
        </div>
      )}
    </div>
  );
};
