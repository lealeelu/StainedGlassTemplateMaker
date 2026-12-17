import type { Model } from '../model';
import type { Piece } from '../pieces/pieces';
import type { CutPiece } from '../pattern/cutPieces';
import type { GlassSettings } from '../settings';

/**
 * Rough solder use per metre of seam, both sides of the panel: a bead about 3 mm wide on each
 * side, of 60/40 solder (8.5 g/cm³). A common rule of thumb is about 1 lb per 25 ft of seam.
 */
export const SOLDER_G_PER_M = 60;
/** A standard roll of copper foil is 36 yards. */
export const FOIL_ROLL_M = 32.9;

export interface ColorLine {
  material: string;
  color: [number, number, number];
  pieces: number;
  labels: string[];
  /** Glass area of the cut pieces, in mm². */
  areaMm2: number;
  /** Area to buy, including the waste allowance, in mm². */
  buyMm2: number;
}

export interface CutList {
  colors: ColorLine[];
  pieceCount: number;
  /** Copper foil: every cut piece's edge, plus 5% for overlaps at the ends. In mm. */
  foilMm: number;
  /** Total length of all seams (shared edges once, plus the outer edge). In mm. */
  seamMm: number;
  solderG: number;
}

export function buildCutList(model: Model, pieces: Piece[], cut: CutPiece[], s: GlassSettings): CutList {
  const byMaterial = new Map<string, ColorLine>();
  const cutByIndex = new Map(cut.map((c) => [c.piece.index, c]));
  for (const p of pieces) {
    const name = p.material ?? 'No material';
    let line = byMaterial.get(name);
    if (!line) {
      line = { material: name, color: p.color, pieces: 0, labels: [], areaMm2: 0, buyMm2: 0 };
      byMaterial.set(name, line);
    }
    line.pieces++;
    line.labels.push(p.label);
    line.areaMm2 += cutByIndex.get(p.index)?.area ?? p.area;
  }
  for (const line of byMaterial.values()) line.buyMm2 = line.areaMm2 * (1 + s.wastePercent / 100);

  const foilMm = cut.reduce((sum, c) => sum + c.perimeter, 0) * 1.05;
  const seamMm = seamLength(model, pieces);

  return {
    colors: [...byMaterial.values()].sort((a, b) => b.areaMm2 - a.areaMm2),
    pieceCount: pieces.length,
    foilMm,
    seamMm,
    solderG: (seamMm / 1000) * SOLDER_G_PER_M,
  };
}

/** Length of every edge between two pieces (counted once) plus the outer edges. */
function seamLength(model: Model, pieces: Piece[]): number {
  const { he, mesh } = model;
  const pieceOf = new Int32Array(mesh.faces.length).fill(-1);
  for (const p of pieces) for (const f of p.faces) pieceOf[f] = p.index;
  let total = 0;
  for (let h = 0; h < he.origin.length; h++) {
    const t = he.twin[h]!;
    const mine = pieceOf[he.face[h]!]!;
    if (mine < 0) continue;
    const outer = t < 0 || pieceOf[he.face[t]!]! < 0;
    if (!outer && (t < h || pieceOf[he.face[t]!] === mine)) continue;
    const a = mesh.positions[he.origin[h]!]!;
    const b = mesh.positions[he.origin[he.next[h]!]!]!;
    total += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  }
  return total;
}

export function cutListCsv(list: CutList, name: string): string {
  const rows: (string | number)[][] = [
    ['Stained glass cut list', name],
    [],
    ['Glass', 'Pieces', 'Area (cm²)', 'Area (in²)', 'Buy incl. waste (cm²)', 'Buy incl. waste (in²)', 'Labels'],
    ...list.colors.map((c) => [
      c.material,
      c.pieces,
      round(c.areaMm2 / 100, 1),
      round(c.areaMm2 / 645.16, 1),
      round(c.buyMm2 / 100, 1),
      round(c.buyMm2 / 645.16, 1),
      c.labels.join(' '),
    ]),
    [],
    ['Total pieces', list.pieceCount],
    ['Copper foil (m)', round(list.foilMm / 1000, 2)],
    ['Copper foil (ft)', round(list.foilMm / 304.8, 1)],
    ['Seam length (m)', round(list.seamMm / 1000, 2)],
    ['Solder, rough estimate (g)', Math.round(list.solderG)],
    ['Solder, rough estimate (lb)', round(list.solderG / 453.6, 2)],
  ];
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function round(x: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}
