import { cross, dot, length, sub } from '../mesh/geometry';
import type { Vec3 } from '../mesh/types';
import type { Model } from '../model';
import type { Piece, PieceSet } from '../pieces/pieces';

/**
 * A lampshade: an open surface around a vertical axis, with a top hole and/or a bottom rim.
 * Its pieces are grouped into columns around the axis (letters) and numbered top to bottom.
 */
export interface Shade {
  /** A point on the axis, level with the bottom rim. */
  origin: Vec3;
  /** Unit vector along the axis, pointing up. */
  axis: Vec3;
  /** Horizontal unit vectors: `front` is angle 0 (Blender's -Y), `right` is angle 90° (Blender's +X). */
  front: Vec3;
  right: Vec3;
  /** Pieces per column, top to bottom. Column 0 is A, at the front; letters go on to the right. */
  columns: Piece[][];
  /** Each column's angle around the axis, in radians (0 = front, increasing to the right). */
  columnAngles: number[];
  /** +1 if the model's face normals point out of the shade, -1 if they point in. */
  outward: 1 | -1;
  /** Height from the lowest to the highest vertex along the axis (mm). */
  height: number;
}

const TAU = Math.PI * 2;

function normalize(a: Vec3): Vec3 {
  const l = length(a);
  return l ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
}

function mean(points: Vec3[]): Vec3 {
  const c: Vec3 = [0, 0, 0];
  for (const p of points) {
    c[0] += p[0];
    c[1] += p[1];
    c[2] += p[2];
  }
  const n = Math.max(1, points.length);
  return [c[0] / n, c[1] / n, c[2] / n];
}

/** Smallest difference between two angles, 0…π. */
function angleGap(a: number, b: number): number {
  const d = Math.abs(a - b) % TAU;
  return d > Math.PI ? TAU - d : d;
}

/** Column letters: A … Z, then AA, AB, … */
export function columnLetter(i: number): string {
  let s = '';
  let n = i + 1;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** Finds the lampshade shape of a 3D model, or null if it isn't one. */
export function detectShade(model: Model, set: PieceSet): Shade | null {
  if (set.flat || set.pieces.length < 3) return null;
  const P = model.mesh.positions;
  const loops = model.he.boundaryLoops.filter((l) => l.length >= 3);
  if (loops.length < 1 || loops.length > 2) return null;

  // Axis: through the centers of the open loops (vertical if there is only one).
  const centers = loops.map((l) => mean(l.map((v) => P[v]!)));
  let axis: Vec3 = [0, 1, 0];
  let origin = centers[0]!;
  if (loops.length === 2) {
    const [a, b] = centers as [Vec3, Vec3];
    const d = sub(a, b);
    // Two rims at nearly the same height (e.g. a ring band): keep the axis vertical.
    if (length(d) > 1e-6 && Math.abs(normalize(d)[1]) > Math.cos((30 * Math.PI) / 180)) {
      axis = normalize(d[1] > 0 ? d : [-d[0], -d[1], -d[2]]);
    }
    origin = a[1] < b[1] ? a : b;
  }

  // Horizontal directions: front is Blender's -Y (world +Z), right is +X.
  const flatten = (w: Vec3): Vec3 => {
    const k = dot(w, axis);
    return [w[0] - k * axis[0], w[1] - k * axis[1], w[2] - k * axis[2]];
  };
  let front = normalize(flatten([0, 0, 1]));
  if (length(front) < 0.5) front = normalize(flatten([1, 0, 0]));
  const right = normalize(cross(axis, front));
  // cross(Y, Z) = X: with a vertical axis `right` is world +X.

  const info = set.pieces.map((p) => {
    const c = mean(p.loop.map((v) => P[v]!));
    const rel = sub(c, origin);
    const r = flatten(rel);
    return {
      piece: p,
      height: dot(rel, axis),
      radius: length(r),
      angle: (Math.atan2(dot(r, right), dot(r, front)) + TAU) % TAU,
      radial: normalize(r),
    };
  });

  // Every piece must sit away from the axis, all the way around it.
  const maxRadius = Math.max(...info.map((i) => i.radius));
  if (maxRadius <= 0 || info.some((i) => i.radius < maxRadius * 0.05)) return null;
  const angles = info.map((i) => i.angle).sort((a, b) => a - b);
  let biggestGap = TAU - angles[angles.length - 1]! + angles[0]!;
  for (let i = 1; i < angles.length; i++) biggestGap = Math.max(biggestGap, angles[i]! - angles[i - 1]!);
  if (biggestGap > (120 * Math.PI) / 180) return null;

  // Faces should consistently point away from the axis (or consistently toward it).
  let facing = 0;
  let total = 0;
  for (const i of info) {
    facing += dot(i.piece.frame.normal, i.radial) * i.piece.area;
    total += i.piece.area;
  }
  if (Math.abs(facing) < 0.3 * total) return null;
  const outward: 1 | -1 = facing >= 0 ? 1 : -1;

  // Columns: one per piece along the top opening (or the only opening).
  const refLoop = loops.length === 2 ? loops[centers[0]![1] > centers[1]![1] ? 0 : 1]! : loops[0]!;
  const onRef = new Set(refLoop);
  const top = info.filter((i) => i.piece.loop.filter((v) => onRef.has(v)).length >= 2);
  if (top.length < 3) return null;
  // Start at the piece nearest the front, then go round to the right.
  const start = top.reduce((best, i) => (angleGap(i.angle, 0) < angleGap(best.angle, 0) ? i : best)).angle;
  const rel = (a: number) => (a - start + TAU + 1e-9) % TAU;
  const columnAngles = top.map((i) => i.angle).sort((a, b) => rel(a) - rel(b));

  const columns: (typeof info)[] = columnAngles.map(() => []);
  for (const i of info) {
    let best = 0;
    for (let c = 1; c < columnAngles.length; c++) {
      if (angleGap(i.angle, columnAngles[c]!) < angleGap(i.angle, columnAngles[best]!)) best = c;
    }
    columns[best]!.push(i);
  }
  for (const col of columns) {
    col.sort((a, b) => (Math.abs(a.height - b.height) > 1 ? b.height - a.height : rel(a.angle) - rel(b.angle)));
  }

  const heights = model.mesh.positions.map((p) => dot(sub(p, origin), axis));
  const lowest = Math.min(...heights);
  return {
    origin: [origin[0] + axis[0] * lowest, origin[1] + axis[1] * lowest, origin[2] + axis[2] * lowest],
    axis,
    front,
    right,
    columns: columns.map((col) => col.map((i) => i.piece)),
    columnAngles,
    outward,
    height: Math.max(...heights) - lowest,
  };
}

/** Labels a shade's pieces by column and row (A1 at the top of column A) and sorts them that way. */
export function labelShade(set: PieceSet, shade: Shade): void {
  shade.columns.forEach((col, c) => col.forEach((p, r) => (p.label = `${columnLetter(c)}${r + 1}`)));
  const order = shade.columns.flat();
  set.pieces.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  set.pieces.forEach((p, i) => (p.index = i));
}
