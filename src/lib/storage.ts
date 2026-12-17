import type { AISettings, TranscriptionProject } from '../types/music';
import { DEFAULT_AI_SETTINGS } from './aiClient';

const PROJECTS_KEY = 'shirily_projects_v1';
const AI_SETTINGS_KEY = 'shirily_ai_settings_v1';

function isValidProject(p: unknown): p is TranscriptionProject {
  if (!p || typeof p !== 'object') return false;
  const obj = p as Record<string, unknown>;
  const ks = obj.keySignature as Record<string, unknown> | undefined;
  return (
    typeof obj.id === 'string' &&
    typeof obj.title === 'string' &&
    Array.isArray(obj.notes) &&
    typeof obj.bpm === 'number' &&
    Number.isFinite(obj.bpm) &&
    Boolean(ks && typeof ks.label === 'string' && typeof ks.tonic === 'string')
  );
}

/**
 * Local Browser Storage Adapter with schema validation & quota-aware eviction
 * (designed with async methods so swapping in Cloudflare D1 + R2 later is a drop-in change).
 */
export async function listSavedProjects(): Promise<TranscriptionProject[]> {
  try {
    const raw = localStorage.getItem(PROJECTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(isValidProject)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  } catch {
    return [];
  }
}

export async function saveProject(
  project: TranscriptionProject
): Promise<{ ok: boolean; projects: TranscriptionProject[]; error?: string }> {
  const list = await listSavedProjects();
  const idx = list.findIndex((p) => p.id === project.id);
  const updated: TranscriptionProject = { ...project, updatedAt: Date.now() };
  if (idx >= 0) {
    list[idx] = updated;
  } else {
    list.unshift(updated);
  }

  // Progressively trim oldest items if browser localStorage quota (~5MB) is tight
  const caps = [25, 15, 8, 3, 1];
  for (const cap of caps) {
    const trimmed = list.slice(0, cap);
    try {
      localStorage.setItem(PROJECTS_KEY, JSON.stringify(trimmed));
      return { ok: true, projects: trimmed };
    } catch {
      // Try smaller cap
    }
  }
  return {
    ok: false,
    projects: list,
    error: 'Browser storage is full—delete older items from Library or export your notes.',
  };
}

export async function deleteProject(id: string): Promise<TranscriptionProject[]> {
  const list = await listSavedProjects();
  const next = list.filter((p) => p.id !== id);
  try {
    localStorage.setItem(PROJECTS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

export function loadAISettings(): AISettings {
  try {
    const raw = localStorage.getItem(AI_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_AI_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AISettings>;
    return {
      ...DEFAULT_AI_SETTINGS,
      ...parsed,
      keys: { ...DEFAULT_AI_SETTINGS.keys, ...(parsed.keys ?? {}) },
      models: { ...DEFAULT_AI_SETTINGS.models, ...(parsed.models ?? {}) },
    };
  } catch {
    return { ...DEFAULT_AI_SETTINGS };
  }
}

export function saveAISettings(settings: AISettings): { ok: boolean; error?: string } {
  try {
    localStorage.setItem(AI_SETTINGS_KEY, JSON.stringify(settings));
    return { ok: true };
  } catch {
    return { ok: false, error: 'Could not save AI settings (browser storage unavailable or full).' };
  }
}
