import type { Ring, Vec2 } from '../geom/polygon';

/**
 * A vector drawing in paper millimetres, y pointing down (like SVG and PDF).
 * The same drawing renders to the on-screen SVG preview and to the printable PDF.
 */
export type Item =
  | { kind: 'shape'; rings: Ring[]; fill?: string; stroke?: string; strokeWidth?: number }
  | { kind: 'line'; from: Vec2; to: Vec2; stroke: string; strokeWidth: number }
  | {
      kind: 'text';
      at: Vec2;
      text: string;
      /** Cap height in mm. */
      size: number;
      color: string;
      anchor: 'start' | 'middle' | 'end';
      bold?: boolean;
    };

export interface Drawing {
  /** Size of the whole sheet in mm. It may be larger than a page: it is then printed in tiles. */
  width: number;
  height: number;
  items: Item[];
}

/** A drawing cut into page-sized tiles for printing. */
export interface Page {
  /** Where this page's printable area sits on the sheet, in sheet mm. */
  viewX: number;
  viewY: number;
  viewW: number;
  viewH: number;
  /** Header text, e.g. "Full-size pattern · page 2 of 6 (row 1, column 2)". */
  title: string;
  /** Row and column in the tile grid (1-based), and the grid size. */
  row: number;
  col: number;
  rows: number;
  cols: number;
}

/** sRGB 0–1 → #rrggbb, optionally mixed toward white (0 = color, 1 = white). */
export function hex(color: [number, number, number], towardWhite = 0): string {
  return (
    '#' +
    color
      .map((c) => Math.round((c + (1 - c) * towardWhite) * 255))
      .map((n) => n.toString(16).padStart(2, '0'))
      .join('')
  );
}
