import { describe, expect, it } from 'vitest';
import { parseMtl } from '../src/io/mtlParser';
import { parseObj } from '../src/io/objParser';
import { ProjectFileError, parseProject } from '../src/io/project';

describe('parseObj', () => {
  it('keeps n-gons whole and tracks materials and objects', () => {
    const { mesh, mtllibs, warnings } = parseObj(`
# comment
mtllib my panel.mtl
o Panel
v 0 0 0
v 1 0 0
v 1 1 0
v 0.5 1.5 0
v 0 1 0
usemtl Red
f 1/1/1 2/2/1 3/3/1 4/4/1 5/5/1
usemtl Blue
f -5 -4 -3
`);
    expect(warnings).toEqual([]);
    expect(mtllibs).toEqual(['my panel.mtl']);
    expect(mesh.positions).toHaveLength(5);
    expect(mesh.faces).toEqual([
      { verts: [0, 1, 2, 3, 4], material: 'Red', object: 'Panel', group: null },
      { verts: [0, 1, 2], material: 'Blue', object: 'Panel', group: null },
    ]);
  });

  it('handles v//vn face syntax, groups and line continuations', () => {
    const { mesh } = parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\ng top\nf 1//1 2//1 \\\n 3//1\n');
    expect(mesh.faces[0]).toMatchObject({ verts: [0, 1, 2], group: 'top' });
  });

  it('skips faces that point at missing vertices, with a warning', () => {
    const { mesh, warnings } = parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 9\nf 1 2 3\n');
    expect(mesh.faces).toHaveLength(1);
    expect(warnings[0]).toMatch(/skipped bad face/);
  });

  it('warns when there are no faces', () => {
    expect(parseObj('v 0 0 0').warnings).toContain('The file has no faces.');
  });
});

describe('parseMtl', () => {
  it('reads diffuse color and opacity', () => {
    const mats = parseMtl('newmtl Teal\nKd 0.1 0.5 0.6\nd 0.8\n\nnewmtl Clear\nTr 0.75\n');
    expect(mats.get('Teal')).toEqual({ name: 'Teal', color: [0.1, 0.5, 0.6], opacity: 0.8 });
    expect(mats.get('Clear')).toEqual({ name: 'Clear', color: [0.8, 0.8, 0.8], opacity: 0.25 });
  });
});

describe('parseProject', () => {
  const valid = {
    format: 'stained-glass-project',
    version: 1,
    units: 'mm',
    up_axis: 'Y',
    obj: 'shade.obj',
    mtl: 'shade.mtl',
    dimensions_mm: [250, 150, 250],
    face_count: 72,
    materials: [{ name: 'Teal', color: '#1a8a8f', opacity: 1 }],
    settings: { glass_thickness_mm: 3, foil_gap_mm: 1, flatness_tolerance_mm: 0.5 },
    checks: [],
  };

  it('reads a valid project file', () => {
    const p = parseProject(JSON.stringify(valid));
    expect(p.obj).toBe('shade.obj');
    expect(p.materials[0]!.color).toBe('#1a8a8f');
    expect(p.settings.foil_gap_mm).toBe(1);
  });

  it('rejects other JSON and newer versions', () => {
    expect(() => parseProject('{"hello":1}')).toThrow(ProjectFileError);
    expect(() => parseProject('not json')).toThrow(/not valid JSON/);
    expect(() => parseProject(JSON.stringify({ ...valid, version: 99 }))).toThrow(/version 99/);
  });

  it('fills in defaults for missing optional fields', () => {
    const p = parseProject(JSON.stringify({ format: valid.format, version: 1, units: 'mm', obj: 'a.obj' }));
    expect(p.mtl).toBeNull();
    expect(p.materials).toEqual([]);
    expect(p.settings.glass_thickness_mm).toBe(3);
  });
});
