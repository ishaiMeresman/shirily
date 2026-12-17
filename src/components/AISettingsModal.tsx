import React, { useEffect, useState } from 'react';
import {
  X,
  KeyRound,
  Cpu,
  Eye,
  EyeOff,
  ExternalLink,
  CheckCircle2,
  ShieldCheck,
  AudioWaveform,
  Sparkles,
  Loader2,
  AlertCircle,
  Trash2,
} from 'lucide-react';
import type { AIProviderId, AISettings } from '../types/music';
import { AI_PROVIDERS, testAIProviderConnection } from '../lib/aiClient';

interface AISettingsModalProps {
  open: boolean;
  settings: AISettings;
  onSave: (next: AISettings) => void;
  onClose: () => void;
}

export const AISettingsModal: React.FC<AISettingsModalProps> = ({
  open,
  settings,
  onSave,
  onClose,
}) => {
  const [draft, setDraft] = useState<AISettings>(settings);
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  // Always re-sync draft & hide key whenever modal opens
  useEffect(() => {
    if (open) {
      setDraft(settings);
      setShowKey(false);
      setTestResult(null);
      setValidationError(null);
    }
  }, [open, settings]);

  // Close cleanly on Escape
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const activeInfo = AI_PROVIDERS.find((p) => p.id === draft.activeProvider) ?? AI_PROVIDERS[0];
  const currentKey = draft.keys[draft.activeProvider] ?? '';
  const currentModel =
    draft.activeProvider === 'custom'
      ? draft.customModel
      : draft.models[draft.activeProvider] ?? activeInfo.defaultModel;

  const setProvider = (id: AIProviderId) => {
    setDraft((prev) => ({ ...prev, activeProvider: id }));
    setShowKey(false);
    setTestResult(null);
    setValidationError(null);
  };

  const setKey = (val: string) => {
    setDraft((prev) => ({
      ...prev,
      keys: { ...prev.keys, [prev.activeProvider]: val },
    }));
    setTestResult(null);
  };

  const setModel = (val: string) => {
    if (draft.activeProvider === 'custom') {
      setDraft((prev) => ({ ...prev, customModel: val }));
    } else {
      setDraft((prev) => ({
        ...prev,
        models: { ...prev.models, [prev.activeProvider]: val },
      }));
    }
    setTestResult(null);
  };

  const validateDraft = (): string | null => {
    if (draft.activeProvider === 'custom' && draft.keys.custom?.trim()) {
      try {
        const u = new URL(draft.customBaseUrl.trim());
        if (u.protocol !== 'https:') return 'Custom Base URL must start with https://';
      } catch {
        return 'Please enter a valid HTTPS Base URL for Custom provider.';
      }
    }
    return null;
  };

  const handleTest = async () => {
    const err = validateDraft();
    if (err) {
      setValidationError(err);
      return;
    }
    setValidationError(null);
    setTesting(true);
    setTestResult(null);
    try {
      const res = await testAIProviderConnection(draft);
      setTestResult(res);
    } catch (e) {
      setTestResult({ ok: false, message: e instanceof Error ? e.message : 'Test failed' });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = () => {
    const err = validateDraft();
    if (err) {
      setValidationError(err);
      return;
    }
    onSave(draft);
    onClose();
  };

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="no-print fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-4"
    >
      <div className="relative flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl sm:rounded-3xl border border-zinc-800 bg-[#12151e] shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400">
              <Sparkles className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-semibold text-white">AI Models &amp; API Keys</h2>
              <p className="text-xs text-zinc-400">Free on-device AI built in · Optional BYOK cloud AI enhancement</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl p-2 text-zinc-400 hover:bg-zinc-800 hover:text-white"
            aria-label="Close AI settings"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="overflow-y-auto p-5 space-y-5">
          <div className="rounded-2xl border border-emerald-500/25 bg-emerald-500/10 p-4">
            <div className="flex items-start gap-3">
              <Cpu className="h-5 w-5 text-emerald-400 shrink-0 mt-0.5" />
              <div className="text-xs sm:text-sm">
                <div className="font-semibold text-emerald-200 flex items-center gap-2">
                  Built-in Free On-Device AI (No API Key Needed)
                  <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                    ALWAYS FREE
                  </span>
                </div>
                <p className="mt-1 text-emerald-100/75 leading-relaxed">
                  <strong>Spotify Basic Pitch Neural Network</strong> (polyphonic songs &amp; instruments) and{' '}
                  <strong>Enhanced Smart Hum Tracker</strong> (humming &amp; singing) run 100% locally in your browser.
                  Add a cloud key below whenever you want AI audio listening, pro rhythm quantization, or chord arrangement.
                </p>
              </div>
            </div>
          </div>

          <div>
            <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Bring Your Own AI Key (Optional Cloud AI)
            </label>
            <div className="mt-2.5 grid grid-cols-2 sm:grid-cols-3 gap-2">
              {AI_PROVIDERS.map((p) => {
                const selected = draft.activeProvider === p.id;
                const configured = Boolean(draft.keys[p.id]?.trim());
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setProvider(p.id)}
                    className={`flex flex-col items-start rounded-xl border p-3 text-left transition ${
                      selected
                        ? 'border-amber-400/70 bg-amber-500/10 text-white'
                        : 'border-zinc-800 bg-zinc-900/70 text-zinc-300 hover:border-zinc-700'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-1">
                      <span className="text-xs sm:text-sm font-semibold truncate">{p.name}</span>
                      {configured && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />}
                    </div>
                    <span className="mt-1 text-[10px] text-zinc-400 line-clamp-1">{p.badge}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="rounded-2xl border border-zinc-800 bg-[#0d1017] p-4 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold text-white">{activeInfo.name}</h3>
                  {activeInfo.supportsNativeAudio && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                      <AudioWaveform className="h-3 w-3" />
                      Audio Listening
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs text-zinc-400 leading-relaxed">{activeInfo.description}</p>
              </div>
              {activeInfo.keyUrl && (
                <a
                  href={activeInfo.keyUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-amber-300 hover:bg-zinc-700"
                >
                  Get Key <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-medium text-zinc-300">API Key</label>
                {currentKey && (
                  <button
                    type="button"
                    onClick={() => setKey('')}
                    className="inline-flex items-center gap-1 text-[11px] text-zinc-500 hover:text-rose-400"
                  >
                    <Trash2 className="h-3 w-3" /> Clear Key
                  </button>
                )}
              </div>
              <div className="relative">
                <KeyRound className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-zinc-500" />
                <input
                  type={showKey ? 'text' : 'password'}
                  value={currentKey}
                  onChange={(e) => setKey(e.target.value)}
                  placeholder={activeInfo.keyPlaceholder}
                  autoComplete="off"
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                  className="w-full rounded-xl border border-zinc-700/90 bg-zinc-900 py-2.5 pl-9 pr-10 text-sm font-mono-tech text-white placeholder:text-zinc-600 focus:border-amber-400 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1 text-zinc-400 hover:text-zinc-200"
                  aria-label={showKey ? 'Hide key' : 'Show key'}
                >
                  {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {draft.activeProvider === 'custom' ? (
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1.5">Base URL (HTTPS)</label>
                  <input
                    type="url"
                    value={draft.customBaseUrl}
                    onChange={(e) => setDraft((prev) => ({ ...prev, customBaseUrl: e.target.value }))}
                    placeholder="https://api.deepseek.com/v1"
                    spellCheck={false}
                    autoCapitalize="none"
                    autoCorrect="off"
                    className="w-full rounded-xl border border-zinc-700/90 bg-zinc-900 px-3 py-2 text-sm font-mono-tech text-white focus:border-amber-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1.5">Model ID</label>
                  <input
                    type="text"
                    value={draft.customModel}
                    onChange={(e) => setModel(e.target.value)}
                    placeholder="deepseek-chat"
                    spellCheck={false}
                    autoCapitalize="none"
                    autoCorrect="off"
                    className="w-full rounded-xl border border-zinc-700/90 bg-zinc-900 px-3 py-2 text-sm font-mono-tech text-white focus:border-amber-400 focus:outline-none"
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <label className="block text-xs font-medium text-zinc-300">Model</label>
                <select
                  value={activeInfo.models.some((m) => m.id === currentModel) ? currentModel : '__custom__'}
                  onChange={(e) => {
                    if (e.target.value !== '__custom__') setModel(e.target.value);
                  }}
                  className="w-full rounded-xl border border-zinc-700/90 bg-zinc-900 px-3 py-2.5 text-sm text-white focus:border-amber-400 focus:outline-none"
                >
                  {activeInfo.models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                  {draft.activeProvider === 'openrouter' && (
                    <option value="__custom__">Custom OpenRouter Model ID…</option>
                  )}
                </select>
                {draft.activeProvider === 'openrouter' && (
                  <input
                    type="text"
                    value={currentModel}
                    onChange={(e) => setModel(e.target.value)}
                    placeholder="e.g. openrouter/free or deepseek/deepseek-r1:free"
                    spellCheck={false}
                    autoCapitalize="none"
                    autoCorrect="off"
                    className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs font-mono-tech text-zinc-200 focus:border-amber-400 focus:outline-none"
                  />
                )}
              </div>
            )}

            {activeInfo.supportsNativeAudio && (
              <label className="flex items-center justify-between gap-3 rounded-xl bg-zinc-900/70 px-3.5 py-2.5 cursor-pointer">
                <div>
                  <div className="text-xs font-medium text-zinc-200">Send Audio Directly to AI</div>
                  <div className="text-[11px] text-zinc-500">
                    Lets {activeInfo.name} listen directly to your recording (up to 28s WAV) for richer transcription.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={draft.useNativeAudioWhenAvailable}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, useNativeAudioWhenAvailable: e.target.checked }))
                  }
                  className="h-4 w-4 rounded accent-amber-400"
                />
              </label>
            )}

            {/* Connection Test Button + Feedback */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                disabled={testing || !currentKey.trim()}
                onClick={handleTest}
                className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-45"
              >
                {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {testing ? 'Testing key…' : 'Test Connection'}
              </button>

              {testResult && (
                <span
                  className={`inline-flex items-center gap-1.5 text-xs ${
                    testResult.ok ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  {testResult.ok ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span className="truncate max-w-[320px]">{testResult.message}</span>
                </span>
              )}
            </div>

            {validationError && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                {validationError}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 text-[11px] text-zinc-500">
            <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0" />
            <span>
              Your API keys stay in your browser&apos;s local storage and are forwarded strictly per-request over HTTPS—never logged or saved on any server.
            </span>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-zinc-800 bg-[#0e1118] px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl px-4 py-2 text-sm font-medium text-zinc-400 hover:text-zinc-200"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="rounded-xl bg-amber-400 px-5 py-2 text-sm font-semibold text-zinc-950 hover:bg-amber-300 transition"
          >
            Save Settings
          </button>
        </div>
      </div>
    </div>
  );
};
