import type { ManifoldToplevel } from 'manifold-3d';
import { rings } from '../geom/manifold';
import { perimeter, signedArea, type Ring } from '../geom/polygon';
import type { Piece } from '../pieces/pieces';

/** A piece at the size to cut it: shrunk by half the foil gap on every side. */
export interface CutPiece {
  piece: Piece;
  /** Outer ring(s) CCW, holes CW, in the same coordinates as piece.outline. Empty if nothing is left. */
  rings: Ring[];
  area: number;
  perimeter: number;
}

export function cutPieces(wasm: ManifoldToplevel, pieces: Piece[], foilGapMm: number): CutPiece[] {
  const { CrossSection } = wasm;
  return pieces.map((piece) => {
    const shape = new CrossSection([piece.outline, ...piece.holes.map((h) => [...h].reverse())]);
    // Miter keeps corners sharp like the real piece; the limit stops very thin points from spiking.
    const inset = shape.offset(-foilGapMm / 2, 'Miter', 4);
    const out = rings(inset);
    shape.delete();
    inset.delete();
    return {
      piece,
      rings: out,
      area: out.reduce((s, r) => s + signedArea(r), 0),
      perimeter: out.reduce((s, r) => s + perimeter(r), 0),
    };
  });
}
