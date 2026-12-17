import type { TranscriptionProject } from '../types/music';
import {
  getKeyAccidentalMap,
  getMeasureDurationSeconds,
  midiToNoteNameForKey,
  midiToSpelledPitch,
} from './musicTheory';

function writeVarLen(value: number): number[] {
  let v = Math.max(0, Math.round(value));
  const bytes: number[] = [v & 0x7f];
  v >>= 7;
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v >>= 7;
  }
  return bytes;
}

function strToBytes(s: string): number[] {
  return Array.from(new TextEncoder().encode(s));
}

function uint32BE(v: number): number[] {
  return [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
}

function uint16BE(v: number): number[] {
  return [(v >>> 8) & 0xff, v & 0xff];
}

function maxProjectEnd(project: TranscriptionProject, minSec: number): number {
  let maxEnd = Math.max(project.duration || 0, minSec);
  for (const n of project.notes) {
    const e = n.startTime + n.duration;
    if (e > maxEnd) maxEnd = e;
  }
  return maxEnd;
}

/**
 * Generate a spec-compliant Standard MIDI File (.mid):
 * - Includes Key Signature Meta Event (0xFF 0x59), Tempo (0xFF 0x51), Time Signature (0xFF 0x58)
 * - Truncates overlapping same-pitch notes so Note-Off never kills a subsequent Note-On
 * - Uses SMF Format 1 multi-track when multiple voices (melody/bass/harmony) exist
 */
export function exportToMidi(project: TranscriptionProject): Uint8Array<ArrayBuffer> {
  const ticksPerQuarter = 480;
  const bpm = Math.max(40, Math.min(240, project.bpm || 112));
  const microsPerQuarter = Math.round(60_000_000 / bpm);
  const secToTicks = (sec: number) => Math.max(0, Math.round((sec * bpm * ticksPerQuarter) / 60));

  interface MidiEvt {
    tick: number;
    order: number;
    data: number[];
  }

  const encodeTrack = (events: MidiEvt[]): number[] => {
    events.sort((a, b) => a.tick - b.tick || a.order - b.order);
    const trackData: number[] = [];
    let prevTick = 0;
    for (const ev of events) {
      const delta = Math.max(0, ev.tick - prevTick);
      trackData.push(...writeVarLen(delta), ...ev.data);
      prevTick = ev.tick;
    }
    trackData.push(0x00, 0xff, 0x2f, 0x00);
    return [...strToBytes('MTrk'), ...uint32BE(trackData.length), ...trackData];
  };

  // Meta track events
  const titleBytes = strToBytes(project.title || 'Shirily Transcription');
  const [num, den] = project.timeSignature;
  const denPow = Math.round(Math.log2(den || 4));
  const clocksPerClick = den === 8 && num % 3 === 0 ? 36 : 24;
  const sfByte = project.keySignature.fifths & 0xff;
  const miByte = project.keySignature.mode === 'minor' ? 1 : 0;

  const metaEvents: MidiEvt[] = [
    { tick: 0, order: 0, data: [0xff, 0x03, ...writeVarLen(titleBytes.length), ...titleBytes] },
    {
      tick: 0,
      order: 1,
      data: [0xff, 0x51, 0x03, (microsPerQuarter >> 16) & 0xff, (microsPerQuarter >> 8) & 0xff, microsPerQuarter & 0xff],
    },
    { tick: 0, order: 2, data: [0xff, 0x58, 0x04, num || 4, denPow, clocksPerClick, 8] },
    { tick: 0, order: 3, data: [0xff, 0x59, 0x02, sfByte, miByte] },
  ];

  // Group notes by voice (or single track if all notes share one voice)
  const voices = new Map<string, typeof project.notes>();
  for (const n of project.notes) {
    const v = n.voice ?? 'melody';
    const arr = voices.get(v) ?? [];
    arr.push(n);
    voices.set(v, arr);
  }
  if (voices.size === 0) voices.set('melody', []);

  const buildNoteEvents = (voiceNotes: typeof project.notes, channel: number, trackName: string): MidiEvt[] => {
    const evts: MidiEvt[] = [];
    const nameBytes = strToBytes(trackName);
    evts.push({ tick: 0, order: 1, data: [0xff, 0x03, ...writeVarLen(nameBytes.length), ...nameBytes] });
    evts.push({ tick: 0, order: 2, data: [0xc0 | channel, 0x00] }); // Acoustic Grand Piano

    // Per-pitch overlap sanitization so Note-Off never cuts off an overlapping same-pitch note
    const byPitch = new Map<number, { startTick: number; endTick: number; vel: number }[]>();
    for (const n of voiceNotes) {
      const pitch = Math.max(0, Math.min(127, Math.round(n.midi)));
      const startTick = secToTicks(n.startTime);
      const endTick = Math.max(startTick + 15, secToTicks(n.startTime + n.duration));
      const vRaw = Number.isFinite(n.velocity) ? n.velocity : 0.8;
      const vel = Math.max(1, Math.min(127, Math.round(vRaw * 127)));
      const list = byPitch.get(pitch) ?? [];
      list.push({ startTick, endTick, vel });
      byPitch.set(pitch, list);
    }

    for (const [pitch, list] of byPitch) {
      list.sort((a, b) => a.startTick - b.startTick);
      for (let i = 0; i < list.length; i++) {
        const cur = list[i];
        const next = list[i + 1];
        const safeEnd = next ? Math.min(cur.endTick, next.startTick) : cur.endTick;
        if (safeEnd <= cur.startTick) continue;
        evts.push({ tick: cur.startTick, order: 5, data: [0x90 | channel, pitch, cur.vel] });
        evts.push({ tick: safeEnd, order: 4, data: [0x80 | channel, pitch, 0x00] });
      }
    }
    return evts;
  };

  const multiTrack = voices.size > 1;
  const tracks: number[][] = [];
  if (!multiTrack) {
    const onlyVoice = Array.from(voices.values())[0];
    const combined = [...metaEvents, ...buildNoteEvents(onlyVoice, 0, project.title || 'Notes')];
    tracks.push(encodeTrack(combined));
  } else {
    tracks.push(encodeTrack(metaEvents));
    let ch = 0;
    for (const [vName, vNotes] of voices) {
      tracks.push(encodeTrack(buildNoteEvents(vNotes, ch % 16, vName)));
      ch++;
    }
  }

  const header = [
    ...strToBytes('MThd'),
    ...uint32BE(6),
    ...uint16BE(multiTrack ? 1 : 0),
    ...uint16BE(tracks.length),
    ...uint16BE(ticksPerQuarter),
  ];

  const flat: number[] = [...header];
  for (const t of tracks) flat.push(...t);
  return new Uint8Array(flat);
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function splitAtomicDivs(divs: number, allowDotted = true): { consumed: number; type: string; dot: boolean }[] {
  const table = allowDotted
    ? [
        { consumed: 16, type: 'whole', dot: false },
        { consumed: 12, type: 'half', dot: true },
        { consumed: 8, type: 'half', dot: false },
        { consumed: 6, type: 'quarter', dot: true },
        { consumed: 4, type: 'quarter', dot: false },
        { consumed: 3, type: 'eighth', dot: true },
        { consumed: 2, type: 'eighth', dot: false },
        { consumed: 1, type: '16th', dot: false },
      ]
    : [
        { consumed: 16, type: 'whole', dot: false },
        { consumed: 8, type: 'half', dot: false },
        { consumed: 4, type: 'quarter', dot: false },
        { consumed: 2, type: 'eighth', dot: false },
        { consumed: 1, type: '16th', dot: false },
      ];

  const out: { consumed: number; type: string; dot: boolean }[] = [];
  let rem = Math.max(0, Math.round(divs));
  while (rem > 0) {
    const pick = table.find((t) => t.consumed <= rem) ?? table[table.length - 1];
    out.push(pick);
    rem -= pick.consumed;
  }
  return out;
}

function parseHarmonyKind(suffix: string): string {
  const s = suffix.trim();
  if (/^maj7/i.test(s)) return 'major-seventh';
  if (/^maj9/i.test(s)) return 'major-ninth';
  if (/^maj/i.test(s)) return 'major';
  if (/^m7/i.test(s) || /^min7/i.test(s)) return 'minor-seventh';
  if (/^m(?!aj)/i.test(s) || /^min/i.test(s)) return 'minor';
  if (/^dim7/i.test(s)) return 'diminished-seventh';
  if (/^dim/i.test(s)) return 'diminished';
  if (/^aug/i.test(s) || s.startsWith('+')) return 'augmented';
  if (/^sus2/i.test(s)) return 'suspended-second';
  if (/^sus4/i.test(s) || /^sus/i.test(s)) return 'suspended-fourth';
  if (/^7/.test(s)) return 'dominant';
  return 'major';
}

/**
 * Generate valid MusicXML 4.0 (.musicxml) ready for MuseScore, Finale, Sibelius, Dorico, Flat.io:
 * - Exact <duration> matching <type>/<dot/> (splits & ties non-atomic and barline-crossing durations!)
 * - Proper <voice>1</voice>, <tie>/<tied> notations, <rest measure="yes"/>
 * - Key-aware enharmonic spelling & accurate chord <harmony> kinds
 */
export function exportToMusicXML(project: TranscriptionProject): string {
  const divisions = 4;
  const bpm = Math.max(40, project.bpm || 112);
  const beatSec = 60 / bpm;
  const [beatsPerMeasure, beatType] = project.timeSignature;
  const divsPerMeasure = Math.max(4, Math.round(beatsPerMeasure * divisions * (4 / beatType)));
  const measureSec = getMeasureDurationSeconds(bpm, project.timeSignature);

  // Default to Sol Key (Treble) unless entire piece is deep bass
  let avgMidi = 64;
  if (project.notes.length > 0) {
    let sum = 0;
    for (const n of project.notes) sum += n.midi;
    avgMidi = sum / project.notes.length;
  }
  const clefSign = avgMidi < 48 ? 'F' : 'G';
  const clefLine = avgMidi < 48 ? 4 : 2;

  const totalSec = maxProjectEnd(project, measureSec);
  const totalDivs = Math.ceil((totalSec / beatSec) * divisions);
  const numMeasures = Math.max(1, Math.ceil(totalDivs / divsPerMeasure));

  // Pre-slice notes across barlines with tie tracking
  interface XmlSlice {
    midi: number;
    durDivs: number;
    tieStop: boolean;
    tieStart: boolean;
  }
  const measureMaps: Map<number, XmlSlice[]>[] = Array.from({ length: numMeasures }, () => new Map());
  const sorted = [...project.notes].sort((a, b) => a.startTime - b.startTime || a.midi - b.midi);

  for (const n of sorted) {
    const startAbs = Math.max(0, Math.round((n.startTime / beatSec) * divisions));
    let rem = Math.max(1, Math.round((n.duration / beatSec) * divisions));
    let cur = startAbs;
    let isCont = false;
    while (rem > 0) {
      const mIdx = Math.floor(cur / divsPerMeasure);
      if (mIdx >= numMeasures) break;
      const local = cur - mIdx * divsPerMeasure;
      const chunk = Math.min(rem, divsPerMeasure - local);
      const contNext = rem > chunk && mIdx + 1 < numMeasures;
      const list = measureMaps[mIdx].get(local) ?? [];
      if (!list.some((x) => x.midi === n.midi)) {
        list.push({ midi: n.midi, durDivs: chunk, tieStop: isCont, tieStart: contNext });
        measureMaps[mIdx].set(local, list);
      }
      cur += chunk;
      rem -= chunk;
      isCont = true;
    }
  }

  const measuresXml: string[] = [];

  for (let m = 0; m < numMeasures; m++) {
    const mStartSec = m * measureSec;
    const mEndSec = (m + 1) * measureSec;
    const slotMap = measureMaps[m];
    const chordsInBar = project.chords.filter((c) => c.time >= mStartSec - 0.1 && c.time < mEndSec - 0.05);
    const emittedChords = new Set<number>();

    const lines: string[] = [];
    lines.push(`    <measure number="${m + 1}">`);

    if (m === 0) {
      lines.push(`      <attributes>`);
      lines.push(`        <divisions>${divisions}</divisions>`);
      lines.push(`        <key><fifths>${project.keySignature.fifths}</fifths><mode>${project.keySignature.mode}</mode></key>`);
      lines.push(`        <time><beats>${beatsPerMeasure}</beats><beat-type>${beatType}</beat-type></time>`);
      lines.push(`        <clef><sign>${clefSign}</sign><line>${clefLine}</line></clef>`);
      lines.push(`      </attributes>`);
      lines.push(`      <direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${bpm}</per-minute></metronome></direction-type><sound tempo="${bpm}"/></direction>`);
    }

    const emitHarmony = (symbol: string) => {
      const match = symbol.match(/^([A-G])([#b]?)(.*)$/);
      if (!match) return;
      const rootAlter = match[2] === '#' ? 1 : match[2] === 'b' ? -1 : 0;
      const kind = parseHarmonyKind(match[3]);
      lines.push(
        `      <harmony><root><root-step>${match[1]}</root-step>${
          rootAlter !== 0 ? `<root-alter>${rootAlter}</root-alter>` : ''
        }</root><kind>${kind}</kind></harmony>`
      );
    };

    const slots = Array.from(slotMap.keys()).sort((a, b) => a - b);

    if (slots.length === 0) {
      if (chordsInBar[0]) emitHarmony(chordsInBar[0].symbol);
      lines.push(`      <note><rest measure="yes"/><duration>${divsPerMeasure}</duration><voice>1</voice></note>`);
    } else {
      let cursor = 0;

      const emitRests = (gap: number) => {
        for (const u of splitAtomicDivs(gap, false)) {
          lines.push(
            `      <note><rest/><duration>${u.consumed}</duration><voice>1</voice><type>${u.type}</type>${
              u.dot ? '<dot/>' : ''
            }</note>`
          );
        }
      };

      for (let si = 0; si < slots.length; si++) {
        const slot = slots[si];
        if (slot < cursor) continue;
        if (slot > cursor) {
          emitRests(slot - cursor);
          cursor = slot;
        }

        // Emit any chord symbol aligned near this slot
        const slotSec = mStartSec + (slot / divisions) * beatSec;
        chordsInBar.forEach((c, ci) => {
          if (!emittedChords.has(ci) && Math.abs(c.time - slotSec) < measureSec * 0.45) {
            emittedChords.add(ci);
            emitHarmony(c.symbol);
          }
        });

        const nextSlot = si + 1 < slots.length ? slots[si + 1] : divsPerMeasure;
        const chordNotes = slotMap.get(slot)!;
        const maxDur = Math.max(1, nextSlot - cursor);
        const stepDur = Math.min(maxDur, Math.max(...chordNotes.map((c) => c.durDivs)));
        const units = splitAtomicDivs(stepDur, true);

        units.forEach((u, uIdx) => {
          const isFirstUnit = uIdx === 0;
          const isLastUnit = uIdx === units.length - 1;

          chordNotes.forEach((cn, idx) => {
            const p = midiToSpelledPitch(cn.midi, project.keySignature);
            const hasStop = !isFirstUnit || cn.tieStop;
            const hasStart = !isLastUnit || cn.tieStart;
            const tieElems = `${hasStop ? '<tie type="stop"/>' : ''}${hasStart ? '<tie type="start"/>' : ''}`;
            const tiedNotations =
              hasStop || hasStart
                ? `<notations>${hasStop ? '<tied type="stop"/>' : ''}${hasStart ? '<tied type="start"/>' : ''}</notations>`
                : '';

            lines.push(
              `      <note>${idx > 0 ? '<chord/>' : ''}<pitch><step>${p.step}</step>${
                p.alter !== 0 ? `<alter>${p.alter}</alter>` : ''
              }<octave>${p.octave}</octave></pitch><duration>${u.consumed}</duration>${tieElems}<voice>1</voice><type>${
                u.type
              }</type>${u.dot ? '<dot/>' : ''}${tiedNotations}</note>`
            );
          });
        });

        cursor += stepDur;
      }

      if (cursor < divsPerMeasure) {
        emitRests(divsPerMeasure - cursor);
      }
    }

    lines.push(`    </measure>`);
    measuresXml.push(lines.join('\n'));
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="4.0">
  <work>
    <work-title>${escapeXml(project.title || 'Shirily Transcription')}</work-title>
  </work>
  <identification>
    <creator type="transcriber">Shirily AI</creator>
    <encoding><software>Shirily Web Studio</software></encoding>
  </identification>
  <part-list>
    <score-part id="P1">
      <part-name>Transcribed Notes</part-name>
    </score-part>
  </part-list>
  <part id="P1">
${measuresXml.join('\n')}
  </part>
</score-partwise>
`;
}

function spelledPitchToAbc(
  midi: number,
  project: TranscriptionProject,
  barAccState: Record<string, -1 | 0 | 1>,
  keyDefaultAcc: Record<string, -1 | 0 | 1>
): string {
  const p = midiToSpelledPitch(midi, project.keySignature);
  const stateKey = `${p.step}_${p.octave}`;
  const activeAlter = barAccState[stateKey] ?? keyDefaultAcc[p.step] ?? 0;

  let accPrefix = '';
  if (p.alter !== activeAlter) {
    accPrefix = p.alter === 1 ? '^' : p.alter === -1 ? '_' : '=';
    barAccState[stateKey] = p.alter;
  }

  if (p.octave <= 4) {
    const commas = ','.repeat(Math.max(0, 4 - p.octave));
    return `${accPrefix}${p.step}${commas}`;
  } else {
    const apos = "'".repeat(Math.max(0, p.octave - 5));
    return `${accPrefix}${p.step.toLowerCase()}${apos}`;
  }
}

/**
 * Generate spec-compliant ABC Notation v2.1 (.abc):
 * - L:1/16 resolution preserving 16th notes & dotted rhythms
 * - Key-signature-aware accidentals (^, _, = ONLY when needed — fixes wrong natural pitches!)
 * - Proper barline & intra-bar ties (-) and attached chord symbols ("Cm"C4)
 */
export function exportToABC(project: TranscriptionProject): string {
  const bpm = Math.max(40, project.bpm || 112);
  const beatSec = 60 / bpm;
  const sixteenthSec = beatSec / 4;
  const [beats, beatType] = project.timeSignature;
  const sixteenthsPerMeasure = Math.max(4, Math.round(beats * (16 / beatType)));
  const measureSec = getMeasureDurationSeconds(bpm, project.timeSignature);
  const keyAbc = `${project.keySignature.tonic}${project.keySignature.mode === 'minor' ? 'm' : ''}`;
  const keyDefaultAcc = getKeyAccidentalMap(project.keySignature.fifths);

  const totalSec = maxProjectEnd(project, measureSec);
  const numMeasures = Math.max(1, Math.ceil(totalSec / (sixteenthSec * sixteenthsPerMeasure)));

  // Pre-slice notes across barlines
  interface AbcSlice {
    midi: number;
    len: number;
    tieNext: boolean;
  }
  const measureMaps: Map<number, AbcSlice[]>[] = Array.from({ length: numMeasures }, () => new Map());
  const sorted = [...project.notes].sort((a, b) => a.startTime - b.startTime || a.midi - b.midi);

  for (const n of sorted) {
    const startAbs = Math.max(0, Math.round(n.startTime / sixteenthSec));
    let rem = Math.max(1, Math.round(n.duration / sixteenthSec));
    let cur = startAbs;
    while (rem > 0) {
      const mIdx = Math.floor(cur / sixteenthsPerMeasure);
      if (mIdx >= numMeasures) break;
      const local = cur - mIdx * sixteenthsPerMeasure;
      const chunk = Math.min(rem, sixteenthsPerMeasure - local);
      const tieNext = rem > chunk && mIdx + 1 < numMeasures;
      const list = measureMaps[mIdx].get(local) ?? [];
      if (!list.some((x) => x.midi === n.midi)) {
        list.push({ midi: n.midi, len: chunk, tieNext });
        measureMaps[mIdx].set(local, list);
      }
      cur += chunk;
      rem -= chunk;
    }
  }

  const barStrings: string[] = [];
  for (let m = 0; m < numMeasures; m++) {
    const slotMap = measureMaps[m];
    const mStartSec = m * measureSec;
    const mEndSec = (m + 1) * measureSec;
    const chordsInBar = project.chords.filter((c) => c.time >= mStartSec - 0.1 && c.time < mEndSec - 0.05);
    const usedChords = new Set<number>();

    const barAccState: Record<string, -1 | 0 | 1> = {};
    const tokens: string[] = [];
    const keys = Array.from(slotMap.keys()).sort((a, b) => a - b);
    let cursor = 0;

    const pushRest = (gap: number) => {
      for (const u of splitAtomicDivs(gap, false)) {
        tokens.push(u.consumed === 1 ? 'z' : `z${u.consumed}`);
      }
    };

    for (let i = 0; i < keys.length; i++) {
      const s = keys[i];
      if (s < cursor) continue;
      if (s > cursor) {
        pushRest(s - cursor);
        cursor = s;
      }

      const slotSec = mStartSec + s * sixteenthSec;
      let chordPrefix = '';
      const cIdx = chordsInBar.findIndex(
        (c, ci) => !usedChords.has(ci) && Math.abs(c.time - slotSec) < measureSec * 0.45
      );
      if (cIdx >= 0) {
        usedChords.add(cIdx);
        chordPrefix = `"${chordsInBar[cIdx].symbol}"`;
      }

      const next = i + 1 < keys.length ? keys[i + 1] : sixteenthsPerMeasure;
      const group = slotMap.get(s)!;
      const totalLen = Math.max(1, Math.min(next - cursor, Math.max(...group.map((g) => g.len))));
      const barTie = group.some((g) => g.tieNext) && cursor + totalLen >= sixteenthsPerMeasure;
      const units = splitAtomicDivs(totalLen, true);

      const unitTokens = units.map((u, uIdx) => {
        const lenSuffix = u.consumed === 1 ? '' : String(u.consumed);
        const prefix = uIdx === 0 ? chordPrefix : '';
        if (group.length === 1) {
          const noteStr = spelledPitchToAbc(group[0].midi, project, barAccState, keyDefaultAcc);
          return `${prefix}${noteStr}${lenSuffix}`;
        }
        const chordBody = group
          .map((g) => spelledPitchToAbc(g.midi, project, barAccState, keyDefaultAcc))
          .join('');
        return `${prefix}[${chordBody}]${lenSuffix}`;
      });

      tokens.push(unitTokens.join('-') + (barTie ? '-' : ''));
      cursor += totalLen;
    }

    if (cursor < sixteenthsPerMeasure) {
      pushRest(sixteenthsPerMeasure - cursor);
    }
    barStrings.push(tokens.join(' '));
  }

  const lines: string[] = [];
  for (let i = 0; i < barStrings.length; i += 4) {
    const isLastLine = i + 4 >= barStrings.length;
    lines.push(barStrings.slice(i, i + 4).join(' | ') + (isLastLine ? ' |]' : ' |'));
  }

  return [
    'X:1',
    `T:${project.title || 'Shirily Transcription'}`,
    'C:Transcribed with Shirily',
    `M:${beats}/${beatType}`,
    'L:1/16',
    `Q:1/4=${bpm}`,
    `K:${keyAbc}`,
    ...lines,
  ].join('\n');
}

export function exportToCSV(project: TranscriptionProject): string {
  const header = 'Index,Note,MIDI,Start_Sec,Duration_Sec,Velocity,Voice';
  const rows = project.notes.map((n, i) =>
    [
      i + 1,
      midiToNoteNameForKey(n.midi, project.keySignature),
      n.midi,
      n.startTime.toFixed(3),
      n.duration.toFixed(3),
      (Number.isFinite(n.velocity) ? n.velocity : 0.8).toFixed(2),
      n.voice ?? 'auto',
    ].join(',')
  );
  return [header, ...rows].join('\n');
}

export function exportToJSON(project: TranscriptionProject): string {
  return JSON.stringify(
    {
      app: 'Shirily',
      title: project.title,
      bpm: project.bpm,
      key: project.keySignature.label,
      timeSignature: `${project.timeSignature[0]}/${project.timeSignature[1]}`,
      engine: project.engineUsed,
      chords: project.chords,
      notes: project.notes.map((n) => ({
        note: midiToNoteNameForKey(n.midi, project.keySignature),
        midi: n.midi,
        startTime: Number(n.startTime.toFixed(3)),
        duration: Number(n.duration.toFixed(3)),
        velocity: Number((Number.isFinite(n.velocity) ? n.velocity : 0.8).toFixed(2)),
      })),
    },
    null,
    2
  );
}

export function sanitizeFilename(name: string): string {
  return (
    (name || 'shirily-notes')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'shirily-notes'
  );
}

export function triggerDownload(content: BlobPart, filename: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
