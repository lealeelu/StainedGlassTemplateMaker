import type { CrossSection, Manifold, ManifoldToplevel } from 'manifold-3d';
import type { Vec2 } from '../geom/polygon';
import type { CutPiece } from '../pattern/cutPieces';
import type { PieceSet } from '../pieces/pieces';
import { MIN_PRINTABLE_RIB_MM, ribWidth, type GlassSettings } from '../settings';
import { toMoldMesh, type Mold, type MoldPart } from './mesh';
import { textSize, textStrokes } from './strokeFont';

export type { MoldMesh } from './mesh';

/** Dovetail tabs that lock the parts of a split mold together (mm). */
export const TAB = { neck: 10, head: 16, depth: 8, clearance: 0.15, spacing: 90, endGap: 14 };
/** Room left clear all round the printer bed for the slicer (brims, skirts, rounding). */
const BED_MARGIN = 4;

/** Width of the engraved letter strokes: two lines of a 0.4 mm nozzle. */
export const ENGRAVE_STROKE_MM = 0.8;
const MAX_LABEL_HEIGHT = 10;
const MIN_LABEL_HEIGHT = 2.5;

/**
 * Mold for a flat panel: a base plate, ribs between the pieces, a wall around the outside, and
 * each piece's label engraved into the floor of its cell.
 *
 * Cells are the cut pieces plus the clearance, so ribs come out as wide as the foil gap minus
 * twice the clearance.
 */
export function buildFlatMold(wasm: ManifoldToplevel, set: PieceSet, cut: CutPiece[], s: GlassSettings): Mold {
  const { CrossSection, Manifold } = wasm;
  const trash: { delete(): void }[] = [];
  const keep = <T extends { delete(): void }>(x: T): T => {
    trash.push(x);
    return x;
  };

  try {
    const warnings: string[] = [];
    if (!set.flat) throw new Error('This model is not flat. Molds for 3D shapes come in a later version.');

    // Whole panel outline, with hairline gaps between pieces closed.
    const panel = keep(
      keep(keep(new CrossSection(set.pieces.map((p) => p.outline))).offset(0.01, 'Miter')).offset(-0.01, 'Miter'),
    );
    const outer = keep(panel.offset(s.borderWidthMm, 'Round', 2, 48));

    const cells = cut
      .filter((c) => c.rings.length)
      .map((c) => keep(keep(new CrossSection(c.rings)).offset(s.clearanceMm, 'Miter', 4)));
    const allCells = keep(CrossSection.union(cells));
    const walls = keep(CrossSection.difference(outer, allCells));

    const rib = ribWidth(s);
    if (rib < MIN_PRINTABLE_RIB_MM) {
      warnings.push(
        `Ribs are only ${rib.toFixed(2)} mm wide (foil gap ${s.foilGapMm} mm minus ${s.clearanceMm} mm clearance on each side). Under ${MIN_PRINTABLE_RIB_MM} mm they may not print.`,
      );
    }

    // Engraved labels.
    const skipped: string[] = [];
    const labelShapes: CrossSection[] = [];
    for (const c of cut) {
      const p = c.piece;
      const room = p.labelRoom - s.foilGapMm / 2 - s.clearanceMm - 0.6;
      const h = fitLabelHeight(p.label, room);
      if (!h || !c.rings.length) {
        skipped.push(p.label);
        continue;
      }
      const strokes = keep(strokeShape(wasm, textStrokes(p.label, h, p.labelAt), ENGRAVE_STROKE_MM, keep));
      const inside = keep(keep(new CrossSection(c.rings)).offset(-0.6, 'Miter'));
      labelShapes.push(keep(CrossSection.intersection(strokes, inside)));
    }
    if (skipped.length) {
      warnings.push(`No room to engrave the label in ${skipped.length === 1 ? 'piece' : 'pieces'} ${skipped.join(', ')}.`);
    }
    const labels = keep(CrossSection.union(labelShapes));

    // 2D → 3D.
    const depth = Math.min(s.engraveDepthMm, s.baseThicknessMm - 0.6);
    const base = keep(outer.extrude(s.baseThicknessMm));
    const engraving = keep(keep(labels.extrude(depth + 0.2)).translate([0, 0, s.baseThicknessMm - depth]));
    const ribs = keep(keep(walls.extrude(s.ribHeightMm + 0.01)).translate([0, 0, s.baseThicknessMm - 0.01]));
    const mold: Manifold = keep(Manifold.union(keep(Manifold.difference(base, engraving)), ribs));

    const status = mold.status();
    if (status !== 'NoError') throw new Error(`Building the mold failed (${status}).`);

    return splitToBed(wasm, mold, outer, s, warnings, keep);
  } finally {
    for (const t of trash) t.delete();
  }
}

/** The largest label height (cap height, mm) whose box fits in a circle of radius `room`. */
export function fitLabelHeight(label: string, room: number): number | null {
  for (let h = MAX_LABEL_HEIGHT; h >= MIN_LABEL_HEIGHT; h -= 0.25) {
    const [w, hh] = textSize(label, h, ENGRAVE_STROKE_MM);
    if (Math.hypot(w / 2, hh / 2) <= room) return h;
  }
  return null;
}

/** Thickens polylines into a 2D shape: a rectangle per segment and a round dot at every corner. */
export function strokeShape(
  wasm: ManifoldToplevel,
  lines: Vec2[][],
  width: number,
  keep: <T extends { delete(): void }>(x: T) => T,
): CrossSection {
  const { CrossSection } = wasm;
  const r = width / 2;
  const parts: CrossSection[] = [];
  for (const line of lines) {
    for (let i = 0; i < line.length; i++) {
      const p = line[i]!;
      parts.push(keep(keep(CrossSection.circle(r, 12)).translate(p)));
      const q = line[i + 1];
      if (!q) continue;
      const dx = q[0] - p[0];
      const dy = q[1] - p[1];
      const len = Math.hypot(dx, dy);
      if (len === 0) continue;
      const nx = (-dy / len) * r;
      const ny = (dx / len) * r;
      parts.push(
        keep(
          new CrossSection([
            [
              [p[0] + nx, p[1] + ny],
              [p[0] - nx, p[1] - ny],
              [q[0] - nx, q[1] - ny],
              [q[0] + nx, q[1] + ny],
            ],
          ]),
        ),
      );
    }
  }
  return CrossSection.union(parts);
}

/**
 * Cuts the mold into a grid of parts that each fit the printer bed. Neighbouring parts lock
 * together with dovetail tabs, placed only where there is mold all round the joint.
 */
export function splitToBed(
  wasm: ManifoldToplevel,
  mold: Manifold,
  outer: CrossSection,
  s: GlassSettings,
  warnings: string[],
  keep: <T extends { delete(): void }>(x: T) => T,
): Mold {
  const { CrossSection, Manifold } = wasm;
  const b = mold.boundingBox();
  const W = b.max[0] - b.min[0];
  const H = b.max[1] - b.min[1];
  const Z = b.max[2] - b.min[2];
  const [bx, by, bz] = s.bedMm;
  const fits = (w: number, h: number) => (w <= bx && h <= by) || (w <= by && h <= bx);
  if (Z > bz) warnings.push(`The mold is ${Math.round(Z)} mm tall, more than your printer's ${bz} mm.`);

  if (fits(W, H)) {
    const mesh = toMoldMesh(mold, warnings);
    return { parts: [{ name: 'Mold', mesh }], preview: mesh, volumeMm3: mesh.volumeMm3, warnings, notes: [] };
  }

  // Each part is one grid cell, plus tabs reaching into its neighbours.
  const room = (bed: number) => Math.max(bed - BED_MARGIN - TAB.depth - TAB.clearance, 20);
  const grid = (ux: number, uy: number) => [Math.ceil(W / ux), Math.ceil(H / uy)] as const;
  const g1 = grid(room(bx), room(by));
  const g2 = grid(room(by), room(bx));
  const [nx, ny] = g1[0] * g1[1] <= g2[0] * g2[1] ? g1 : g2;
  const xs = Array.from({ length: nx + 1 }, (_, i) => b.min[0] + (W * i) / nx);
  const ys = Array.from({ length: ny + 1 }, (_, j) => b.min[1] + (H * j) / ny);

  const rect = (x0: number, y0: number, x1: number, y1: number) =>
    keep(
      new CrossSection([
        [
          [x0, y0],
          [x1, y0],
          [x1, y1],
          [x0, y1],
        ],
      ]),
    );
  /** A dovetail on the seam at `at` (x of a vertical seam, y of a horizontal one), pointing +x or +y. */
  const dovetail = (vertical: boolean, at: number, along: number, grow = 0) => {
    const { neck, head, depth } = TAB;
    const pts: Vec2[] = [
      [-0.5 - grow, -neck / 2 - grow],
      [depth + grow, -head / 2 - grow],
      [depth + grow, head / 2 + grow],
      [-0.5 - grow, neck / 2 + grow],
    ];
    // Swapping the axes mirrors the shape: reverse it so it stays counter-clockwise (solid).
    const ring = vertical ? pts.map(([u, v]) => [at + u, along + v] as Vec2) : pts.map(([u, v]) => [along + v, at + u] as Vec2).reverse();
    return keep(new CrossSection([ring]));
  };
  /** Tab positions along a seam: evenly spaced, and only where mold surrounds the whole joint. */
  const tabsOn = (vertical: boolean, at: number, from: number, to: number) => {
    const span = to - from - 2 * TAB.endGap;
    if (span <= 0) return [];
    const count = Math.max(1, Math.floor(span / TAB.spacing));
    const out: number[] = [];
    for (let k = 0; k < count; k++) {
      const along = from + TAB.endGap + (span * (k + 0.5)) / count;
      const m = TAB.depth + 2;
      const h = TAB.head / 2 + 2;
      const box = vertical ? rect(at - m, along - h, at + m, along + h) : rect(along - h, at - m, along + h, at + m);
      if (keep(CrossSection.intersection(box, outer)).area() >= box.area() - 1e-3) out.push(along);
    }
    return out;
  };

  // Tabs on each inner seam belong to the part on the low side (left or below).
  const right = new Map<string, number[]>(); // "i,j" -> tabs on the right edge of cell (i, j)
  const top = new Map<string, number[]>(); // "i,j" -> tabs on the top edge of cell (i, j)
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      if (i < nx - 1) right.set(`${i},${j}`, tabsOn(true, xs[i + 1]!, ys[j]!, ys[j + 1]!));
      if (j < ny - 1) top.set(`${i},${j}`, tabsOn(false, ys[j + 1]!, xs[i]!, xs[i + 1]!));
    }

  const pad = 5; // outer cells reach past the mold, so its edge isn't cut
  const cells: { i: number; j: number; piece: Manifold }[] = [];
  for (let j = ny - 1; j >= 0; j--)
    for (let i = 0; i < nx; i++) {
      const x0 = i === 0 ? xs[0]! - pad : xs[i]!;
      const x1 = i === nx - 1 ? xs[nx]! + pad : xs[i + 1]!;
      const y0 = j === 0 ? ys[0]! - pad : ys[j]!;
      const y1 = j === ny - 1 ? ys[ny]! + pad : ys[j + 1]!;
      const add = [rect(x0, y0, x1, y1)];
      for (const t of right.get(`${i},${j}`) ?? []) add.push(dovetail(true, xs[i + 1]!, t));
      for (const t of top.get(`${i},${j}`) ?? []) add.push(dovetail(false, ys[j + 1]!, t));
      const cutAway: CrossSection[] = [];
      for (const t of right.get(`${i - 1},${j}`) ?? []) cutAway.push(dovetail(true, xs[i]!, t, TAB.clearance));
      for (const t of top.get(`${i},${j - 1}`) ?? []) cutAway.push(dovetail(false, ys[j]!, t, TAB.clearance));
      let region = keep(CrossSection.union(add));
      if (cutAway.length) region = keep(CrossSection.difference(region, keep(CrossSection.union(cutAway))));
      const prism = keep(keep(region.extrude(Z + 2)).translate([0, 0, b.min[2] - 1]));
      const piece = keep(Manifold.intersection(mold, prism));
      if (!piece.isEmpty() && piece.volume() >= 1) cells.push({ i, j, piece });
    }

  const parts: MoldPart[] = cells.map(({ i, j, piece }, k) => ({
    name: `Part ${k + 1} (row ${ny - j}, column ${i + 1})`,
    mesh: toMoldMesh(piece),
  }));
  for (const [k, part] of parts.entries()) {
    const [w, h] = part.mesh.size;
    if (!fits(w, h)) {
      warnings.push(`Part ${k + 1} is ${Math.round(w)} × ${Math.round(h)} mm, bigger than your printer bed (${bx} × ${by} mm).`);
    }
  }
  const seams = [...right.values(), ...top.values()];
  const noTab = seams.filter((t) => !t.length).length;
  const notes = [
    `Too big for your ${bx} × ${by} mm printer bed, so it prints in ${parts.length} parts (${ny} ${ny === 1 ? 'row' : 'rows'} of ${nx}). ` +
      'Dovetail tabs lock neighbouring parts together: slide them in on a flat surface, then glue or tape the seams underneath.',
  ];
  if (noTab) notes.push(`${noTab} ${noTab === 1 ? 'seam has' : 'seams have'} no room for a tab: line those parts up by eye.`);
  const preview = toMoldMesh(keep(Manifold.union(cells.map(({ i, j, piece }) => keep(piece.translate([i * 12, j * 12, 0]))))));
  return { parts, preview, volumeMm3: cells.reduce((v, c) => v + c.piece.volume(), 0), warnings, notes };
}
