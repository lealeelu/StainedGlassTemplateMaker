import type { CrossSection, Manifold, ManifoldToplevel, Mat4 } from 'manifold-3d';
import { triangulate, type Ring, type Vec2 } from '../geom/polygon';
import { cross, dot, length, sub } from '../mesh/geometry';
import type { Vec3 } from '../mesh/types';
import type { Model } from '../model';
import type { CutPiece } from '../pattern/cutPieces';
import type { Piece, PieceSet } from '../pieces/pieces';
import { MIN_PRINTABLE_RIB_MM, ribWidth, type GlassSettings } from '../settings';
import { columnLetter, type Shade } from '../shade/shade';
import { ENGRAVE_STROKE_MM, fitLabelHeight, strokeShape } from './flatMold';
import { toMoldMesh, type Mold, type MoldPart } from './mesh';
import { textStrokes } from './strokeFont';

/** Hole for a piece of 1.75 mm filament used as an alignment dowel. */
export const DOWEL_HOLE_MM = 2.0;
const BOSS = { across: 12, deep: 5, along: 10 };
/** How far ribs reach down into the shell, so they fuse with it. */
const RIB_ROOT = 0.8;

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
function normalize(a: Vec3): Vec3 {
  const l = length(a);
  return l ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
}

/**
 * Mold for a lampshade: the inside form the glass is laid on.
 *
 * The model's surface is the form's outer surface (the inside of the glass). It is thickened inward
 * into a shell, with ribs between the pieces, a wall along each rim (on a skirt that continues the
 * surface past the rim), and each label engraved in its cell. If it doesn't fit the printer, it is
 * cut into wedges along column lines, with bosses and dowel holes to line the parts up. A foot under
 * the bottom rim, reaching the base height below it, keeps it steady on the print bed.
 *
 * Works in "print" coordinates: Blender's axes with the shade's axis as Z and the bottom rim at
 * Z = 0 (X right, Y back).
 */
export function buildShadeMold(
  wasm: ManifoldToplevel,
  model: Model,
  set: PieceSet,
  shade: Shade,
  cut: CutPiece[],
  s: GlassSettings,
): Mold {
  const { Manifold, Mesh, CrossSection } = wasm;
  const trash: { delete(): void }[] = [];
  const keep = <T extends { delete(): void }>(x: T): T => {
    trash.push(x);
    return x;
  };

  try {
    const warnings: string[] = [];
    const T = s.shellThicknessMm;
    const back = scale(shade.front, -1);
    const toPrint = (w: Vec3): Vec3 => {
      const d = sub(w, shade.origin);
      return [dot(d, shade.right), dot(d, back), dot(d, shade.axis)];
    };
    const dirToPrint = (w: Vec3): Vec3 => [dot(w, shade.right), dot(w, back), dot(w, shade.axis)];

    // --- The surface, outward-facing ---
    const pieceOfFace = new Map<number, Piece>();
    for (const p of set.pieces) for (const f of p.faces) pieceOfFace.set(f, p);
    const faces = [...pieceOfFace.keys()];
    const Q = new Map<number, Vec3>();
    const wound = new Map<number, number[]>(); // face → verts, counter-clockwise seen from outside
    const normal = new Map<number, Vec3>(); // face → outward unit normal
    for (const f of faces) {
      const verts = [...model.mesh.faces[f]!.verts];
      if (shade.outward < 0) verts.reverse();
      wound.set(f, verts);
      normal.set(f, normalize(scale(dirToPrint(model.faceGeo[f]!.normal), shade.outward)));
      for (const v of verts) if (!Q.has(v)) Q.set(v, toPrint(model.mesh.positions[v]!));
    }
    const facesAt = new Map<number, number[]>();
    const edgeFace = new Map<string, number>(); // "a,b" (directed, outward winding) → face
    for (const f of faces) {
      const vs = wound.get(f)!;
      vs.forEach((v, i) => {
        (facesAt.get(v) ?? facesAt.set(v, []).get(v)!).push(f);
        edgeFace.set(`${v},${vs[(i + 1) % vs.length]}`, f);
      });
    }

    // --- Inward offset of each vertex so that every face plane moves in by exactly T ---
    const inward = new Map<number, Vec3>();
    for (const [v, fs] of facesAt) inward.set(v, planeOffset(fs.map((f) => normal.get(f)!), -T));

    // --- Rims: boundary edges, and a skirt continuing the surface past them ---
    const boundary: { a: number; b: number; f: number }[] = [];
    for (const [key, f] of edgeFace) {
      const [a, b] = key.split(',').map(Number) as [number, number];
      if (!edgeFace.has(`${b},${a}`)) boundary.push({ a, b, f });
    }
    const outPerp = (a: number, b: number, f: number): Vec3 => normalize(cross(normalize(sub(Q.get(b)!, Q.get(a)!)), normal.get(f)!));
    const skirt = new Map<number, Vec3>(); // boundary vertex → vector to the skirt's outer edge
    {
      const into = new Map<number, Vec3>();
      const outOf = new Map<number, Vec3>();
      for (const e of boundary) {
        const p = outPerp(e.a, e.b, e.f);
        outOf.set(e.a, p);
        into.set(e.b, p);
      }
      for (const v of new Set([...into.keys(), ...outOf.keys()])) {
        const p1 = into.get(v) ?? outOf.get(v)!;
        const p2 = outOf.get(v) ?? p1;
        const d = normalize(add(p1, p2));
        skirt.set(v, scale(d, s.borderWidthMm / Math.max(0.3, dot(d, p1))));
      }
    }

    // --- Shell mesh: outer surface, inner surface, skirt and rim walls ---
    const verts: number[] = [];
    const id = new Map<string, number>();
    const vert = (key: string, p: Vec3) => {
      let i = id.get(key);
      if (i === undefined) {
        i = verts.length / 3;
        verts.push(p[0], p[1], p[2]);
        id.set(key, i);
      }
      return i;
    };
    const O = (v: number) => vert(`o${v}`, Q.get(v)!);
    const I = (v: number) => vert(`i${v}`, add(Q.get(v)!, inward.get(v)!));
    const S = (v: number) => vert(`s${v}`, add(Q.get(v)!, skirt.get(v)!));
    const SI = (v: number) => vert(`t${v}`, add(add(Q.get(v)!, skirt.get(v)!), inward.get(v)!));
    const tris: number[] = [];
    for (const f of faces) {
      const vs = wound.get(f)!;
      for (const [a, b, c] of triangulate(planar(vs.map((v) => Q.get(v)!), normal.get(f)!))) {
        tris.push(O(vs[a]!), O(vs[b]!), O(vs[c]!));
        tris.push(I(vs[c]!), I(vs[b]!), I(vs[a]!));
      }
    }
    for (const { a, b } of boundary) {
      tris.push(S(a), S(b), O(b), S(a), O(b), O(a)); // skirt, outside
      tris.push(I(a), I(b), SI(b), I(a), SI(b), SI(a)); // skirt, inside
      tris.push(S(b), S(a), SI(a), S(b), SI(a), SI(b)); // rim wall
    }
    let shell = keep(
      new Manifold(
        new Mesh({ numProp: 3, vertProperties: new Float32Array(verts), triVerts: new Uint32Array(tris) }),
      ),
    );
    if (shell.status() !== 'NoError') throw new Error(`Building the mold shell failed (${shell.status()}).`);
    if (shell.volume() < 0) throw new Error('Building the mold shell failed (inside out).');

    // --- Ribs between pieces ---
    const rib = ribWidth(s);
    if (rib < MIN_PRINTABLE_RIB_MM) {
      warnings.push(
        `Ribs are only ${rib.toFixed(2)} mm wide (foil gap ${s.foilGapMm} mm minus ${s.clearanceMm} mm clearance on each side). Under ${MIN_PRINTABLE_RIB_MM} mm they may not print.`,
      );
    }
    const H = s.ribHeightMm;
    const solids: Manifold[] = [shell];
    for (const [key, fa] of edgeFace) {
      const [a, b] = key.split(',').map(Number) as [number, number];
      if (a > b) continue;
      const fb = edgeFace.get(`${b},${a}`);
      if (fb === undefined || pieceOfFace.get(fa) === pieceOfFace.get(fb)) continue;
      const up = normalize(add(normal.get(fa)!, normal.get(fb)!));
      const along = normalize(sub(Q.get(b)!, Q.get(a)!));
      const side = normalize(cross(along, up));
      const ends = [add(Q.get(a)!, scale(along, -rib / 2)), add(Q.get(b)!, scale(along, rib / 2))];
      const pts: Vec3[] = [];
      for (const e of ends)
        for (const w of [-rib / 2, rib / 2])
          for (const h of [-RIB_ROOT, H]) pts.push(add(add(e, scale(side, w)), scale(up, h)));
      solids.push(keep(Manifold.hull(pts)));
    }
    // Round posts where three or more pieces meet, so the ribs join cleanly at the corner.
    for (const [v, fs] of facesAt) {
      if (skirt.has(v)) continue; // rim corners are covered by the rim wall
      const pieces = new Set(fs.map((f) => pieceOfFace.get(f)));
      if (pieces.size < 3) continue;
      const up = normalize(fs.reduce<Vec3>((acc, f) => add(acc, normal.get(f)!), [0, 0, 0]));
      const side = normalize(cross(up, Math.abs(up[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
      const fwd = cross(up, side);
      const base = add(Q.get(v)!, scale(up, -RIB_ROOT));
      const post = keep(Manifold.cylinder(H + RIB_ROOT, rib / 2 + 0.05, rib / 2 + 0.05, 16));
      solids.push(keep(post.transform([...side, 0, ...fwd, 0, ...up, 0, ...base, 1] as Mat4)));
    }

    // Rim walls: from just inside the cells' edge out to the skirt's edge.
    const inset = Math.max(0, s.foilGapMm / 2 - s.clearanceMm);
    for (const { a, b, f } of boundary) {
      const n = normal.get(f)!;
      const base = [a, b].flatMap((v) => {
        const k = skirt.get(v)!;
        return [add(Q.get(v)!, scale(k, -inset / s.borderWidthMm)), add(Q.get(v)!, k)];
      });
      solids.push(keep(Manifold.hull(base.flatMap((p) => [add(p, scale(n, -RIB_ROOT)), add(p, scale(n, H))]))));
    }

    // A foot under the bottom rim: the whole end of the mold there (shell, skirt and rim wall) carried
    // straight down to a flat bottom, so it stands steady on the print bed and is solidly joined to
    // the mold. Everything in it is past the edge of the cells, so it never gets in the glass's way.
    // Its flat bottom is at least "base thickness" wide, measured in from the outside of the rim; the
    // extra width goes inward, under the hollow of the shade.
    if (s.baseThicknessMm > 0) {
      const ends = new Map<number, Vec3[]>(); // bottom-rim vertex → points of the mold's end there
      for (const { a, b, f } of boundary) {
        if (Q.get(a)![2] > shade.height / 2 || Q.get(b)![2] > shade.height / 2) continue; // top rim
        const n = normal.get(f)!;
        for (const v of [a, b]) {
          const q = Q.get(v)!;
          const k = skirt.get(v)!;
          const cellEdge = add(q, scale(k, -inset / s.borderWidthMm));
          const pts = [q, add(q, inward.get(v)!), add(q, k), add(add(q, k), inward.get(v)!), add(add(q, k), scale(n, H)), add(cellEdge, scale(n, H))];
          ends.set(v, [...(ends.get(v) ?? []), ...pts]);
        }
      }
      const lowest = Math.min(...[...ends.values()].flat().map((p) => p[2]));
      const floor = lowest - s.baseThicknessMm;
      // Widen the foot inward where the mold's own edge is narrower than the base thickness.
      const radius = (p: Vec3) => Math.hypot(p[0], p[1]);
      for (const [v, pts] of ends) {
        const outer = Math.max(...pts.map(radius));
        const inner = outer - s.footThicknessMm;
        if (inner >= Math.min(...pts.map(radius)) || inner <= 0) continue;
        const q = Q.get(v)!;
        const dir = [q[0] / radius(q), q[1] / radius(q)];
        pts.push([dir[0]! * inner, dir[1]! * inner, lowest], [dir[0]! * inner, dir[1]! * inner, floor]);
      }
      for (const { a, b } of boundary) {
        const pa = ends.get(a);
        const pb = ends.get(b);
        if (!pa || !pb) continue;
        const pts = [...pa, ...pb];
        solids.push(keep(Manifold.hull([...pts, ...pts.map((p): Vec3 => [p[0], p[1], floor])])));
      }
    }

    // --- Engraved labels ---
    const depth = Math.min(s.engraveDepthMm, T - 0.6);
    const engravings: Manifold[] = [];
    const skipped: string[] = [];
    for (const c of cut) {
      const p = c.piece;
      const room = p.labelRoom - s.foilGapMm / 2 - s.clearanceMm - 0.6;
      const h = fitLabelHeight(p.label, room);
      if (!h || !c.rings.length) {
        skipped.push(p.label);
        continue;
      }
      // Seen from outside the shade, the piece's own frame may be mirrored: flip x to read correctly.
      const flip = shade.outward < 0;
      const mx = (r: Ring): Ring => {
        const m = r.map(([x, y]): Vec2 => [flip ? -x : x, y]);
        return flip ? m.reverse() : m;
      };
      const center: Vec2 = [flip ? -p.labelAt[0] : p.labelAt[0], p.labelAt[1]];
      const strokes = keep(strokeShape(wasm, textStrokes(p.label, h, center), ENGRAVE_STROKE_MM, keep));
      const cell = keep(keep(new CrossSection(c.rings.map(mx))).offset(-0.6, 'Miter'));
      const shape: CrossSection = keep(CrossSection.intersection(strokes, cell));
      const fr = p.frame;
      const u = scale(dirToPrint(fr.u), flip ? -1 : 1);
      const v = dirToPrint(fr.v);
      const nOut = scale(dirToPrint(fr.normal), shade.outward);
      const o = toPrint(fr.origin);
      // The piece's plane, at the model surface.
      const m: Mat4 = [...u, 0, ...v, 0, ...nOut, 0, ...o, 1] as Mat4;
      engravings.push(keep(keep(keep(shape.extrude(depth + 0.3)).translate([0, 0, -depth])).transform(m)));
    }
    if (skipped.length) {
      warnings.push(`No room to engrave the label in ${skipped.length === 1 ? 'piece' : 'pieces'} ${skipped.join(', ')}.`);
    }

    let mold = keep(Manifold.union(solids));
    if (engravings.length) mold = keep(Manifold.difference(mold, keep(Manifold.union(engravings))));

    // --- Split to fit the printer ---
    const n = shade.columns.length;
    // Column angles unwrapped so they increase all the way round from column A.
    const unwrapped = [shade.columnAngles[0]!];
    for (let i = 1; i < n; i++) {
      let a = shade.columnAngles[i]!;
      while (a <= unwrapped[i - 1]!) a += 2 * Math.PI;
      unwrapped.push(a);
    }
    /** The line between column i-1 and column i (i = 0…n; cut n is cut 0 one turn later). */
    const cutAngle = (i: number) => {
      const turns = Math.floor(i / n);
      const k = i - turns * n;
      const before = k === 0 ? unwrapped[n - 1]! - 2 * Math.PI : unwrapped[k - 1]!;
      return (before + unwrapped[k]!) / 2 + turns * 2 * Math.PI;
    };
    // Points that bound the mold: surface, inner shell, skirt edge, and rib tops.
    const cloud = [...Q.keys()].flatMap((v) => {
      const q = Q.get(v)!;
      const ribTop = scale(normalize(inward.get(v)!), -(H + 0.5));
      const pts = [q, add(q, inward.get(v)!), add(q, ribTop)];
      if (skirt.has(v)) pts.push(add(q, skirt.get(v)!), add(add(q, skirt.get(v)!), ribTop));
      return pts;
    });
    // Leave 2 mm clear all round the bed for the slicer (brims, skirts, rounding).
    const usable: [number, number, number] = [s.bedMm[0] - 4, s.bedMm[1] - 4, s.bedMm[2]];
    const fits = (size: [number, number, number], bed: [number, number, number]) =>
      ((size[0] <= bed[0] + 0.01 && size[1] <= bed[1] + 0.01) || (size[0] <= bed[1] + 0.01 && size[1] <= bed[0] + 0.01)) &&
      size[2] <= bed[2] + 0.01;
    // A quick estimate from points picks where to start; the real parts have the final say.
    const estimate = chooseSplit(n, (gs) => gs.every((g) => fitsBed(wedgePoints(cloud, cutAngle(g[0]!), cutAngle(g[1]!)), usable)));

    // Outer surface triangles, for placing the alignment bosses.
    const outerTris: [Vec3, Vec3, Vec3, Vec3][] = [];
    for (const f of faces) {
      const vs = wound.get(f)!;
      for (const [a, b, c] of triangulate(planar(vs.map((v) => Q.get(v)!), normal.get(f)!))) {
        outerTris.push([Q.get(vs[a]!)!, Q.get(vs[b]!)!, Q.get(vs[c]!)!, normal.get(f)!]);
      }
    }
    /** The mold with bosses and dowel holes across every cut, at a third and two thirds of the height. */
    const withBosses = (groups: [number, number][]): { mold: Manifold; missing: number } => {
      if (groups.length < 2) return { mold, missing: 0 };
      const bosses: Manifold[] = [];
      const holes: Manifold[] = [];
      let missing = 0;
      for (const [start] of groups) {
        const theta = cutAngle(start);
        const dir: Vec3 = [Math.sin(theta), -Math.cos(theta), 0];
        const across: Vec3 = [Math.cos(theta), Math.sin(theta), 0];
        for (const k of [1 / 3, 2 / 3]) {
          const hit = raycast(outerTris, [0, 0, shade.height * k], dir);
          if (!hit) {
            missing++;
            continue;
          }
          const r = normalize(sub(hit.normal, scale(across, dot(hit.normal, across))));
          const m3 = cross(across, r);
          const center = add(hit.point, scale(r, -(T - 0.4 + BOSS.deep / 2 + 0.2)));
          const box = keep(Manifold.cube([BOSS.across, BOSS.deep + 0.4, BOSS.along], true));
          bosses.push(keep(box.transform([...across, 0, ...r, 0, ...m3, 0, ...center, 1] as Mat4)));
          // A cylinder runs along Z: turn it to run across the cut.
          const hole = keep(Manifold.cylinder(BOSS.across + 2, DOWEL_HOLE_MM / 2, DOWEL_HOLE_MM / 2, 24, true));
          holes.push(keep(hole.transform([...r, 0, ...m3, 0, ...across, 0, ...center, 1] as Mat4)));
        }
      }
      if (!bosses.length) return { mold, missing };
      const bossed = keep(Manifold.union([mold, ...bosses]));
      return { mold: keep(Manifold.difference(bossed, keep(Manifold.union(holes)))), missing };
    };

    /** Cuts the mold into these parts and lays each one out for printing. */
    const makeParts = (groups: [number, number][]) => {
      const { mold: whole, missing } = withBosses(groups);
      const parts = groups.map((g) => {
        const a0 = cutAngle(g[0]);
        const a1 = cutAngle(g[1]);
        const piece = groups.length === 1 ? whole : keep(wedge(wasm, whole, a0, a1, keep));
        const mesh = toMoldMesh(keep(piece.rotate([0, 0, bestTurn(piece, usable)])));
        return { g, piece, mid: (a0 + a1) / 2, mesh };
      });
      return { whole, missing, parts, allFit: parts.every((p) => fits(p.mesh.size, usable)) };
    };

    let attempt = makeParts(splitInto(n, estimate?.length ?? n));
    while (!attempt.allFit && attempt.parts.length < n) attempt = makeParts(splitInto(n, attempt.parts.length + 1));
    if (attempt.whole.status() !== 'NoError') throw new Error(`Building the mold failed (${attempt.whole.status()}).`);
    if (attempt.missing) {
      warnings.push(`${attempt.missing} alignment ${attempt.missing === 1 ? 'boss' : 'bosses'} could not be placed.`);
    }

    // --- Parts, and an exploded preview ---
    const count = attempt.parts.length;
    const name = (g: [number, number]) => {
      const first = columnLetter(g[0] % n);
      const last = columnLetter((g[1] - 1) % n);
      return first === last ? `column ${first}` : `columns ${first}–${last}`;
    };
    const result: MoldPart[] = [];
    const previews: Manifold[] = [];
    for (const [i, { g, piece, mid, mesh }] of attempt.parts.entries()) {
      if (!fits(mesh.size, s.bedMm)) {
        const [x, y, z] = mesh.size.map(Math.round);
        warnings.push(
          count === 1
            ? `The mold is ${x} × ${y} × ${z} mm, bigger than your printer bed, even though it can't be split further.`
            : `Part ${i + 1} is ${x} × ${y} × ${z} mm, bigger than your printer bed, even split one column per part.`,
        );
      }
      result.push({ name: count === 1 ? 'Mold' : `Part ${i + 1} (${name(g)})`, mesh });
      const push = count === 1 ? 0 : 10;
      previews.push(keep(piece.translate([Math.sin(mid) * push, -Math.cos(mid) * push, 0])));
    }
    const notes: string[] = [];
    if (count > 1) {
      notes.push(
        `Printed in ${count} parts. Line them up with pieces of 1.75 mm filament in the ${DOWEL_HOLE_MM} mm holes, then glue or tape them together.`,
      );
    }
    const preview = toMoldMesh(keep(Manifold.union(previews)));
    return { parts: result, preview, volumeMm3: attempt.whole.volume(), warnings, notes };
  } finally {
    for (const t of trash) t.delete();
  }
}

/**
 * The vector that moves a vertex so each of its faces' planes moves by `d` along its normal.
 * Exact for up to three distinct planes (and for symmetric corners); a least-squares fit beyond.
 */
export function planeOffset(normals: Vec3[], d: number): Vec3 {
  const ns: Vec3[] = [];
  for (const n of normals) if (!ns.some((m) => dot(m, n) > 0.9999)) ns.push(n);
  if (ns.length === 1) return scale(ns[0]!, d);
  // Solve (AᵀA + λI) x = Aᵀb with b = d for every row: λ keeps it stable when the planes are few.
  const M = [
    [1e-6, 0, 0],
    [0, 1e-6, 0],
    [0, 0, 1e-6],
  ];
  const r = [0, 0, 0];
  for (const n of ns)
    for (let i = 0; i < 3; i++) {
      r[i]! += n[i]! * d;
      for (let j = 0; j < 3; j++) M[i]![j]! += n[i]! * n[j]!;
    }
  const x = solve3(M, r);
  // Very sharp folds would send the corner far away; cap it.
  const l = length(x);
  const cap = Math.abs(d) * 3;
  return l > cap ? scale(x, cap / l) : x;
}

function solve3(m: number[][], r: number[]): Vec3 {
  const det = (a: number[][]) =>
    a[0]![0]! * (a[1]![1]! * a[2]![2]! - a[1]![2]! * a[2]![1]!) -
    a[0]![1]! * (a[1]![0]! * a[2]![2]! - a[1]![2]! * a[2]![0]!) +
    a[0]![2]! * (a[1]![0]! * a[2]![1]! - a[1]![1]! * a[2]![0]!);
  const D = det(m);
  const col = (k: number) => det(m.map((row, i) => row.map((v, j) => (j === k ? r[i]! : v))));
  return [col(0) / D, col(1) / D, col(2) / D];
}

/** A face's corners in 2D, on its own plane (for triangulating). */
function planar(pts: Vec3[], n: Vec3): Ring {
  const helper: Vec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = normalize(cross(helper, n));
  const v = cross(n, u);
  // u × v = n, so a face that is counter-clockwise seen from outside stays counter-clockwise.
  return pts.map((p): Vec2 => [dot(p, u), dot(p, v)]);
}

/** Points whose angle (0 = front, increasing to the right) is between a0 and a1. */
function wedgePoints(points: Vec3[], a0: number, a1: number): Vec3[] {
  const span = a1 - a0;
  if (span >= 2 * Math.PI - 1e-9) return points;
  return points.filter((p) => {
    const a = Math.atan2(p[0], -p[1]);
    const rel = (((a - a0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    // Points right on the first cut can come out a hair under a full turn: count them in.
    return rel <= span + 1e-6 || rel >= 2 * Math.PI - 1e-6;
  });
}

/** Does this point cloud fit the bed, turned the best way about Z? */
function fitsBed(points: Vec3[], bed: [number, number, number]): boolean {
  if (!points.length) return true;
  const zs = points.map((p) => p[2]);
  if (Math.max(...zs) - Math.min(...zs) > bed[2]) return false;
  for (let deg = 0; deg < 180; deg += 3) {
    const [w, h] = footprint(points, (deg * Math.PI) / 180);
    if ((w <= bed[0] && h <= bed[1]) || (w <= bed[1] && h <= bed[0])) return true;
  }
  return false;
}

function footprint(points: Vec3[], turn: number): [number, number] {
  const c = Math.cos(turn);
  const s = Math.sin(turn);
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const [x, y] of points) {
    const X = c * x - s * y;
    const Y = s * x + c * y;
    x0 = Math.min(x0, X);
    x1 = Math.max(x1, X);
    y0 = Math.min(y0, Y);
    y1 = Math.max(y1, Y);
  }
  return [x1 - x0, y1 - y0];
}

/** Rotation about Z (degrees) that best fits the part on the bed. */
function bestTurn(m: Manifold, bed: [number, number, number]): number {
  const mesh = m.getMesh();
  const pts: Vec3[] = [];
  for (let i = 0; i < mesh.numVert; i++) {
    const o = i * mesh.numProp;
    pts.push([mesh.vertProperties[o]!, mesh.vertProperties[o + 1]!, mesh.vertProperties[o + 2]!]);
  }
  let best = 0;
  let bestScore = Infinity;
  for (let deg = 0; deg < 180; deg += 1) {
    const [w, h] = footprint(pts, (deg * Math.PI) / 180);
    // Prefer orientations that fit; among those, the smallest footprint.
    const over = Math.max(0, w - bed[0]) + Math.max(0, h - bed[1]);
    const score = over * 1e6 + w * h;
    if (score < bestScore) {
      bestScore = score;
      best = deg;
    }
  }
  return best;
}

/** Columns 0…n-1 split into k runs of nearly equal length, each as [first column, one past the last]. */
export function splitInto(n: number, k: number): [number, number][] {
  const groups: [number, number][] = [];
  for (let i = 0; i < k; i++) groups.push([Math.round((i * n) / k), Math.round(((i + 1) * n) / k)]);
  return groups;
}

/** The fewest runs (k = 1, 2, …) for which `fits` says yes, or null if even one column per part fails. */
export function chooseSplit(n: number, fits: (groups: [number, number][]) => boolean): [number, number][] | null {
  for (let k = 1; k <= n; k++) {
    const groups = splitInto(n, k);
    if (fits(groups)) return groups;
  }
  return null;
}

/** The part of the mold between two cut angles, through the axis (Z). */
function wedge(
  wasm: ManifoldToplevel,
  m: Manifold,
  a0: number,
  a1: number,
  keep: <T extends { delete(): void }>(x: T) => T,
): Manifold {
  if (a1 - a0 > Math.PI + 1e-9) {
    // A plane pair can only cut out up to half a turn: make wider parts from two halves.
    const mid = (a0 + a1) / 2;
    return wasm.Manifold.union([keep(wedge(wasm, m, a0, mid, keep)), keep(wedge(wasm, m, mid, a1, keep))]);
  }
  // Keep the side of each cut plane that faces into the wedge.
  const first = keep(m.trimByPlane([Math.cos(a0), Math.sin(a0), 0], 0));
  return first.trimByPlane([-Math.cos(a1), -Math.sin(a1), 0], 0);
}

/** First hit of a ray from `from` along `dir` with the triangles (each with its face normal). */
function raycast(tris: [Vec3, Vec3, Vec3, Vec3][], from: Vec3, dir: Vec3): { point: Vec3; normal: Vec3 } | null {
  let best: { t: number; normal: Vec3 } | null = null;
  for (const [a, b, c, n] of tris) {
    const e1 = sub(b, a);
    const e2 = sub(c, a);
    const p = cross(dir, e2);
    const det = dot(e1, p);
    if (Math.abs(det) < 1e-12) continue;
    const tv = sub(from, a);
    const u = dot(tv, p) / det;
    if (u < 0 || u > 1) continue;
    const q = cross(tv, e1);
    const v = dot(dir, q) / det;
    if (v < 0 || u + v > 1) continue;
    const t = dot(e2, q) / det;
    if (t > 0 && (!best || t < best.t)) best = { t, normal: n };
  }
  return best ? { point: add(from, scale(dir, best.t)), normal: best.normal } : null;
}
