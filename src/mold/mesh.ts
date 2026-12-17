import type { Manifold } from 'manifold-3d';

/** A triangle mesh ready for preview and STL export. Z is up; the part sits on Z = 0. */
export interface MoldMesh {
  positions: Float32Array;
  indices: Uint32Array;
  /** Overall size in mm (x, y, z). */
  size: [number, number, number];
  volumeMm3: number;
  warnings: string[];
}

/** One printable piece of a mold. */
export interface MoldPart {
  /** e.g. "Part 2 (columns E–H)". */
  name: string;
  mesh: MoldMesh;
}

/** A whole mold: the parts to print, and a preview of them put together. */
export interface Mold {
  parts: MoldPart[];
  /** All parts in place (slightly pulled apart when there are several), corner at the origin. */
  preview: MoldMesh;
  volumeMm3: number;
  warnings: string[];
  /** How-to notes, e.g. how to join the parts. */
  notes: string[];
}

/** The mesh of a manifold, moved so its bounding box starts at the origin. */
export function toMoldMesh(m: Manifold, warnings: string[] = []): MoldMesh {
  const mesh = m.getMesh();
  const n = mesh.numVert;
  const positions = new Float32Array(n * 3);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      const v = mesh.vertProperties[i * mesh.numProp + k]!;
      positions[i * 3 + k] = v;
      if (v < min[k]!) min[k] = v;
      if (v > max[k]!) max[k] = v;
    }
  }
  if (n === 0) return { positions, indices: new Uint32Array(0), size: [0, 0, 0], volumeMm3: 0, warnings };
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) positions[i * 3 + k]! -= min[k]!;
  return {
    positions,
    indices: new Uint32Array(mesh.triVerts),
    size: [max[0]! - min[0]!, max[1]! - min[1]!, max[2]! - min[2]!],
    volumeMm3: m.volume(),
    warnings,
  };
}
