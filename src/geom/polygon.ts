/** 2D polygon helpers. Polygons are arrays of points; outer rings are counter-clockwise (y up). */
export type Vec2 = [number, number];
export type Ring = Vec2[];

export function signedArea(ring: Ring): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!;
    const q = ring[(i + 1) % ring.length]!;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

export function perimeter(ring: Ring): number {
  let len = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!;
    const q = ring[(i + 1) % ring.length]!;
    len += Math.hypot(q[0] - p[0], q[1] - p[1]);
  }
  return len;
}

export function ensureCCW(ring: Ring): Ring {
  return signedArea(ring) < 0 ? [...ring].reverse() : ring;
}

export interface Box2 {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function ringBounds(rings: Ring[]): Box2 {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const r of rings)
    for (const [x, y] of r) {
      if (x < b.minX) b.minX = x;
      if (y < b.minY) b.minY = y;
      if (x > b.maxX) b.maxX = x;
      if (y > b.maxY) b.maxY = y;
    }
  return b;
}

/** Andrew's monotone chain. Returns the hull counter-clockwise. */
export function convexHull(points: Vec2[]): Vec2[] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Vec2[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Vec2[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/**
 * The narrowest width of the shape: the smallest distance between two parallel lines that
 * enclose it. A glass piece narrower than this is hard to cut without it snapping.
 */
export function minWidth(ring: Ring): number {
  const hull = convexHull(ring);
  if (hull.length < 3) return 0;
  let best = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i]!;
    const b = hull[(i + 1) % hull.length]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len === 0) continue;
    let far = 0;
    for (const p of hull) {
      const d = Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / len;
      if (d > far) far = d;
    }
    if (far < best) best = far;
  }
  return best;
}

/** Interior angle at each corner, in degrees (CCW ring). Above 180 means an inside corner. */
export function interiorAngles(ring: Ring): number[] {
  const n = ring.length;
  return ring.map((p, i) => {
    const prev = ring[(i - 1 + n) % n]!;
    const next = ring[(i + 1) % n]!;
    const a1 = Math.atan2(prev[1] - p[1], prev[0] - p[0]);
    const a2 = Math.atan2(next[1] - p[1], next[0] - p[0]);
    // Angle swept from the next edge round to the previous edge, inside a CCW ring.
    let deg = ((a1 - a2) * 180) / Math.PI;
    while (deg < 0) deg += 360;
    while (deg >= 360) deg -= 360;
    return deg;
  });
}

export function pointInRing(p: Vec2, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!;
    const b = ring[j]!;
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) {
      inside = !inside;
    }
  }
  return inside;
}

function distToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

/** Signed distance from p to the ring's edge: positive inside. */
function edgeDistance(p: Vec2, ring: Ring): number {
  let d = Infinity;
  for (let i = 0; i < ring.length; i++) d = Math.min(d, distToSegment(p, ring[i]!, ring[(i + 1) % ring.length]!));
  return pointInRing(p, ring) ? d : -d;
}

/**
 * The point inside the polygon that is farthest from its edges (the "pole of inaccessibility"),
 * and that distance. This is the best spot for a label. Based on Mapbox's polylabel algorithm.
 */
export function labelPoint(ring: Ring, precision = 0.25): { point: Vec2; radius: number } {
  const b = ringBounds([ring]);
  const w = b.maxX - b.minX;
  const h = b.maxY - b.minY;
  const size = Math.min(w, h);
  const centroid = ringCentroid(ring);
  if (size === 0) return { point: centroid, radius: 0 };

  type Cell = { x: number; y: number; h: number; d: number; max: number };
  const cell = (x: number, y: number, half: number): Cell => {
    const d = edgeDistance([x, y], ring);
    return { x, y, h: half, d, max: d + half * Math.SQRT2 };
  };

  const queue: Cell[] = [];
  const half = size / 2;
  for (let x = b.minX; x < b.maxX; x += size)
    for (let y = b.minY; y < b.maxY; y += size) queue.push(cell(x + half, y + half, half));

  let best = cell(centroid[0], centroid[1], 0);
  const bboxCell = cell(b.minX + w / 2, b.minY + h / 2, 0);
  if (bboxCell.d > best.d) best = bboxCell;

  while (queue.length) {
    // Simple priority queue: take the most promising cell.
    let bi = 0;
    for (let i = 1; i < queue.length; i++) if (queue[i]!.max > queue[bi]!.max) bi = i;
    const c = queue.splice(bi, 1)[0]!;
    if (c.d > best.d) best = c;
    if (c.max - best.d <= precision) continue;
    const q = c.h / 2;
    queue.push(cell(c.x - q, c.y - q, q), cell(c.x + q, c.y - q, q), cell(c.x - q, c.y + q, q), cell(c.x + q, c.y + q, q));
  }
  return { point: [best.x, best.y], radius: Math.max(0, best.d) };
}

export function ringCentroid(ring: Ring): Vec2 {
  const a = signedArea(ring);
  if (Math.abs(a) < 1e-12) {
    const n = ring.length || 1;
    return [ring.reduce((s, p) => s + p[0], 0) / n, ring.reduce((s, p) => s + p[1], 0) / n];
  }
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!;
    const q = ring[(i + 1) % ring.length]!;
    const f = p[0] * q[1] - q[0] * p[1];
    cx += (p[0] + q[0]) * f;
    cy += (p[1] + q[1]) * f;
  }
  return [cx / (6 * a), cy / (6 * a)];
}

/**
 * Splits a simple polygon (either winding) into triangles by ear clipping. Returns index triples
 * in the ring's own winding order.
 */
export function triangulate(ring: Ring): [number, number, number][] {
  const n = ring.length;
  if (n < 3) return [];
  const ccw = signedArea(ring) >= 0;
  const idx = [...Array(n).keys()];
  if (!ccw) idx.reverse();
  const tris: [number, number, number][] = [];
  const cross2 = (a: Vec2, b: Vec2, c: Vec2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const inside = (p: Vec2, a: Vec2, b: Vec2, c: Vec2) =>
    cross2(a, b, p) >= -1e-12 && cross2(b, c, p) >= -1e-12 && cross2(c, a, p) >= -1e-12;
  let guard = 0;
  while (idx.length > 3 && guard++ < n * n) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const ia = idx[(i - 1 + idx.length) % idx.length]!;
      const ib = idx[i]!;
      const ic = idx[(i + 1) % idx.length]!;
      const a = ring[ia]!;
      const b = ring[ib]!;
      const c = ring[ic]!;
      if (cross2(a, b, c) <= 1e-12) continue; // reflex or straight
      const blocked = idx.some(
        (j) => j !== ia && j !== ib && j !== ic && inside(ring[j]!, a, b, c),
      );
      if (blocked) continue;
      tris.push([ia, ib, ic]);
      idx.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break; // degenerate: fall back to a fan for the rest
  }
  for (let i = 1; i + 1 < idx.length; i++) tris.push([idx[0]!, idx[i]!, idx[i + 1]!]);
  return ccw ? tris : tris.map(([a, b, c]) => [c, b, a]);
}
