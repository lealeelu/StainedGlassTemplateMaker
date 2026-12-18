import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ManifoldToplevel } from 'manifold-3d';
import { beforeAll, describe, expect, it } from 'vitest';
import { cutListCsv } from '../src/bom/cutList';
import { loadManifold } from '../src/geom/manifold';
import { convexHull, interiorAngles, labelPoint, minWidth, signedArea, type Ring } from '../src/geom/polygon';
import { parseProject } from '../src/io/project';
import { buildModel, type Model } from '../src/model';
import { fitLabelHeight } from '../src/mold/flatMold';
import { toBinaryStl } from '../src/mold/stl';
import { GLYPHS } from '../src/mold/strokeFont';
import { buildPatternPdf } from '../src/pattern/pdf';
import { drawingToSvg } from '../src/pattern/svg';
import { bestGeometry, pageGeometry, tile } from '../src/pattern/tile';
import { buildMold, buildProject, patternDocument } from '../src/project';
import { DEFAULT_SETTINGS, PAPER, type GlassSettings, type PaperSize } from '../src/settings';

/** Set SG_OUT to a folder to also write the PDFs and STLs there for a visual check. */
const OUT = process.env.SG_OUT;

let wasm: ManifoldToplevel;
beforeAll(async () => {
  wasm = await loadManifold();
});

function load(dir: string, name: string): Model {
  const read = (f: string) => readFileSync(join(dir, name, f), 'utf8');
  const project = parseProject(read(`${name}.sg.json`));
  return buildModel(
    { objName: project.obj, objText: read(project.obj), mtlText: project.mtl ? read(project.mtl) : undefined, project },
    { unit: 'm', upAxis: 'Y', flatnessToleranceMm: 0.5 },
  );
}
const example = (name: string) => load(join(process.cwd(), 'public', 'examples'), name);
const s = (over: Partial<GlassSettings> = {}): GlassSettings => ({ ...DEFAULT_SETTINGS, ...over });

function save(file: string, data: ArrayBuffer | string) {
  if (!OUT) return;
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, file), typeof data === 'string' ? data : Buffer.from(data));
}

/** A model built straight from OBJ text, in mm. */
function objModel(obj: string, mtl = 'newmtl Glass\nKd 0.2 0.5 0.8\n'): Model {
  return buildModel({ objName: 't.obj', objText: obj, mtlText: mtl }, { unit: 'mm', upAxis: 'Y', flatnessToleranceMm: 0.5 });
}

describe('polygon helpers', () => {
  const square: Ring = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
  ];
  it('measures area, width and angles', () => {
    expect(signedArea(square)).toBe(100);
    expect(minWidth(square)).toBeCloseTo(10);
    expect(minWidth([[0, 0], [40, 0], [40, 5], [0, 5]])).toBeCloseTo(5);
    expect(interiorAngles(square)).toEqual([90, 90, 90, 90]);
    // An L shape has one inside corner of 270°.
    const L: Ring = [[0, 0], [20, 0], [20, 10], [10, 10], [10, 20], [0, 20]];
    expect(interiorAngles(L).map(Math.round)).toEqual([90, 90, 90, 270, 90, 90]);
    expect(convexHull(L)).toHaveLength(5);
  });
  it('finds the best label spot', () => {
    const { point, radius } = labelPoint(square);
    expect(point[0]).toBeCloseTo(5, 0);
    expect(point[1]).toBeCloseTo(5, 0);
    expect(radius).toBeCloseTo(5, 0);
  });
});

describe('pieces', () => {
  it('flat panel example: 5 labeled pieces in reading order, one shared plane', () => {
    const p = buildProject(wasm, example('flat_panel'), s());
    expect(p.set.flat).toBe(true);
    expect(p.set.pieces.map((x) => x.label)).toEqual(['A1', 'A2', 'A3', 'A4', 'A5']);
    // The two top pieces come first, left before right, and the diamond sits in the middle.
    const [a1, a2, a3] = p.set.pieces;
    expect(a1!.labelAt[1]).toBeGreaterThan(a3!.labelAt[1]);
    expect(a1!.labelAt[0]).toBeLessThan(a2!.labelAt[0]);
    const total = p.set.pieces.reduce((sum, x) => sum + x.area, 0);
    expect(total).toBeCloseTo(200 * 250, 3);
    // The designer's own faces stay separate pieces, even neighbors of the same color.
    expect(p.set.pieces.every((x) => x.faces.length === 1)).toBe(true);
    expect(p.checks.filter((c) => c.severity === 'warning')).toEqual([]);
  });

  it('merges a quad split into triangles when asked', () => {
    const obj = 'v 0 0 0\nv 50 0 0\nv 50 0 -50\nv 0 0 -50\nusemtl Glass\nf 1 2 3\nf 1 3 4\n';
    expect(buildProject(wasm, objModel(obj), s()).set.pieces).toHaveLength(2);
    const merged = buildProject(wasm, objModel(obj), s({ mergeFaces: true }));
    expect(merged.set.pieces).toHaveLength(1);
    expect(merged.set.pieces[0]!.outline).toHaveLength(4);
    expect(merged.set.pieces[0]!.area).toBeCloseTo(2500);
  });

  it('flags narrow pieces, sharp corners and pieces with holes', () => {
    // A 100 × 8 mm sliver and a sharp triangle, side by side.
    const obj = [
      'v 0 0 0', 'v 100 0 0', 'v 100 8 0', 'v 0 8 0',
      'v 0 20 0', 'v 100 20 0', 'v 0 40 0',
      'usemtl Glass', 'f 1 2 3 4', 'f 5 6 7',
    ].join('\n');
    const ids = buildProject(wasm, objModel(obj), s()).checks.map((c) => c.id);
    expect(ids).toContain('piece_narrow');
    expect(ids).toContain('piece_sharp');

    // A square frame made of one ring of faces merged into one piece: it has a hole.
    const frame = [
      'v 0 0 0', 'v 60 0 0', 'v 60 60 0', 'v 0 60 0',
      'v 20 20 0', 'v 40 20 0', 'v 40 40 0', 'v 20 40 0',
      'usemtl Glass', 'f 1 2 6 5', 'f 2 3 7 6', 'f 3 4 8 7', 'f 4 1 5 8',
    ].join('\n');
    const framed = buildProject(wasm, objModel(frame), s({ mergeFaces: true }));
    expect(framed.set.pieces).toHaveLength(1);
    expect(framed.set.pieces[0]!.holes).toHaveLength(1);
    expect(framed.checks.map((c) => c.id)).toContain('piece_hole');
  });

  it('lampshade: pieces are flattened one by one and are not one plane', () => {
    const p = buildProject(wasm, example('cone_shade'), s());
    expect(p.set.flat).toBe(false);
    expect(p.set.pieces).toHaveLength(72);
    // Flattening keeps every piece's true size.
    const model = example('cone_shade');
    const faceArea = model.faceGeo.reduce((sum, g) => sum + g.area, 0);
    expect(p.set.pieces.reduce((sum, x) => sum + x.area, 0)).toBeCloseTo(faceArea, 3);
  });
});

describe('cut pieces and cut list', () => {
  it('shrinks each piece by half the foil gap', () => {
    const obj = 'v 0 0 0\nv 100 0 0\nv 100 0 -50\nv 0 0 -50\nusemtl Glass\nf 1 2 3 4\n';
    const p = buildProject(wasm, objModel(obj), s({ foilGapMm: 1 }));
    expect(p.cut[0]!.area).toBeCloseTo(99 * 49, 6);
    expect(p.cut[0]!.perimeter).toBeCloseTo(2 * (99 + 49), 6);
  });

  it('adds up glass, foil and seams for the flat panel', () => {
    const p = buildProject(wasm, example('flat_panel'), s());
    const cl = p.cutList;
    expect(cl.pieceCount).toBe(5);
    expect(cl.colors.map((c) => c.material).sort()).toEqual(['Amber', 'Ruby_Red', 'Seedy_Clear']);
    expect(cl.colors.reduce((sum, c) => sum + c.pieces, 0)).toBe(5);
    const total = cl.colors.reduce((sum, c) => sum + c.areaMm2, 0);
    expect(total).toBeLessThan(200 * 250);
    expect(cl.colors[0]!.buyMm2).toBeCloseTo(cl.colors[0]!.areaMm2 * 1.15);
    // Seams: the 900 mm outer edge plus every inside edge once.
    const outer = 2 * (200 + 250);
    expect(cl.seamMm).toBeGreaterThan(outer);
    expect(cl.seamMm).toBeLessThan(outer + 1000);
    expect(cl.foilMm).toBeCloseTo(p.cut.reduce((sum, c) => sum + c.perimeter, 0) * 1.05);
    const csv = cutListCsv(cl, 'flat_panel');
    expect(csv).toContain('Ruby_Red,1,');
    expect(csv.split('\r\n')[0]).toBe('Stained glass cut list,flat_panel');
  });
});

describe('pattern', () => {
  it('tiles a large sheet into overlapping pages', () => {
    const g = pageGeometry('letter');
    const { pages, marks } = tile({ width: 400, height: 300, items: [] }, g, 'Test');
    expect(pages[0]!.cols).toBe(3);
    expect(pages[0]!.rows).toBe(2);
    expect(pages).toHaveLength(6);
    // Every point of the sheet is on some page.
    const last = pages[pages.length - 1]!;
    expect(last.viewX + last.viewW).toBeGreaterThanOrEqual(400);
    expect(last.viewY + last.viewH).toBeGreaterThanOrEqual(300);
    expect(pages[1]!.viewX).toBeCloseTo(g.contentW - g.overlap);
    expect(marks.length).toBeGreaterThan(0);
    expect(tile({ width: 100, height: 100, items: [] }, g, 'Small').pages).toHaveLength(1);
  });

  it('flat panel: full-size pattern and cut pieces, as SVG and PDF', () => {
    const p = buildProject(wasm, example('flat_panel'), s());
    expect(p.sections.map((x) => x.title)).toEqual(['Full-size pattern', 'Cut pieces']);
    const sheet = p.sections[0]!.sheets[0]!;
    // 200 × 250 mm panel plus a 5 mm margin.
    expect(sheet.width).toBeCloseTo(210);
    expect(sheet.height).toBeCloseTo(260);
    const svg = drawingToSvg(sheet);
    expect(svg).toContain('width="210mm"');
    expect(svg.match(/<text/g)).toHaveLength(5);

    const pdf = buildPatternPdf(patternDocument(p));
    // Cover + 2 landscape pages per section on Letter (portrait would need 2×2).
    expect(pdf.getNumberOfPages()).toBe(1 + 2 + 2);
    expect(bestGeometry('letter', sheet).landscape).toBe(true);
    save('flat_panel-pattern.pdf', pdf.output('arraybuffer'));
    save('flat_panel-pattern.svg', drawingToSvg(sheet, tile(sheet, pageGeometry('letter'), '').pages));
  });

  it('makes the PDF at every paper size, and big sheets need fewer pages', () => {
    const pages: Record<string, number> = {};
    for (const paper of Object.keys(PAPER) as PaperSize[]) {
      const pdf = buildPatternPdf(patternDocument(buildProject(wasm, example('flat_panel'), s({ paper }))));
      pages[paper] = pdf.getNumberOfPages();
      // Every page is the chosen paper, either way round.
      for (let i = 1; i <= pdf.getNumberOfPages(); i++) {
        pdf.setPage(i);
        const w = pdf.internal.pageSize.getWidth();
        const h = pdf.internal.pageSize.getHeight();
        const sizes = [Math.min(w, h), Math.max(w, h)];
        expect(sizes[0]).toBeCloseTo(Math.min(PAPER[paper].width, PAPER[paper].height), 0);
        expect(sizes[1]).toBeCloseTo(Math.max(PAPER[paper].width, PAPER[paper].height), 0);
      }
    }
    // The 210 × 260 mm sheet fits whole on A3 and larger: cover + 1 page per section.
    expect(pages.a3).toBe(3);
    expect(pages.a0).toBe(3);
    expect(pages.a5!).toBeGreaterThan(pages.letter!);
  });

  it('lampshade: cut pieces packed onto pages', () => {
    const p = buildProject(wasm, example('bell_shade'), s({ paper: 'a4' }));
    // Strips first (Phase 2), then the cut pieces.
    expect(p.sections.map((x) => x.title)).toEqual(['Strips', 'Cut pieces']);
    const sheets = p.sections[1]!.sheets;
    const g = pageGeometry('a4');
    expect(sheets.every((d) => d.width <= g.contentW && d.height <= g.contentH)).toBe(true);
    const labels = sheets.flatMap((d) => d.items.filter((i) => i.kind === 'text'));
    expect(labels).toHaveLength(128);
    save('bell_shade-pattern.pdf', buildPatternPdf(patternDocument(p)).output('arraybuffer'));
  });
});

describe('mold', () => {
  it('stroke font covers every label character', () => {
    for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789') expect(GLYPHS[ch], ch).toBeDefined();
    expect(fitLabelHeight('A12', 30)).toBe(10);
    expect(fitLabelHeight('A12', 1)).toBeNull();
  });

  it('flat panel mold: base, ribs and border, sized to the panel', () => {
    const p = buildProject(wasm, example('flat_panel'), s());
    const whole = buildMold(wasm, p);
    expect(whole.parts).toHaveLength(1);
    const mold = whole.parts[0]!.mesh;
    const t = s();
    // Panel plus the border on each side; base plus ribs tall.
    expect(mold.size[0]).toBeCloseTo(200 + 2 * t.borderWidthMm, 1);
    expect(mold.size[1]).toBeCloseTo(250 + 2 * t.borderWidthMm, 1);
    expect(mold.size[2]).toBeCloseTo(t.baseThicknessMm + t.ribHeightMm, 2);
    // Volume: more than the base plate alone, less than a solid block.
    const plate = (200 + 2 * t.borderWidthMm) * (250 + 2 * t.borderWidthMm) * t.baseThicknessMm;
    expect(mold.volumeMm3).toBeGreaterThan(plate * 0.95);
    expect(mold.volumeMm3).toBeLessThan(plate * 1.2);
    expect(mold.warnings).toEqual([]);
    const stl = toBinaryStl(mold, 'flat_panel');
    expect(stl.byteLength).toBe(84 + (mold.indices.length / 3) * 50);
    save('flat_panel-mold.stl', stl);
  });

  it('engraves labels: the base loses a little volume per label', () => {
    const obj = 'v 0 0 0\nv 60 0 0\nv 60 0 -60\nv 0 0 -60\nusemtl Glass\nf 1 2 3 4\n';
    const withLabel = buildMold(wasm, buildProject(wasm, objModel(obj), s()));
    const noLabel = buildMold(wasm, buildProject(wasm, objModel(obj), s({ engraveDepthMm: 0.0001 })));
    const removed = noLabel.volumeMm3 - withLabel.volumeMm3;
    expect(removed).toBeGreaterThan(2);
    expect(removed).toBeLessThan(40);
  });

  it('warns about thin ribs', () => {
    const p = buildProject(wasm, example('flat_panel'), s({ clearanceMm: 0.3 }));
    expect(buildMold(wasm, p).warnings.join(' ')).toMatch(/Ribs are only 0.40 mm/);
  });

  it('splits a flat mold bigger than the bed into parts that fit, locked by dovetails', () => {
    const p = buildProject(wasm, example('flat_panel'), s({ bedMm: [150, 150, 150] }));
    const whole = buildMold(wasm, buildProject(wasm, example('flat_panel'), s()));
    const split = buildMold(wasm, p);
    // 206 × 256 mm on a 150 mm bed: 2 columns × 2 rows.
    expect(split.parts.map((x) => x.name)).toEqual([
      'Part 1 (row 1, column 1)',
      'Part 2 (row 1, column 2)',
      'Part 3 (row 2, column 1)',
      'Part 4 (row 2, column 2)',
    ]);
    for (const part of split.parts) {
      expect(part.mesh.size[0]).toBeLessThanOrEqual(150 - 4);
      expect(part.mesh.size[1]).toBeLessThanOrEqual(150 - 4);
      // Wider than half the mold: a tab reaches into the neighbour (or the neighbour's tab hole cut in).
    }
    // Tabs reach across both the vertical and the horizontal seam (the cell alone is 103 × 128 mm).
    const [p1, , p3] = split.parts.map((x) => x.mesh.size);
    expect(p1![0]).toBeGreaterThan(103 + 5); // row 1 column 1 has a tab on its right
    expect(p3![1]).toBeGreaterThan(128 + 5); // row 2 column 1 has a tab on its top
    expect(split.warnings.join(' ')).not.toMatch(/bigger than your printer bed/);
    expect(split.notes.join(' ')).toContain('4 parts (2 rows of 2)');
    // Only the tab clearance is lost.
    expect(split.volumeMm3).toBeLessThan(whole.volumeMm3);
    expect(split.volumeMm3).toBeGreaterThan(whole.volumeMm3 - 100);
    split.parts.forEach((x, i) => save(`flat_panel-mold-part${i + 1}.stl`, toBinaryStl(x.mesh, x.name)));
  });

  it('refuses 3D shapes that are neither flat nor a lampshade', () => {
    // An open box: its floor sits on the axis, so it isn't a lampshade.
    const box = objModel(
      'v 0 0 0\nv 10 0 0\nv 10 10 0\nv 0 10 0\nv 0 0 10\nv 10 0 10\nv 10 10 10\nv 0 10 10\nusemtl Glass\n' +
        'f 1 2 3 4\nf 1 5 6 2\nf 2 6 7 3\nf 3 7 8 4\nf 4 8 5 1\n',
    );
    expect(() => buildMold(wasm, buildProject(wasm, box, s()))).toThrow(/flat panels and lampshades/);
  });
});
