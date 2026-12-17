import type { CrossSection, Manifold, ManifoldToplevel } from 'manifold-3d';
import type { Vec2 } from '../geom/polygon';
import type { CutPiece } from '../pattern/cutPieces';
import type { PieceSet } from '../pieces/pieces';
import { MIN_PRINTABLE_RIB_MM, ribWidth, type GlassSettings } from '../settings';
import { textSize, textStrokes } from './strokeFont';

/** A triangle mesh ready for preview and STL export. Z is up; the mold sits on Z = 0. */
export interface MoldMesh {
  positions: Float32Array;
  indices: Uint32Array;
  /** Overall size in mm (x, y, z). */
  size: [number, number, number];
  volumeMm3: number;
  warnings: string[];
}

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
export function buildFlatMold(wasm: ManifoldToplevel, set: PieceSet, cut: CutPiece[], s: GlassSettings): MoldMesh {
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
    let mold: Manifold = keep(Manifold.union(keep(Manifold.difference(base, engraving)), ribs));

    // Put the mold's corner at the origin, as slicers expect.
    const b = mold.boundingBox();
    mold = keep(mold.translate([-b.min[0], -b.min[1], -b.min[2]]));
    const size: [number, number, number] = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];

    const [bx, by, bz] = s.bedMm;
    const fits = (size[0] <= bx && size[1] <= by) || (size[0] <= by && size[1] <= bx);
    if (!fits || size[2] > bz) {
      warnings.push(
        `The mold is ${Math.round(size[0])} × ${Math.round(size[1])} mm, bigger than your printer bed (${bx} × ${by} mm). Splitting molds into parts comes in a later version.`,
      );
    }

    const status = mold.status();
    if (status !== 'NoError') throw new Error(`Building the mold failed (${status}).`);

    const mesh = mold.getMesh();
    const positions = new Float32Array(mesh.numVert * 3);
    for (let i = 0; i < mesh.numVert; i++) {
      positions[i * 3] = mesh.vertProperties[i * mesh.numProp]!;
      positions[i * 3 + 1] = mesh.vertProperties[i * mesh.numProp + 1]!;
      positions[i * 3 + 2] = mesh.vertProperties[i * mesh.numProp + 2]!;
    }
    return { positions, indices: new Uint32Array(mesh.triVerts), size, volumeMm3: mold.volume(), warnings };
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
function strokeShape(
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
