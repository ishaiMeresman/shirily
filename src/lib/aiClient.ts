import type {
  AIProviderId,
  AIProviderInfo,
  AISettings,
  ChordEvent,
  KeySignature,
  NoteEvent,
} from '../types/music';
import { encodeAudioForCloudAI } from './audioUtils';
import { ALL_KEY_SIGNATURES, detectKeySignature } from './musicTheory';

export const AI_PROVIDERS: AIProviderInfo[] = [
  {
    id: 'gemini',
    name: 'Google Gemini',
    badge: 'Audio Native · Free Tier',
    supportsNativeAudio: true,
    defaultModel: 'gemini-2.5-flash',
    models: [
      { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash (Audio Native · Free key)', audioNative: true, freeTier: true },
      { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite (Fast Audio · Free key)', audioNative: true, freeTier: true },
      { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro (Deep Audio Listening)', audioNative: true },
    ],
    keyPlaceholder: 'AIzaSy...',
    keyUrl: 'https://aistudio.google.com/apikey',
    description: 'Listens directly to your recording or humming + cleans rhythms, chords & key. Free API key available at Google AI Studio.',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    badge: 'Audio Native + GPT',
    supportsNativeAudio: true,
    defaultModel: 'gpt-4o-mini-audio-preview',
    models: [
      { id: 'gpt-4o-mini-audio-preview', label: 'GPT-4o Mini Audio (Audio Native)', audioNative: true },
      { id: 'gpt-4o-audio-preview', label: 'GPT-4o Audio (Studio Quality)', audioNative: true },
      { id: 'gpt-4.1-mini', label: 'GPT-4.1 Mini (Fast Note Arranger)' },
      { id: 'gpt-4o', label: 'GPT-4o (Musical Arranger)' },
    ],
    keyPlaceholder: 'sk-proj-...',
    keyUrl: 'https://platform.openai.com/api-keys',
    description: 'Audio-preview models listen directly to audio; GPT-4 models arrange, quantize & harmonize local AI notes.',
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    badge: 'Pro Arranger',
    supportsNativeAudio: false,
    defaultModel: 'claude-sonnet-4-5',
    models: [
      { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5 (Best Musical Arrangement)' },
      { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5 (Fast & Affordable)' },
    ],
    keyPlaceholder: 'sk-ant-...',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    description: 'Refines Basic Pitch / Hum notes into clean melody & bass voices, detects chords, and tightens rhythms.',
  },
  {
    id: 'groq',
    name: 'Groq',
    badge: 'Ultra-Fast · Free Tier',
    supportsNativeAudio: false,
    defaultModel: 'llama-3.3-70b-versatile',
    models: [
      { id: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B (Free Tier · Instant)', freeTier: true },
      { id: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B (Free Tier)', freeTier: true },
    ],
    keyPlaceholder: 'gsk_...',
    keyUrl: 'https://console.groq.com/keys',
    description: 'Sub-second musical cleanup, chord detection, and rhythm quantization with a generous free API tier.',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    badge: '100+ Models · Free Options',
    supportsNativeAudio: false,
    defaultModel: 'openrouter/free',
    models: [
      { id: 'openrouter/free', label: 'OpenRouter Free Router (Auto Free Model)', freeTier: true },
      { id: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4 (via OpenRouter)' },
      { id: 'openai/gpt-4o-mini', label: 'GPT-4o Mini (via OpenRouter)' },
      { id: 'google/gemini-2.5-flash', label: 'Gemini 2.5 Flash (via OpenRouter)' },
    ],
    keyPlaceholder: 'sk-or-v1-...',
    keyUrl: 'https://openrouter.ai/keys',
    description: 'One key to access Gemini, Claude, GPT, DeepSeek, Llama, or type any OpenRouter model ID.',
  },
  {
    id: 'custom',
    name: 'Custom OpenAI-Compatible',
    badge: 'DeepSeek · Mistral · Together · xAI',
    supportsNativeAudio: false,
    defaultModel: 'deepseek-chat',
    models: [],
    keyPlaceholder: 'Your API key...',
    keyUrl: '',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    description: 'Connect any HTTPS OpenAI-compatible provider (DeepSeek, Mistral, xAI Grok, Together, Fireworks, etc.).',
  },
];

export const DEFAULT_AI_SETTINGS: AISettings = {
  activeProvider: 'gemini',
  keys: {},
  models: {
    gemini: 'gemini-2.5-flash',
    openai: 'gpt-4o-mini-audio-preview',
    anthropic: 'claude-sonnet-4-5',
    groq: 'llama-3.3-70b-versatile',
    openrouter: 'openrouter/free',
  },
  customBaseUrl: 'https://api.deepseek.com/v1',
  customModel: 'deepseek-chat',
  useNativeAudioWhenAvailable: true,
};

export interface CloudAIResult {
  title?: string;
  bpm?: number;
  keySignature?: KeySignature;
  timeSignature?: [number, number];
  summary?: string;
  chords?: ChordEvent[];
  notes?: NoteEvent[];
  providerLabel: string;
}

const ROOT_BASE_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

function parseChordRootPc(symbol: string): number {
  const m = symbol.trim().match(/^([A-Ga-g])([#b♯♭]?)/);
  if (!m) return 0;
  let pc = ROOT_BASE_PC[m[1].toUpperCase()] ?? 0;
  if (m[2] === '#' || m[2] === '♯') pc = (pc + 1) % 12;
  else if (m[2] === 'b' || m[2] === '♭') pc = (pc + 11) % 12;
  return pc;
}

function resolveKeySignature(tonicRaw: string, modeRaw?: string): KeySignature | undefined {
  const normalized = tonicRaw
    .trim()
    .replace(/♯/g, '#')
    .replace(/♭/g, 'b')
    .replace(/^([a-g])/, (c) => c.toUpperCase());
  const mode: 'major' | 'minor' = modeRaw?.toLowerCase() === 'minor' ? 'minor' : 'major';
  const exact = ALL_KEY_SIGNATURES.find((k) => k.tonic === normalized && k.mode === mode);
  if (exact) return exact;
  // Enharmonic fallback (e.g. A# -> Bb, D# major -> Eb major)
  const enharmonicMap: Record<string, string> = {
    'A#': 'Bb',
    'D#': mode === 'minor' ? 'D#' : 'Eb',
    'G#': mode === 'minor' ? 'G#' : 'Ab',
    'C#': mode === 'minor' ? 'C#' : 'Db',
    'Gb': mode === 'major' ? 'Gb' : 'F#',
  };
  const alt = enharmonicMap[normalized];
  return alt ? ALL_KEY_SIGNATURES.find((k) => k.tonic === alt && k.mode === mode) : undefined;
}

export function hasConfiguredKey(settings: AISettings, provider?: AIProviderId): boolean {
  const p = provider ?? settings.activeProvider;
  return Boolean(settings.keys[p]?.trim());
}

async function safeParseJson(resp: Response): Promise<Record<string, unknown>> {
  const text = await resp.text();
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`Server returned HTTP ${resp.status}: ${text.slice(0, 140) || resp.statusText}`);
  }
}

export async function testAIProviderConnection(settings: AISettings): Promise<{ ok: boolean; message: string }> {
  const provider = settings.activeProvider;
  const apiKey = settings.keys[provider]?.trim();
  if (!apiKey) return { ok: false, message: 'Enter an API key first.' };

  const providerInfo = AI_PROVIDERS.find((p) => p.id === provider) ?? AI_PROVIDERS[0];
  const model =
    provider === 'custom'
      ? settings.customModel.trim() || 'deepseek-chat'
      : settings.models[provider]?.trim() || providerInfo.defaultModel;

  const resp = await fetch('/api/ai/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({
      provider,
      apiKey,
      model,
      baseUrl: provider === 'custom' ? settings.customBaseUrl.trim() : undefined,
      mode: 'test',
    }),
  });

  const payload = await safeParseJson(resp);
  if (!resp.ok || !payload.ok) {
    return { ok: false, message: String(payload.error || `Connection failed (${resp.status})`) };
  }
  return { ok: true, message: `Connected to ${providerInfo.name} (${model})!` };
}

export async function runCloudAIAnalysis(params: {
  settings: AISettings;
  audioBuffer?: AudioBuffer | null;
  existingNotes: NoteEvent[];
  duration: number;
  sourceType: string;
  detectedBpm: number;
  detectedKey: string;
}): Promise<CloudAIResult> {
  const { settings, audioBuffer, existingNotes, duration, sourceType, detectedBpm, detectedKey } = params;
  const provider = settings.activeProvider;
  const apiKey = settings.keys[provider]?.trim();
  if (!apiKey) {
    throw new Error(`No API key saved for ${provider}. Open AI Models settings to add one.`);
  }

  const providerInfo = AI_PROVIDERS.find((p) => p.id === provider) ?? AI_PROVIDERS[0];
  const model =
    provider === 'custom'
      ? settings.customModel.trim() || 'deepseek-chat'
      : settings.models[provider]?.trim() || providerInfo.defaultModel;

  const modelSupportsAudio =
    provider === 'gemini' || (provider === 'openai' && model.toLowerCase().includes('audio'));
  const sendAudio = Boolean(audioBuffer && settings.useNativeAudioWhenAvailable && modelSupportsAudio);

  let audioBase64: string | undefined;
  if (sendAudio && audioBuffer) {
    audioBase64 = await encodeAudioForCloudAI(audioBuffer, 28);
  }

  const resp = await fetch('/api/ai/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(55_000),
    body: JSON.stringify({
      provider,
      apiKey,
      model,
      baseUrl: provider === 'custom' ? settings.customBaseUrl.trim() : undefined,
      mode: sendAudio ? 'transcribe-audio' : 'refine-notes',
      audioBase64,
      audioMimeType: 'audio/wav',
      duration,
      sourceType,
      existingNotes: existingNotes.slice(0, 260).map((n) => ({
        midi: n.midi,
        startTime: n.startTime,
        duration: n.duration,
        velocity: n.velocity,
      })),
      detectedBpm,
      detectedKey,
    }),
  });

  const payload = (await safeParseJson(resp)) as {
    ok?: boolean;
    error?: string;
    result?: {
      title?: string;
      bpm?: number;
      key?: { tonic?: string; mode?: string };
      timeSignature?: [number, number];
      summary?: string;
      chords?: { time: number; duration: number; symbol: string }[];
      notes?: {
        midi: number;
        startTime: number;
        duration: number;
        velocity?: number;
        voice?: string;
      }[];
    };
  };

  if (!resp.ok || !payload.ok || !payload.result) {
    throw new Error(payload.error || `AI request failed (${resp.status})`);
  }

  const r = payload.result;
  const parsedNotes: NoteEvent[] = Array.isArray(r.notes)
    ? r.notes
        .filter(
          (n) =>
            n &&
            typeof n === 'object' &&
            Number.isFinite(n.midi) &&
            Number.isFinite(n.startTime) &&
            Number.isFinite(n.duration)
        )
        .map((n, i) => ({
          id: `ai_${i}_${Math.round(n.startTime * 1000)}_${Math.round(n.midi)}`,
          midi: Math.max(21, Math.min(108, Math.round(n.midi))),
          startTime: Math.max(0, Number(n.startTime)),
          duration: Math.max(0.06, Number(n.duration)),
          velocity: Math.max(0.2, Math.min(1, Number.isFinite(n.velocity) ? Number(n.velocity) : 0.8)),
          confidence: 0.95,
          voice: (n.voice === 'bass' || n.voice === 'harmony' ? n.voice : 'melody') as
            | 'melody'
            | 'bass'
            | 'harmony',
        }))
        .sort((a, b) => a.startTime - b.startTime || a.midi - b.midi)
    : [];
  const cleanedNotes = parsedNotes.length > 0 ? parsedNotes : undefined;

  let keySignature: KeySignature | undefined;
  if (r.key && typeof r.key.tonic === 'string' && r.key.tonic.trim()) {
    keySignature = resolveKeySignature(r.key.tonic, r.key.mode) ?? detectKeySignature(cleanedNotes ?? existingNotes);
  }

  const parsedChords: ChordEvent[] = Array.isArray(r.chords)
    ? r.chords
        .filter(
          (c) =>
            c &&
            typeof c === 'object' &&
            typeof c.symbol === 'string' &&
            c.symbol.trim().length > 0 &&
            Number.isFinite(c.time)
        )
        .map((c) => {
          const sym = c.symbol.trim();
          return {
            time: Math.max(0, Number(c.time)),
            duration: Math.max(0.25, Number.isFinite(c.duration) ? Number(c.duration) : 2),
            symbol: sym,
            root: parseChordRootPc(sym),
          };
        })
    : [];
  const chords = parsedChords.length > 0 ? parsedChords : undefined;

  const bpm =
    typeof r.bpm === 'number' && Number.isFinite(r.bpm) && r.bpm >= 45 && r.bpm <= 220
      ? Math.round(r.bpm)
      : undefined;

  const validDens = new Set([2, 4, 8, 16]);
  const timeSignature: [number, number] | undefined =
    Array.isArray(r.timeSignature) &&
    r.timeSignature.length === 2 &&
    Number.isInteger(r.timeSignature[0]) &&
    r.timeSignature[0] >= 1 &&
    r.timeSignature[0] <= 12 &&
    validDens.has(r.timeSignature[1])
      ? [r.timeSignature[0], r.timeSignature[1]]
      : undefined;

  return {
    title: typeof r.title === 'string' && r.title.trim() ? r.title.trim() : undefined,
    bpm,
    keySignature,
    timeSignature,
    summary: typeof r.summary === 'string' ? r.summary.trim() : undefined,
    chords,
    notes: cleanedNotes,
    providerLabel: `${providerInfo.name} · ${model}`,
  };
}
