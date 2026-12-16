"""Builds the example models in Blender and exports them with the add-on into public/examples/.

Run with:  npm run examples
"""

import math
import os
import sys

import bpy

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'blender_addon'))

import stained_glass_export as sg  # noqa: E402
from stained_glass_export import export  # noqa: E402

OUT = os.path.join(ROOT, 'public', 'examples')


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def material(name, hex_color):
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    if mat.node_tree is None:
        mat.use_nodes = True
    rgb = [srgb_to_linear(int(hex_color[i:i + 2], 16) / 255) for i in (1, 3, 5)]
    bsdf = next(n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    bsdf.inputs['Base Color'].default_value = (*rgb, 1)
    mat.diffuse_color = (*rgb, 1)
    return mat


def add_object(name, verts, faces, mats, face_mats):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    for m in mats:
        mesh.materials.append(m)
    for poly, i in zip(mesh.polygons, face_mats):
        poly.material_index = i
    mesh.update()
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    bpy.context.view_layer.update()
    return ob


def flat_panel():
    """A 200 × 250 mm window panel: a red diamond in four clear pentagons. Lies flat on the XY plane."""
    mm = 0.001
    pts = {
        'A': (0, 0), 'B': (100, 0), 'C': (200, 0), 'D': (200, 120), 'E': (200, 250),
        'F': (100, 250), 'G': (0, 250), 'H': (0, 120),
        'Bm': (100, 60), 'R': (150, 125), 'T': (100, 190), 'L': (50, 125),
    }
    names = list(pts)
    verts = [(pts[n][0] * mm, pts[n][1] * mm, 0) for n in names]
    idx = {n: i for i, n in enumerate(names)}
    faces = [
        ['Bm', 'R', 'T', 'L'],
        ['A', 'B', 'Bm', 'L', 'H'],
        ['B', 'C', 'D', 'R', 'Bm'],
        ['D', 'E', 'F', 'T', 'R'],
        ['H', 'L', 'T', 'F', 'G'],
    ]
    mats = [material('Ruby Red', '#b3202a'), material('Seedy Clear', '#e8eee9'), material('Amber', '#d99a32')]
    return add_object('FlatPanel', verts, [[idx[n] for n in f] for f in faces], mats, [0, 1, 2, 2, 1])


def shade(name, profile, panels, row_materials):
    """A lampshade: rings of `panels` flat trapezoids between each pair of profile points.

    profile: [(radius_mm, height_mm), ...] from the top rim down to the bottom rim.
    Every face is a symmetric trapezoid, so it is exactly flat.
    """
    mm = 0.001
    verts = []
    for r, h in profile:
        for i in range(panels):
            a = 2 * math.pi * i / panels
            verts.append((r * mm * math.cos(a), r * mm * math.sin(a), h * mm))
    faces, face_mats = [], []
    for row in range(len(profile) - 1):
        for i in range(panels):
            j = (i + 1) % panels
            top_i, top_j = row * panels + i, row * panels + j
            bot_i, bot_j = (row + 1) * panels + i, (row + 1) * panels + j
            faces.append((top_i, bot_i, bot_j, top_j))  # outward-facing
            face_mats.append(row_materials[row])
    teal = material('Teal', '#2a9d9b')
    cream = material('Cream', '#efe3bf')
    return add_object(name, verts, faces, [teal, cream], face_mats)


def export_only(ob, name):
    scene = bpy.context.scene
    for o in bpy.context.view_layer.objects:
        o.select_set(o == ob)
    s = scene.stained_glass
    s.use_custom_folder = True
    s.custom_folder = OUT
    s.project_name = name
    s.export_scope = 'SELECTED'
    result = export.export_project(bpy.context, s, None)
    print(f'Exported {name}: {result.face_count} faces -> {result.folder}')


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sg.register()

    export_only(flat_panel(), 'flat_panel')

    # Straight cone: 12 panels, 6 rows. Top row teal, like the concept lamp.
    rows = 6
    cone_profile = [(35 + (125 - 35) * k / rows, 150 - 150 * k / rows) for k in range(rows + 1)]
    export_only(shade('ConeShade', cone_profile, 12, [0] + [1] * (rows - 1)), 'cone_shade')

    # Bell: a curved profile that flares out at the bottom.
    bell_rows = 8
    bell_profile = []
    for k in range(bell_rows + 1):
        t = k / bell_rows
        radius = 35 + 30 * t + 70 * t ** 3
        height = 170 * (1 - t)
        bell_profile.append((radius, height))
    export_only(shade('BellShade', bell_profile, 16, [0, 0] + [1] * (bell_rows - 2)), 'bell_shade')


main()
