import { interiorAngles, minWidth } from '../geom/polygon';
import type { ModelCheck } from '../mesh/checks';
import type { GlassSettings } from '../settings';
import type { Piece } from './pieces';

/** Problems with the pieces themselves: things that make glass hard or impossible to cut. */
export function checkPieces(pieces: Piece[], s: GlassSettings): ModelCheck[] {
  const narrow: Piece[] = [];
  const sharp: Piece[] = [];
  const notches: Piece[] = [];
  const holes: Piece[] = [];

  for (const p of pieces) {
    if (minWidth(p.outline) < s.minPieceMm) narrow.push(p);
    const angles = interiorAngles(p.outline);
    if (angles.some((a) => a < s.sharpAngleDeg)) sharp.push(p);
    // An inside corner much deeper than a right angle needs relief cuts or a grinder.
    if (angles.some((a) => a > 240)) notches.push(p);
    if (p.holes.length) holes.push(p);
  }

  const list = (ps: Piece[]) => {
    const names = ps.slice(0, 6).map((p) => p.label);
    return ps.length > 6 ? `${names.join(', ')} and ${ps.length - 6} more` : names.join(', ');
  };
  const faces = (ps: Piece[]) => ps.flatMap((p) => p.faces);
  const n = (ps: Piece[]) => `${ps.length} ${ps.length === 1 ? 'piece' : 'pieces'}`;

  const checks: ModelCheck[] = [];
  if (holes.length) {
    checks.push({
      id: 'piece_hole',
      severity: 'warning',
      message: `${n(holes)} with a hole in the middle (${list(holes)}). Glass can't be cut like that: split them into smaller pieces.`,
      faces: faces(holes),
    });
  }
  if (narrow.length) {
    checks.push({
      id: 'piece_narrow',
      severity: 'warning',
      message: `${n(narrow)} narrower than ${s.minPieceMm} mm (${list(narrow)}). Hard to cut and foil.`,
      faces: faces(narrow),
    });
  }
  if (sharp.length) {
    checks.push({
      id: 'piece_sharp',
      severity: 'warning',
      message: `${n(sharp)} with corners sharper than ${s.sharpAngleDeg}° (${list(sharp)}). Thin points tend to snap off.`,
      faces: faces(sharp),
    });
  }
  if (notches.length) {
    checks.push({
      id: 'piece_notch',
      severity: 'info',
      message: `${n(notches)} with deep inside corners (${list(notches)}). These need relief cuts or a grinder.`,
      faces: faces(notches),
    });
  }
  return checks;
}
