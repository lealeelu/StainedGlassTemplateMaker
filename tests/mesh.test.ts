import { describe, expect, it } from 'vitest';
import { faceGeometry } from '../src/mesh/geometry';
import { buildHalfEdgeMesh, faceNeighbors } from '../src/mesh/halfEdge';
import type { PolyMesh, Vec3 } from '../src/mesh/types';
import { buildModel } from '../src/model';

const face = (verts: number[], material: string | null = 'Glass') => ({
  verts,
  material,
  object: null,
  group: null,
});

/** 2×1 grid of unit squares in the XY plane. */
function twoSquares(): PolyMesh {
  return {
    positions: [
      [0, 0, 0],
      [1, 0, 0],
      [2, 0, 0],
      [0, 1, 0],
      [1, 1, 0],
      [2, 1, 0],
    ],
    faces: [face([0, 1, 4, 3]), face([1, 2, 5, 4])],
  };
}

/** Open-ended cone made of N flat trapezoids: a simple lampshade. */
function coneShade(panels: number): PolyMesh {
  const positions: Vec3[] = [];
  for (let i = 0; i < panels; i++) {
    const a = (i / panels) * Math.PI * 2;
    positions.push([Math.cos(a) * 2, 0, Math.sin(a) * 2]); // bottom ring
    positions.push([Math.cos(a), 1, Math.sin(a)]); // top ring
  }
  const faces = [];
  for (let i = 0; i < panels; i++) {
    const j = (i + 1) % panels;
    faces.push(face([2 * i, 2 * i + 1, 2 * j + 1, 2 * j]));
  }
  return { positions, faces };
}

describe('buildHalfEdgeMesh', () => {
  it('links shared edges and finds the boundary', () => {
    const he = buildHalfEdgeMesh(twoSquares());
    expect(he.edgeCount).toBe(7);
    expect(faceNeighbors(he, 0)).toEqual([1]);
    expect(he.boundaryLoops).toHaveLength(1);
    expect(he.boundaryLoops[0]).toHaveLength(6);
    expect(he.components).toEqual([[0, 1]]);
    expect(he.issues).toEqual({ degenerateFaces: [], nonManifoldEdges: [], flippedEdges: [], unusedVertices: 0 });
  });

  it('finds the two rims of a lampshade', () => {
    const he = buildHalfEdgeMesh(coneShade(12));
    expect(he.boundaryLoops).toHaveLength(2);
    expect(he.boundaryLoops.map((l) => l.length)).toEqual([12, 12]);
    for (let f = 0; f < 12; f++) expect(faceNeighbors(he, f)).toHaveLength(2);
  });

  it('reports flipped faces, non-manifold edges and degenerate faces', () => {
    const m = twoSquares();
    m.faces[1] = face([4, 5, 2, 1]); // wound the other way
    expect(buildHalfEdgeMesh(m).issues.flippedEdges).toEqual([[1, 4]]);

    m.faces[1] = face([1, 2, 5, 4]);
    m.positions.push([1, 0, 1]);
    m.faces.push(face([1, 4, 6])); // third face on edge 1–4
    m.faces.push(face([0, 0, 1])); // degenerate
    const he = buildHalfEdgeMesh(m);
    expect(he.issues.nonManifoldEdges).toHaveLength(1);
    expect(he.issues.degenerateFaces).toEqual([3]);
  });

  it('counts separate parts and unused vertices', () => {
    const m = twoSquares();
    m.positions.push([5, 5, 5], [6, 5, 5], [5, 6, 5], [9, 9, 9]);
    m.faces.push(face([6, 7, 8]));
    const he = buildHalfEdgeMesh(m);
    expect(he.components).toHaveLength(2);
    expect(he.issues.unusedVertices).toBe(1);
  });
});

describe('faceGeometry', () => {
  it('measures area, normal and flatness', () => {
    const g = faceGeometry(twoSquares(), 0);
    expect(g.area).toBeCloseTo(1);
    expect(g.normal).toEqual([0, 0, 1]);
    expect(g.flatnessError).toBe(0);
  });

  it('measures how far a bent quad is from flat', () => {
    const m = twoSquares();
    m.positions[4] = [1, 1, 0.2];
    expect(faceGeometry(m, 0).flatnessError).toBeCloseTo(0.05);
  });

  it('treats cone trapezoids as flat', () => {
    const m = coneShade(12);
    for (let f = 0; f < 12; f++) expect(faceGeometry(m, f).flatnessError).toBeLessThan(1e-9);
  });
});

function toObj(m: PolyMesh): string {
  const lines = m.positions.map((p) => `v ${p.join(' ')}`);
  for (const f of m.faces) {
    if (f.material) lines.push(`usemtl ${f.material}`);
    lines.push(`f ${f.verts.map((v) => v + 1).join(' ')}`);
  }
  return lines.join('\n');
}

describe('buildModel', () => {
  const opts = { unit: 'm' as const, upAxis: 'Y' as const, flatnessToleranceMm: 0.5 };

  it('scales Blender metres to mm and reads colors from the MTL', () => {
    const model = buildModel(
      { objName: 'panel.obj', objText: toObj(twoSquares()), mtlText: 'newmtl Glass\nKd 1 0 0\n' },
      opts,
    );
    expect(model.name).toBe('panel');
    expect(model.bounds.size).toEqual([2000, 1000, 0]);
    expect(model.materials).toEqual([{ name: 'Glass', color: [1, 0, 0], opacity: 1, faceCount: 2 }]);
    expect(model.checks.filter((c) => c.severity === 'warning')).toEqual([]);
  });

  it('rotates Z-up models and resizes to a target size', () => {
    const model = buildModel(
      { objName: 'a.obj', objText: toObj(coneShade(8)) },
      { ...opts, upAxis: 'Z', targetSizeMm: 400 },
    );
    // Cone axis was Y; reading it as Z-up turns that axis into depth.
    expect(Math.max(...model.bounds.size)).toBeCloseTo(400);
    expect(model.bounds.size[2]).toBeCloseTo(100);
  });

  it('flags non-flat faces and faces without color', () => {
    const m = twoSquares();
    m.positions[4] = [1, 1, 0.01]; // 10 mm bend once scaled → about 2.5 mm off plane
    m.faces[1]!.material = 'NotInMtl';
    const model = buildModel({ objName: 'a.obj', objText: toObj(m), mtlText: 'newmtl Glass\nKd 1 1 1' }, opts);
    const byId = Object.fromEntries(model.checks.map((c) => [c.id, c]));
    expect(byId.not_flat?.faces).toEqual([0, 1]);
    expect(byId.no_material?.faces).toEqual([1]);
  });

  it('uses project file colors and ignores the unit setting', () => {
    const model = buildModel(
      {
        objName: 'a.obj',
        objText: toObj(twoSquares()),
        project: {
          format: 'stained-glass-project',
          version: 1,
          units: 'mm',
          up_axis: 'Y',
          obj: 'a.obj',
          mtl: null,
          dimensions_mm: [2, 1, 0],
          face_count: 2,
          materials: [{ name: 'Glass', color: '#ff8000', opacity: 1 }],
          settings: { glass_thickness_mm: 3, foil_gap_mm: 1, flatness_tolerance_mm: 0.5 },
          checks: [],
        },
      },
      opts,
    );
    expect(model.bounds.size).toEqual([2, 1, 0]);
    expect(model.materials[0]!.color[1]).toBeCloseTo(128 / 255);
  });
});
