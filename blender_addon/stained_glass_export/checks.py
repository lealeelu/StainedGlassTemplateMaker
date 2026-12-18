"""Model checks: problems that matter when the faces become pieces of glass.

Mirrors src/mesh/checks.ts on the web page, so the user can fix problems in Blender first.
"""

from dataclasses import dataclass, field

import bpy
import numpy as np
from mathutils import Vector

# Same limits as the web page's defaults (src/settings.ts, src/pieces/validate.ts).
MIN_PIECE_MM = 12.0  # pieces narrower than this are hard to cut
SHARP_ANGLE_DEG = 30.0  # corners sharper than this tend to snap off
NOTCH_ANGLE_DEG = 240.0  # inside corners deeper than this need relief cuts
PANEL_COS = 0.996  # faces within 5 degrees of one direction make a flat panel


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


def face_2d(points, normal):
    """Corners in the face's plane as an (N, 2) array, counter-clockwise seen from the front."""
    n = normal.normalized()
    u = (points[1] - points[0]).normalized() if (points[1] - points[0]).length else n.orthogonal()
    u = (u - n * u.dot(n)).normalized()
    v = n.cross(u)
    o = points[0]
    return np.array([((p - o).dot(u), (p - o).dot(v)) for p in points])


def _hull(pts):
    pts = sorted(set(map(tuple, np.round(pts, 9))))
    if len(pts) < 3:
        return np.array(pts)

    def half(seq):
        out = []
        for p in seq:
            while len(out) >= 2 and ((out[-1][0] - out[-2][0]) * (p[1] - out[-2][1])
                                     - (out[-1][1] - out[-2][1]) * (p[0] - out[-2][0])) <= 0:
                out.pop()
            out.append(p)
        return out
    lower, upper = half(pts), half(pts[::-1])
    return np.array(lower[:-1] + upper[:-1])


def min_width(ring) -> float:
    """Narrowest width across the piece (of its convex hull), as the web page measures it."""
    hull = _hull(ring)
    if len(hull) < 3:
        return 0.0
    best = np.inf
    for a, b in zip(hull, np.roll(hull, -1, 0)):
        d = b - a
        length = np.hypot(*d)
        if length:
            best = min(best, np.abs(d[0] * (a[1] - hull[:, 1]) - (a[0] - hull[:, 0]) * d[1]).max() / length)
    return float(best)


def interior_angles(ring):
    """Interior angle at each corner in degrees (counter-clockwise ring); over 180 is an inside corner."""
    prev, nxt = np.roll(ring, 1, 0), np.roll(ring, -1, 0)
    a1 = np.arctan2(prev[:, 1] - ring[:, 1], prev[:, 0] - ring[:, 0])
    a2 = np.arctan2(nxt[:, 1] - ring[:, 1], nxt[:, 0] - ring[:, 0])
    return np.degrees(a1 - a2) % 360.0


def inner_radius(ring, limit) -> float:
    """Radius of the widest circle that fits in the piece, found on a grid; stops early once a
    circle of `limit` fits. Used to spot pieces the foil gap would eat away entirely."""
    lo, hi = ring.min(0), ring.max(0)
    step = max(limit / 3, float(np.max(hi - lo)) / 150)
    xs = np.arange(lo[0] + step / 2, hi[0], step)
    ys = np.arange(lo[1] + step / 2, hi[1], step)
    if not len(xs) or not len(ys):
        return 0.0
    gx, gy = np.meshgrid(xs, ys)
    p = np.stack([gx.ravel(), gy.ravel()], 1)
    a, b = ring, np.roll(ring, -1, 0)
    inside = np.zeros(len(p), bool)
    for (ax, ay), (bx, by) in zip(a, b):
        cross = (ay > p[:, 1]) != (by > p[:, 1])
        with np.errstate(divide='ignore', invalid='ignore'):
            xi = ax + (p[:, 1] - ay) * (bx - ax) / (by - ay)
        inside ^= cross & (p[:, 0] < xi)
    p = p[inside]
    if not len(p):
        return 0.0
    best = np.full(len(p), np.inf)
    for (ax, ay), (bx, by) in zip(a, b):
        d = np.array([bx - ax, by - ay])
        l2 = d @ d
        t = np.clip(((p - (ax, ay)) @ d) / l2, 0, 1) if l2 else np.zeros(len(p))
        best = np.minimum(best, np.hypot(p[:, 0] - ax - t * d[0], p[:, 1] - ay - t * d[1]))
    return float(best.max())


def _has_material(ob, poly) -> bool:
    slots = ob.material_slots
    return poly.material_index < len(slots) and slots[poly.material_index].material is not None


def run_checks(context, objects, flatness_tolerance_mm: float, use_modifiers: bool = True,
               foil_gap_mm: float = 1.0) -> list:
    """Checks the given objects.

    With use_modifiers=True the checks see the mesh as it will be exported. With False they use
    the object's own mesh, so face indices match what Edit Mode shows (used by "Select").
    """
    scale = mm_per_unit(context.scene)
    depsgraph = context.evaluated_depsgraph_get() if use_modifiers else None

    not_flat, no_material, degenerate = {}, {}, {}
    narrow, sharp, notch, vanish, backwards = {}, {}, {}, {}, {}
    names = {}  # (object, face) -> piece name for the messages
    normals = []  # (object, face, normal * area) for the facing check
    loose = 0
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
                if not _has_material(ob, poly):
                    no_material.setdefault(ob.name, []).append(poly.index)
                if len(set(poly.vertices)) < 3 or area < 1e-6:
                    degenerate.setdefault(ob.name, []).append(poly.index)
                    continue
                elif error > flatness_tolerance_mm:
                    not_flat.setdefault(ob.name, []).append(poly.index)
                n = newell(corners)
                normals.append((ob.name, poly.index, n / 2))
                names[(ob.name, poly.index)] = (f'face {poly.index}' if len(objects) == 1
                                                else f'{ob.name} face {poly.index}')
                ring = face_2d(corners, n)
                if min_width(ring) < MIN_PIECE_MM:
                    narrow.setdefault(ob.name, []).append(poly.index)
                    if inner_radius(ring, foil_gap_mm / 2) <= foil_gap_mm / 2:
                        vanish.setdefault(ob.name, []).append(poly.index)
                angles = interior_angles(ring)
                if (angles < SHARP_ANGLE_DEG).any():
                    sharp.setdefault(ob.name, []).append(poly.index)
                if (angles > NOTCH_ANGLE_DEG).any():
                    notch.setdefault(ob.name, []).append(poly.index)
            used = {v for poly in mesh.polygons for v in poly.vertices}
            loose += len(mesh.vertices) - len(used)
        finally:
            if use_modifiers:
                ob_eval.to_mesh_clear()

    def plural(n, word):
        return f"{n} {word}{'' if n == 1 else 's'}"

    # A flat panel with faces turned the other way reads as a 3D shape on the web page.
    if normals:
        main = max(normals, key=lambda t: t[2].length)[2].normalized()
        if all(abs(n.normalized().dot(main)) > PANEL_COS for _, _, n in normals if n.length):
            total = sum((n if n.dot(main) >= 0 else -n for _, _, n in normals), Vector())
            for name, i, n in normals:
                if n.dot(total) < 0:
                    backwards.setdefault(name, []).append(i)
            if sum(len(v) for v in backwards.values()) * 2 > len(normals):
                backwards = {}

    def listed(faces):
        keys = [(o, i) for o, idx in faces.items() for i in idx]
        shown = ', '.join(names[k] for k in keys[:6])
        return shown + (f' and {len(keys) - 6} more' if len(keys) > 6 else '')

    results = []
    if backwards:
        r = CheckResult('backwards', 'warning', '', backwards)
        r.message = (f"{plural(r.count, 'face')} facing the other way ({listed(backwards)}). "
                     "The web page will treat the panel as a 3D shape: Fix Model turns them round")
        results.append(r)
    if vanish:
        r = CheckResult('piece_vanishes', 'warning', '', vanish)
        r.message = f"{listed(vanish)} too thin to survive the {foil_gap_mm:g} mm foil gap"
        results.append(r)
    if narrow:
        r = CheckResult('piece_narrow', 'warning', '', narrow)
        r.message = (f"{plural(r.count, 'piece')} narrower than {MIN_PIECE_MM:g} mm ({listed(narrow)}). "
                     "Hard to cut and foil")
        results.append(r)
    if sharp:
        r = CheckResult('piece_sharp', 'warning', '', sharp)
        r.message = (f"{plural(r.count, 'piece')} with corners sharper than {SHARP_ANGLE_DEG:g}° "
                     f"({listed(sharp)}). Thin points tend to snap off")
        results.append(r)
    if notch:
        r = CheckResult('piece_notch', 'info', '', notch)
        r.message = (f"{plural(r.count, 'piece')} with deep inside corners ({listed(notch)}). "
                     "These need relief cuts or a grinder")
        results.append(r)
    if loose:
        results.append(CheckResult(
            'loose', 'info', f"{plural(loose, 'loose point')} not on any face (Fix Model deletes them)"))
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
                'Some objects have unapplied rotation or scale (fine: export applies it, or Fix Model)'))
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
