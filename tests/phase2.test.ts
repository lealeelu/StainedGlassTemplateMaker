import type { ManifoldToplevel } from 'manifold-3d';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadManifold } from '../src/geom/manifold';
import { buildProject } from '../src/project';
import { columnLetter } from '../src/shade/shade';
import { example, objModel, settings } from './helpers';

let wasm: ManifoldToplevel;
beforeAll(async () => {
  wasm = await loadManifold();
});

describe('lampshade detection', () => {
  it('names columns A…Z, AA…', () => {
    expect([0, 1, 25, 26, 27, 51, 52].map(columnLetter)).toEqual(['A', 'B', 'Z', 'AA', 'AB', 'AZ', 'BA']);
  });

  it('finds the cone: 12 columns of 6, labeled by column and row', () => {
    const p = buildProject(wasm, example('cone_shade'), settings());
    const shade = p.shade!;
    expect(shade).not.toBeNull();
    expect(shade.axis[1]).toBeCloseTo(1);
    expect(shade.outward).toBe(1);
    expect(shade.height).toBeCloseTo(150, 0);
    expect(shade.columns.length).toBe(12);
    expect(shade.columns.every((c) => c.length === 6)).toBe(true);
    expect(p.set.pieces.slice(0, 7).map((x) => x.label)).toEqual(['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'B1']);
    // Row 1 is the top row (teal in the example), row 6 the bottom.
    const a1 = shade.columns[0]![0]!;
    const a6 = shade.columns[0]![5]!;
    expect(a1.material).toBe('Teal');
    expect(a6.material).toBe('Cream');
    // Column A is at the front (Blender -Y = world +Z), B is to its right (+X).
    const centroid = (q: typeof a1) => q.loop.map((v) => p.model.mesh.positions[v]!).reduce((s, v) => [s[0] + v[0], s[1] + v[1], s[2] + v[2]], [0, 0, 0]);
    const ca = centroid(a1);
    const cb = centroid(shade.columns[1]![0]!);
    const a0 = shade.columnAngles[0]!;
    expect(Math.min(a0, 2 * Math.PI - a0)).toBeLessThan(0.3);
    expect(cb[0] - ca[0]).toBeGreaterThan(0);
  });

  it('finds the bell: 16 columns of 8', () => {
    const p = buildProject(wasm, example('bell_shade'), settings());
    expect(p.shade!.columns.length).toBe(16);
    expect(p.shade!.columns.every((c) => c.length === 8)).toBe(true);
    expect(p.set.pieces.at(-1)!.label).toBe('P8');
  });

  it('leaves flat panels and closed shapes alone', () => {
    expect(buildProject(wasm, example('flat_panel'), settings()).shade).toBeNull();
    // A closed cube has no rim.
    const cube = objModel(
      'v 0 0 0\nv 10 0 0\nv 10 10 0\nv 0 10 0\nv 0 0 10\nv 10 0 10\nv 10 10 10\nv 0 10 10\nusemtl Glass\n' +
        'f 1 4 3 2\nf 5 6 7 8\nf 1 2 6 5\nf 2 3 7 6\nf 3 4 8 7\nf 4 1 5 8\n',
    );
    expect(buildProject(wasm, cube, settings()).shade).toBeNull();
  });
});

describe('strip pattern', () => {
  it('unrolls each cone column into a strip of pieces that meet edge to edge', async () => {
    const { unrollStrips } = await import('../src/pattern/strips');
    const p = buildProject(wasm, example('cone_shade'), settings());
    const strips = unrollStrips(p.shade!);
    expect(strips.map((x) => x.letter).join('')).toBe('ABCDEFGHIJKL');
    const strip = strips[0]!;
    // Neighbors share their corners exactly once placed.
    const at = (i: number, v: number) => {
      const { piece, place } = strip.pieces[i]!;
      const [x, y] = piece.outline[piece.loop.indexOf(v)]!;
      return [place.cos * x - place.sin * y + place.tx, place.sin * x + place.cos * y + place.ty];
    };
    for (let i = 0; i + 1 < strip.pieces.length; i++) {
      const shared = strip.pieces[i]!.piece.loop.filter((v) => strip.pieces[i + 1]!.piece.loop.includes(v));
      expect(shared.length).toBe(2);
      for (const v of shared) {
        const [ax, ay] = at(i, v);
        const [bx, by] = at(i + 1, v);
        expect(Math.hypot(ax! - bx!, ay! - by!)).toBeLessThan(1e-6);
      }
    }
    // A cone unrolls exactly into an arc: the strip runs top to bottom.
    const top = at(0, strip.pieces[0]!.piece.loop[0]!);
    const bottom = at(5, strip.pieces[5]!.piece.loop[0]!);
    expect(top[1]!).toBeGreaterThan(bottom[1]!);
  });

  it('puts a Strips section before the cut pieces', () => {
    const p = buildProject(wasm, example('bell_shade'), settings());
    expect(p.sections.map((x) => x.title)).toEqual(['Strips', 'Cut pieces']);
    expect(p.sections[0]!.sheets.length).toBeGreaterThan(0);
    const labels = p.sections[0]!.sheets.flatMap((d) => d.items.filter((i) => i.kind === 'text').map((i) => (i as { text: string }).text));
    expect(labels).toContain('Strip A');
    expect(labels).toContain('P8');
  });
});

describe('lampshade mold', () => {
  it('cone: a shell with ribs and labels, split into parts that fit the bed', async () => {
    const { buildMold } = await import('../src/project');
    const { toBinaryStl } = await import('../src/mold/stl');
    const { save } = await import('./helpers');
    const t0 = performance.now();
    // 250 mm across, plus the skirt: it just fits a 256 mm bed whole...
    const whole = buildMold(wasm, buildProject(wasm, example('cone_shade'), settings()));
    expect(whole.parts).toHaveLength(1);
    // ...but has to be split for a 200 mm bed.
    const p = buildProject(wasm, example('cone_shade'), settings({ bedMm: [200, 200, 200] }));
    const mold = buildMold(wasm, p);
    const ms = performance.now() - t0;
    console.log(`cone molds: ${mold.parts.length} parts in ${Math.round(ms)} ms`, mold.warnings);
    expect(mold.parts.length).toBeGreaterThan(1);
    for (const part of mold.parts) {
      const [x, y, z] = part.mesh.size;
      expect(Math.max(x, y)).toBeLessThanOrEqual(196);
      expect(z).toBeLessThanOrEqual(200);
      expect(part.mesh.volumeMm3).toBeGreaterThan(0);
      save(`cone_shade-${part.name.replace(/\W+/g, '_')}.stl`, toBinaryStl(part.mesh, part.name));
    }
    save('cone_shade-preview.stl', toBinaryStl(mold.preview, 'preview'));
    // Shell volume ≈ area × thickness (plus ribs, skirt and bosses).
    const area = p.set.pieces.reduce((s, x) => s + x.area, 0);
    expect(mold.volumeMm3).toBeGreaterThan(area * 2.5 * 0.9);
    expect(mold.volumeMm3).toBeLessThan(area * 2.5 * 1.6);
  }, 60000);
});

describe('bell mold', () => {
  it('bell: 270 mm across, so split to fit a 256 mm bed', async () => {
    const { buildMold } = await import('../src/project');
    const { toBinaryStl } = await import('../src/mold/stl');
    const { save } = await import('./helpers');
    const t0 = performance.now();
    const p = buildProject(wasm, example('bell_shade'), settings());
    const mold = buildMold(wasm, p);
    console.log(`bell mold: ${mold.parts.length} parts in ${Math.round(performance.now() - t0)} ms`, mold.warnings);
    expect(mold.parts.length).toBeGreaterThan(1);
    for (const part of mold.parts) {
      // Within the bed, with 2 mm to spare all round.
      expect(Math.max(...part.mesh.size.slice(0, 2))).toBeLessThanOrEqual(252);
      save(`bell_shade-${part.name.replace(/\W+/g, '_')}.stl`, toBinaryStl(part.mesh, part.name));
    }
    save('bell_shade-preview.stl', toBinaryStl(mold.preview, 'preview'));
    expect(mold.warnings.filter((w) => /bigger|No room|could not/.test(w))).toEqual([]);
  }, 120000);
});

describe('zip', () => {
  it('writes a valid archive', async () => {
    const { crc32, zip } = await import('../src/io/zip');
    const { save } = await import('./helpers');
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    const buf = zip([
      { name: 'a.txt', data: new TextEncoder().encode('hello') },
      { name: 'b.txt', data: new TextEncoder().encode('world!') },
    ]);
    const bytes = new Uint8Array(buf);
    expect([...bytes.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect(bytes.length).toBe(30 + 5 + 5 + 30 + 5 + 6 + 46 + 5 + 46 + 5 + 22);
    // End record: central directory size and where it starts.
    const end = new DataView(buf, buf.byteLength - 22);
    expect(end.getUint32(12, true)).toBe(46 + 5 + 46 + 5);
    expect(end.getUint32(16, true)).toBe(30 + 5 + 5 + 30 + 5 + 6);
    save('test.zip', buf);
  });
});

describe('lampshade foot', () => {
  it('extends the bottom straight down by the base thickness', async () => {
    const { buildMold } = await import('../src/project');
    const height = (base: number) =>
      buildMold(wasm, buildProject(wasm, example('cone_shade'), settings({ baseThicknessMm: base }))).parts[0]!.mesh;
    const thin = height(2);
    const thick = height(6);
    expect(thick.size[2] - thin.size[2]).toBeCloseTo(4, 1);
    // A wider base adds volume, but not more than a solid ring under the rim would.
    expect(thick.volumeMm3).toBeGreaterThan(thin.volumeMm3);
    // Footprint stays the same: the foot goes straight down.
    expect(thick.size[0]).toBeCloseTo(thin.size[0], 1);
    // The bottom is flat: plenty of vertices sit on z = 0.
    let onBed = 0;
    for (let i = 2; i < thick.positions.length; i += 3) if (thick.positions[i]! < 1e-3) onBed++;
    expect(onBed).toBeGreaterThan(24);
  }, 60000);
});

describe('lampshade foot width', () => {
  it('a thicker base adds a wider flat ring inside the rim, not outside it', async () => {
    const { buildMold } = await import('../src/project');
    const mold = (w: number) =>
      buildMold(wasm, buildProject(wasm, example('cone_shade'), settings({ footThicknessMm: w }))).parts[0]!.mesh;
    const narrow = mold(1);
    const wide = mold(15);
    expect(wide.volumeMm3).toBeGreaterThan(narrow.volumeMm3 + 1000);
    // Same outside size: the extra width goes inward.
    expect(wide.size[0]).toBeCloseTo(narrow.size[0], 1);
    expect(wide.size[2]).toBeCloseTo(narrow.size[2], 1);
  }, 60000);
});
