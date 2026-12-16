import type { PolyMesh, Vec3 } from './types';

export function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function length(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

function facePoints(mesh: PolyMesh, faceIndex: number): Vec3[] {
  const face = mesh.faces[faceIndex];
  if (!face) throw new RangeError(`No face ${faceIndex}`);
  return face.verts.map((v) => {
    const p = mesh.positions[v];
    if (!p) throw new RangeError(`Face ${faceIndex} uses missing vertex ${v}`);
    return p;
  });
}

/**
 * Newell's method: a robust normal for any polygon, including non-planar and concave ones.
 * The length of the returned (unnormalized) vector is twice the polygon's area.
 */
export function newellNormal(points: Vec3[]): Vec3 {
  const n: Vec3 = [0, 0, 0];
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    n[0] += (a[1] - b[1]) * (a[2] + b[2]);
    n[1] += (a[2] - b[2]) * (a[0] + b[0]);
    n[2] += (a[0] - b[0]) * (a[1] + b[1]);
  }
  return n;
}

export function centroid(points: Vec3[]): Vec3 {
  const c: Vec3 = [0, 0, 0];
  for (const p of points) {
    c[0] += p[0];
    c[1] += p[1];
    c[2] += p[2];
  }
  const k = points.length || 1;
  return [c[0] / k, c[1] / k, c[2] / k];
}

export interface FaceGeometry {
  /** Unit normal, or [0,0,0] for a degenerate face. */
  normal: Vec3;
  area: number;
  /** Largest distance of any corner from the face's best-fit plane. 0 for a perfectly flat face. */
  flatnessError: number;
}

export function faceGeometry(mesh: PolyMesh, faceIndex: number): FaceGeometry {
  const pts = facePoints(mesh, faceIndex);
  const n = newellNormal(pts);
  const len = length(n);
  const area = len / 2;
  if (len === 0) return { normal: [0, 0, 0], area: 0, flatnessError: 0 };
  const unit: Vec3 = [n[0] / len, n[1] / len, n[2] / len];
  const c = centroid(pts);
  let err = 0;
  for (const p of pts) err = Math.max(err, Math.abs(dot(sub(p, c), unit)));
  return { normal: unit, area, flatnessError: err };
}

export interface Bounds {
  min: Vec3;
  max: Vec3;
  size: Vec3;
}

export function bounds(positions: Vec3[]): Bounds {
  if (positions.length === 0) return { min: [0, 0, 0], max: [0, 0, 0], size: [0, 0, 0] };
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const p of positions) {
    for (let i = 0; i < 3; i++) {
      if (p[i]! < min[i]!) min[i] = p[i]!;
      if (p[i]! > max[i]!) max[i] = p[i]!;
    }
  }
  return { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] };
}
