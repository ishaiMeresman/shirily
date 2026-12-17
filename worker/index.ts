interface AnalyzeRequestBody {
  provider: 'gemini' | 'openai' | 'anthropic' | 'groq' | 'openrouter' | 'custom';
  apiKey: string;
  model: string;
  baseUrl?: string;
  mode: 'transcribe-audio' | 'refine-notes' | 'test';
  audioBase64?: string;
  audioMimeType?: string;
  duration?: number;
  sourceType?: string;
  existingNotes?: {
    midi: number;
    startTime: number;
    duration: number;
    velocity: number;
  }[];
  detectedBpm?: number;
  detectedKey?: string;
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const MAX_REQ_BYTES = 2_500_000;
const MAX_UPSTREAM_JSON_BYTES = 1_500_000;
const MAX_UPSTREAM_ERR_BYTES = 4_096;
const SAFE_MODEL_RE = /^[a-zA-Z0-9._:/-]{1,120}$/;

const SYSTEM_PROMPT = `You are Shirily AI, an expert music transcriber, arranger, and music theorist.
Return ONLY valid raw JSON (no markdown fences, no commentary) matching this exact schema:
{
  "title": "Short creative song/melody title (2-4 words)",
  "bpm": 112,
  "key": { "tonic": "C", "mode": "major" },
  "timeSignature": [4, 4],
  "summary": "1-2 concise sentences describing the melody, harmony, mood, or musical style.",
  "chords": [
    { "time": 0.0, "duration": 2.0, "symbol": "C" }
  ],
  "notes": [
    { "midi": 60, "startTime": 0.0, "duration": 0.5, "velocity": 0.85, "voice": "melody" }
  ]
}
Rules:
- midi must be integer 21..108 (60 = middle C / C4).
- startTime and duration are in seconds (>= 0.06s), velocity 0.2..1.0.
- voice is "melody", "bass", or "harmony".
- Keep rhythms musical and quantized cleanly to the song's groove, removing stray noise/overtones while preserving every genuine note.
- Always provide musical chords matching the notes and key.`;

function baseHeaders(origin?: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    Vary: 'Origin',
  };
  if (origin) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type';
  }
  return headers;
}

function jsonResponse(data: unknown, status = 200, origin?: string | null): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: baseHeaders(origin),
  });
}

function scrubSecrets(msg: string, apiKey?: string): string {
  let clean = msg.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]');
  if (apiKey && apiKey.length >= 6) {
    clean = clean.split(apiKey).join('[REDACTED]');
  }
  return clean.slice(0, 260);
}

/** Bounded streaming reader preventing 128 MB Worker isolate OOM */
async function readTextWithLimit(
  stream: ReadableStream<Uint8Array> | null,
  maxBytes: number,
  tooLargeStatus: number
): Promise<string> {
  if (!stream) return '';
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new HttpError(tooLargeStatus, `Payload exceeded maximum size (${Math.round(maxBytes / 1024)} KB).`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(merged);
}

function extractUpstreamErrorMessage(raw: string, status: number, provider: string, apiKey: string): HttpError {
  let msg = '';
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string } | string; message?: string };
    if (typeof parsed.error === 'string') msg = parsed.error;
    else if (parsed.error && typeof parsed.error.message === 'string') msg = parsed.error.message;
    else if (typeof parsed.message === 'string') msg = parsed.message;
  } catch {
    msg = raw.slice(0, 200);
  }
  const safeMsg = scrubSecrets(msg || `HTTP ${status}`, apiKey);
  const mappedStatus =
    status === 401 || status === 403
      ? 401
      : status === 429
      ? 429
      : status === 400
      ? 400
      : 502;
  return new HttpError(mappedStatus, `${provider.toUpperCase()} error (${status}): ${safeMsg}`);
}

function extractJsonObject(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start !== -1 && end > start) {
      parsed = JSON.parse(candidate.slice(start, end + 1));
    } else {
      throw new HttpError(502, 'AI model returned non-JSON output.');
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(502, 'AI model returned an unexpected JSON shape.');
  }
  return parsed as Record<string, unknown>;
}

function buildUserPrompt(body: AnalyzeRequestBody): string {
  const safeNotes = Array.isArray(body.existingNotes) ? body.existingNotes : [];
  const notesPreview = safeNotes
    .filter(
      (n) =>
        n &&
        typeof n === 'object' &&
        Number.isFinite(n.midi) &&
        Number.isFinite(n.startTime) &&
        Number.isFinite(n.duration)
    )
    .slice(0, 260)
    .map((n) => ({
      m: Math.round(n.midi),
      t: Number(n.startTime.toFixed(3)),
      d: Number(n.duration.toFixed(3)),
      v: Number((Number.isFinite(n.velocity) ? n.velocity : 0.8).toFixed(2)),
    }));

  const durText = Number.isFinite(body.duration) ? (body.duration as number).toFixed(1) : '0.0';

  if (body.mode === 'transcribe-audio' && body.audioBase64) {
    return `Listen carefully to the attached ${body.sourceType ?? 'audio'} recording (duration ~${durText}s).
${
  notesPreview.length > 0
    ? `Here are initial draft notes detected locally (m=midi, t=startSec, d=durSec, v=vel; estimated BPM=${
        body.detectedBpm ?? 112
      }, key=${body.detectedKey ?? 'unknown'}) that you can verify, correct, and enrich by listening to the audio:\n${JSON.stringify(
        notesPreview
      )}`
    : 'Transcribe all clear musical notes accurately from the audio.'
}
Return the cleaned, musically accurate notes, key, BPM, chords, and summary as strict JSON.`;
  }

  return `Refine and arrange this music transcription from a ${body.sourceType ?? 'recording'} (duration ${durText}s, initial BPM=${
    body.detectedBpm ?? 112
  }, initial key=${body.detectedKey ?? 'C Major'}).
Here are the extracted raw notes (m=MIDI pitch, t=start seconds, d=duration seconds, v=velocity):
${JSON.stringify(notesPreview)}

Clean up octave glitches, harmonic artifacts, and timing jitter; quantize naturally to the musical groove; label voices ("melody"/"bass"/"harmony"); determine accurate key, BPM, and chord symbols; and return strict JSON.`;
}

function isPrivateIPv4(host: string): boolean {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number);
  if ([a, b, c, d].some((n) => n < 0 || n > 255)) return true;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

/** Strict SSRF-hardened validator for custom OpenAI-compatible Base URLs */
function validateCustomUrl(urlStr: string): string {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new HttpError(400, 'Invalid custom Base URL.');
  }
  if (parsed.protocol !== 'https:') {
    throw new HttpError(400, 'Custom Base URL must use https://');
  }
  if (parsed.username || parsed.password) {
    throw new HttpError(400, 'Credentials in custom Base URL are not allowed.');
  }
  if (parsed.port && parsed.port !== '443') {
    throw new HttpError(400, 'Custom Base URL must use default HTTPS port 443.');
  }
  if (parsed.search || parsed.hash) {
    throw new HttpError(400, 'Custom Base URL must not include query parameters or fragments.');
  }

  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (
    !host ||
    host.includes(':') || // Block IPv6 literals ([::1], [::ffff:127.0.0.1], [fe80::], etc.)
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.internal') ||
    host.endsWith('.local') ||
    host.endsWith('.arpa') ||
    isPrivateIPv4(host)
  ) {
    throw new HttpError(400, 'Private or local network URLs are not allowed.');
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `https://${host}${cleanPath}`;
}

async function fetchUpstream(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  provider: string,
  apiKey: string
): Promise<string> {
  let resp: Response;
  try {
    resp = await fetch(url, {
      ...init,
      redirect: 'error', // Prevents 302 SSRF bypass!
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      throw new HttpError(504, `${provider.toUpperCase()} request timed out. Please retry.`);
    }
    throw new HttpError(502, `${provider.toUpperCase()} connection failed.`);
  }

  if (!resp.ok) {
    const errText = await readTextWithLimit(resp.body, MAX_UPSTREAM_ERR_BYTES, 502).catch(() => '');
    throw extractUpstreamErrorMessage(errText, resp.status, provider, apiKey);
  }

  return readTextWithLimit(resp.body, MAX_UPSTREAM_JSON_BYTES, 502);
}

async function callGemini(body: AnalyzeRequestBody, prompt: string, timeoutMs: number): Promise<string> {
  const model = encodeURIComponent(body.model || 'gemini-2.5-flash');
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

  const parts: Record<string, unknown>[] = [];
  if (body.mode === 'transcribe-audio' && body.audioBase64) {
    parts.push({
      inline_data: {
        mime_type: body.audioMimeType || 'audio/wav',
        data: body.audioBase64,
      },
    });
  }
  parts.push({ text: prompt });

  const raw = await fetchUpstream(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': body.apiKey,
      },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [{ role: 'user', parts }],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: body.mode === 'test' ? 64 : 8192,
          responseMimeType: 'application/json',
        },
      }),
    },
    timeoutMs,
    'gemini',
    body.apiKey
  );

  const data = JSON.parse(raw) as {
    candidates?: { finishReason?: string; content?: { parts?: { text?: string }[] } }[];
  };
  const cand = data.candidates?.[0];
  if (cand?.finishReason === 'MAX_TOKENS') {
    throw new HttpError(502, 'Gemini output was truncated by token limit. Try a shorter clip.');
  }
  const text = cand?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  if (!text) throw new HttpError(502, 'Gemini returned an empty response.');
  return text;
}

async function callAnthropic(body: AnalyzeRequestBody, prompt: string, timeoutMs: number): Promise<string> {
  const raw = await fetchUpstream(
    'https://api.anthropic.com/v1/messages',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': body.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: body.model || 'claude-sonnet-4-5',
        max_tokens: body.mode === 'test' ? 64 : 8192,
        temperature: 0.2,
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: prompt }],
      }),
    },
    timeoutMs,
    'anthropic',
    body.apiKey
  );

  const data = JSON.parse(raw) as {
    stop_reason?: string;
    content?: { type: string; text?: string }[];
  };
  if (data.stop_reason === 'max_tokens') {
    throw new HttpError(502, 'Claude output was truncated by token limit. Try a shorter clip.');
  }
  const text = data.content?.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('') ?? '';
  if (!text) throw new HttpError(502, 'Anthropic returned an empty response.');
  return text;
}

async function callOpenAICompatible(
  body: AnalyzeRequestBody,
  prompt: string,
  endpointUrl: string,
  timeoutMs: number,
  extraHeaders?: Record<string, string>
): Promise<string> {
  const model = body.model || 'gpt-4o-mini';
  const modelIsAudio = model.toLowerCase().includes('audio');
  const sendAudioInput =
    body.provider === 'openai' &&
    body.mode === 'transcribe-audio' &&
    Boolean(body.audioBase64) &&
    modelIsAudio;

  const userContent = sendAudioInput
    ? [
        { type: 'text', text: prompt },
        {
          type: 'input_audio',
          input_audio: {
            data: body.audioBase64,
            format: 'wav',
          },
        },
      ]
    : prompt;

  const payload: Record<string, unknown> = {
    model,
    temperature: 0.2,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userContent },
    ],
  };

  if (body.mode === 'test') {
    payload.max_tokens = 64;
  }

  // Never send response_format: json_object to OpenAI audio models (they reject it with 400!)
  if (!modelIsAudio && (body.provider === 'openai' || body.provider === 'groq')) {
    payload.response_format = { type: 'json_object' };
  }

  const raw = await fetchUpstream(
    endpointUrl,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${body.apiKey}`,
        ...extraHeaders,
      },
      body: JSON.stringify(payload),
    },
    timeoutMs,
    body.provider,
    body.apiKey
  );

  const data = JSON.parse(raw) as {
    choices?: { finish_reason?: string; message?: { content?: string } }[];
  };
  const choice = data.choices?.[0];
  if (choice?.finish_reason === 'length') {
    throw new HttpError(502, `${body.provider.toUpperCase()} output was truncated. Try a shorter clip.`);
  }
  const text = choice?.message?.content ?? '';
  if (!text) throw new HttpError(502, `${body.provider.toUpperCase()} returned an empty response.`);
  return text;
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');
    const isSameOrigin = !origin || origin === url.origin;

    if (url.pathname === '/api/health') {
      return jsonResponse({
        ok: true,
        service: 'shirily',
        version: '1.1.0',
        timestamp: new Date().toISOString(),
        cloudReady: { db: 'planned-d1', storage: 'planned-r2' },
      });
    }

    if (url.pathname === '/api/ai/analyze') {
      if (!isSameOrigin) {
        return jsonResponse({ error: 'Cross-origin requests are not allowed.' }, 403);
      }
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: baseHeaders(origin) });
      }
      if (request.method !== 'POST') {
        return jsonResponse({ error: 'Method not allowed' }, 405, origin);
      }

      const contentType = request.headers.get('content-type')?.toLowerCase() ?? '';
      if (!contentType.includes('application/json')) {
        return jsonResponse({ error: 'Content-Type must be application/json.' }, 415, origin);
      }

      const contentLength = Number(request.headers.get('content-length') ?? 0);
      if (Number.isFinite(contentLength) && contentLength > MAX_REQ_BYTES) {
        return jsonResponse({ error: 'Request payload is too large (max 2.5 MB).' }, 413, origin);
      }

      const startedAt = Date.now();
      let providerForLog = 'unknown';
      let modeForLog = 'unknown';

      try {
        const rawBody = await readTextWithLimit(request.body, MAX_REQ_BYTES, 413);
        let body: AnalyzeRequestBody;
        try {
          body = JSON.parse(rawBody) as AnalyzeRequestBody;
        } catch {
          throw new HttpError(400, 'Invalid JSON request body.');
        }

        providerForLog = String(body.provider ?? 'unknown');
        modeForLog = String(body.mode ?? 'unknown');

        if (!body.apiKey || typeof body.apiKey !== 'string' || body.apiKey.trim().length < 5) {
          throw new HttpError(400, 'Please provide a valid API key.');
        }
        body.apiKey = body.apiKey.trim();

        if (!body.model || typeof body.model !== 'string' || !SAFE_MODEL_RE.test(body.model.trim())) {
          throw new HttpError(400, 'Please specify a valid model identifier.');
        }
        body.model = body.model.trim();

        if (body.audioBase64 && body.audioBase64.length > 1_800_000) {
          throw new HttpError(413, 'Audio attachment too large (max ~28s compressed WAV).');
        }

        const prompt =
          body.mode === 'test'
            ? 'Reply with strictly this JSON object: {"ok":true,"title":"Connection Verified","summary":"API key works!"}'
            : buildUserPrompt(body);

        const timeoutMs = body.mode === 'test' ? 15_000 : body.mode === 'transcribe-audio' ? 45_000 : 28_000;
        let rawText = '';

        switch (body.provider) {
          case 'gemini':
            rawText = await callGemini(body, prompt, timeoutMs);
            break;
          case 'anthropic':
            rawText = await callAnthropic(body, prompt, timeoutMs);
            break;
          case 'openai':
            rawText = await callOpenAICompatible(
              body,
              prompt,
              'https://api.openai.com/v1/chat/completions',
              timeoutMs
            );
            break;
          case 'groq':
            rawText = await callOpenAICompatible(
              body,
              prompt,
              'https://api.groq.com/openai/v1/chat/completions',
              timeoutMs
            );
            break;
          case 'openrouter':
            rawText = await callOpenAICompatible(
              body,
              prompt,
              'https://openrouter.ai/api/v1/chat/completions',
              timeoutMs,
              { 'HTTP-Referer': url.origin, 'X-Title': 'Shirily' }
            );
            break;
          case 'custom': {
            if (!body.baseUrl || typeof body.baseUrl !== 'string') {
              throw new HttpError(400, 'Custom provider requires an HTTPS Base URL.');
            }
            const cleanBase = validateCustomUrl(body.baseUrl);
            const endpoint = cleanBase.endsWith('/chat/completions')
              ? cleanBase
              : `${cleanBase}/chat/completions`;
            rawText = await callOpenAICompatible(body, prompt, endpoint, timeoutMs);
            break;
          }
          default:
            throw new HttpError(400, 'Unsupported AI provider.');
        }

        const parsed = extractJsonObject(rawText);
        console.log(
          JSON.stringify({
            event: 'ai_analyze_ok',
            provider: providerForLog,
            mode: modeForLog,
            durationMs: Date.now() - startedAt,
          })
        );
        return jsonResponse({ ok: true, result: parsed }, 200, origin);
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 502;
        const message = err instanceof Error ? err.message : 'AI analysis failed.';
        console.error(
          JSON.stringify({
            event: 'ai_analyze_error',
            provider: providerForLog,
            mode: modeForLog,
            status,
            durationMs: Date.now() - startedAt,
            message: scrubSecrets(message),
          })
        );
        return jsonResponse({ error: message }, status, origin);
      }
    }

    if (url.pathname.startsWith('/api/')) {
      return jsonResponse({ error: 'Not found' }, 404);
    }

    // Serve SPA & Basic Pitch model static assets via edge-cached GitHub Pages origin
    // (When deployed via `wrangler deploy`, Workers Static Assets intercepts non-/api/* automatically.)
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405 });
    }

    const STATIC_ORIGIN = 'https://ishaimeresman.github.io/shirily';
    const cleanPath = url.pathname === '/' ? '/index.html' : url.pathname;
    const targetUrl = `${STATIC_ORIGIN}${cleanPath}`;
    let upstream = await fetch(targetUrl, {
      method: request.method,
      cf: { cacheEverything: true, cacheTtl: cleanPath.startsWith('/assets/') || cleanPath.startsWith('/models/') ? 86400 : 300 },
    } as RequestInit);

    // SPA fallback for client routes without file extensions
    if (upstream.status === 404 && !cleanPath.includes('.')) {
      upstream = await fetch(`${STATIC_ORIGIN}/index.html`, {
        method: request.method,
        cf: { cacheEverything: true, cacheTtl: 300 },
      } as RequestInit);
    }

    const headers = new Headers(upstream.headers);
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (cleanPath.startsWith('/assets/') || cleanPath.startsWith('/models/')) {
      headers.set('Cache-Control', 'public, max-age=86400');
    } else {
      headers.set('Cache-Control', 'public, max-age=180');
    }

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers,
    });
  },
} satisfies ExportedHandler<Env>;
