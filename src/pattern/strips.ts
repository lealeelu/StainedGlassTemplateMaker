import { ringBounds, type Ring, type Vec2 } from '../geom/polygon';
import type { Piece } from '../pieces/pieces';
import type { GlassSettings } from '../settings';
import type { Shade } from '../shade/shade';
import type { CutPiece } from './cutPieces';
import type { Drawing } from './drawing';
import { INK, labelSize, shelfPack, tint } from './layout';

/** A rigid 2D placement: rotate by (cos, sin), then move by (tx, ty). */
interface Placement {
  cos: number;
  sin: number;
  tx: number;
  ty: number;
}

const apply = (t: Placement, [x, y]: Vec2): Vec2 => [t.cos * x - t.sin * y + t.tx, t.sin * x + t.cos * y + t.ty];

/** The placement that maps a1→b1 and the direction a1→a2 onto b1→b2. */
function fitEdge(a1: Vec2, a2: Vec2, b1: Vec2, b2: Vec2): Placement {
  const angle = Math.atan2(b2[1] - b1[1], b2[0] - b1[0]) - Math.atan2(a2[1] - a1[1], a2[0] - a1[0]);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return { cos, sin, tx: b1[0] - (cos * a1[0] - sin * a1[1]), ty: b1[1] - (sin * a1[0] + cos * a1[1]) };
}

/** One column of the shade, unrolled flat: pieces placed edge to edge, in piece (u, v) coordinates. */
export interface Strip {
  letter: string;
  pieces: { piece: Piece; place: Placement }[];
}

/**
 * Unrolls each column of the shade into a flat strip. Each piece is flattened on its own (so it is
 * exact) and then turned to meet the piece above it along their shared edge, the way the paper
 * pattern of a lampshade is laid out. The strip is turned so it runs straight down the page.
 */
export function unrollStrips(shade: Shade): Strip[] {
  return shade.columns.map((col) => {
    const placed = new Map<Piece, Placement>();
    const corner = (p: Piece, v: number): Vec2 | null => {
      const i = p.loop.indexOf(v);
      return i < 0 ? null : apply(placed.get(p)!, p.outline[i]!);
    };
    for (const p of col) {
      let place: Placement | null = null;
      for (const [q] of placed) {
        // Two corners in common = a shared edge.
        const shared = p.loop.filter((v) => q.loop.includes(v));
        if (shared.length < 2) continue;
        const [v1, v2] = shared as [number, number];
        place = fitEdge(p.outline[p.loop.indexOf(v1)]!, p.outline[p.loop.indexOf(v2)]!, corner(q, v1)!, corner(q, v2)!);
        break;
      }
      if (!place) {
        // Not touching anything placed yet: put it below the rest, with a gap.
        const sofar = [...placed].flatMap(([q, t]) => q.outline.map((c) => apply(t, c)));
        const b = sofar.length ? ringBounds([sofar]) : { minX: 0, maxX: 0, minY: 0, maxY: 0 };
        const own = ringBounds([p.outline]);
        place = { cos: 1, sin: 0, tx: b.minX - own.minX, ty: b.minY - 8 - own.maxY };
      }
      placed.set(p, place);
    }

    // Turn the strip so its first and last pieces line up vertically (top piece at the top).
    const center = (p: Piece) => {
      const t = placed.get(p)!;
      const pts = p.outline.map((c) => apply(t, c));
      return pts.reduce<Vec2>((s, c) => [s[0] + c[0] / pts.length, s[1] + c[1] / pts.length], [0, 0]);
    };
    const first = center(col[0]!);
    const last = center(col[col.length - 1]!);
    let turn = 0;
    if (col.length > 1 && Math.hypot(last[0] - first[0], last[1] - first[1]) > 1e-6) {
      turn = -Math.PI / 2 - Math.atan2(last[1] - first[1], last[0] - first[0]);
    }
    const r: Placement = { cos: Math.cos(turn), sin: Math.sin(turn), tx: 0, ty: 0 };
    const letter = col[0]!.label.replace(/\d+$/, '');
    return {
      letter,
      pieces: col.map((piece) => {
        const t = placed.get(piece)!;
        // r ∘ t
        return {
          piece,
          place: {
            cos: r.cos * t.cos - r.sin * t.sin,
            sin: r.sin * t.cos + r.cos * t.sin,
            tx: r.cos * t.tx - r.sin * t.ty,
            ty: r.sin * t.tx + r.cos * t.ty,
          },
        };
      }),
    };
  });
}

const HEADER = 9;
const PAD = 2;

/**
 * The strips at full size, packed onto page-sized sheets: lead lines as wide as the foil gap,
 * each strip headed by its letter.
 */
export function stripDrawings(
  strips: Strip[],
  cut: CutPiece[],
  s: GlassSettings,
  sheetW: number,
  sheetH: number,
  mode: 'cartoon' | 'cut',
): Drawing[] {
  const cutOf = new Map(cut.map((c) => [c.piece, c]));
  const blocks = strips.map((strip) => {
    const shapes = strip.pieces.map(({ piece, place }) => {
      const rings: Ring[] =
        mode === 'cartoon' ? [piece.outline, ...piece.holes] : (cutOf.get(piece)?.rings ?? []);
      return { piece, rings: rings.map((r) => r.map((c) => apply(place, c))), label: apply(place, piece.labelAt) };
    });
    const b = ringBounds(shapes.flatMap((x) => (x.rings.length ? x.rings : [])));
    const w = Math.max(b.maxX - b.minX, 20) + 2 * PAD;
    const h = b.maxY - b.minY + HEADER + 2 * PAD;
    return {
      w,
      h,
      draw: (d: Drawing, ox: number, oy: number) => {
        // Strip coords (v up) → paper (y down), strip centered in its block under the header.
        const dx = ox + w / 2 - (b.minX + b.maxX) / 2;
        const toPaper = ([u, v]: Vec2): Vec2 => [u + dx, b.maxY - v + oy + HEADER + PAD];
        d.items.push({
          kind: 'text',
          at: [ox + w / 2, oy + HEADER - 2.5],
          text: `Strip ${strip.letter}`,
          size: 4,
          color: INK,
          anchor: 'middle',
          bold: true,
        });
        for (const x of shapes) {
          if (!x.rings.length) continue;
          d.items.push({
            kind: 'shape',
            rings: x.rings.map((r) => r.map(toPaper)),
            fill: tint(x.piece, s),
            stroke: INK,
            strokeWidth: mode === 'cartoon' ? Math.max(0.3, s.foilGapMm) : 0.25,
          });
        }
        for (const x of shapes) {
          d.items.push({
            kind: 'text',
            at: toPaper(x.label),
            text: x.piece.label,
            size: labelSize(x.piece.labelRoom - s.foilGapMm / 2, x.piece.label.length),
            color: INK,
            anchor: 'middle',
          });
        }
      },
    };
  });
  return shelfPack(blocks, sheetW, sheetH, 4);
}
