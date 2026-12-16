export type Vec3 = [number, number, number];

/** One polygon face. Faces keep all their corners (no triangulation): one face = one glass piece candidate. */
export interface Face {
  /** Indices into PolyMesh.positions, in winding order. */
  verts: number[];
  /** Material name from `usemtl`, or null if none. */
  material: string | null;
  /** Object name from `o`, or null. */
  object: string | null;
  /** Group name(s) from `g`, or null. */
  group: string | null;
}

export interface PolyMesh {
  positions: Vec3[];
  faces: Face[];
}
