"""Model checks: problems that matter when the faces become pieces of glass.

Mirrors src/mesh/checks.ts on the web page, so the user can fix problems in Blender first.
"""

from dataclasses import dataclass, field

import bpy
from mathutils import Vector


@dataclass
class CheckResult:
    id: str
    severity: str  # "warning" or "info"
    message: str
    # Object name -> face indices, for selecting the faces in Edit Mode.
    faces: dict = field(default_factory=dict)

    @property
    def count(self) -> int:
        return sum(len(v) for v in self.faces.values())


def mm_per_unit(scene) -> float:
    """How many millimetres one Blender unit is in this scene."""
    return scene.unit_settings.scale_length * 1000.0


def target_objects(context, scope: str) -> list:
    """Mesh objects to export: the selected ones, or every visible one."""
    if scope == 'SELECTED':
        candidates = context.selected_objects
    else:
        candidates = [o for o in context.view_layer.objects if o.visible_get()]
    return [o for o in candidates if o.type == 'MESH']


def face_points_mm(ob, mesh, scale: float) -> list:
    mw = ob.matrix_world
    return [(mw @ v.co) * scale for v in mesh.vertices]


def newell(points) -> Vector:
    n = Vector((0.0, 0.0, 0.0))
    count = len(points)
    for i in range(count):
        a = points[i]
        b = points[(i + 1) % count]
        n.x += (a.y - b.y) * (a.z + b.z)
        n.y += (a.z - b.z) * (a.x + b.x)
        n.z += (a.x - b.x) * (a.y + b.y)
    return n


def face_flatness(points) -> tuple:
    """Returns (area, largest distance of a corner from the face's plane)."""
    n = newell(points)
    length = n.length
    if length == 0:
        return 0.0, 0.0
    n /= length
    center = sum(points, Vector((0.0, 0.0, 0.0))) / len(points)
    error = max(abs((p - center).dot(n)) for p in points)
    return length / 2.0, error


def _has_material(ob, poly) -> bool:
    slots = ob.material_slots
    return poly.material_index < len(slots) and slots[poly.material_index].material is not None


def run_checks(context, objects, flatness_tolerance_mm: float, use_modifiers: bool = True) -> list:
    """Checks the given objects.

    With use_modifiers=True the checks see the mesh as it will be exported. With False they use
    the object's own mesh, so face indices match what Edit Mode shows (used by "Select").
    """
    scale = mm_per_unit(context.scene)
    depsgraph = context.evaluated_depsgraph_get() if use_modifiers else None

    not_flat, no_material, degenerate = {}, {}, {}
    total_faces = 0
    for ob in objects:
        if use_modifiers:
            ob_eval = ob.evaluated_get(depsgraph)
            mesh = ob_eval.to_mesh()
        else:
            mesh = ob.data
        try:
            pts = face_points_mm(ob, mesh, scale)
            for poly in mesh.polygons:
                total_faces += 1
                corners = [pts[i] for i in poly.vertices]
                area, error = face_flatness(corners)
                if len(set(poly.vertices)) < 3 or area < 1e-6:
                    degenerate.setdefault(ob.name, []).append(poly.index)
                elif error > flatness_tolerance_mm:
                    not_flat.setdefault(ob.name, []).append(poly.index)
                if not _has_material(ob, poly):
                    no_material.setdefault(ob.name, []).append(poly.index)
        finally:
            if use_modifiers:
                ob_eval.to_mesh_clear()

    def plural(n, word):
        return f"{n} {word}{'' if n == 1 else 's'}"

    results = []
    if not_flat:
        r = CheckResult('not_flat', 'warning', '', not_flat)
        r.message = f"{plural(r.count, 'face')} not flat (over {flatness_tolerance_mm:g} mm)"
        results.append(r)
    if no_material:
        r = CheckResult('no_material', 'warning', '', no_material)
        r.message = f"{plural(r.count, 'face')} with no material"
        results.append(r)
    if degenerate:
        r = CheckResult('degenerate', 'warning', '', degenerate)
        r.message = f"{plural(r.count, 'face')} with zero area"
        results.append(r)

    for ob in objects:
        _loc, rot, sca = ob.matrix_world.decompose()
        if any(abs(s - 1.0) > 1e-6 for s in sca) or rot.angle > 1e-6:
            results.append(CheckResult(
                'unapplied_transform', 'info',
                'Some objects have unapplied rotation or scale (fine: export applies it)'))
            break

    results.insert(0, CheckResult('summary', 'info', f"{plural(total_faces, 'face')}, {plural(len(objects), 'object')}"))
    return results


def select_faces(context, objects, faces_by_object: dict) -> int:
    """Enters Edit Mode on the objects with flagged faces and selects exactly those faces."""
    if context.mode != 'OBJECT':
        bpy.ops.object.mode_set(mode='OBJECT')
    flagged = [o for o in objects if faces_by_object.get(o.name)]
    if not flagged:
        return 0
    for o in context.view_layer.objects:
        o.select_set(o in flagged)
    context.view_layer.objects.active = flagged[0]

    count = 0
    for ob in flagged:
        wanted = set(faces_by_object[ob.name])
        mesh = ob.data
        for v in mesh.vertices:
            v.select = False
        for e in mesh.edges:
            e.select = False
        for p in mesh.polygons:
            p.select = p.index in wanted
            if p.select:
                count += 1
                for vi in p.vertices:
                    mesh.vertices[vi].select = True
    context.tool_settings.mesh_select_mode = (False, False, True)
    bpy.ops.object.mode_set(mode='EDIT')
    return count
