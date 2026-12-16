import type { FaceGeometry } from './geometry';
import type { HalfEdgeMesh } from './halfEdge';
import type { PolyMesh } from './types';

export interface ModelCheck {
  id: string;
  severity: 'warning' | 'info';
  message: string;
  /** Faces to highlight in the viewer, if any. */
  faces: number[];
}

export interface CheckOptions {
  /** Max distance (mm) a corner may sit off its face's plane. */
  flatnessToleranceMm: number;
  /** Material names that have a color. */
  knownMaterials: Set<string>;
}

/** Problems that matter for cutting glass, found in a mesh already scaled to mm. */
export function checkModel(
  mesh: PolyMesh,
  he: HalfEdgeMesh,
  geo: FaceGeometry[],
  opts: CheckOptions,
): ModelCheck[] {
  const checks: ModelCheck[] = [];
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

  const degenerate = new Set(he.issues.degenerateFaces);
  const notFlat: number[] = [];
  const zeroArea: number[] = [];
  const noMaterial: number[] = [];
  mesh.faces.forEach((f, i) => {
    if (degenerate.has(i)) return;
    const g = geo[i]!;
    if (g.area < 1e-6) zeroArea.push(i);
    else if (g.flatnessError > opts.flatnessToleranceMm) notFlat.push(i);
    if (f.material === null || !opts.knownMaterials.has(f.material)) noMaterial.push(i);
  });

  if (notFlat.length) {
    checks.push({
      id: 'not_flat',
      severity: 'warning',
      message: `${plural(notFlat.length, 'face')} not flat (more than ${opts.flatnessToleranceMm} mm out of plane). Glass can't bend.`,
      faces: notFlat,
    });
  }
  if (noMaterial.length) {
    checks.push({
      id: 'no_material',
      severity: 'warning',
      message: `${plural(noMaterial.length, 'face')} with no material (no glass color).`,
      faces: noMaterial,
    });
  }
  const badFaces = [...degenerate, ...zeroArea];
  if (badFaces.length) {
    checks.push({
      id: 'degenerate',
      severity: 'warning',
      message: `${plural(badFaces.length, 'face')} with zero area or repeated corners.`,
      faces: badFaces,
    });
  }
  if (he.issues.nonManifoldEdges.length) {
    checks.push({
      id: 'non_manifold',
      severity: 'warning',
      message: `${plural(he.issues.nonManifoldEdges.length, 'edge')} shared by more than two faces.`,
      faces: [],
    });
  }
  if (he.issues.flippedEdges.length) {
    checks.push({
      id: 'flipped',
      severity: 'warning',
      message: `${plural(he.issues.flippedEdges.length, 'edge')} between faces facing opposite ways. Recalculate normals in Blender.`,
      faces: [],
    });
  }
  if (he.boundaryLoops.length) {
    checks.push({
      id: 'open_edges',
      severity: 'info',
      message: `${plural(he.boundaryLoops.length, 'open edge loop')} (outer edges or rims).`,
      faces: [],
    });
  }
  if (he.components.length > 1) {
    checks.push({
      id: 'parts',
      severity: 'info',
      message: `${he.components.length} separate parts.`,
      faces: [],
    });
  }
  return checks;
}
