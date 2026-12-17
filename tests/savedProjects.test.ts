import { describe, expect, it } from 'vitest';
import { deleteProject, exportProject, freeName, importProject, projectFileName, listProjects, loadProject, saveProject } from '../src/io/savedProjects';
import { DEFAULT_SETTINGS } from '../src/settings';

/** A minimal in-memory Storage, optionally with a size limit (in characters). */
function memoryStore(limit = Infinity): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => {
      const used = [...m.entries()].reduce((s, [kk, vv]) => s + (kk === k ? 0 : vv.length), 0);
      if (used + v.length > limit) throw new Error('QuotaExceededError');
      m.set(k, v);
    },
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
  };
}

const project = (name: string, foil = 1) => ({
  name,
  input: { objName: 'a.obj', objText: 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n' },
  options: { unit: 'mm', upAxis: 'Y' as const, flatnessToleranceMm: 0.5 },
  settings: { ...DEFAULT_SETTINGS, foilGapMm: foil },
});

describe('saved projects', () => {
  it('saves, lists newest first, loads and deletes', () => {
    const store = memoryStore();
    saveProject(store, project('Bell'), new Date('2026-01-01T10:00:00Z'));
    saveProject(store, project('Window'), new Date('2026-01-02T10:00:00Z'));
    expect(listProjects(store).map((p) => p.name)).toEqual(['Window', 'Bell']);
    const bell = loadProject(store, listProjects(store)[1]!.id);
    expect(bell.input.objName).toBe('a.obj');
    expect(bell.options.upAxis).toBe('Y');
    deleteProject(store, listProjects(store)[0]!.id);
    expect(listProjects(store).map((p) => p.name)).toEqual(['Bell']);
  });

  it('replaces a project saved under the same name', () => {
    const store = memoryStore();
    saveProject(store, project('Bell', 1));
    saveProject(store, project(' bell ', 1.5));
    expect(listProjects(store)).toHaveLength(1);
    expect(loadProject(store, 'bell').settings.foilGapMm).toBe(1.5);
  });

  it('fills in settings added after a project was saved', () => {
    const store = memoryStore();
    const old = project('Old') as { settings: Partial<typeof DEFAULT_SETTINGS> };
    delete old.settings.footThicknessMm;
    saveProject(store, old as ReturnType<typeof project>);
    expect(loadProject(store, 'old').settings.footThicknessMm).toBe(DEFAULT_SETTINGS.footThicknessMm);
  });

  it('explains when the browser storage is full, and needs a name', () => {
    expect(() => saveProject(memoryStore(100), project('Big'))).toThrow(/Not enough room/);
    expect(() => saveProject(memoryStore(), project('  '))).toThrow(/name/);
  });
});

describe('export and import', () => {
  it('round-trips a project through a file into another browser', () => {
    const here = memoryStore();
    saveProject(here, project('Bell', 1.3));
    const file = exportProject(here, 'bell');
    expect(file.fileName).toBe('Bell.sgproject.json');
    const there = memoryStore();
    const s = importProject(there, file.text);
    expect(s.name).toBe('Bell');
    expect(loadProject(there, s.id).settings.foilGapMm).toBe(1.3);
    expect(loadProject(there, s.id).input.objText).toBe(project('x').input.objText);
  });

  it('rejects files that are not saved projects', () => {
    expect(() => importProject(memoryStore(), 'not json')).toThrow(/not JSON/);
    expect(() => importProject(memoryStore(), '{"obj":"a.obj"}')).toThrow(/not a saved project/);
  });
});

describe('importing over a name in use', () => {
  it('finds the name in a file, suggests a free name, and imports under a new name', () => {
    const store = memoryStore();
    saveProject(store, project('Bell', 1));
    saveProject(store, project('Bell (2)', 1));
    const text = exportProject(store, 'bell').text;
    expect(projectFileName(text)).toBe('Bell');
    expect(projectFileName('nope')).toBeNull();
    expect(freeName(store, 'Bell')).toBe('Bell (3)');
    importProject(store, text, 'Bell (3)');
    expect(listProjects(store).map((p) => p.name).sort()).toEqual(['Bell', 'Bell (2)', 'Bell (3)']);
  });
});
