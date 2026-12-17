import type { Vec2 } from '../geom/polygon';

/**
 * A simple single-stroke font for engraving labels into molds. Strokes have an even width, which
 * prints far more cleanly at small sizes than an outline font. Covers A–Z and 0–9.
 *
 * Each glyph is a list of polylines on a grid 4 wide and 6 tall (y up, baseline at 0).
 */
type Glyph = Vec2[][];

const O: Glyph = [[[1, 0], [0, 1], [0, 5], [1, 6], [3, 6], [4, 5], [4, 1], [3, 0], [1, 0]]];
const P: Glyph = [[[0, 0], [0, 6], [3, 6], [4, 5], [4, 4], [3, 3], [0, 3]]];

export const GLYPHS: Record<string, Glyph> = {
  A: [[[0, 0], [0, 4], [2, 6], [4, 4], [4, 0]], [[0, 3], [4, 3]]],
  B: [[[0, 3], [0, 6], [3, 6], [4, 5], [4, 4], [3, 3], [0, 3], [0, 0], [3, 0], [4, 1], [4, 2], [3, 3]]],
  C: [[[4, 5], [3, 6], [1, 6], [0, 5], [0, 1], [1, 0], [3, 0], [4, 1]]],
  D: [[[0, 0], [0, 6], [2.5, 6], [4, 4.5], [4, 1.5], [2.5, 0], [0, 0]]],
  E: [[[4, 6], [0, 6], [0, 0], [4, 0]], [[0, 3], [3, 3]]],
  F: [[[4, 6], [0, 6], [0, 0]], [[0, 3], [3, 3]]],
  G: [[[4, 5], [3, 6], [1, 6], [0, 5], [0, 1], [1, 0], [3, 0], [4, 1], [4, 3], [2, 3]]],
  H: [[[0, 0], [0, 6]], [[4, 0], [4, 6]], [[0, 3], [4, 3]]],
  I: [[[1, 6], [3, 6]], [[2, 6], [2, 0]], [[1, 0], [3, 0]]],
  J: [[[4, 6], [4, 1], [3, 0], [1, 0], [0, 1]]],
  K: [[[0, 0], [0, 6]], [[4, 6], [0, 2]], [[1.4, 3.4], [4, 0]]],
  L: [[[0, 6], [0, 0], [4, 0]]],
  M: [[[0, 0], [0, 6], [2, 3], [4, 6], [4, 0]]],
  N: [[[0, 0], [0, 6], [4, 0], [4, 6]]],
  O,
  P,
  Q: [...O, [[2.5, 1.5], [4, 0]]],
  R: [...P, [[2, 3], [4, 0]]],
  S: [[[4, 5], [3, 6], [1, 6], [0, 5], [0, 4], [1, 3], [3, 3], [4, 2], [4, 1], [3, 0], [1, 0], [0, 1]]],
  T: [[[0, 6], [4, 6]], [[2, 6], [2, 0]]],
  U: [[[0, 6], [0, 1], [1, 0], [3, 0], [4, 1], [4, 6]]],
  V: [[[0, 6], [2, 0], [4, 6]]],
  W: [[[0, 6], [1, 0], [2, 4], [3, 0], [4, 6]]],
  X: [[[0, 0], [4, 6]], [[0, 6], [4, 0]]],
  Y: [[[0, 6], [2, 3], [4, 6]], [[2, 3], [2, 0]]],
  Z: [[[0, 6], [4, 6], [0, 0], [4, 0]]],
  '0': [...O, [[0.8, 1.2], [3.2, 4.8]]], // slashed, so it can't be read as O
  '1': [[[1, 5], [2, 6], [2, 0]], [[1, 0], [3, 0]]],
  '2': [[[0, 5], [1, 6], [3, 6], [4, 5], [4, 4], [0, 0], [4, 0]]],
  '3': [[[0, 5], [1, 6], [3, 6], [4, 5], [4, 4], [3, 3], [4, 2], [4, 1], [3, 0], [1, 0], [0, 1]], [[1.5, 3], [3, 3]]],
  '4': [[[3, 0], [3, 6], [0, 2], [4, 2]]],
  '5': [[[4, 6], [0, 6], [0, 3.5], [3, 3.5], [4, 2.5], [4, 1], [3, 0], [1, 0], [0, 1]]],
  '6': [[[4, 5], [3, 6], [1, 6], [0, 5], [0, 1], [1, 0], [3, 0], [4, 1], [4, 2.5], [3, 3.5], [0, 3.5]]],
  '7': [[[0, 6], [4, 6], [1.5, 0]]],
  '8': [[[1, 3], [0, 4], [0, 5], [1, 6], [3, 6], [4, 5], [4, 4], [3, 3], [1, 3], [0, 2], [0, 1], [1, 0], [3, 0], [4, 1], [4, 2], [3, 3]]],
  '9': [[[0, 1], [1, 0], [3, 0], [4, 1], [4, 5], [3, 6], [1, 6], [0, 5], [0, 3.5], [1, 2.5], [4, 2.5]]],
  '-': [[[0.5, 3], [3.5, 3]]],
};

const GLYPH_W = 4;
const GLYPH_H = 6;
const ADVANCE = 5.5;

/** Width of a text in glyph units (excluding stroke thickness). */
function textUnits(text: string): number {
  return text.length ? (text.length - 1) * ADVANCE + GLYPH_W : 0;
}

/**
 * Polylines for `text` with capital height `height`, centered on `center`.
 * Unknown characters are skipped (left as a space).
 */
export function textStrokes(text: string, height: number, center: Vec2): Vec2[][] {
  const k = height / GLYPH_H;
  const x0 = center[0] - (textUnits(text) * k) / 2;
  const y0 = center[1] - height / 2;
  const out: Vec2[][] = [];
  [...text.toUpperCase()].forEach((ch, i) => {
    for (const line of GLYPHS[ch] ?? []) {
      out.push(line.map(([x, y]) => [x0 + (i * ADVANCE + x) * k, y0 + y * k]));
    }
  });
  return out;
}

/** Width and height of `text` at capital height `height`, including the stroke. */
export function textSize(text: string, height: number, stroke: number): [number, number] {
  return [(textUnits(text) * height) / GLYPH_H + stroke, height + stroke];
}
