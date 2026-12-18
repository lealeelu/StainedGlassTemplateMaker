"""One-click export: OBJ + MTL with fixed settings, plus the .sg.json project file.

The project file format is read by src/io/project.ts on the web page. Keep the two in sync.
"""

import datetime
import json
import os
import re
from dataclasses import dataclass

import bpy

from . import checks

PROJECT_FORMAT = 'stained-glass-project'
PROJECT_VERSION = 1
ADDON_VERSION = '0.1.0'


class ExportError(Exception):
    pass


@dataclass
class ExportResult:
    folder: str
    obj_path: str
    project_path: str
    face_count: int
    checks: list


def safe_name(name: str) -> str:
    """A name that is safe as a folder and file name on every OS."""
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_', name).strip(' .')
    return name or 'untitled'


def default_project_name() -> str:
    path = bpy.data.filepath
    return os.path.splitext(os.path.basename(path))[0] if path else 'untitled'


def linear_to_srgb(c: float) -> float:
    c = min(1.0, max(0.0, c))
    return c * 12.92 if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055


def material_color(mat) -> tuple:
    """(r, g, b) linear and opacity: Principled BSDF base color, else the viewport display color."""
    tree = getattr(mat, 'node_tree', None)
    if tree is not None:
        for node in tree.nodes:
            if node.type == 'BSDF_PRINCIPLED':
                base = node.inputs.get('Base Color')
                alpha = node.inputs.get('Alpha')
                if base is not None and not base.is_linked:
                    opacity = alpha.default_value if alpha is not None and not alpha.is_linked else 1.0
                    return tuple(base.default_value[:3]), float(opacity)
                break
    return tuple(mat.diffuse_color[:3]), float(mat.diffuse_color[3])


def to_hex(rgb_linear) -> str:
    return '#' + ''.join(f'{round(linear_to_srgb(c) * 255):02x}' for c in rgb_linear)


def read_mtl_names(path: str) -> list:
    names = []
    if os.path.exists(path):
        with open(path, encoding='utf-8', errors='replace') as f:
            for line in f:
                if line.startswith('newmtl '):
                    names.append(line[7:].strip())
    return names


def measure(context, objects) -> tuple:
    """Overall size in OBJ axes (x, y=up, z) in mm, face count, and the materials faces use."""
    scale = checks.mm_per_unit(context.scene)
    depsgraph = context.evaluated_depsgraph_get()
    lo = [float('inf')] * 3
    hi = [float('-inf')] * 3
    faces = 0
    used = {}
    for ob in objects:
        ob_eval = ob.evaluated_get(depsgraph)
        mesh = ob_eval.to_mesh()
        try:
            for p in checks.face_points_mm(ob, mesh, scale):
                for i in range(3):
                    lo[i] = min(lo[i], p[i])
                    hi[i] = max(hi[i], p[i])
            faces += len(mesh.polygons)
            slots = ob_eval.material_slots
            for poly in mesh.polygons:
                if poly.material_index < len(slots):
                    mat = slots[poly.material_index].material
                    if mat is not None:
                        used[mat.name] = mat
        finally:
            ob_eval.to_mesh_clear()
    if faces == 0:
        return (0.0, 0.0, 0.0), 0, used
    bx, by, bz = (hi[i] - lo[i] for i in range(3))
    # Blender Z-up → OBJ Y-up (forward -Z): (x, y, z) → (x, z, -y)
    return (round(bx, 3), round(bz, 3), round(by, 3)), faces, used


def resolve_output_folder(settings, prefs) -> str:
    if settings.use_custom_folder:
        folder = settings.custom_folder
    else:
        folder = prefs.output_folder if prefs is not None else ''
    folder = bpy.path.abspath(folder) if folder else ''
    if not folder:
        raise ExportError('Choose an output folder first')
    return os.path.normpath(folder)


def export_project(context, settings, prefs) -> ExportResult:
    # Objects added by scripts only appear in the view layer after an update.
    context.view_layer.update()
    objects = checks.target_objects(context, settings.export_scope)
    if not objects:
        what = 'selected' if settings.export_scope == 'SELECTED' else 'visible'
        raise ExportError(f'No {what} mesh objects to export')

    name = safe_name(settings.project_name or default_project_name())
    folder_name = name
    if settings.add_timestamp:
        folder_name += datetime.datetime.now().strftime('_%Y%m%d-%H%M%S')
    folder = os.path.join(resolve_output_folder(settings, prefs), folder_name)
    os.makedirs(folder, exist_ok=True)

    obj_path = os.path.join(folder, f'{name}.obj')
    mtl_path = os.path.join(folder, f'{name}.mtl')
    project_path = os.path.join(folder, f'{name}.sg.json')

    was_edit = context.mode == 'EDIT_MESH'
    if context.mode != 'OBJECT':
        bpy.ops.object.mode_set(mode='OBJECT')

    view_layer = context.view_layer
    old_selection = [o for o in view_layer.objects if o.select_get()]
    old_active = view_layer.objects.active
    try:
        for o in view_layer.objects:
            o.select_set(o in objects)
        bpy.ops.wm.obj_export(
            filepath=obj_path,
            check_existing=False,
            export_selected_objects=True,
            export_animation=False,
            apply_modifiers=True,
            apply_transform=True,
            export_eval_mode='DAG_EVAL_VIEWPORT',
            # Keep faces whole: one face = one glass piece.
            export_triangulated_mesh=False,
            export_materials=True,
            export_pbr_extensions=False,
            path_mode='STRIP',
            export_uv=False,
            export_normals=False,
            export_colors=False,
            export_object_groups=False,
            export_material_groups=False,
            export_vertex_groups=False,
            export_smooth_groups=False,
            forward_axis='NEGATIVE_Z',
            up_axis='Y',
            # 1 OBJ unit = 1 mm, whatever units the scene uses.
            global_scale=checks.mm_per_unit(context.scene),
        )
    finally:
        for o in view_layer.objects:
            o.select_set(o in old_selection)
        view_layer.objects.active = old_active

    if not os.path.exists(obj_path):
        raise ExportError('Blender did not write the OBJ file')

    dims, face_count, used = measure(context, objects)
    results = checks.run_checks(context, objects, settings.flatness_tolerance_mm,
                                foil_gap_mm=settings.foil_gap_mm)

    # Material names as the exporter wrote them (it may replace characters such as spaces).
    written = read_mtl_names(mtl_path)
    materials = []
    for mat in sorted(used.values(), key=lambda m: m.name):
        obj_name = mat.name if mat.name in written else next(
            (w for w in written if w == mat.name.replace(' ', '_')), mat.name)
        rgb, opacity = material_color(mat)
        materials.append({'name': obj_name, 'color': to_hex(rgb), 'opacity': round(opacity, 3)})

    project = {
        'format': PROJECT_FORMAT,
        'version': PROJECT_VERSION,
        'units': 'mm',
        'up_axis': 'Y',
        'obj': os.path.basename(obj_path),
        'mtl': os.path.basename(mtl_path) if os.path.exists(mtl_path) else None,
        'source_file': os.path.basename(bpy.data.filepath) or None,
        'generator': {
            'name': 'Stained Glass Export',
            'version': ADDON_VERSION,
            'blender': bpy.app.version_string,
        },
        'exported_at': datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds'),
        'dimensions_mm': list(dims),
        'face_count': face_count,
        'materials': materials,
        'settings': {
            'glass_thickness_mm': settings.glass_thickness_mm,
            'foil_gap_mm': settings.foil_gap_mm,
            'flatness_tolerance_mm': settings.flatness_tolerance_mm,
        },
        'checks': [
            {'id': r.id, 'severity': r.severity, 'message': r.message, 'count': r.count}
            for r in results if r.id != 'summary'
        ],
    }
    with open(project_path, 'w', encoding='utf-8') as f:
        json.dump(project, f, indent=2)
        f.write('\n')

    if was_edit and old_active is not None and old_active.type == 'MESH':
        bpy.ops.object.mode_set(mode='EDIT')

    return ExportResult(folder, obj_path, project_path, face_count, results)
