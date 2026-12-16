import type { Face, PolyMesh, Vec3 } from '../mesh/types';

export interface ObjParseResult {
  mesh: PolyMesh;
  /** File names from `mtllib` lines. */
  mtllibs: string[];
  warnings: string[];
}

/**
 * Parses Wavefront OBJ text into a polygon mesh.
 *
 * Unlike three.js's OBJLoader, faces are kept whole (no triangulation), because each face of the
 * designer's model is meant to be one glass piece. Texture coordinates and normals are ignored.
 */
export function parseObj(text: string): ObjParseResult {
  const positions: Vec3[] = [];
  const faces: Face[] = [];
  const mtllibs: string[] = [];
  const warnings: string[] = [];
  let material: string | null = null;
  let object: string | null = null;
  let group: string | null = null;
  let skippedFaces = 0;

  // Join lines that end with a backslash continuation.
  const lines = text.replace(/\\\r?\n/g, ' ').split(/\r?\n/);

  for (let lineNo = 0; lineNo < lines.length; lineNo++) {
    const line = lines[lineNo]!.trim();
    if (line === '' || line.startsWith('#')) continue;
    const space = line.search(/\s/);
    const keyword = space < 0 ? line : line.slice(0, space);
    const rest = space < 0 ? '' : line.slice(space + 1).trim();

    switch (keyword) {
      case 'v': {
        const nums = rest.split(/\s+/).map(Number);
        if (nums.length < 3 || nums.slice(0, 3).some((n) => !Number.isFinite(n))) {
          warnings.push(`Line ${lineNo + 1}: bad vertex "${line}"`);
          positions.push([0, 0, 0]); // keep numbering intact
        } else {
          positions.push([nums[0]!, nums[1]!, nums[2]!]);
        }
        break;
      }
      case 'f': {
        const verts: number[] = [];
        let ok = true;
        for (const token of rest.split(/\s+/)) {
          const raw = parseInt(token.split('/')[0]!, 10);
          // OBJ indices are 1-based; negative indices count back from the latest vertex.
          const idx = raw > 0 ? raw - 1 : raw < 0 ? positions.length + raw : NaN;
          if (!Number.isInteger(idx) || idx < 0 || idx >= positions.length) {
            ok = false;
            break;
          }
          verts.push(idx);
        }
        if (!ok || verts.length < 3) {
          skippedFaces++;
          if (skippedFaces <= 5) warnings.push(`Line ${lineNo + 1}: skipped bad face "${line}"`);
        } else {
          faces.push({ verts, material, object, group });
        }
        break;
      }
      case 'usemtl':
        material = rest || null;
        break;
      case 'o':
        object = rest || null;
        group = null;
        break;
      case 'g':
        group = rest || null;
        break;
      case 'mtllib':
        // Blender writes one file name; it may contain spaces.
        if (rest) mtllibs.push(rest);
        break;
      default:
        // vt, vn, s, l, p, curves and others are not needed.
        break;
    }
  }

  if (skippedFaces > 5) warnings.push(`…and ${skippedFaces - 5} more bad faces skipped`);
  if (faces.length === 0) warnings.push('The file has no faces.');

  return { mesh: { positions, faces }, mtllibs, warnings };
}
