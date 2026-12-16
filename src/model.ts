import { parseMtl } from './io/mtlParser';
import { parseObj } from './io/objParser';
import type { SgProject } from './io/project';
import { UNITS, type LengthUnit } from './io/units';
import { checkModel, type ModelCheck } from './mesh/checks';
import { bounds, faceGeometry, type Bounds, type FaceGeometry } from './mesh/geometry';
import { buildHalfEdgeMesh, type HalfEdgeMesh } from './mesh/halfEdge';
import type { PolyMesh, Vec3 } from './mesh/types';

export interface ModelInput {
  objName: string;
  objText: string;
  mtlText?: string;
  project?: SgProject;
}

export interface ModelOptions {
  /** Units of a plain OBJ. Ignored when a project file is present (always mm). */
  unit: LengthUnit;
  /** Up axis of the OBJ coordinates. Ignored when a project file is present. */
  upAxis: 'Y' | 'Z';
  /** If set, scale so the largest dimension is this many mm (overrides units). */
  targetSizeMm?: number;
  flatnessToleranceMm: number;
}

export interface ModelMaterial {
  name: string;
  /** sRGB color, components 0–1. */
  color: [number, number, number];
  opacity: number;
  faceCount: number;
}

/** A loaded model, scaled to millimetres with Y up. */
export interface Model {
  name: string;
  mesh: PolyMesh;
  he: HalfEdgeMesh;
  faceGeo: FaceGeometry[];
  bounds: Bounds;
  materials: ModelMaterial[];
  checks: ModelCheck[];
  /** Messages from reading the files. (The project file's checks are re-run here, not copied.) */
  notes: string[];
  /** mm per OBJ unit that was applied. */
  scale: number;
  fromProject: boolean;
}

export function buildModel(input: ModelInput, options: ModelOptions): Model {
  const parsed = parseObj(input.objText);
  const project = input.project;
  const upAxis = project ? project.up_axis : options.upAxis;

  // Rotate Z-up to Y-up: (x, y, z) → (x, z, -y).
  const yUp: Vec3[] =
    upAxis === 'Z' ? parsed.mesh.positions.map(([x, y, z]) => [x, z, -y]) : parsed.mesh.positions;

  let scale = project ? 1 : UNITS[options.unit].mm;
  if (options.targetSizeMm && options.targetSizeMm > 0) {
    const s = bounds(yUp).size;
    const largest = Math.max(s[0], s[1], s[2]);
    if (largest > 0) scale = options.targetSizeMm / largest;
  }
  const positions: Vec3[] = yUp.map(([x, y, z]) => [x * scale, y * scale, z * scale]);
  const mesh: PolyMesh = { positions, faces: parsed.mesh.faces };

  const materials = resolveMaterials(mesh, input.mtlText, project);
  const he = buildHalfEdgeMesh(mesh);
  const faceGeo = mesh.faces.map((_, i) => faceGeometry(mesh, i));
  const checks = checkModel(mesh, he, faceGeo, {
    flatnessToleranceMm: options.flatnessToleranceMm,
    knownMaterials: new Set(materials.map((m) => m.name)),
  });

  const notes = [...parsed.warnings];
  if (!project && !input.mtlText && parsed.mtllibs.length) {
    notes.push(`Colors are missing: also drop "${parsed.mtllibs[0]}" (the .mtl file).`);
  }

  return {
    name: input.objName.replace(/\.obj$/i, ''),
    mesh,
    he,
    faceGeo,
    bounds: bounds(positions),
    materials,
    checks,
    notes,
    scale,
    fromProject: !!project,
  };
}

function resolveMaterials(mesh: PolyMesh, mtlText: string | undefined, project?: SgProject): ModelMaterial[] {
  const counts = new Map<string, number>();
  for (const f of mesh.faces) if (f.material) counts.set(f.material, (counts.get(f.material) ?? 0) + 1);

  const fromMtl = mtlText ? parseMtl(mtlText) : new Map();
  const fromProject = new Map(project?.materials.map((m) => [m.name, m]));

  const result: ModelMaterial[] = [];
  for (const [name, faceCount] of counts) {
    const p = fromProject.get(name);
    const m = fromMtl.get(name);
    if (p) result.push({ name, color: hexToRgb(p.color), opacity: p.opacity, faceCount });
    else if (m) result.push({ name, color: m.color, opacity: m.opacity, faceCount });
  }
  return result.sort((a, b) => b.faceCount - a.faceCount);
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
