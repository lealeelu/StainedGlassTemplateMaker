import type { ModelInput } from '../model';
import { DEFAULT_SETTINGS, type GlassSettings } from '../settings';

/** Everything needed to reopen a project: the model files, how to read them, and the settings. */
export interface SavedProject {
  version: 1;
  name: string;
  /** ISO date and time. */
  savedAt: string;
  input: ModelInput;
  options: {
    unit: string;
    upAxis: 'Y' | 'Z';
    targetSizeMm?: number;
    flatnessToleranceMm: number;
  };
  settings: GlassSettings;
}

export interface SavedSummary {
  id: string;
  name: string;
  savedAt: string;
  /** Approximate size in the browser's storage (bytes). */
  bytes: number;
}

const PREFIX = 'sg-project-v1:';

/** A project name turned into a storage id, so saving under the same name replaces it. */
function idFor(name: string): string {
  return name.trim().toLowerCase();
}

export function listProjects(store: Storage): SavedSummary[] {
  const out: SavedSummary[] = [];
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (!key?.startsWith(PREFIX)) continue;
    const text = store.getItem(key) ?? '';
    try {
      const p = JSON.parse(text) as SavedProject;
      out.push({ id: key.slice(PREFIX.length), name: p.name, savedAt: p.savedAt, bytes: text.length * 2 });
    } catch {
      // Unreadable entry: skip it.
    }
  }
  return out.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

/** Saves (or replaces) a project. Throws a readable error if the browser's storage is full. */
export function saveProject(store: Storage, project: Omit<SavedProject, 'version' | 'savedAt'>, now = new Date()): SavedSummary {
  const name = project.name.trim();
  if (!name) throw new Error('Give the project a name first.');
  const full: SavedProject = { version: 1, savedAt: now.toISOString(), ...project, name };
  const text = JSON.stringify(full);
  try {
    store.setItem(PREFIX + idFor(name), text);
  } catch {
    const mb = (text.length * 2) / 1e6;
    throw new Error(
      `Not enough room in the browser's storage to save "${name}" (about ${mb.toFixed(1)} MB). Delete some saved projects and try again.`,
    );
  }
  return { id: idFor(name), name, savedAt: full.savedAt, bytes: text.length * 2 };
}

export function loadProject(store: Storage, id: string): SavedProject {
  const text = store.getItem(PREFIX + id);
  if (!text) throw new Error('That saved project is gone.');
  const p = JSON.parse(text) as SavedProject;
  if (p.version !== 1 || !p.input?.objText) throw new Error('That saved project could not be read.');
  // Settings added since it was saved get their defaults.
  return { ...p, settings: { ...DEFAULT_SETTINGS, ...p.settings } };
}

export function deleteProject(store: Storage, id: string): void {
  store.removeItem(PREFIX + id);
}

/** The saved project as a file's text, for backing up or moving to another computer. */
export function exportProject(store: Storage, id: string): { fileName: string; text: string } {
  const p = loadProject(store, id);
  const safe = p.name.replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '_') || 'project';
  return { fileName: `${safe}.sgproject.json`, text: JSON.stringify(p, null, 1) };
}

/** Reads an exported project file and saves it here. Returns its summary. */
export function importProject(store: Storage, text: string, rename?: string): SavedSummary {
  let p: SavedProject;
  try {
    p = JSON.parse(text) as SavedProject;
  } catch {
    throw new Error('That file is not a saved project (it is not JSON).');
  }
  if (p?.version !== 1 || typeof p.name !== 'string' || !p.input?.objText || !p.options || !p.settings) {
    throw new Error('That file is not a saved project from this tool.');
  }
  const { input, options, settings } = p;
  const name = rename?.trim() || p.name;
  return saveProject(store, { name, input, options, settings: { ...DEFAULT_SETTINGS, ...settings } }, new Date(p.savedAt || Date.now()));
}

/** The name inside an exported project file, or null if it isn't one. */
export function projectFileName(text: string): string | null {
  try {
    const p = JSON.parse(text) as Partial<SavedProject>;
    return p?.version === 1 && typeof p.name === 'string' ? p.name : null;
  } catch {
    return null;
  }
}

/** A name like "Bell (2)" that no saved project uses yet. */
export function freeName(store: Storage, name: string): string {
  const taken = new Set(listProjects(store).map((p) => p.name.toLowerCase()));
  for (let i = 2; ; i++) {
    const candidate = `${name} (${i})`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}
