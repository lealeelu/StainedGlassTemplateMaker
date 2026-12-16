import type { PolyMesh } from './types';

/**
 * Half-edge connectivity for a polygon mesh.
 *
 * Every face corner gives one half-edge running from that corner to the next one.
 * Half-edges of neighboring faces that share an edge are each other's `twin`.
 * A half-edge with no twin lies on an open boundary (for example the rim of a lampshade).
 *
 * Meshes from real models are not always clean, so building never throws on bad topology.
 * Problems are collected in `issues` instead.
 */
export interface HalfEdgeMesh {
  vertexCount: number;
  faceCount: number;
  /** Start vertex of each half-edge. */
  origin: Int32Array;
  /** Face each half-edge belongs to. */
  face: Int32Array;
  /** Next half-edge around the same face. */
  next: Int32Array;
  /** Opposite half-edge on the neighboring face, or -1 on a boundary or non-manifold edge. */
  twin: Int32Array;
  /** First half-edge of each face (-1 for a skipped degenerate face). */
  faceStart: Int32Array;
  /** Number of distinct (undirected) edges. */
  edgeCount: number;
  /** Closed loops of boundary vertices, e.g. a lampshade's top hole and bottom rim. */
  boundaryLoops: number[][];
  /** Groups of faces connected through shared edges. */
  components: number[][];
  issues: TopologyIssues;
}

export interface TopologyIssues {
  /** Faces with fewer than 3 distinct corners. These are skipped. */
  degenerateFaces: number[];
  /** Edges shared by more than 2 faces, as vertex pairs. */
  nonManifoldEdges: [number, number][];
  /** Edges where both neighboring faces run the same direction (their normals disagree). */
  flippedEdges: [number, number][];
  /** Vertices that no face uses. */
  unusedVertices: number;
}

function edgeKey(a: number, b: number): string {
  return a < b ? `${a},${b}` : `${b},${a}`;
}

export function buildHalfEdgeMesh(mesh: PolyMesh): HalfEdgeMesh {
  const vertexCount = mesh.positions.length;
  const faceCount = mesh.faces.length;

  const degenerateFaces: number[] = [];
  let total = 0;
  const cleaned: number[][] = mesh.faces.map((f, fi) => {
    // Drop consecutive duplicate corners (including last == first).
    const out: number[] = [];
    for (const v of f.verts) if (out[out.length - 1] !== v) out.push(v);
    while (out.length > 1 && out[0] === out[out.length - 1]) out.pop();
    if (new Set(out).size < 3) {
      degenerateFaces.push(fi);
      return [];
    }
    total += out.length;
    return out;
  });

  const origin = new Int32Array(total);
  const face = new Int32Array(total);
  const next = new Int32Array(total);
  const twin = new Int32Array(total).fill(-1);
  const faceStart = new Int32Array(faceCount).fill(-1);

  let h = 0;
  for (let fi = 0; fi < faceCount; fi++) {
    const verts = cleaned[fi]!;
    if (verts.length === 0) continue;
    faceStart[fi] = h;
    for (let i = 0; i < verts.length; i++) {
      origin[h + i] = verts[i]!;
      face[h + i] = fi;
      next[h + i] = h + ((i + 1) % verts.length);
    }
    h += verts.length;
  }

  // Group half-edges by undirected edge.
  const byEdge = new Map<string, number[]>();
  for (let i = 0; i < total; i++) {
    const key = edgeKey(origin[i]!, origin[next[i]!]!);
    const list = byEdge.get(key);
    if (list) list.push(i);
    else byEdge.set(key, [i]);
  }

  const nonManifoldEdges: [number, number][] = [];
  const flippedEdges: [number, number][] = [];
  const boundary: number[] = [];
  for (const list of byEdge.values()) {
    const a = origin[list[0]!]!;
    const b = origin[next[list[0]!]!]!;
    if (list.length === 1) {
      boundary.push(list[0]!);
    } else if (list.length === 2) {
      const [h0, h1] = list as [number, number];
      if (origin[h0] === origin[h1]) flippedEdges.push([a, b]);
      twin[h0] = h1;
      twin[h1] = h0;
    } else {
      nonManifoldEdges.push([a, b]);
    }
  }

  const used = new Uint8Array(vertexCount);
  for (let i = 0; i < total; i++) used[origin[i]!] = 1;
  let unusedVertices = 0;
  for (let v = 0; v < vertexCount; v++) if (!used[v]) unusedVertices++;

  return {
    vertexCount,
    faceCount,
    origin,
    face,
    next,
    twin,
    faceStart,
    edgeCount: byEdge.size,
    boundaryLoops: traceBoundaryLoops(boundary, origin, next),
    components: findComponents(faceCount, faceStart, next, twin, face, degenerateFaces),
    issues: { degenerateFaces, nonManifoldEdges, flippedEdges, unusedVertices },
  };
}

/** Chain boundary half-edges end-to-start into closed loops. */
function traceBoundaryLoops(boundary: number[], origin: Int32Array, next: Int32Array): number[][] {
  const startsAt = new Map<number, number[]>();
  for (const h of boundary) {
    const v = origin[h]!;
    const list = startsAt.get(v);
    if (list) list.push(h);
    else startsAt.set(v, [h]);
  }
  const done = new Set<number>();
  const loops: number[][] = [];
  for (const first of boundary) {
    if (done.has(first)) continue;
    const loop: number[] = [];
    let h: number | undefined = first;
    while (h !== undefined && !done.has(h)) {
      done.add(h);
      loop.push(origin[h]!);
      const end: number = origin[next[h]!]!;
      h = startsAt.get(end)?.find((c) => !done.has(c));
    }
    loops.push(loop);
  }
  return loops;
}

function findComponents(
  faceCount: number,
  faceStart: Int32Array,
  next: Int32Array,
  twin: Int32Array,
  face: Int32Array,
  degenerate: number[],
): number[][] {
  const skip = new Set(degenerate);
  const seen = new Uint8Array(faceCount);
  const components: number[][] = [];
  for (let f0 = 0; f0 < faceCount; f0++) {
    if (seen[f0] || skip.has(f0)) continue;
    const comp: number[] = [];
    const stack = [f0];
    seen[f0] = 1;
    while (stack.length) {
      const f = stack.pop()!;
      comp.push(f);
      const start = faceStart[f]!;
      let h = start;
      do {
        const t = twin[h]!;
        if (t >= 0) {
          const nf = face[t]!;
          if (!seen[nf]) {
            seen[nf] = 1;
            stack.push(nf);
          }
        }
        h = next[h]!;
      } while (h !== start);
    }
    components.push(comp.sort((a, b) => a - b));
  }
  return components;
}

/** Faces that share an edge with the given face. */
export function faceNeighbors(he: HalfEdgeMesh, f: number): number[] {
  const start = he.faceStart[f]!;
  if (start < 0) return [];
  const out: number[] = [];
  let h = start;
  do {
    const t = he.twin[h]!;
    if (t >= 0) out.push(he.face[t]!);
    h = he.next[h]!;
  } while (h !== start);
  return out;
}
