/** Length units a plain OBJ (one without a project file) might be in, and their size in mm. */
export const UNITS = {
  m: { label: 'Metres (Blender default)', mm: 1000 },
  cm: { label: 'Centimetres', mm: 10 },
  mm: { label: 'Millimetres', mm: 1 },
  in: { label: 'Inches', mm: 25.4 },
  ft: { label: 'Feet', mm: 304.8 },
} as const;

export type LengthUnit = keyof typeof UNITS;

export const DEFAULT_UNIT: LengthUnit = 'm';

export function isLengthUnit(x: string): x is LengthUnit {
  return Object.hasOwn(UNITS, x);
}

/** Formats a length in mm for display, e.g. "250 mm" or "250 mm (9.84 in)". */
export function formatMm(mm: number, withInches = false): string {
  const main = `${round(mm, mm >= 100 ? 0 : 1)} mm`;
  return withInches ? `${main} (${round(mm / 25.4, 2)} in)` : main;
}

function round(x: number, digits: number): string {
  return x.toFixed(digits).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
}
