import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseProject } from '../src/io/project';
import { buildModel } from '../src/model';

/** End-to-end: files exported by the Blender add-on load cleanly on the page. */
function loadExample(name: string, root = join(process.cwd(), 'public', 'examples')) {
  const dir = join(root, name);
  const read = (f: string) => readFileSync(join(dir, f), 'utf8');
  const project = parseProject(read(`${name}.sg.json`));
  return {
    project,
    model: buildModel(
      { objName: project.obj, objText: read(project.obj), mtlText: project.mtl ? read(project.mtl) : undefined, project },
      { unit: 'm', upAxis: 'Y', flatnessToleranceMm: 0.5 },
    ),
  };
}

const sizeOf = (s: number[]) => s.map((x) => Math.round(x * 1000) / 1000);

describe('examples exported by the Blender add-on', () => {
  it('flat panel: 5 whole faces, 200 × 250 mm, three colors, no warnings', () => {
    const { model, project } = loadExample('flat_panel');
    expect(model.mesh.faces.map((f) => f.verts.length)).toEqual([4, 5, 5, 5, 5]);
    expect(sizeOf(model.bounds.size)).toEqual(project.dimensions_mm);
    expect(sizeOf(model.bounds.size)).toEqual([200, 0, 250]);
    expect(model.materials.map((m) => m.name).sort()).toEqual(['Amber', 'Ruby_Red', 'Seedy_Clear']);
    expect(model.materials.find((m) => m.name === 'Ruby_Red')!.color.map((c) => Math.round(c * 255))).toEqual([
      0xb3, 0x20, 0x2a,
    ]);
    expect(model.checks.filter((c) => c.severity === 'warning')).toEqual([]);
    expect(model.he.boundaryLoops).toHaveLength(1);
  });

  it.each([
    ['cone_shade', 72, 12],
    ['bell_shade', 128, 16],
  ])('%s: open shade with two rims, every face flat', (name, faces, panels) => {
    const { model, project } = loadExample(name);
    expect(model.mesh.faces).toHaveLength(faces);
    expect(sizeOf(model.bounds.size)).toEqual(project.dimensions_mm);
    expect(model.he.boundaryLoops.map((l) => l.length)).toEqual([panels, panels]);
    expect(model.he.issues.flippedEdges).toEqual([]);
    expect(model.checks.filter((c) => c.severity === 'warning')).toEqual([]);
    expect(Math.max(...model.faceGeo.map((g) => g.flatnessError))).toBeLessThan(0.01);
  });
});

describe('hand-made test files (tests/test-files)', () => {
  const root = join(process.cwd(), 'tests', 'test-files');

  it('square: one 30 × 30 mm blue quad from a mm-unit Blender scene', () => {
    const { model, project } = loadExample('square', root);
    expect(model.mesh.faces).toHaveLength(1);
    expect(model.mesh.faces[0]!.verts).toHaveLength(4);
    expect(sizeOf(model.bounds.size)).toEqual(project.dimensions_mm);
    expect(sizeOf(model.bounds.size)).toEqual([30, 0, 30]);
    expect(model.faceGeo[0]!.area).toBeCloseTo(900);
    expect(model.materials).toHaveLength(1);
    expect(model.materials[0]!.name).toBe('Material.002');
    expect(model.materials[0]!.color.map((c) => Math.round(c * 255))).toEqual([0x42, 0x39, 0xe7]);
    expect(model.checks.filter((c) => c.severity === 'warning')).toEqual([]);
    expect(model.he.boundaryLoops).toEqual([expect.any(Array)]);
    expect(model.he.boundaryLoops[0]).toHaveLength(4);
  });
});
