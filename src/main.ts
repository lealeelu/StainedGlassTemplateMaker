import type { ManifoldToplevel } from 'manifold-3d';
import { cutListCsv, round } from './bom/cutList';
import { loadManifold } from './geom/manifold';
import { filesFromDrop, pickFiles } from './io/files';
import { parseProject } from './io/project';
import { DEFAULT_UNIT, UNITS, formatMm, isLengthUnit, type LengthUnit } from './io/units';
import type { ModelCheck } from './mesh/checks';
import { buildModel, type Model, type ModelInput } from './model';
import type { Mold } from './mold/mesh';
import { zip } from './io/zip';
import { showDialog } from './ui/dialog';
import { deleteProject, exportProject, freeName, importProject, listProjects, loadProject, projectFileName, saveProject } from './io/savedProjects';
import { toBinaryStl } from './mold/stl';
import { hex } from './pattern/drawing';
import { buildPatternPdf, displayName } from './pattern/pdf';
import { drawingToSvg } from './pattern/svg';
import { bestGeometry, tile } from './pattern/tile';
import { buildMold, buildProject, patternDocument, type GlassProject } from './project';
import { DEFAULT_SETTINGS, MIN_PRINTABLE_RIB_MM, PAPER, ribWidth, type GlassSettings } from './settings';
import { MoldViewer } from './viewer/moldViewer';
import { Viewer } from './viewer/viewer';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const dropZone = $('drop-zone');
const errorBox = $('error');
const unitSelect = $<HTMLSelectElement>('unit');
const upAxisSelect = $<HTMLSelectElement>('up-axis');
const targetSizeInput = $<HTMLInputElement>('target-size');
const flatTolInput = $<HTMLInputElement>('flat-tol');
const bedInput = $<HTMLInputElement>('bed-size');

for (const [key, u] of Object.entries(UNITS)) unitSelect.add(new Option(u.label, key));
unitSelect.value = DEFAULT_UNIT;
const paperSelect = document.querySelector<HTMLSelectElement>('[data-setting="paper"]')!;
{
  // Common sizes first, then the rest (large sizes are for plotters and print shops).
  const group = (label: string, common: boolean) => {
    const g = document.createElement('optgroup');
    g.label = label;
    for (const [key, p] of Object.entries(PAPER)) if (!!p.common === common) g.append(new Option(p.label, key));
    paperSelect.append(g);
  };
  group('Most common', true);
  group('More sizes', false);
}

const viewer = new Viewer($('viewport'));
let moldViewer: MoldViewer | null = null; // created when the Mold tab is first shown

// ---------------------------------------------------------------- state

const SETTINGS_KEY = 'sg-settings-v1';
let settings: GlassSettings = loadSettings();
let input: ModelInput | null = null;
let model: Model | null = null;
let project: GlassProject | null = null;
let mold: Mold | Error | null = null;
/** Frame the next mold shown (a new model, or a new size), instead of keeping the current view. */
let reframeMold = true;
let activeTab = 'model';
let activeCheck: string | null = null;
const wasmReady: Promise<ManifoldToplevel> = loadManifold();

function loadSettings(): GlassSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}');
    return { ...DEFAULT_SETTINGS, ...saved };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings(): void {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

// ---------------------------------------------------------------- settings form

const settingInputs = document.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-setting]');

function showSettings(): void {
  for (const el of settingInputs) {
    const key = el.dataset.setting as keyof GlassSettings;
    const value = settings[key];
    if (el instanceof HTMLInputElement && el.type === 'checkbox') el.checked = Boolean(value);
    else el.value = String(value);
  }
  bedInput.value = String(settings.bedMm[0]);
  const rib = ribWidth(settings);
  const ribText = $('rib-width');
  ribText.textContent = `Ribs come out ${round(rib, 2)} mm wide (foil gap minus clearance on both sides).`;
  ribText.style.color = rib < MIN_PRINTABLE_RIB_MM ? 'var(--warn)' : '';
}

for (const el of settingInputs) {
  el.addEventListener('change', () => {
    const key = el.dataset.setting as keyof GlassSettings;
    let value: unknown;
    if (el instanceof HTMLInputElement && el.type === 'checkbox') value = el.checked;
    else if (el instanceof HTMLInputElement && el.type === 'number') {
      const n = parseFloat(el.value);
      if (!Number.isFinite(n)) return showSettings();
      value = n;
    } else value = el.value;
    settings = { ...settings, [key]: value };
    saveSettings();
    showSettings();
    void rebuild(false);
  });
}

bedInput.addEventListener('change', () => {
  const n = parseFloat(bedInput.value);
  if (Number.isFinite(n) && n >= 50) settings = { ...settings, bedMm: [n, n, Math.max(n, settings.bedMm[2])] };
  saveSettings();
  showSettings();
  void rebuild(false);
});

$('reset-settings').addEventListener('click', () => {
  settings = { ...DEFAULT_SETTINGS };
  saveSettings();
  showSettings();
  void rebuild(false);
});

showSettings();

// ---------------------------------------------------------------- loading

function showError(message: string | null): void {
  errorBox.textContent = message ?? '';
  errorBox.hidden = !message;
}

function modelOptions() {
  const unit: LengthUnit = isLengthUnit(unitSelect.value) ? unitSelect.value : DEFAULT_UNIT;
  const target = parseFloat(targetSizeInput.value);
  const tol = parseFloat(flatTolInput.value);
  return {
    unit,
    upAxis: upAxisSelect.value === 'Z' ? ('Z' as const) : ('Y' as const),
    targetSizeMm: Number.isFinite(target) && target > 0 ? target : undefined,
    flatnessToleranceMm: Number.isFinite(tol) && tol >= 0 ? tol : 0.5,
  };
}

/** Rebuilds the model and everything made from it. */
async function rebuild(reframe: boolean): Promise<void> {
  if (!input) return;
  try {
    model = buildModel(input, modelOptions());
    project = buildProject(await wasmReady, model, settings);
  } catch (e) {
    showError(`Could not read the model: ${(e as Error).message}`);
    return;
  }
  mold = null;
  if (reframe) reframeMold = true;
  activeCheck = null;
  viewer.setModel(model, !reframe);
  $('empty-state').hidden = true;
  $('model-ui').hidden = false;
  $('tabs').hidden = false;
  renderSidebar(project);
  renderTab();
  renderProjectBar();
}

async function load(newInput: ModelInput): Promise<void> {
  showError(null);
  current = null; // a new model, not saved yet
  input = newInput;
  const p = newInput.project;
  if (p) {
    flatTolInput.value = String(p.settings.flatness_tolerance_mm);
    // The add-on's settings are starting values for this model.
    settings = { ...settings, foilGapMm: p.settings.foil_gap_mm, glassThicknessMm: p.settings.glass_thickness_mm };
    showSettings();
  }
  targetSizeInput.value = '';
  await rebuild(true);
  setSaveStatus(null);
  renderSaved();
  renderProjectBar();
}

// ---------------------------------------------------------------- saved projects

/** The saved project now open, if any, and its settings as last saved (to spot changes). */
let current: { id: string; name: string; savedAt: string; snapshot: string } | null = null;

/** Everything a save stores besides the model files, as text for comparing. */
function snapshot(): string {
  return JSON.stringify({ settings, options: { ...modelOptions(), unit: unitSelect.value } });
}

function isDirty(): boolean {
  return !!current && snapshot() !== current.snapshot;
}

/** Asks before throwing away unsaved changes. True if it's fine to go on. */
async function confirmDiscard(): Promise<boolean> {
  if (!isDirty()) return true;
  const { value } = await showDialog({
    title: 'Unsaved changes',
    message: `"${current!.name}" has changes that aren't saved yet.`,
    buttons: [
      { value: 'cancel', label: 'Cancel', kind: 'plain' },
      { value: 'discard', label: 'Discard changes', kind: 'danger' },
      { value: 'save', label: 'Save', kind: 'primary' },
    ],
    defaultValue: 'save',
  });
  if (value === 'save') {
    save();
    return !isDirty();
  }
  return value === 'discard';
}

const AUTOSAVE_KEY = 'sg-autosave-v1';
let autosaving = false;
const autosaveBox = $<HTMLInputElement>('autosave');
autosaveBox.checked = localStorage.getItem(AUTOSAVE_KEY) !== 'off'; // on unless turned off
autosaveBox.addEventListener('change', () => {
  localStorage.setItem(AUTOSAVE_KEY, autosaveBox.checked ? 'on' : 'off');
  renderProjectBar();
});

function renderProjectBar(): void {
  // Autosave: write changes straight back to the open project.
  if (autosaveBox.checked && current && input && isDirty() && !autosaving) {
    autosaving = true; // a failed save (storage full) must not retry in a loop
    try {
      saveAs(current.name);
    } finally {
      autosaving = false;
    }
  }
  const bar = $('project-bar');
  bar.hidden = !input;
  const dirty = isDirty();
  $('project-name').textContent = current?.name ?? model?.name.replace(/_/g, ' ') ?? '';
  const state = $('project-state');
  state.textContent = !current
    ? 'Not saved'
    : dirty
      ? '● Unsaved changes'
      : `Saved ${new Date(current.savedAt).toLocaleTimeString(undefined, { timeStyle: 'short' })}`;
  state.classList.toggle('dirty', dirty);
  $('project-save').hidden = !current;
  document.title = `${dirty ? '● ' : ''}${current ? `${current.name} – ` : ''}Stained Glass Template Maker`;
}

function setSaveStatus(text: string | null, isError = false): void {
  const p = $('save-status');
  p.hidden = !text;
  p.textContent = text ?? '';
  p.style.color = isError ? 'var(--error)' : '';
}

function renderSaved(): void {
  const list = $('saved-list');
  const items = listProjects(localStorage);
  $('saved-empty').hidden = items.length > 0;
  list.replaceChildren(
    ...items.map((item) => {
      const li = el('li');
      if (item.id === current?.id) li.classList.add('open');
      const when = new Date(item.savedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
      const info = el('span');
      info.append(el('strong', item.name), el('span', ` ${when} · ${Math.max(1, Math.round(item.bytes / 1024))} KB`, 'hint'));
      const open = el('button', 'Load', 'link');
      open.hidden = item.id === current?.id;
      open.addEventListener('click', () => void openSaved(item.id));
      const del = el('button', 'Delete', 'link danger');
      del.addEventListener('click', () => {
        // A second click confirms.
        if (del.dataset.armed !== '1') {
          del.dataset.armed = '1';
          del.textContent = 'Really delete?';
          setTimeout(() => {
            del.dataset.armed = '';
            del.textContent = 'Delete';
          }, 4000);
          return;
        }
        deleteProject(localStorage, item.id);
        if (item.id === current?.id) current = null; // the model stays open, now unsaved
        setSaveStatus(`Deleted "${item.name}".`);
        renderSaved();
        renderProjectBar();
      });
      const exp = el('button', 'Export', 'link');
      exp.title = 'Download as a .json file, to back up or open on another computer';
      exp.addEventListener('click', () => {
        const file = exportProject(localStorage, item.id);
        download(file.fileName, file.text, 'application/json');
      });
      const actions = el('span', undefined, 'saved-actions');
      actions.append(open, exp, del);
      li.append(info, actions);
      return li;
    }),
  );
}

/** Saves under a name and makes it the open project. */
function saveAs(name: string): void {
  if (!input) return;
  try {
    const saved = saveProject(localStorage, { name, input, options: { ...modelOptions(), unit: unitSelect.value }, settings });
    current = { ...saved, snapshot: snapshot() };
    setSaveStatus(null);
  } catch (e) {
    setSaveStatus((e as Error).message, true);
    showError((e as Error).message);
  }
  renderSaved();
  renderProjectBar();
}

function save(): void {
  if (current) saveAs(current.name);
  else void promptSaveAs();
}

async function promptSaveAs(): Promise<void> {
  if (!input) return;
  const suggested = current?.name ?? model?.name.replace(/_/g, ' ') ?? '';
  let name = suggested;
  for (;;) {
    const r = await showDialog({
      title: current ? 'Save as a new project' : 'Save project',
      message: 'The model, its size and all settings are saved in this browser.',
      input: { value: name, label: 'Project name' },
      buttons: [
        { value: 'cancel', label: 'Cancel', kind: 'plain' },
        { value: 'save', label: 'Save', kind: 'primary' },
      ],
      defaultValue: 'save',
    });
    if (r.value !== 'save') return;
    if (!r.text) continue; // no name yet: ask again
    name = r.text;
    const taken = listProjects(localStorage).find((p) => p.name.toLowerCase() === name.toLowerCase());
    if (!taken || taken.id === current?.id) break;
    const c = await showDialog({
      title: `"${taken.name}" already exists`,
      message: `Saving under this name will replace the saved project "${taken.name}". This can't be undone.`,
      buttons: [
        { value: 'rename', label: 'Choose another name', kind: 'plain' },
        { value: 'replace', label: 'Replace it', kind: 'danger' },
      ],
      defaultValue: 'rename',
    });
    if (c.value === 'replace') break;
    if (c.value === null) return;
    name = freeName(localStorage, taken.name);
  }
  saveAs(name);
}

$('project-save').addEventListener('click', save);
$('project-save-as').addEventListener('click', () => void promptSaveAs());
$('project-close').addEventListener('click', async () => {
  if (!(await confirmDiscard())) return;
  current = null;
  window.removeEventListener('beforeunload', warnUnsaved);
  location.href = location.pathname; // back to the empty page; settings are kept
});
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    if (input && !document.querySelector('dialog[open]')) save();
  }
});
function warnUnsaved(e: BeforeUnloadEvent): void {
  if (isDirty()) e.preventDefault();
}
window.addEventListener('beforeunload', warnUnsaved);

/** Adds an exported project file to the saved projects and opens it. */
async function importFile(file: File): Promise<void> {
  if (!(await confirmDiscard())) return;
  try {
    const text = await file.text();
    let name = projectFileName(text) ?? undefined;
    const existing = name && listProjects(localStorage).find((p) => p.name.toLowerCase() === name!.trim().toLowerCase());
    if (existing) {
      // Same name as a saved project: rename it, or overwrite on purpose.
      const r = await showDialog({
        title: `"${existing.name}" is already saved`,
        message: `You already have a saved project called "${existing.name}". Importing it under the same name will overwrite that project. Give the import a new name to keep both.`,
        input: { value: freeName(localStorage, existing.name), label: 'Import as' },
        buttons: [
          { value: 'cancel', label: 'Cancel', kind: 'plain' },
          { value: 'overwrite', label: 'Overwrite', kind: 'danger' },
          { value: 'rename', label: 'Import as new', kind: 'primary' },
        ],
        defaultValue: 'rename',
      });
      if (r.value === 'overwrite') name = existing.name;
      else if (r.value === 'rename' && r.text) name = r.text;
      else return;
    }
    const saved = importProject(localStorage, text, name);
    await openSaved(saved.id, true);
    setSaveStatus(`Imported "${saved.name}".`);
  } catch (err) {
    setSaveStatus((err as Error).message, true);
    showError((err as Error).message);
    renderSaved();
  }
}

$<HTMLInputElement>('import-input').addEventListener('change', async (e) => {
  const inputEl = e.target as HTMLInputElement;
  const file = inputEl.files?.[0];
  inputEl.value = ''; // so the same file can be picked again
  if (file) await importFile(file);
});

async function openSaved(id: string, confirmed = false): Promise<void> {
  if (!confirmed && !(await confirmDiscard())) return;
  try {
    const p = loadProject(localStorage, id);
    showError(null);
    input = p.input;
    settings = p.settings;
    saveSettings();
    showSettings();
    unitSelect.value = p.options.unit;
    upAxisSelect.value = p.options.upAxis;
    targetSizeInput.value = p.options.targetSizeMm ? String(p.options.targetSizeMm) : '';
    flatTolInput.value = String(p.options.flatnessToleranceMm);
    current = { id, name: p.name, savedAt: p.savedAt, snapshot: snapshot() };
    setSaveStatus(null);
    await rebuild(true);
  } catch (e) {
    setSaveStatus((e as Error).message, true);
  }
  renderSaved();
}

async function loadFiles(files: File[]): Promise<void> {
  const isProjectFile = files.length > 0 && files.every((f) => f.name.toLowerCase().endsWith('.sgproject.json'));
  if (!isProjectFile && !(await confirmDiscard())) return;
  // A project exported from this tool (rather than a model): import it.
  const exported = files.find((f) => f.name.toLowerCase().endsWith('.sgproject.json'));
  if (exported && !files.some((f) => f.name.toLowerCase().endsWith('.obj'))) {
    showError(null);
    await importFile(exported);
    return;
  }
  try {
    const picked = await pickFiles(files);
    await load({
      objName: picked.obj.name,
      objText: await picked.obj.text(),
      mtlText: picked.mtl ? await picked.mtl.text() : undefined,
      project: picked.project,
    });
  } catch (e) {
    showError((e as Error).message);
  }
}

async function loadExample(name: string): Promise<void> {
  if (!(await confirmDiscard())) return;
  try {
    const base = `${import.meta.env.BASE_URL}examples/${name}/`;
    const fetchText = async (file: string) => {
      const res = await fetch(base + file);
      if (!res.ok) throw new Error(`Could not load example file ${file}`);
      return res.text();
    };
    const project = parseProject(await fetchText(`${name}.sg.json`));
    await load({
      objName: project.obj,
      objText: await fetchText(project.obj),
      mtlText: project.mtl ? await fetchText(project.mtl) : undefined,
      project,
    });
  } catch (e) {
    showError((e as Error).message);
  }
}

// ---------------------------------------------------------------- sidebar

function el(tag: string, text?: string, className?: string): HTMLElement {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (className) e.className = className;
  return e;
}

function swatch(color: [number, number, number]): HTMLElement {
  const sw = el('span', undefined, 'swatch');
  sw.style.background = hex(color);
  return sw;
}

function renderSidebar(p: GlassProject): void {
  const m = p.model;
  $('size-from-project').hidden = !m.fromProject;
  $('size-plain').hidden = m.fromProject;
  $('model-name').textContent = m.name;

  const [w, h, d] = m.bounds.size;
  const stats: [string, string][] = [
    ['Width', formatMm(w, true)],
    ['Depth', formatMm(d, true)],
    ['Height', formatMm(h, true)],
    ['Pieces', `${p.set.pieces.length} (${p.set.flat ? 'flat panel' : '3D shape'})`],
    ['Faces', m.mesh.faces.length.toLocaleString()],
  ];
  $('model-stats').replaceChildren(...stats.flatMap(([k, v]) => [el('dt', k), el('dd', v)]));

  const matList = $('materials');
  matList.replaceChildren(
    ...m.materials.map((mat) => {
      const li = el('li');
      li.append(swatch(mat.color), el('span', displayName(mat.name)), el('span', `${mat.faceCount} ${mat.faceCount === 1 ? 'face' : 'faces'}`, 'count'));
      return li;
    }),
  );
  if (m.materials.length === 0) matList.append(el('li', 'No colors. Faces show in gray.'));

  renderChecks(p.checks);
  $('notes').replaceChildren(...m.notes.map((n) => el('li', n)));
}

function renderChecks(checks: ModelCheck[]): void {
  const list = $('checks');
  list.replaceChildren();
  if (!checks.some((c) => c.severity === 'warning')) list.append(el('li', 'No problems found.', 'ok'));
  for (const c of checks) {
    const li = el('li', c.message, c.severity);
    if (c.faces.length) {
      li.classList.add('clickable');
      li.append(el('span', 'Click to show in red', 'action'));
      li.addEventListener('click', () => {
        activeCheck = activeCheck === c.id ? null : c.id;
        for (const other of list.children) other.classList.remove('active');
        if (activeCheck) {
          li.classList.add('active');
          selectTab('model');
        }
        viewer.highlight(activeCheck ? c.faces : []);
      });
    }
    list.append(li);
  }
}

// ---------------------------------------------------------------- tabs

const tabButtons = document.querySelectorAll<HTMLButtonElement>('#tabs [data-tab]');

function selectTab(tab: string): void {
  activeTab = tab;
  for (const b of tabButtons) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  for (const name of ['model', 'pattern', 'mold', 'cutlist']) $(`panel-${name}`).hidden = name !== tab;
  renderTab();
}

for (const b of tabButtons) b.addEventListener('click', () => selectTab(b.dataset.tab!));

function renderTab(): void {
  if (!project) return;
  if (activeTab === 'pattern') renderPattern(project);
  else if (activeTab === 'mold') void renderMold(project);
  else if (activeTab === 'cutlist') renderCutList(project);
}

function renderPattern(p: GlassProject): void {
  const container = $('pattern-sheets');
  container.replaceChildren();
  let pages = 1; // cover
  for (const section of p.sections) {
    section.sheets.forEach((sheet, i) => {
      const g = bestGeometry(p.settings.paper, sheet);
      const tiled = tile(sheet, g, '');
      pages += tiled.pages.length;
      const div = el('div', undefined, 'sheet');
      const title = section.sheets.length > 1 ? `${section.title} ${i + 1}/${section.sheets.length}` : section.title;
      const where = tiled.pages.length > 1 ? `, printed on ${tiled.pages.length} pages (dashed lines)` : '';
      div.append(el('h3', title), el('p', `${i === 0 ? section.note + ' ' : ''}${round(sheet.width, 0)} × ${round(sheet.height, 0)} mm${where}.`, 'hint'));
      const holder = el('div');
      holder.innerHTML = drawingToSvg(sheet, tiled.pages);
      // Shown at actual size (mm) where there is room; CSS scales it down to fit the panel.
      div.append(holder.firstElementChild!);
      container.append(div);
    });
  }
  $('pattern-summary').textContent = `${pages} pages on ${PAPER[p.settings.paper].label}, including a cover page with the cut list.`;
}

async function renderMold(p: GlassProject): Promise<void> {
  const message = $('mold-message');
  const button = $<HTMLButtonElement>('download-stl');
  const warnings = $('mold-warnings');
  moldViewer ??= new MoldViewer($('mold-viewport'));
  if (!mold) {
    moldViewer.setMold(null);
    warnings.replaceChildren();
    $('mold-summary').textContent = '';
    button.disabled = true;
    message.textContent = 'Building the mold…';
    message.hidden = false;
    await new Promise((r) => setTimeout(r, 20)); // let the message paint
    try {
      mold = buildMold(await wasmReady, p);
    } catch (e) {
      mold = e as Error;
    }
  }
  if (p !== project) return; // settings changed while building
  if (mold instanceof Error) {
    moldViewer.setMold(null);
    message.textContent = mold.message;
    message.hidden = false;
    button.disabled = true;
    warnings.replaceChildren();
    $('mold-summary').textContent = '';
    return;
  }
  message.hidden = true;
  button.disabled = false;
  moldViewer.setMold(mold.preview, !reframeMold);
  reframeMold = false;
  const grams = (mold.volumeMm3 / 1000) * 1.24; // PLA
  const dims = (m: { size: [number, number, number] }) => m.size.map((v) => round(v, 0)).join(' × ') + ' mm';
  if (mold.parts.length === 1) {
    button.textContent = 'Download mold (STL)';
    $('mold-summary').textContent = `${dims(mold.parts[0]!.mesh)} · about ${Math.round(grams)} g of PLA`;
  } else {
    button.textContent = `Download mold (${mold.parts.length} STL files in a ZIP)`;
    $('mold-summary').textContent = `${mold.parts.length} parts, largest ${dims(
      mold.parts.reduce((a, b) => (a.mesh.size[0] * a.mesh.size[1] >= b.mesh.size[0] * b.mesh.size[1] ? a : b)).mesh,
    )} · about ${Math.round(grams)} g of PLA in all`;
  }
  warnings.replaceChildren(...mold.warnings.map((w) => el('li', w)), ...mold.notes.map((n) => el('li', n, 'note')));
}

function renderCutList(p: GlassProject): void {
  const cl = p.cutList;
  const area = (mm2: number) => `${round(mm2 / 100, 0)} cm² · ${round(mm2 / 645.16, 1)} in²`;
  const table = el('table', undefined, 'cutlist');
  const head = el('tr');
  for (const h of ['', 'Glass', 'Pieces', 'Area', `To buy (+${p.settings.wastePercent}%)`, 'Labels']) head.append(el('th', h));
  table.append(head);
  for (const c of cl.colors) {
    const tr = el('tr');
    const sw = el('td');
    sw.append(swatch(c.color));
    tr.append(sw, el('td', displayName(c.material)), el('td', String(c.pieces), 'num'), el('td', area(c.areaMm2)), el('td', area(c.buyMm2)), el('td', c.labels.join(' '), 'labels'));
    table.append(tr);
  }
  const totals = el('dl', undefined, 'totals');
  const rows: [string, string][] = [
    ['Pieces', String(cl.pieceCount)],
    ['Copper foil', `${round(cl.foilMm / 1000, 2)} m (${round(cl.foilMm / 304.8, 1)} ft), including 5% for overlaps`],
    ['Seams', `${round(cl.seamMm / 1000, 2)} m (${round(cl.seamMm / 304.8, 1)} ft)`],
    ['Solder', `about ${Math.round(cl.solderG)} g (${round(cl.solderG / 453.6, 2)} lb), both sides. A rough estimate.`],
  ];
  totals.append(...rows.flatMap(([k, v]) => [el('dt', k), el('dd', v)]));
  $('cutlist').replaceChildren(el('h3', 'Glass'), table, el('h3', 'Supplies'), totals);
}

// ---------------------------------------------------------------- downloads

function download(name: string, data: BlobPart, type: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$('download-pdf').addEventListener('click', () => {
  if (!project) return;
  const pdf = buildPatternPdf(patternDocument(project));
  download(`${project.model.name}-pattern.pdf`, pdf.output('arraybuffer'), 'application/pdf');
});

$('download-stl').addEventListener('click', () => {
  if (!project || !mold || mold instanceof Error) return;
  const name = project.model.name;
  if (mold.parts.length === 1) {
    download(`${name}-mold.stl`, toBinaryStl(mold.parts[0]!.mesh, name), 'model/stl');
    return;
  }
  const files = mold.parts.map((part, i) => ({
    name: `${name}-mold-part${i + 1}-${part.name.replace(/^Part \d+ \((.*)\)$/, '$1').replace(/[^A-Za-z0-9]+/g, '_')}.stl`,
    data: toBinaryStl(part.mesh, `${name} ${part.name}`),
  }));
  download(`${name}-mold.zip`, zip(files), 'application/zip');
});

$('download-csv').addEventListener('click', () => {
  if (!project) return;
  download(`${project.model.name}-cut-list.csv`, '﻿' + cutListCsv(project.cutList, project.model.name), 'text/csv');
});

// ---------------------------------------------------------------- input wiring

let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  dropZone.classList.add('dragging');
});
window.addEventListener('dragleave', () => {
  if (--dragDepth === 0) dropZone.classList.remove('dragging');
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  dropZone.classList.remove('dragging');
  if (e.dataTransfer) await loadFiles(await filesFromDrop(e.dataTransfer));
});

for (const id of ['file-input', 'folder-input']) {
  const inputEl = $<HTMLInputElement>(id);
  inputEl.addEventListener('change', async () => {
    if (inputEl.files?.length) await loadFiles(Array.from(inputEl.files));
    inputEl.value = '';
  });
}

for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-example]')) {
  btn.addEventListener('click', () => loadExample(btn.dataset.example!));
}

unitSelect.addEventListener('change', () => rebuild(true));
upAxisSelect.addEventListener('change', () => rebuild(true));
targetSizeInput.addEventListener('change', () => rebuild(true));
flatTolInput.addEventListener('change', () => rebuild(false));

// Links like ?example=flat_panel&tab=pattern open an example on a given tab.
{
  const params = new URLSearchParams(location.search);
  const example = params.get('example');
  const tab = params.get('tab');
  if (example && /^[a-z_]+$/.test(example)) {
    void loadExample(example).then(() => {
      if (tab && ['model', 'pattern', 'mold', 'cutlist'].includes(tab)) selectTab(tab);
    });
  }
}

// Collapsible sidebar sections remember which ones were closed.
{
  const KEY = 'sg-folds-v1';
  let closed: string[] = [];
  try {
    closed = JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[];
  } catch {
    closed = [];
  }
  document.querySelectorAll<HTMLDetailsElement>('details.fold').forEach((d) => {
    const name = d.dataset.fold!;
    if (closed.includes(name)) d.open = false;
    d.addEventListener('toggle', () => {
      const set = new Set(closed);
      if (d.open) set.delete(name);
      else set.add(name);
      closed = [...set];
      localStorage.setItem(KEY, JSON.stringify(closed));
    });
  });
}

// Hover (or tab into) a setting for a longer description of what it does.
{
  const tip = el('div', undefined, 'tooltip');
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  document.body.append(tip);
  let current: HTMLElement | null = null;
  const show = (target: HTMLElement) => {
    current = target;
    tip.textContent = target.dataset.tip ?? '';
    tip.hidden = false;
    // Beside the sidebar, level with the setting; kept on screen.
    const r = target.getBoundingClientRect();
    const side = $('sidebar').getBoundingClientRect();
    tip.style.left = `${side.right + 10}px`;
    const top = Math.min(r.top, window.innerHeight - tip.offsetHeight - 10);
    tip.style.top = `${Math.max(10, top)}px`;
  };
  const hide = (target: HTMLElement) => {
    if (current !== target) return;
    current = null;
    tip.hidden = true;
  };
  document.querySelectorAll<HTMLElement>('[data-tip]').forEach((elt) => {
    elt.addEventListener('mouseenter', () => show(elt));
    elt.addEventListener('mouseleave', () => hide(elt));
    elt.addEventListener('focusin', () => show(elt));
    elt.addEventListener('focusout', () => hide(elt));
  });
  $('sidebar').addEventListener('scroll', () => current && hide(current));
}

renderSaved();
