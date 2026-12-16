import { filesFromDrop, pickFiles } from './io/files';
import { parseProject } from './io/project';
import { DEFAULT_UNIT, UNITS, formatMm, isLengthUnit, type LengthUnit } from './io/units';
import { buildModel, type Model, type ModelInput } from './model';
import { Viewer } from './viewer/viewer';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const dropZone = $('drop-zone');
const errorBox = $('error');
const modelUi = $('model-ui');
const unitSelect = $<HTMLSelectElement>('unit');
const upAxisSelect = $<HTMLSelectElement>('up-axis');
const targetSizeInput = $<HTMLInputElement>('target-size');
const flatTolInput = $<HTMLInputElement>('flat-tol');
const viewport = $('viewport');

for (const [key, u] of Object.entries(UNITS)) unitSelect.add(new Option(u.label, key));
unitSelect.value = DEFAULT_UNIT;

const viewer = new Viewer(viewport);

let input: ModelInput | null = null;
let model: Model | null = null;
let activeCheck: string | null = null;

function showError(message: string | null): void {
  errorBox.textContent = message ?? '';
  errorBox.hidden = !message;
}

function readOptions() {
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

/** Rebuilds the model from the loaded files and the current settings. */
function rebuild(reframe: boolean): void {
  if (!input) return;
  try {
    model = buildModel(input, readOptions());
  } catch (e) {
    showError(`Could not read the model: ${(e as Error).message}`);
    return;
  }
  activeCheck = null;
  viewer.setModel(model, !reframe);
  $('empty-state').hidden = true;
  modelUi.hidden = false;
  render(model);
}

async function load(newInput: ModelInput): Promise<void> {
  showError(null);
  input = newInput;
  if (newInput.project) {
    flatTolInput.value = String(newInput.project.settings.flatness_tolerance_mm);
  }
  targetSizeInput.value = '';
  rebuild(true);
}

function render(m: Model): void {
  $('size-from-project').hidden = !m.fromProject;
  $('size-plain').hidden = m.fromProject;
  $('model-name').textContent = m.name;

  // Y is up, so width = x, depth = z, height = y.
  const [w, h, d] = m.bounds.size;
  const stats: [string, string][] = [
    ['Width', formatMm(w, true)],
    ['Depth', formatMm(d, true)],
    ['Height', formatMm(h, true)],
    ['Faces', m.mesh.faces.length.toLocaleString()],
    ['Corners', m.he.vertexCount.toLocaleString()],
    ['Edges', m.he.edgeCount.toLocaleString()],
  ];
  $('model-stats').replaceChildren(
    ...stats.flatMap(([k, v]) => [el('dt', k), el('dd', v)]),
  );

  const matList = $('materials');
  matList.replaceChildren(
    ...m.materials.map((mat) => {
      const li = el('li');
      const sw = el('span');
      sw.className = 'swatch';
      sw.style.background = `rgb(${mat.color.map((c) => Math.round(c * 255)).join(',')})`;
      const count = el('span', `${mat.faceCount} ${mat.faceCount === 1 ? 'face' : 'faces'}`);
      count.className = 'count';
      li.append(sw, el('span', mat.name), count);
      return li;
    }),
  );
  if (m.materials.length === 0) matList.append(el('li', 'No colors. Faces show in gray.'));

  const checkList = $('checks');
  checkList.replaceChildren();
  const warnings = m.checks.filter((c) => c.severity === 'warning');
  if (warnings.length === 0) {
    const ok = el('li', 'No problems found.');
    ok.className = 'ok';
    checkList.append(ok);
  }
  for (const c of m.checks) {
    const li = el('li', c.message);
    li.className = c.severity;
    if (c.faces.length) {
      li.classList.add('clickable');
      const action = el('span', 'Click to show in red');
      action.className = 'action';
      li.append(action);
      li.addEventListener('click', () => {
        activeCheck = activeCheck === c.id ? null : c.id;
        for (const other of checkList.children) other.classList.remove('active');
        if (activeCheck) li.classList.add('active');
        viewer.highlight(activeCheck ? c.faces : []);
      });
    }
    checkList.append(li);
  }

  $('notes').replaceChildren(...m.notes.map((n) => el('li', n)));
}

function el(tag: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  return e;
}

async function loadFiles(files: File[]): Promise<void> {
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

// Drag and drop anywhere on the page.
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
