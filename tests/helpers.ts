import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseProject } from '../src/io/project';
import { buildModel, type Model } from '../src/model';
import { DEFAULT_SETTINGS, type GlassSettings } from '../src/settings';

/** Set SG_OUT to a folder to also write the PDFs and STLs there for a visual check. */
export const OUT = process.env.SG_OUT;

export function loadExport(dir: string, name: string): Model {
  const read = (f: string) => readFileSync(join(dir, name, f), 'utf8');
  const project = parseProject(read(`${name}.sg.json`));
  return buildModel(
    { objName: project.obj, objText: read(project.obj), mtlText: project.mtl ? read(project.mtl) : undefined, project },
    { unit: 'm', upAxis: 'Y', flatnessToleranceMm: 0.5 },
  );
}

export const example = (name: string) => loadExport(join(process.cwd(), 'public', 'examples'), name);

export const settings = (over: Partial<GlassSettings> = {}): GlassSettings => ({ ...DEFAULT_SETTINGS, ...over });

export function save(file: string, data: ArrayBuffer | string): void {
  if (!OUT) return;
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, file), typeof data === 'string' ? data : Buffer.from(data));
}

/** A model built straight from OBJ text, in mm. */
export function objModel(obj: string, mtl = 'newmtl Glass\nKd 0.2 0.5 0.8\n'): Model {
  return buildModel({ objName: 't.obj', objText: obj, mtlText: mtl }, { unit: 'mm', upAxis: 'Y', flatnessToleranceMm: 0.5 });
}
