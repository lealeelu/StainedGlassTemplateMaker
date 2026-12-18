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
from stained_glass_export import checks, export, image_cleanup, image_trace, pieces2d, trace_ops  # noqa: E402

import numpy as np  # noqa: E402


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


def synthetic_notebook(h=1200, w=1600, spacing=60, tilt=0.02):
    """A fake phone photo: uneven light, slightly tilted ruled lines, a drawn shape, shading, specks.

    Returns (rgb float image, mask of the drawn lines)."""
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    paper = 0.92 - 0.25 * (xx / w) * (yy / h)  # darker toward one corner
    dark = np.zeros((h, w), np.float32)
    for k in range(-3, h // spacing + 4):  # ruled lines, as dark as the drawing
        y = k * spacing + 20 + tilt * xx + 8 * np.sin(xx / w * 3)
        dark = np.maximum(dark, 0.5 * (np.abs(yy - y) < 2))
    drawn = np.zeros((h, w), bool)
    drawn |= (np.abs(np.hypot(xx - 800, yy - 600) - 300) < 3)  # circle
    drawn |= (np.abs(xx - 800) < 3) & (yy > 200) & (yy < 1000)  # vertical line, crosses ruled lines
    drawn |= (np.abs(yy - 0.5 * xx - 100) < 3) & (xx > 200) & (xx < 700)  # diagonal
    drawn |= (np.abs(yy - 627) < 3) & (xx > 300) & (xx < 1300)  # horizontal, between ruled lines
    dark = np.maximum(dark, 0.6 * drawn)
    shading = ((xx + yy) % 23 < 2) & (np.hypot(xx - 800, yy - 600) < 290)  # light hatching
    dark = np.maximum(dark, 0.15 * shading)
    dark[100:103, 1400:1403] = 0.7  # speck
    gray = paper * (1 - dark)
    return np.stack([gray] * 3, -1), drawn


def test_cleanup_removes_ruled_lines_and_shading(tmp):
    rgb, drawn = synthetic_notebook()
    r = image_cleanup.cleanup(rgb)
    assert r.ruled_lines >= 18, f'found {r.ruled_lines} ruled lines'
    assert abs(r.ruled_spacing - 60) < 2, r.ruled_spacing
    near = np.zeros_like(drawn)
    for dy in range(-8, 9):
        for dx in range(-8, 9):
            near |= np.roll(np.roll(drawn, dy, 0), dx, 1)
    stray = r.ink & ~near
    assert stray.sum() < 0.002 * stray.size, f'{stray.sum()} ink pixels away from the drawing'
    kept = (r.ink & drawn).sum() / drawn.sum()
    assert kept > 0.9, f'only {kept:.0%} of the drawn lines kept'
    assert not r.ink[95:108, 1395:1408].any(), 'speck not removed'
    # The horizontal drawn line must survive even though it runs parallel to the ruled lines.
    assert r.ink[620:635, 300:1300].any(0).mean() > 0.9


def test_cleanup_plain_white_paper(tmp):
    """No ruled lines: nothing to remove, and the drawing is untouched."""
    h, w = 400, 500
    yy, xx = np.mgrid[0:h, 0:w]
    drawn = np.abs(np.hypot(xx - 250, yy - 200) - 120) < 3
    r = image_cleanup.cleanup(np.where(drawn, 0.1, 0.95).astype(np.float32))
    assert r.ruled_lines == 0
    assert (r.ink == drawn).mean() > 0.995


def test_label_components(tmp):
    m = np.zeros((6, 8), bool)
    m[0, 0:3] = m[1, 3] = True  # diagonal touch joins them
    m[4:6, 5:8] = True
    labels, n = image_cleanup.label(m)
    assert n == 2
    assert labels[0, 0] == labels[1, 3] != labels[5, 7]


def draw_lines(h, w, segments, width=6):
    """A bool mask with thick straight lines from (x0, y0) to (x1, y1)."""
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    m = np.zeros((h, w), bool)
    for x0, y0, x1, y1 in segments:
        d = np.array([x1 - x0, y1 - y0], np.float32)
        L = np.hypot(*d)
        t = np.clip(((xx - x0) * d[0] + (yy - y0) * d[1]) / L ** 2, 0, 1)
        m |= np.hypot(xx - x0 - t * d[0], yy - y0 - t * d[1]) < width / 2
    return m


def line_ends(lines):
    """Loose ends: line end points that no other line end or line passes within 2 px of."""
    ends = [l[0] for l in lines] + [l[-1] for l in lines]
    pts = np.vstack([image_trace.resample(l) for l in lines])
    loose = 0
    for e in ends:
        d = np.hypot(*(pts - e).T)
        if (d < 2).sum() < 3:  # only its own line's last point or two
            loose += 1
    return loose


def test_trace_grid_closes_gap_and_extends_end(tmp):
    # A square cut in four: the vertical divider has a 20 px break, the horizontal one stops
    # 60 px short of the right side.
    segs = [(50, 50, 450, 50), (450, 50, 450, 350), (450, 350, 50, 350), (50, 350, 50, 50),
            (250, 50, 250, 190), (250, 210, 250, 350),  # broken divider
            (50, 200, 390, 200)]  # stops short
    ink = draw_lines(400, 500, segs)
    r = image_trace.trace(ink, image_trace.TraceSettings(border=False, extend_ends=True, gap=30))
    assert r.joined >= 1, 'the break in the divider was not closed'
    assert line_ends(r.lines) == 0, f'{line_ends(r.lines)} loose ends'
    pts = np.vstack([image_trace.resample(l) for l in r.lines])
    assert np.abs(pts - [450, 200]).max(1).min() < 3, 'short line not carried on to the side'
    assert np.abs(pts - [250, 200]).max(1).min() < 3, 'divider gap not bridged'
    # Lines stay on the drawing.
    for l in r.lines:
        for x, y in image_trace.resample(l)[::5]:
            assert ink[max(0, int(y) - 4):int(y) + 5, max(0, int(x) - 4):int(x) + 5].any() or \
                abs(x - 450) < 3 or abs(y - 200) < 3 or abs(x - 250) < 3, (x, y)


def test_trace_border_closes_open_lines(tmp):
    ink = draw_lines(300, 300, [(60, 60, 240, 240), (60, 240, 240, 60)])  # an X, four open ends
    r = image_trace.trace(ink, image_trace.TraceSettings())
    assert r.border is not None
    assert r.extended == 4 and r.loose == 0
    assert line_ends(r.lines) == 0


def test_trace_closed_loop_and_smoothing(tmp):
    yy, xx = np.mgrid[0:300, 0:300]
    ink = np.abs(np.hypot(xx - 150, yy - 150) - 100) < 4
    r = image_trace.trace(ink, image_trace.TraceSettings(border=False))
    assert len(r.lines) == 1
    l = r.lines[0]
    assert np.allclose(l[0], l[-1]), 'loop not closed'
    radius = np.hypot(l[:, 0] - 150, l[:, 1] - 150)
    assert np.abs(radius - 100).max() < 2.5, radius
    assert len(l) < 120, f'{len(l)} points: not simplified'


def save_png(path, rgb):
    h, w = rgb.shape[:2]
    img = bpy.data.images.new('synthetic', w, h)
    px = np.ones((h, w, 4), np.float32)
    px[..., :3] = rgb[::-1]
    img.pixels.foreach_set(px.ravel())
    img.filepath_raw = path
    img.file_format = 'PNG'
    img.save()
    bpy.data.images.remove(img)


def test_trace_operator_makes_curve_at_size(tmp):
    scene = reset_scene()
    rgb, _ = synthetic_notebook()
    path = os.path.join(tmp, 'notebook.png')
    save_png(path, rgb)
    t = scene.stained_glass.trace
    t.image_path = path
    t.width_mm = 300
    assert bpy.ops.stained_glass.trace_image() == {'FINISHED'}
    traced = [o for o in scene.objects if o.type == 'CURVE']
    assert len(traced) == 1
    ob = traced[0]
    assert len(ob.data.splines) > 5
    co = np.array([p.co[:3] for s in ob.data.splines for p in s.points])
    mm = co * checks.mm_per_unit(scene)
    assert abs(mm[:, 0].min()) < 0.01 and abs(mm[:, 0].max() - 300) < 0.01, 'width not 300 mm'
    assert np.abs(mm[:, 1]).max() < 1e-6, 'not flat on the XZ plane'
    assert any(o.type == 'EMPTY' and o.empty_display_type == 'IMAGE' for o in scene.objects)
    assert 'notebook lines removed' in t.last_report, t.last_report

    # Tracing again replaces the last trace rather than piling up copies.
    assert bpy.ops.stained_glass.trace_image() == {'FINISHED'}
    assert len([o for o in scene.objects if o.type == 'CURVE']) == 1
    assert len([o for o in scene.objects if o.type == 'EMPTY']) == 1


def test_trace_operator_needs_an_image(tmp):
    scene = reset_scene()
    scene.stained_glass.trace.image_path = os.path.join(tmp, 'missing.png')
    try:
        bpy.ops.stained_glass.trace_image()
    except RuntimeError as e:
        assert 'Choose a drawing' in str(e)
    else:
        raise AssertionError('expected an error')


def piece_areas(r):
    return sorted(round(abs(pieces2d._signed_area(r.vertices[f])), 3) for f in r.faces)


def assert_tiles(r, total):
    """Pieces are simple, counter-clockwise, and cover the area exactly once."""
    for f in r.faces:
        assert len(set(f)) == len(f), 'piece passes through a point twice'
        assert pieces2d._signed_area(r.vertices[f]) > 0, 'piece not counter-clockwise'
    got = sum(piece_areas(r))
    assert abs(got - total) < 1e-6 * max(1, total), (got, total)


def test_clean_lines_merges_and_deletes_loose(tmp):
    square = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0.05]]  # ends 0.05 apart
    tail = [[10, 5], [14, 5]]  # loose: one free end
    scrap = [[3, 3], [4, 4]]  # loose: both ends free
    lines, merged, loose = pieces2d.clean_lines([square, tail, scrap], 0.1)
    assert merged >= 1 and loose == 3, (merged, loose)
    pts = np.vstack(lines)
    assert pts[:, 0].max() <= 10 + 1e-9, 'tail should be deleted'
    assert not any(np.allclose(p, [3, 3]) for p in pts), 'scrap should be deleted'
    ends = [tuple(l[0]) for l in lines] + [tuple(l[-1]) for l in lines]
    assert all(ends.count(e) >= 2 for e in ends), 'every line end should meet another'


def test_levels(tmp):
    grey = np.array([[0.1, 0.3, 0.5, 0.9]], np.float32)[..., None].repeat(3, 2)
    out = image_cleanup.apply_levels(grey, 0.2, 0.8, 1.0)[0, :, 0]
    assert np.allclose(out, [0, 1 / 6, 0.5, 1]), out
    assert image_cleanup.apply_levels(grey, 0, 1, 2.0)[0, 2, 0] > 0.5  # gamma > 1 lightens
    assert image_cleanup.apply_levels(grey) is grey
    g = image_cleanup.histogram_image(grey[..., 0], 0.2, 0.8, 1.0)
    assert g.shape == (96, 256, 4)


def test_levels_preview_and_trace(tmp):
    scene = reset_scene()
    scene.unit_settings.length_unit = 'MILLIMETERS'
    rgb, _ = synthetic_notebook()
    path = os.path.join(tmp, 'levels.png')
    save_png(path, rgb)
    t = scene.stained_glass.trace
    t.width_mm = 300
    t.image_path = path  # shows the drawing before tracing
    previews = [o for o in scene.objects if o.get('levels_preview')]
    assert len(previews) == 1
    img = previews[0].data
    before = np.array(img.pixels[:]).reshape(img.size[1], img.size[0], 4)[..., 0].mean()
    t.level_white = 0.6  # paper turns white, so the picture gets lighter
    after = np.array(img.pixels[:]).reshape(img.size[1], img.size[0], 4)[..., 0].mean()
    assert after > before + 0.01, (before, after)
    trace_ops.histogram_icon(t)  # (headless Blender has no icons, so its id is 0)
    assert trace_ops._graph_key[0] is not None, "levels graph not drawn"
    assert bpy.ops.stained_glass.trace_image() == {'FINISHED'}, t.last_report
    assert not [o for o in scene.objects if o.get('levels_preview')], 'trace replaces the preview'
    ref = [o for o in scene.objects if o.type == 'EMPTY']
    assert len(ref) == 1 and ref[0].data == img, 'the photo behind shows the levels'
    t.level_white = 1.0
    assert len([o for o in scene.objects if o.type == 'EMPTY']) == 1
    assert bpy.ops.stained_glass.reset_levels() == {'FINISHED'}


def test_fix_model(tmp):
    scene = reset_scene()
    scene.unit_settings.length_unit = 'MILLIMETERS'
    mm = checks.mm_per_unit(scene)
    u = 1 / mm  # one mm in Blender units
    verts = [(0, 0, 0), (100, 0, 0), (100, 100, 0), (0, 100, 0), (200, 0, 0), (200, 100, 0),
             (100.05, 0, 0),  # a near-duplicate of point 1
             (300, 300, 0),  # loose
             (150, 150, 0), (150.5, 150, 0), (150, 150.5, 0),  # a 0.125 mm² speck
             (50, 50, 0.3)]  # pulls the first face out of the plane a little
    faces = [(0, 1, 11, 2, 3), (6, 5, 2)[::-1], (6, 4, 5), (8, 9, 10)]
    me = bpy.data.meshes.new('panel')
    me.from_pydata([tuple(c * u for c in v) for v in verts], [], faces)
    ob = bpy.data.objects.new('panel', me)
    scene.collection.objects.link(ob)
    ob.location = (1, 2, 3)
    ob.rotation_euler = (0.5, 0, 0)
    ob.scale = (2, 2, 2)
    bpy.context.view_layer.objects.active = ob
    ob.select_set(True)
    scene.stained_glass.export_scope = 'SELECTED'

    assert bpy.ops.stained_glass.fix_model() == {'FINISHED'}
    assert ob.matrix_world == ob.matrix_world.Identity(4)
    me = ob.data
    assert len(me.polygons) == 3, 'speck should be deleted'
    assert len(me.vertices) == 7, f'{len(me.vertices)} points: duplicate merged, loose deleted'
    normals = [p.normal for p in me.polygons]
    assert all(n.dot(normals[0]) > 0.9999 for n in normals), 'all faces should face one way'
    up = ob.matrix_world.to_3x3() @ __import__('mathutils').Vector((0, 0, 1))
    # Rotation 0.5 about X was applied: most of the glass faced up (+Z, rotated), so it still does.
    expected = __import__('mathutils').Matrix.Rotation(0.5, 3, 'X') @ up
    assert normals[0].dot(expected) > 0.99, ('panel turned over', tuple(normals[0]))
    n = normals[0]
    c = me.vertices[0].co
    assert all(abs((v.co - c).dot(n)) < 1e-6 for v in me.vertices), 'panel should be flat'
    area = sum(p.area for p in me.polygons) * mm * mm
    assert abs(area - 4 * 17500) < 50, area  # 17500 mm² (the notch at point 11), scale 2 applied
    assert bpy.ops.stained_glass.fix_model() == {'FINISHED'}  # running again is harmless


def test_piece_checks_match_web(tmp):
    scene = reset_scene()
    scene.unit_settings.length_unit = 'MILLIMETERS'
    u = 1 / checks.mm_per_unit(scene)
    verts = [(0, 0, 0), (100, 0, 0), (100, 100, 0), (0, 100, 0),  # a good square
             (100, 0, 0), (200, 0, 0), (200, 0.8, 0),  # a 0.8 mm sliver: narrow, sharp, vanishes
             (0, 100, 0), (100, 100, 0), (100, 200, 0), (60, 200, 0), (50, 120, 0), (40, 200, 0),
             (0, 200, 0)]  # a deep notch
    faces = [(0, 1, 2, 3), (4, 5, 6), (7, 8, 9, 10, 11, 12, 13)]
    me = bpy.data.meshes.new('p')
    me.from_pydata([tuple(c * u for c in v) for v in verts], [], faces)
    ob = bpy.data.objects.new('p', me)
    scene.collection.objects.link(ob)
    mat = bpy.data.materials.new('Glass')
    me.materials.append(mat)
    by_id = {r.id: r for r in checks.run_checks(bpy.context, [ob], 0.5)}
    assert by_id['piece_narrow'].faces == {'p': [1]}
    assert by_id['piece_sharp'].faces == {'p': [1]}
    assert by_id['piece_vanishes'].faces == {'p': [1]}
    assert by_id['piece_notch'].faces == {'p': [2]}
    assert 'backwards' not in by_id

    me.polygons[2].flip()
    me.update()
    bpy.context.view_layer.update()
    by_id = {r.id: r for r in checks.run_checks(bpy.context, [ob], 0.5)}
    assert by_id['backwards'].faces == {'p': [2]}
    bpy.context.view_layer.objects.active = ob
    ob.select_set(True)
    scene.stained_glass.export_scope = 'SELECTED'
    assert bpy.ops.stained_glass.select_problem(check_id='piece_notch') == {'FINISHED'}
    bpy.ops.object.mode_set(mode='OBJECT')
    assert [p.index for p in ob.data.polygons if p.select] == [2]


def test_fix_model_keeps_the_panel_side(tmp):
    """Recalculating normals on an open flat panel picks a side at random; Fix must not."""
    # Blender's recalculation points faces away from the origin: a panel below it facing up
    # (or above it facing down) is the case that used to get turned over.
    for side, height in ((1, -5), (1, 5), (-1, -5), (-1, 5)):
        scene = reset_scene()
        grid = [(x, y, height) for y in range(4) for x in range(4)]
        quads = [(y * 4 + x, y * 4 + x + 1, y * 4 + x + 5, y * 4 + x + 4)
                 for y in range(3) for x in range(3)]
        if side < 0:
            quads = [q[::-1] for q in quads]
        quads[4] = quads[4][::-1]  # one stray face
        me = bpy.data.meshes.new('g')
        me.from_pydata(grid, [], quads)
        ob = bpy.data.objects.new('g', me)
        scene.collection.objects.link(ob)
        ob.select_set(True)
        bpy.context.view_layer.objects.active = ob
        scene.stained_glass.export_scope = 'SELECTED'
        assert bpy.ops.stained_glass.fix_model() == {'FINISHED'}
        zs = [p.normal.z for p in ob.data.polygons]
        assert all(z * side > 0.99 for z in zs), (side, height, zs)


def test_pieces_from_crossing_lines(tmp):
    square = np.array([[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], float)
    # Two lines crossing in the middle, both overshooting the square a little.
    r = pieces2d.make_pieces([square, [[5, -1], [5, 11]], [[-1, 5], [11, 5]]], snap=0.1, min_area=0)
    assert piece_areas(r) == [25, 25, 25, 25]
    assert_tiles(r, 100)
    assert r.dangling > 0, 'overshoots should be dropped'


def test_pieces_line_stopping_just_short_snaps(tmp):
    square = np.array([[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], float)
    r = pieces2d.make_pieces([square, [[5, 0.05], [5, 9.95]]], snap=0.1, min_area=0)
    assert piece_areas(r) == [50, 50]


def test_pieces_island_gets_two_bridges(tmp):
    square = np.array([[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], float)
    eye = np.array([[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]], float)
    r = pieces2d.make_pieces([square, eye], snap=0.1, min_area=0)
    assert r.bridges == 1
    assert len(r.faces) == 3, piece_areas(r)  # the eye, and the square split in two round it
    assert 4 in piece_areas(r)
    assert_tiles(r, 100)


def test_pieces_shape_on_a_single_line_is_braced(tmp):
    square = np.array([[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], float)
    eye = np.array([[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]], float)
    stalk = np.array([[5, 0], [5, 4]], float)  # joins the eye to the bottom edge only
    r = pieces2d.make_pieces([square, eye, stalk], snap=0.1, min_area=0)
    assert len(r.faces) == 3, piece_areas(r)
    assert_tiles(r, 100)


def test_pieces_touching_at_a_point_and_slivers(tmp):
    square = np.array([[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], float)
    diamond = np.array([[5, 0], [7, 2], [5, 4], [3, 2], [5, 0]], float)  # touches the edge at a point
    sliver = np.array([[0, 8], [10, 8.05]], float)
    sliver2 = np.array([[0, 8.02], [10, 8.1]], float)
    r = pieces2d.make_pieces([square, diamond, sliver, sliver2], snap=0.001, min_area=1.0)
    assert_tiles(r, 100)
    assert min(piece_areas(r)) >= 1.0, piece_areas(r)
    assert 8 in [round(a) for a in piece_areas(r)], 'diamond missing'
    assert r.merged >= 1


def test_pieces_y_down_coordinates(tmp):
    """Image coordinates (y down) give the same pieces, still counter-clockwise."""
    square = np.array([[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], float)
    flip = lambda l: np.asarray(l, float) * [1, -1]
    r = pieces2d.make_pieces([flip(square), flip([[5, -1], [5, 11]])], snap=0.1, min_area=0)
    assert piece_areas(r) == [50, 50]
    assert_tiles(r, 100)


def test_make_pieces_operator_exports_clean(tmp):
    scene = reset_scene()
    scene.unit_settings.length_unit = 'MILLIMETERS'
    rgb, _ = synthetic_notebook()
    path = os.path.join(tmp, 'notebook.png')
    save_png(path, rgb)
    t = scene.stained_glass.trace
    t.image_path = path
    t.width_mm = 300
    assert bpy.ops.stained_glass.trace_image() == {'FINISHED'}
    traced = bpy.context.active_object
    assert traced.display_type == 'BOUNDS'
    assert bpy.ops.stained_glass.make_pieces() == {'FINISHED'}, t.last_report
    ob = bpy.context.active_object
    assert ob.type == 'MESH' and ob.get('stained_glass_pieces')
    # The drawing: a circle crossed by a vertical, a horizontal and a diagonal line, in a border.
    n = len(ob.data.polygons)
    assert 8 <= n <= 20, f'{n} pieces'
    assert all(abs(p.normal.y + 1) < 1e-6 for p in ob.data.polygons), 'faces should face -Y'
    total = sum(p.area for p in ob.data.polygons) * checks.mm_per_unit(scene) ** 2
    dims = np.array(ob.dimensions) * checks.mm_per_unit(scene)
    assert abs(dims[0] - 300) < 0.5 and dims[1] < 1e-6, dims
    assert abs(total - dims[0] * dims[2]) < 1.0, 'pieces should tile the panel'
    # Neighbours differ in colour.
    mats = [p.material_index for p in ob.data.polygons]
    edge_faces = {}
    for p in ob.data.polygons:
        for k in p.edge_keys:
            edge_faces.setdefault(k, []).append(p.index)
    assert all(mats[a] != mats[b] for fs in edge_faces.values() if len(fs) == 2 for a, b in [fs])

    # See-through in the viewport, opaque in the export.
    assert all(abs(m.diffuse_color[3] - 0.5) < 1e-6 for m in ob.data.materials)
    assert all(m.node_tree.nodes['Principled BSDF'].inputs['Alpha'].is_linked for m in ob.data.materials)
    assert all(export.material_color(m)[1] == 1.0 for m in ob.data.materials)

    s = scene.stained_glass
    s.export_scope = 'SELECTED'
    results = checks.run_checks(bpy.context, [ob], s.flatness_tolerance_mm)
    assert not [r for r in results if r.severity == 'warning'], [r.message for r in results]
    result = export_to(tmp, scene, project_name='traced', add_timestamp=False)
    assert result.face_count == n

    # Make Pieces again replaces the pieces; a new trace removes them.
    traced = next(o for o in scene.objects if o.type == 'CURVE')
    traced.hide_set(False)
    bpy.context.view_layer.objects.active = traced
    assert bpy.ops.stained_glass.make_pieces() == {'FINISHED'}
    assert len([o for o in scene.objects if o.type == 'MESH']) == 1
    assert bpy.ops.stained_glass.trace_image() == {'FINISHED'}
    assert not [o for o in scene.objects if o.type == 'MESH']


def test_cleanup_on_personal_examples(tmp):
    """Runs on the drawings in "My examples" when they exist (they are not in the repo)."""
    folder = os.path.join(HERE, '..', '..', 'My examples')
    for name in ('bear.jpg', 'bird.jpg'):
        path = os.path.join(folder, name)
        if not os.path.exists(path):
            continue
        img = bpy.data.images.load(path)
        w, h = img.size
        px = np.empty(w * h * 4, np.float32)
        img.pixels.foreach_get(px)
        rgb = px.reshape(h, w, 4)[::-1, :, :3]
        r = image_cleanup.cleanup(rgb)
        assert r.ruled_lines > 10, f'{name}: {r.ruled_lines} ruled lines'
        share = r.ink.mean()
        assert 0.005 < share < 0.06, f'{name}: {share:.1%} of the page is ink'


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
