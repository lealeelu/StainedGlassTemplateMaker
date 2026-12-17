import { ringBounds, type Ring, type Vec2 } from '../geom/polygon';
import type { Piece, PieceSet } from '../pieces/pieces';
import type { GlassSettings } from '../settings';
import type { CutPiece } from './cutPieces';
import { hex, type Drawing, type Item } from './drawing';

const MARGIN = 5;
export const INK = '#1d1d1b';

/** Label size (cap height, mm) that fits the room around the label point. */
export function labelSize(room: number, chars: number): number {
  // Text about 0.75 × cap height per character; keep it inside a circle of radius `room`.
  const fit = Math.min(room * 0.9, (room * 1.6) / Math.max(2, chars * 0.75));
  return Math.max(2.2, Math.min(7, fit));
}

export function tint(p: Piece, s: GlassSettings): string | undefined {
  return s.patternFill === 'tint' ? hex(p.color, 0.6) : undefined;
}

/**
 * Full-size layout of a flat panel, pieces in place.
 * - 'cartoon': the design with lead lines as wide as the foil gap.
 * - 'cut': every piece shrunk by half the foil gap: cut along these lines.
 */
export function panelDrawing(set: PieceSet, cut: CutPiece[], s: GlassSettings, mode: 'cartoon' | 'cut'): Drawing {
  const b = ringBounds(set.pieces.map((p) => p.outline));
  // Model (u, v) with v up → paper (x, y) with y down.
  const toPaper = ([u, v]: Vec2): Vec2 => [u - b.minX + MARGIN, b.maxY - v + MARGIN];
  const mapRings = (rs: Ring[]) => rs.map((r) => r.map(toPaper));

  const items: Item[] = [];
  if (mode === 'cartoon') {
    for (const p of set.pieces) {
      items.push({
        kind: 'shape',
        rings: mapRings([p.outline, ...p.holes]),
        fill: tint(p, s),
        stroke: INK,
        strokeWidth: Math.max(0.3, s.foilGapMm),
      });
    }
  } else {
    for (const c of cut) {
      if (!c.rings.length) continue;
      items.push({ kind: 'shape', rings: mapRings(c.rings), fill: tint(c.piece, s), stroke: INK, strokeWidth: 0.25 });
    }
  }
  for (const p of set.pieces) {
    items.push({
      kind: 'text',
      at: toPaper(p.labelAt),
      text: p.label,
      size: labelSize(p.labelRoom - s.foilGapMm / 2, p.label.length),
      color: INK,
      anchor: 'middle',
    });
  }
  return {
    width: b.maxX - b.minX + 2 * MARGIN,
    height: b.maxY - b.minY + 2 * MARGIN,
    items,
  };
}

/**
 * Cut pieces packed onto sheets of the given size, grouped by color. Used for 3D models, whose
 * pieces can't lie flat in place. A piece larger than a sheet gets a sheet of its own (printed in tiles).
 */
export function packedDrawings(cut: CutPiece[], s: GlassSettings, sheetW: number, sheetH: number): Drawing[] {
  const GAP = 6;
  const items = cut
    .filter((c) => c.rings.length)
    .map((c) => {
      const b = ringBounds(c.rings);
      return { c, b, w: b.maxX - b.minX, h: b.maxY - b.minY };
    })
    .sort(
      (a, b) =>
        // By color, then tallest first (rounded, so same-size pieces stay together), then by label.
        (a.c.piece.material ?? '').localeCompare(b.c.piece.material ?? '') ||
        Math.round(b.h) - Math.round(a.h) ||
        a.c.piece.index - b.c.piece.index,
    );

  const place = (d: Drawing, it: (typeof items)[number], ox: number, oy: number) => {
    // Piece coords (v up) → sheet coords (y down), top-left of its box at (ox, oy).
    const toPaper = ([u, v]: Vec2): Vec2 => [u - it.b.minX + ox, it.b.maxY - v + oy];
    const p = it.c.piece;
    d.items.push({
      kind: 'shape',
      rings: it.c.rings.map((r) => r.map(toPaper)),
      fill: tint(p, s),
      stroke: INK,
      strokeWidth: 0.25,
    });
    // The label point is on the uncut piece; it is still inside after a small inset.
    d.items.push({
      kind: 'text',
      at: toPaper(p.labelAt),
      text: p.label,
      size: labelSize(p.labelRoom - s.foilGapMm / 2, p.label.length),
      color: INK,
      anchor: 'middle',
    });
  };

  return shelfPack(
    items.map((it) => ({ w: it.w, h: it.h, draw: (d: Drawing, ox: number, oy: number) => place(d, it, ox, oy) })),
    sheetW,
    sheetH,
    GAP,
  );
}

/** Something to put on a sheet: its size, and how to draw it with its top-left corner at (ox, oy). */
export interface Block {
  w: number;
  h: number;
  draw: (d: Drawing, ox: number, oy: number) => void;
}

/**
 * Packs blocks onto sheets in rows ("shelves"), in the given order. A block larger than a sheet
 * gets a sheet of its own, with a margin (it is printed in tiles).
 */
export function shelfPack(blocks: Block[], sheetW: number, sheetH: number, gap: number): Drawing[] {
  const sheets: Drawing[] = [];
  let sheet: Drawing | null = null;
  let x = 0;
  let y = 0;
  let shelf = 0;
  for (const b of blocks) {
    if (b.w > sheetW || b.h > sheetH) {
      const big: Drawing = { width: b.w + 2 * MARGIN, height: b.h + 2 * MARGIN, items: [] };
      b.draw(big, MARGIN, MARGIN);
      sheets.push(big);
      continue;
    }
    if (sheet && x + b.w > sheetW) {
      x = 0;
      y += shelf + gap;
      shelf = 0;
    }
    if (!sheet || y + b.h > sheetH) {
      sheet = { width: sheetW, height: sheetH, items: [] };
      sheets.push(sheet);
      x = 0;
      y = 0;
      shelf = 0;
    }
    b.draw(sheet, x, y);
    x += b.w + gap;
    shelf = Math.max(shelf, b.h);
  }
  return sheets;
}
