import { PAPER, type PaperSize } from '../settings';
import type { Drawing, Item, Page } from './drawing';

/** Page layout in mm. The content area is where the pattern goes; header and footer frame it. */
export interface PageGeometry {
  width: number;
  height: number;
  landscape: boolean;
  margin: number;
  header: number;
  footer: number;
  contentX: number;
  contentY: number;
  contentW: number;
  contentH: number;
  /** How much neighboring tiles overlap, so they can be lined up and taped together. */
  overlap: number;
}

/** Width of the strip on the right of every page for the vertical scale bar. */
export const SIDE_BAR = 7;

export function pageGeometry(paper: PaperSize, landscape = false): PageGeometry {
  const size = PAPER[paper];
  const width = landscape ? size.height : size.width;
  const height = landscape ? size.width : size.height;
  const margin = 8; // most printers can't print right to the edge
  const header = 7;
  const footer = 15;
  return {
    width,
    height,
    landscape,
    margin,
    header,
    footer,
    contentX: margin,
    contentY: margin + header,
    // A strip down the right side holds the vertical 100 mm check bar.
    contentW: width - 2 * margin - SIDE_BAR,
    contentH: height - 2 * margin - header - footer,
    overlap: 10,
  };
}

/** Pages needed along one side. */
function span(size: number, content: number, overlap: number): number {
  return size <= content ? 1 : Math.ceil((size - overlap) / (content - overlap));
}

/** Portrait or landscape, whichever prints this sheet on fewer pages (portrait on a tie). */
export function bestGeometry(paper: PaperSize, d: Drawing): PageGeometry {
  const count = (g: PageGeometry) => span(d.width, g.contentW, g.overlap) * span(d.height, g.contentH, g.overlap);
  const portrait = pageGeometry(paper, false);
  const landscape = pageGeometry(paper, true);
  return count(landscape) < count(portrait) ? landscape : portrait;
}

/**
 * Splits a sheet into pages. Neighboring pages overlap; registration crosses in the overlap
 * appear on both pages, so the tiles can be lined up exactly.
 */
export function tile(drawing: Drawing, g: PageGeometry, title: string): { pages: Page[]; marks: Item[] } {
  const cols = span(drawing.width, g.contentW, g.overlap);
  const rows = span(drawing.height, g.contentH, g.overlap);
  const stepX = g.contentW - g.overlap;
  const stepY = g.contentH - g.overlap;

  const pages: Page[] = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const n = r * cols + c + 1;
      const where = rows * cols > 1 ? ` · page ${n} of ${rows * cols} (row ${r + 1}, column ${c + 1})` : '';
      pages.push({
        viewX: c * stepX,
        viewY: r * stepY,
        viewW: g.contentW,
        viewH: g.contentH,
        title: title + where,
        row: r + 1,
        col: c + 1,
        rows,
        cols,
      });
    }

  // Registration crosses in the middle of each overlap strip.
  const marks: Item[] = [];
  if (rows * cols > 1) {
    const xs = Array.from({ length: cols - 1 }, (_, c) => (c + 1) * stepX + g.overlap / 2);
    const ys = Array.from({ length: rows - 1 }, (_, r) => (r + 1) * stepY + g.overlap / 2);
    const allXs = [g.overlap / 2, ...xs, Math.min(drawing.width, cols * stepX + g.overlap) - g.overlap / 2];
    const allYs = [g.overlap / 2, ...ys, Math.min(drawing.height, rows * stepY + g.overlap) - g.overlap / 2];
    const cross = (x: number, y: number) => {
      const a = 3;
      marks.push({ kind: 'line', from: [x - a, y], to: [x + a, y], stroke: '#888888', strokeWidth: 0.2 });
      marks.push({ kind: 'line', from: [x, y - a], to: [x, y + a], stroke: '#888888', strokeWidth: 0.2 });
    };
    for (const x of xs) for (const y of allYs) cross(x, y);
    for (const y of ys) for (const x of allXs) if (!xs.includes(x)) cross(x, y);
  }
  return { pages, marks };
}
