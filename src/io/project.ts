/**
 * The `.sg.json` project file written by the Blender add-on next to the OBJ and MTL.
 * It carries what OBJ/MTL cannot: units, axis convention, glass colors and starting settings.
 *
 * Keep in sync with blender_addon/stained_glass_export/export.py.
 */
export const PROJECT_FORMAT = 'stained-glass-project';
export const PROJECT_VERSION = 1;

export interface ProjectMaterial {
  name: string;
  /** sRGB color as #rrggbb. */
  color: string;
  opacity: number;
}

export interface ProjectCheck {
  id: string;
  severity: 'warning' | 'info';
  message: string;
  count: number;
}

export interface SgProject {
  format: typeof PROJECT_FORMAT;
  version: number;
  /** Always millimetres: 1 OBJ unit = 1 mm. */
  units: 'mm';
  /** Up axis of the OBJ coordinates. */
  up_axis: 'Y' | 'Z';
  obj: string;
  mtl: string | null;
  source_file?: string;
  generator?: { name: string; version: string; blender?: string };
  exported_at?: string;
  /** Overall size in OBJ axis order (x, y, z), in mm. */
  dimensions_mm: [number, number, number];
  face_count: number;
  materials: ProjectMaterial[];
  settings: {
    glass_thickness_mm: number;
    foil_gap_mm: number;
    flatness_tolerance_mm: number;
  };
  checks: ProjectCheck[];
}

export class ProjectFileError extends Error {}

export function parseProject(text: string): SgProject {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ProjectFileError('The project file is not valid JSON.');
  }
  if (!isObject(data) || data.format !== PROJECT_FORMAT) {
    throw new ProjectFileError('This is not a Stained Glass project file.');
  }
  if (typeof data.version !== 'number' || data.version > PROJECT_VERSION) {
    throw new ProjectFileError(
      `The project file is version ${String(data.version)}, but this page reads up to version ${PROJECT_VERSION}. Reload the page to get the latest version.`,
    );
  }
  if (data.units !== 'mm') throw new ProjectFileError(`Unsupported units "${String(data.units)}".`);
  if (typeof data.obj !== 'string') throw new ProjectFileError('The project file does not name an OBJ file.');

  const settings = isObject(data.settings) ? data.settings : {};
  return {
    format: PROJECT_FORMAT,
    version: data.version,
    units: 'mm',
    up_axis: data.up_axis === 'Z' ? 'Z' : 'Y',
    obj: data.obj,
    mtl: typeof data.mtl === 'string' ? data.mtl : null,
    source_file: typeof data.source_file === 'string' ? data.source_file : undefined,
    generator: isObject(data.generator)
      ? {
          name: String(data.generator.name ?? ''),
          version: String(data.generator.version ?? ''),
          blender: data.generator.blender === undefined ? undefined : String(data.generator.blender),
        }
      : undefined,
    exported_at: typeof data.exported_at === 'string' ? data.exported_at : undefined,
    dimensions_mm: vec3(data.dimensions_mm),
    face_count: num(data.face_count, 0),
    materials: Array.isArray(data.materials)
      ? data.materials.filter(isObject).map((m) => ({
          name: String(m.name ?? ''),
          color: /^#[0-9a-f]{6}$/i.test(String(m.color)) ? String(m.color) : '#cccccc',
          opacity: num(m.opacity, 1),
        }))
      : [],
    settings: {
      glass_thickness_mm: num(settings.glass_thickness_mm, 3),
      foil_gap_mm: num(settings.foil_gap_mm, 1),
      flatness_tolerance_mm: num(settings.flatness_tolerance_mm, 0.5),
    },
    checks: Array.isArray(data.checks)
      ? data.checks.filter(isObject).map((c) => ({
          id: String(c.id ?? ''),
          severity: c.severity === 'info' ? 'info' : 'warning',
          message: String(c.message ?? ''),
          count: num(c.count, 0),
        }))
      : [],
  };
}

function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function num(x: unknown, fallback: number): number {
  return typeof x === 'number' && Number.isFinite(x) ? x : fallback;
}

function vec3(x: unknown): [number, number, number] {
  if (Array.isArray(x) && x.length === 3) return [num(x[0], 0), num(x[1], 0), num(x[2], 0)];
  return [0, 0, 0];
}
