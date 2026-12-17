import type { ManifoldToplevel } from 'manifold-3d';
import { buildCutList, type CutList } from './bom/cutList';
import { ringBounds } from './geom/polygon';
import { formatMm } from './io/units';
import type { ModelCheck } from './mesh/checks';
import type { Model } from './model';
import { buildFlatMold } from './mold/flatMold';
import type { Mold } from './mold/mesh';
import { buildShadeMold } from './mold/shadeMold';
import { cutPieces, type CutPiece } from './pattern/cutPieces';
import { packedDrawings, panelDrawing } from './pattern/layout';
import type { PatternDocument, PatternSection } from './pattern/pdf';
import { stripDrawings, unrollStrips } from './pattern/strips';
import { pageGeometry } from './pattern/tile';
import { buildPieces, type PieceSet } from './pieces/pieces';
import { checkPieces } from './pieces/validate';
import { detectShade, labelShade, type Shade } from './shade/shade';
import type { GlassSettings } from './settings';

/** Everything derived from a model and the settings: pieces, checks, cut list and pattern. */
export interface GlassProject {
  model: Model;
  settings: GlassSettings;
  set: PieceSet;
  /** The lampshade layout (axis, columns), or null if the model isn't a lampshade. */
  shade: Shade | null;
  cut: CutPiece[];
  checks: ModelCheck[];
  cutList: CutList;
  sections: PatternSection[];
}

export function buildProject(wasm: ManifoldToplevel, model: Model, settings: GlassSettings): GlassProject {
  const set = buildPieces(model, {
    mergeFaces: settings.mergeFaces,
    planeToleranceMm: 0.5,
  });
  const shade = detectShade(model, set);
  if (shade) labelShade(set, shade);
  const cut = cutPieces(wasm, set.pieces, settings.foilGapMm);

  const checks = [...model.checks, ...checkPieces(set.pieces, settings)];
  const vanished = cut.filter((c) => c.rings.length === 0).map((c) => c.piece);
  if (vanished.length) {
    checks.push({
      id: 'piece_vanishes',
      severity: 'warning',
      message: `${vanished.map((p) => p.label).join(', ')} ${vanished.length === 1 ? 'is' : 'are'} too thin to survive the ${settings.foilGapMm} mm foil gap.`,
      faces: vanished.flatMap((p) => p.faces),
    });
  }

  const g = pageGeometry(settings.paper);
  const sections: PatternSection[] = set.flat
    ? [
        {
          title: 'Full-size pattern',
          note: 'The design at actual size, with lead lines as wide as the foil gap. Use it to lay out and check the pieces.',
          sheets: [panelDrawing(set, cut, settings, 'cartoon')],
        },
        {
          title: 'Cut pieces',
          note: `Every piece shrunk by half the foil gap (${settings.foilGapMm / 2} mm). Cut out along the lines and trace onto the glass.`,
          sheets: [panelDrawing(set, cut, settings, 'cut')],
        },
      ]
    : [
        ...(shade
          ? [
              {
                title: 'Strips',
                note: 'Each column of the shade unrolled flat, top piece at the top, with lead lines as wide as the foil gap. Use it to check the order and fit of the pieces.',
                sheets: stripDrawings(unrollStrips(shade), cut, settings, g.contentW, g.contentH, 'cartoon'),
              },
            ]
          : []),
        {
          title: 'Cut pieces',
          note: `Every piece flattened and shrunk by half the foil gap (${settings.foilGapMm / 2} mm), grouped by color.`,
          sheets: packedDrawings(cut, settings, g.contentW, g.contentH),
        },
      ];

  return {
    model,
    settings,
    set,
    shade,
    cut,
    checks,
    cutList: buildCutList(model, set.pieces, cut, settings),
    sections,
  };
}

export function patternDocument(p: GlassProject): PatternDocument {
  const [w, h] = p.model.bounds.size;
  let sizeText = `${formatMm(w)} wide × ${formatMm(h)} tall`;
  if (p.set.flat) {
    // Width and height as the panel appears on the pattern.
    const b = ringBounds(p.set.pieces.map((x) => x.outline));
    sizeText = `${formatMm(b.maxX - b.minX)} × ${formatMm(b.maxY - b.minY)}`;
  }
  return {
    name: p.model.name,
    sizeText,
    cutList: p.cutList,
    settings: p.settings,
    sections: p.sections,
    warnings: p.checks.filter((c) => c.severity === 'warning').map((c) => c.message),
  };
}

export function buildMold(wasm: ManifoldToplevel, p: GlassProject): Mold {
  if (p.shade) return buildShadeMold(wasm, p.model, p.set, p.shade, p.cut, p.settings);
  if (!p.set.flat) {
    throw new Error('Molds are made for flat panels and lampshades. Other 3D shapes come in a later version.');
  }
  const mesh = buildFlatMold(wasm, p.set, p.cut, p.settings);
  return { parts: [{ name: 'Mold', mesh }], preview: mesh, volumeMm3: mesh.volumeMm3, warnings: mesh.warnings, notes: [] };
}
