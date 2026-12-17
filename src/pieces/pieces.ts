import { perimeter, signedArea, labelPoint, type Ring, type Vec2 } from '../geom/polygon';
import { cross, dot, length, sub } from '../mesh/geometry';
import type { Vec3 } from '../mesh/types';
import type { Model } from '../model';

/** A flat 2D coordinate system on a plane in 3D. u points right and v points up, seen from the front. */
export interface Frame {
  origin: Vec3;
  normal: Vec3;
  u: Vec3;
  v: Vec3;
}

/** One piece of glass. */
export interface Piece {
  index: number;
  /** e.g. "A12": printed on the pattern and engraved in the mold. */
  label: string;
  /** Model faces that make up this piece. */
  faces: number[];
  material: string | null;
  /** sRGB, 0–1. Gray when the faces have no material. */
  color: [number, number, number];
  /** The piece's own flat coordinate system. */
  frame: Frame;
  /** Outline in mm, counter-clockwise, in `frame` (or in the shared frame for a flat model). */
  outline: Ring;
  /** Mesh vertex of each outline corner, in the same order as `outline`. */
  loop: number[];
  /** Holes inside the piece. Glass can't be cut with a hole, so these are reported as problems. */
  holes: Ring[];
  area: number;
  perimeter: number;
  /** Best spot for the label, and how much room there is around it (mm). */
  labelAt: Vec2;
  labelRoom: number;
}

export interface PieceSet {
  pieces: Piece[];
  /** True when every piece lies in one plane: a flat panel. Then all outlines share `sharedFrame`. */
  flat: boolean;
  sharedFrame: Frame | null;
}

export interface PieceOptions {
  /** Merge neighboring faces with the same material that lie in the same plane (for triangulated models). */
  mergeFaces: boolean;
  /** How far apart two faces' planes may be and still count as one plane (mm). */
  planeToleranceMm: number;
}

const GRAY: [number, number, number] = [0.85, 0.85, 0.85];
const ANGLE_TOLERANCE = Math.cos((1 * Math.PI) / 180);

function normalize(a: Vec3): Vec3 {
  const l = length(a);
  return l ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
}

/** A frame on the plane with this normal: "up" on paper follows world up (Y) where possible. */
export function frameFor(normal: Vec3, origin: Vec3): Frame {
  const n = normalize(normal);
  const project = (w: Vec3): Vec3 => {
    const d = dot(w, n);
    return [w[0] - d * n[0], w[1] - d * n[1], w[2] - d * n[2]];
  };
  let v = project([0, 1, 0]);
  // A horizontal piece has no "up": use the far side (-Z, Blender's +Y) as up instead.
  if (length(v) < 1e-6) v = project([0, 0, -1]);
  v = normalize(v);
  const u = cross(v, n);
  return { origin, normal: n, u, v };
}

export function toFrame(f: Frame, p: Vec3): Vec2 {
  const d = sub(p, f.origin);
  return [dot(d, f.u), dot(d, f.v)];
}

export function fromFrame(f: Frame, p: Vec2): Vec3 {
  return [
    f.origin[0] + f.u[0] * p[0] + f.v[0] * p[1],
    f.origin[1] + f.u[1] * p[0] + f.v[1] * p[1],
    f.origin[2] + f.u[2] * p[0] + f.v[2] * p[1],
  ];
}

class UnionFind {
  parent: Int32Array;
  constructor(n: number) {
    this.parent = new Int32Array(n).map((_, i) => i);
  }
  find(x: number): number {
    while (this.parent[x] !== x) {
      this.parent[x] = this.parent[this.parent[x]!]!;
      x = this.parent[x]!;
    }
    return x;
  }
  union(a: number, b: number): void {
    this.parent[this.find(a)] = this.find(b);
  }
}

export function buildPieces(model: Model, opts: PieceOptions): PieceSet {
  const { mesh, he, faceGeo } = model;
  const usable = (f: number) => he.faceStart[f]! >= 0 && faceGeo[f]!.area > 1e-9;

  // 1. Group faces into pieces. By default every face is its own piece.
  const uf = new UnionFind(mesh.faces.length);
  if (opts.mergeFaces) {
    for (let h = 0; h < he.origin.length; h++) {
      const t = he.twin[h]!;
      if (t < h) continue;
      const a = he.face[h]!;
      const b = he.face[t]!;
      if (!usable(a) || !usable(b) || mesh.faces[a]!.material !== mesh.faces[b]!.material) continue;
      const na = faceGeo[a]!.normal;
      if (dot(na, faceGeo[b]!.normal) < ANGLE_TOLERANCE) continue;
      // Same direction is not enough: the planes must also coincide.
      const pa = mesh.positions[mesh.faces[a]!.verts[0]!]!;
      const offPlane = mesh.faces[b]!.verts.some(
        (v) => Math.abs(dot(sub(mesh.positions[v]!, pa), na)) > opts.planeToleranceMm,
      );
      if (!offPlane) uf.union(a, b);
    }
  }
  const groups = new Map<number, number[]>();
  for (let f = 0; f < mesh.faces.length; f++) {
    if (!usable(f)) continue;
    const root = uf.find(f);
    const g = groups.get(root);
    if (g) g.push(f);
    else groups.set(root, [f]);
  }
  const groupList = [...groups.values()];

  // 2. Is the whole model one flat panel?
  const first = groupList[0]?.[0];
  let sharedFrame: Frame | null = null;
  if (first !== undefined) {
    const n0 = faceGeo[first]!.normal;
    const p0 = mesh.positions[mesh.faces[first]!.verts[0]!]!;
    const flat = groupList.every((g) =>
      g.every(
        (f) =>
          dot(faceGeo[f]!.normal, n0) >= ANGLE_TOLERANCE &&
          mesh.faces[f]!.verts.every((v) => Math.abs(dot(sub(mesh.positions[v]!, p0), n0)) <= opts.planeToleranceMm),
      ),
    );
    if (flat) sharedFrame = frameFor(n0, [0, 0, 0]);
  }

  // 3. Trace each group's outline and flatten it.
  const groupOf = new Int32Array(mesh.faces.length).fill(-1);
  groupList.forEach((g, gi) => g.forEach((f) => (groupOf[f] = gi)));

  const pieces: Piece[] = groupList.map((faces, gi) => {
    const loops = traceGroupBoundary(model, faces, groupOf, gi);
    const firstFace = faces[0]!;
    const normal = normalAverage(faces.map((f) => [faceGeo[f]!.normal, faceGeo[f]!.area]));
    const frame = sharedFrame ?? frameFor(normal, mesh.positions[mesh.faces[firstFace]!.verts[0]!]!);
    const rings2d = loops.map((loop) => ({ loop, ring: loop.map((v) => toFrame(frame, mesh.positions[v]!)) }));
    rings2d.sort((a, b) => Math.abs(signedArea(b.ring)) - Math.abs(signedArea(a.ring)));
    let outline = rings2d[0]?.ring ?? [];
    let outlineLoop = rings2d[0]?.loop ?? [];
    if (signedArea(outline) < 0) {
      // Shouldn't happen with consistent winding.
      outline = [...outline].reverse();
      outlineLoop = [...outlineLoop].reverse();
    }
    const holes = rings2d.slice(1).map((r) => r.ring);
    const material = mesh.faces[firstFace]!.material;
    const mat = model.materials.find((m) => m.name === material);
    const lp = labelPoint(outline);
    return {
      index: gi,
      label: '',
      faces: faces.sort((a, b) => a - b),
      material: mat ? material : null,
      color: mat ? mat.color : GRAY,
      frame,
      outline,
      loop: outlineLoop,
      holes,
      area: Math.abs(signedArea(outline)) - holes.reduce((s, h) => s + Math.abs(signedArea(h)), 0),
      perimeter: perimeter(outline) + holes.reduce((s, h) => s + perimeter(h), 0),
      labelAt: lp.point,
      labelRoom: lp.radius,
    };
  });

  assignLabels(pieces, model, !!sharedFrame);
  return { pieces, flat: !!sharedFrame, sharedFrame };
}

function normalAverage(items: [Vec3, number][]): Vec3 {
  const n: Vec3 = [0, 0, 0];
  for (const [v, w] of items) {
    n[0] += v[0] * w;
    n[1] += v[1] * w;
    n[2] += v[2] * w;
  }
  return normalize(n);
}

/** Closed vertex loops around a group of faces (outer edge plus any holes). */
function traceGroupBoundary(model: Model, faces: number[], groupOf: Int32Array, gi: number): number[][] {
  const { he } = model;
  const edges: number[] = [];
  for (const f of faces) {
    const start = he.faceStart[f]!;
    let h = start;
    do {
      const t = he.twin[h]!;
      if (t < 0 || groupOf[he.face[t]!] !== gi) edges.push(h);
      h = he.next[h]!;
    } while (h !== start);
  }
  const startsAt = new Map<number, number[]>();
  for (const h of edges) {
    const v = he.origin[h]!;
    const list = startsAt.get(v);
    if (list) list.push(h);
    else startsAt.set(v, [h]);
  }
  const used = new Set<number>();
  const loops: number[][] = [];
  for (const first of edges) {
    if (used.has(first)) continue;
    const loop: number[] = [];
    let h: number | undefined = first;
    while (h !== undefined && !used.has(h)) {
      used.add(h);
      loop.push(he.origin[h]!);
      const end: number = he.origin[he.next[h]!]!;
      h = startsAt.get(end)?.find((c) => !used.has(c));
    }
    if (loop.length >= 3) loops.push(dropStraightCorners(loop, model));
  }
  return loops;
}

/** Removes corners that sit on a straight line (left over after merging faces). */
function dropStraightCorners(loop: number[], model: Model): number[] {
  const P = model.mesh.positions;
  const out = loop.filter((v, i) => {
    const a = P[loop[(i - 1 + loop.length) % loop.length]!]!;
    const b = P[v]!;
    const c = P[loop[(i + 1) % loop.length]!]!;
    const ab = sub(b, a);
    const bc = sub(c, b);
    const la = length(ab);
    const lb = length(bc);
    if (la === 0 || lb === 0) return false;
    return length(cross(ab, bc)) / (la * lb) > 1e-6;
  });
  return out.length >= 3 ? out : loop;
}

/**
 * Labels pieces A1, A2, … in reading order: top to bottom, then left to right.
 * Lampshades are relabeled by column afterwards (see shade/shade.ts).
 */
function assignLabels(pieces: Piece[], model: Model, flat: boolean): void {
  const BAND = 5; // mm: pieces whose tops are this close count as one row
  const key = (p: Piece): [number, number] => {
    if (flat) return [p.labelAt[1], p.labelAt[0]];
    // For 3D models: height first, then the angle around the vertical axis.
    let x = 0;
    let y = 0;
    let z = 0;
    let n = 0;
    for (const f of p.faces)
      for (const v of model.mesh.faces[f]!.verts) {
        const q = model.mesh.positions[v]!;
        x += q[0];
        y += q[1];
        z += q[2];
        n++;
      }
    return [y / n, -Math.atan2(z / n, x / n)];
  };
  const keys = new Map(pieces.map((p) => [p, key(p)]));
  const sorted = [...pieces].sort((a, b) => {
    const [ya, xa] = keys.get(a)!;
    const [yb, xb] = keys.get(b)!;
    if (Math.round(ya / BAND) !== Math.round(yb / BAND)) return yb - ya;
    return xa - xb;
  });
  sorted.forEach((p, i) => (p.label = `A${i + 1}`));
  // Keep `pieces` in label order too.
  pieces.sort((a, b) => sorted.indexOf(a) - sorted.indexOf(b));
  pieces.forEach((p, i) => (p.index = i));
}
