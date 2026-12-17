"""Headless tests for the Stained Glass Export add-on.

Run with:  npm run test:blender
or:        blender -b --factory-startup --python blender_addon/tests/run.py
"""

import json
import math
import os
import sys
import tempfile
import traceback

import bpy

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

import stained_glass_export as sg  # noqa: E402
from stained_glass_export import checks, export  # noqa: E402


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    try:
        sg.unregister()
    except Exception:
        pass
    sg.register()
    return bpy.context.scene


def make_material(name, rgba):
    mat = bpy.data.materials.new(name)
    if mat.node_tree is None:  # Blender < 5 creates materials without nodes
        mat.use_nodes = True
    bsdf = next(n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    bsdf.inputs['Base Color'].default_value = rgba
    return mat


def make_mesh_object(name, verts, faces, materials=(), face_materials=None):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    for m in materials:
        mesh.materials.append(m)
    if face_materials:
        for poly, idx in zip(mesh.polygons, face_materials):
            poly.material_index = idx
    mesh.update()
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def panel_object():
    """A 0.2 × 0.1 m panel of two quads and a pentagon, lying flat."""
    verts = [(0, 0, 0), (0.1, 0, 0), (0.2, 0, 0), (0, 0.1, 0), (0.1, 0.1, 0), (0.2, 0.1, 0), (0.15, 0.13, 0)]
    faces = [(0, 1, 4, 3), (1, 2, 5, 6, 4)]
    red = make_material('Ruby Red', (0.8, 0.02, 0.02, 1))
    clear = make_material('Clear', (0.9, 0.9, 0.9, 1))
    return make_mesh_object('Panel', verts, faces, [red, clear], [0, 1])


def read_obj(path):
    verts, faces, mats = [], [], []
    with open(path) as f:
        for line in f:
            parts = line.split()
            if not parts:
                continue
            if parts[0] == 'v':
                verts.append(tuple(float(x) for x in parts[1:4]))
            elif parts[0] == 'f':
                faces.append([int(t.split('/')[0]) for t in parts[1:]])
            elif parts[0] == 'usemtl':
                mats.append(line[7:].strip())
    return verts, faces, mats


def export_to(tmp, scene, **overrides):
    s = scene.stained_glass
    s.use_custom_folder = True
    s.custom_folder = tmp
    for k, v in overrides.items():
        setattr(s, k, v)
    return export.export_project(bpy.context, s, None)


# --------------------------------------------------------------------------- tests


def test_export_writes_three_files_in_mm(tmp):
    scene = reset_scene()
    ob = panel_object()
    ob.select_set(True)
    result = export_to(tmp, scene, project_name='my panel')

    folder = os.path.join(tmp, 'my panel')
    assert result.folder == folder
    for name in ('my panel.obj', 'my panel.mtl', 'my panel.sg.json'):
        assert os.path.exists(os.path.join(folder, name)), name

    verts, faces, mats = read_obj(result.obj_path)
    assert sorted(len(f) for f in faces) == [4, 5], f'faces must not be triangulated: {faces}'
    xs = [v[0] for v in verts]
    zs = [v[2] for v in verts]
    assert math.isclose(max(xs) - min(xs), 200, abs_tol=1e-3), 'width should be 200 mm'
    # Blender Y becomes OBJ -Z.
    assert math.isclose(max(zs) - min(zs), 130, abs_tol=1e-3), 'depth should be 130 mm'

    with open(result.project_path) as f:
        project = json.load(f)
    assert project['format'] == 'stained-glass-project'
    assert project['units'] == 'mm'
    assert project['obj'] == 'my panel.obj'
    assert project['mtl'] == 'my panel.mtl'
    assert project['face_count'] == 2
    assert project['dimensions_mm'] == [200.0, 0.0, 130.0]
    names = {m['name'] for m in project['materials']}
    assert names == set(mats), f'project materials {names} must match OBJ usemtl names {mats}'
    colors = {m['color'] for m in project['materials']}
    assert colors == {'#e72727', '#f3f3f3'}, colors
    assert [c for c in project['checks'] if c['severity'] == 'warning'] == []


def test_scene_units_are_respected(tmp):
    scene = reset_scene()
    scene.unit_settings.scale_length = 0.001  # 1 unit = 1 mm
    ob = make_mesh_object('Square', [(0, 0, 0), (50, 0, 0), (50, 50, 0), (0, 50, 0)], [(0, 1, 2, 3)])
    ob.select_set(True)
    result = export_to(tmp, scene, project_name='units')
    with open(result.project_path) as f:
        assert json.load(f)['dimensions_mm'] == [50.0, 0.0, 50.0]


def test_object_scale_and_modifiers_are_applied(tmp):
    scene = reset_scene()
    ob = make_mesh_object('Square', [(0, 0, 0), (0.1, 0, 0), (0.1, 0.1, 0), (0, 0.1, 0)], [(0, 1, 2, 3)])
    ob.scale = (2, 2, 2)
    ob.modifiers.new('Mirror', 'MIRROR')
    ob.select_set(True)
    result = export_to(tmp, scene, project_name='applied')
    with open(result.project_path) as f:
        project = json.load(f)
    assert project['face_count'] == 2, 'mirror modifier should double the faces'
    assert project['dimensions_mm'][0] == 400.0


def test_checks_find_bent_and_uncolored_faces(tmp):
    scene = reset_scene()
    verts = [(0, 0, 0), (0.1, 0, 0), (0.1, 0.1, 0.004), (0, 0.1, 0), (0.2, 0, 0), (0.2, 0.1, 0)]
    ob = make_mesh_object('Bent', verts, [(0, 1, 2, 3), (1, 4, 5, 2)])
    ob.select_set(True)
    results = checks.run_checks(bpy.context, [ob], 0.5)
    by_id = {r.id: r for r in results}
    assert by_id['not_flat'].faces == {'Bent': [0, 1]}, by_id['not_flat'].faces
    assert by_id['no_material'].count == 2

    result = export_to(tmp, scene, project_name='bent')
    with open(result.project_path) as f:
        ids = {c['id'] for c in json.load(f)['checks']}
    assert {'not_flat', 'no_material'} <= ids


def test_select_problem_selects_faces(tmp):
    scene = reset_scene()
    verts = [(0, 0, 0), (0.1, 0, 0), (0.1, 0.1, 0.004), (0, 0.1, 0), (0.2, 0, 0), (0.2, 0.1, 0), (0.3, 0, 0)]
    ob = make_mesh_object('Bent', verts, [(0, 1, 2, 3), (4, 6, 5)])
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    results = checks.run_checks(bpy.context, [ob], 0.5, use_modifiers=False)
    flagged = next(r for r in results if r.id == 'not_flat')
    assert checks.select_faces(bpy.context, [ob], flagged.faces) == 1
    bpy.ops.object.mode_set(mode='OBJECT')
    assert [p.select for p in ob.data.polygons] == [True, False]


def test_visible_scope_and_restored_selection(tmp):
    scene = reset_scene()
    a = make_mesh_object('A', [(0, 0, 0), (0.1, 0, 0), (0, 0.1, 0)], [(0, 1, 2)])
    b = make_mesh_object('B', [(1, 0, 0), (1.1, 0, 0), (1, 0.1, 0)], [(0, 1, 2)])
    hidden = make_mesh_object('Hidden', [(5, 0, 0), (5.1, 0, 0), (5, 0.1, 0)], [(0, 1, 2)])
    hidden.hide_set(True)
    a.select_set(True)
    result = export_to(tmp, scene, project_name='visible', export_scope='VISIBLE')
    assert result.face_count == 2
    assert a.select_get() and not b.select_get(), 'selection should be restored'


def test_errors(tmp):
    scene = reset_scene()
    s = scene.stained_glass
    try:
        export.export_project(bpy.context, s, None)
        raise AssertionError('expected an error with nothing selected')
    except export.ExportError as e:
        assert 'No selected mesh objects' in str(e)
    ob = make_mesh_object('A', [(0, 0, 0), (0.1, 0, 0), (0, 0.1, 0)], [(0, 1, 2)])
    ob.select_set(True)
    try:
        export.export_project(bpy.context, s, None)
        raise AssertionError('expected an error with no folder')
    except export.ExportError as e:
        assert 'output folder' in str(e)


def test_timestamp_and_safe_names(tmp):
    scene = reset_scene()
    ob = make_mesh_object('A', [(0, 0, 0), (0.1, 0, 0), (0, 0.1, 0)], [(0, 1, 2)])
    ob.select_set(True)
    result = export_to(tmp, scene, project_name='a/b:c', add_timestamp=True)
    assert os.path.basename(result.folder).startswith('a_b_c_'), result.folder
    assert os.path.basename(result.obj_path) == 'a_b_c.obj'


TEST_FILES = os.path.join(os.path.dirname(os.path.dirname(HERE)), 'tests', 'test-files')


def strip_header(text):
    """OBJ/MTL text without Blender's comment lines, which name the Blender version and file."""
    return '\n'.join(line for line in text.splitlines() if not line.startswith('#'))


def test_square_blend_matches_committed_export(tmp):
    """A real .blend made by hand: mm scene units, other visible meshes that must not be exported.

    Re-exports tests/test-files/square.blend and compares with the export committed next to it.
    If the add-on's output changes on purpose, re-export square.blend from Blender to update it.
    """
    bpy.ops.wm.open_mainfile(filepath=os.path.join(TEST_FILES, 'square.blend'))
    scene = bpy.context.scene
    for o in bpy.context.view_layer.objects:
        o.select_set(o.name == 'Plane')
    result = export_to(tmp, scene, project_name='square', export_scope='SELECTED', add_timestamp=False)

    expected_dir = os.path.join(TEST_FILES, 'square')
    for name in ('square.obj', 'square.mtl'):
        with open(os.path.join(result.folder, name)) as f:
            got = strip_header(f.read())
        with open(os.path.join(expected_dir, name)) as f:
            want = strip_header(f.read())
        assert got == want, f'{name} differs from the committed export:\n{got}\n---\n{want}'

    with open(result.project_path) as f:
        got = json.load(f)
    with open(os.path.join(expected_dir, 'square.sg.json')) as f:
        want = json.load(f)
    for key in ('exported_at', 'generator'):
        got.pop(key)
        want.pop(key)
    assert got == want, f'project file differs:\n{got}\n---\n{want}'

    # Sanity checks on top of the comparison.
    assert got['dimensions_mm'] == [30.0, 0.0, 30.0]
    assert got['face_count'] == 1, 'only the selected Plane, not the visible Print Area boxes'
    assert got['materials'] == [{'name': 'Material.002', 'color': '#4239e7', 'opacity': 1.0}]


def main():
    tests = [(n, f) for n, f in globals().items() if n.startswith('test_') and callable(f)]
    failed = 0
    for name, fn in tests:
        with tempfile.TemporaryDirectory() as tmp:
            try:
                fn(tmp)
                print(f'PASS {name}')
            except Exception:
                failed += 1
                print(f'FAIL {name}')
                traceback.print_exc()
    print(f'\n{len(tests) - failed} passed, {failed} failed')
    sys.exit(1 if failed else 0)


main()
