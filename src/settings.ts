/** Everything the user can adjust for patterns, molds and the cut list. All lengths in mm. */
export interface GlassSettings {
  /** Space between neighboring pieces for copper foil and solder. */
  foilGapMm: number;
  /** Extra room around each piece in its mold cell. */
  clearanceMm: number;
  glassThicknessMm: number;
  /** Height of the mold ribs above the base plate. */
  ribHeightMm: number;
  /** "Base height" in the page: the flat mold's base plate, or a lampshade mold's foot. */
  baseThicknessMm: number;
  /** How wide a lampshade mold's foot is at the bottom, measured in from the outside of the rim. */
  footThicknessMm: number;
  /** Wall thickness of a lampshade mold's shell. */
  shellThicknessMm: number;
  /** Width of the wall around the outside of a flat mold. */
  borderWidthMm: number;
  /** Depth of the engraved labels in the mold. */
  engraveDepthMm: number;
  /** Pieces narrower than this are hard to cut. */
  minPieceMm: number;
  /** Corners sharper than this (degrees) tend to snap off. */
  sharpAngleDeg: number;
  /** Extra glass to buy for breakage and offcuts, as a percentage. */
  wastePercent: number;
  paper: PaperSize;
  /** Fill pieces with a light tint of their glass color, or print outlines only (saves ink). */
  patternFill: 'tint' | 'outline';
  /** Merge neighboring same-color faces in one plane into one piece (for triangulated models). */
  mergeFaces: boolean;
  /** Printer build volume. */
  bedMm: [number, number, number];
}

export type PaperSize = 'letter' | 'a4';

export const PAPER: Record<PaperSize, { label: string; width: number; height: number }> = {
  letter: { label: 'Letter (8.5 × 11 in)', width: 215.9, height: 279.4 },
  a4: { label: 'A4 (210 × 297 mm)', width: 210, height: 297 },
};

export const DEFAULT_SETTINGS: GlassSettings = {
  foilGapMm: 1.0,
  clearanceMm: 0.1,
  glassThicknessMm: 3.0,
  ribHeightMm: 2.0,
  baseThicknessMm: 2.0,
  shellThicknessMm: 2.5,
  footThicknessMm: 8,
  borderWidthMm: 3.0,
  engraveDepthMm: 0.4,
  minPieceMm: 12,
  sharpAngleDeg: 30,
  wastePercent: 15,
  paper: 'letter',
  patternFill: 'tint',
  mergeFaces: false,
  bedMm: [256, 256, 256],
};

/** Rib width in the mold: whatever the foil gap leaves after the clearance on both sides. */
export function ribWidth(s: GlassSettings): number {
  return s.foilGapMm - 2 * s.clearanceMm;
}

/** Ribs thinner than this rarely print well with a 0.4 mm nozzle. */
export const MIN_PRINTABLE_RIB_MM = 0.8;
