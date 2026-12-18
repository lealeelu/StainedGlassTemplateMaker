"""Fix Model: quick repairs that clear the usual problems before export."""

import bmesh
import bpy
from mathutils import Matrix, Vector

from . import checks

MERGE_MM = 0.1  # points closer than this become one
MIN_FACE_MM2 = 1.0  # faces smaller than this are specks, not glass
PANEL_ANGLE = 0.996  # cos 5°: faces this close to one direction make a flat panel


def apply_transform(ob):
    """Applies location, rotation and scale to the mesh itself."""
    if ob.matrix_world == Matrix.Identity(4) and not ob.parent:
        return False
    mw = ob.matrix_world.copy()
    if ob.data.users > 1:
        ob.data = ob.data.copy()
    ob.data.transform(mw)
    if mw.is_negative:  # a mirroring scale turns the faces inside out
        ob.data.flip_normals()
    ob.parent = None
    ob.matrix_world = Matrix.Identity(4)
    ob.data.update()
    return True


def _dominant_normal(faces):
    """Area-weighted main direction of the faces, ignoring which way each one faces."""
    best = max(faces, key=lambda f: f.calc_area()).normal
    total = Vector()
    for f in faces:
        n = f.normal * f.calc_area()
        total += n if n.dot(best) >= 0 else -n
    return total.normalized() if total.length > 0 else None


def fix_mesh(bm, mm):
    """Repairs one bmesh (world space, mm per unit `mm`). Returns {what: count}."""
    done = {}
    n = len(bm.verts)
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=MERGE_MM / mm)
    done['merged'] = n - len(bm.verts)

    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges[:], dist=1e-4 / mm)
    tiny = [f for f in bm.faces if f.calc_area() * mm * mm < MIN_FACE_MM2]
    if tiny:
        bmesh.ops.delete(bm, geom=tiny, context='FACES_ONLY')
    done['tiny'] = len(tiny)

    loose_e = [e for e in bm.edges if not e.link_faces]
    if loose_e:
        bmesh.ops.delete(bm, geom=loose_e, context='EDGES')
    loose_v = [v for v in bm.verts if not v.link_faces]
    if loose_v:
        bmesh.ops.delete(bm, geom=loose_v, context='VERTS')
    done['loose'] = len(loose_e) + len(loose_v)

    faces = bm.faces[:]
    if not faces:
        return done
    bm.normal_update()
    before = [f.normal.copy() for f in faces]
    # The side most of the glass faces now, by area: the panel's front, which must not change.
    main = _dominant_normal(faces)
    if main is not None:
        facing = sum((f.normal * f.calc_area() for f in faces), Vector())
        if facing.dot(main) < 0:
            main = -main
    panel = main is not None and all(abs(f.normal.dot(main)) > PANEL_ANGLE for f in faces)
    if panel:
        # A flat panel: every piece faces the same way as most of the glass.
        back = [f for f in faces if f.normal.dot(main) < 0]
        if back:
            bmesh.ops.reverse_faces(bm, faces=back)
        # And sits exactly in one plane.
        centre = sum((v.co for v in bm.verts), Vector()) / len(bm.verts)
        moved = 0
        for v in bm.verts:
            d = (v.co - centre).dot(main)
            if abs(d) > 1e-9:
                v.co -= d * main
                moved += 1
        done['flattened'] = moved
    else:
        bmesh.ops.recalc_face_normals(bm, faces=faces)
        bm.normal_update()
        # Keep the faces' original side where the recalculation flipped everything.
        flipped = sum(1 for f, b in zip(faces, before) if f.normal.dot(b) < 0)
        if flipped > len(faces) / 2:
            bmesh.ops.reverse_faces(bm, faces=faces)
    bm.normal_update()
    done['flipped'] = sum(1 for f, b in zip(faces, before) if f.is_valid and f.normal.dot(b) < 0)
    return done


def fix_objects(context, objects):
    mm = checks.mm_per_unit(context.scene)
    total = {}
    applied = 0
    for ob in objects:
        applied += apply_transform(ob)
        bm = bmesh.new()
        bm.from_mesh(ob.data)
        for k, v in fix_mesh(bm, mm).items():
            total[k] = total.get(k, 0) + v
        bm.to_mesh(ob.data)
        bm.free()
        ob.data.update()
    parts = []
    if applied:
        parts.append(f'location, rotation and scale applied to {applied} object{"s" * (applied > 1)}')
    for key, text in (('merged', 'close points merged'), ('tiny', 'specks under 1 mm² deleted'),
                      ('loose', 'loose points and edges deleted'),
                      ('flipped', 'faces turned the right way'),
                      ('flattened', 'points moved onto the panel plane')):
        if total.get(key):
            parts.append(f'{total[key]} {text}')
    return ', '.join(parts) or 'Nothing to fix'


class SG_OT_fix(bpy.types.Operator):
    bl_idname = 'stained_glass.fix_model'
    bl_label = 'Fix Model'
    bl_description = ('Apply location, rotation and scale, merge points closer than 0.1 mm, delete '
                      'loose points, edges and specks, turn every face the same way and, for a flat '
                      'panel, put every point exactly in one plane')
    bl_options = {'REGISTER', 'UNDO'}

    def execute(self, context):
        from . import store_results  # avoid an import cycle at load time

        s = context.scene.stained_glass
        objects = checks.target_objects(context, s.export_scope)
        if not objects:
            self.report({'WARNING'}, 'No mesh objects to fix')
            return {'CANCELLED'}
        if context.object and context.object.mode != 'OBJECT':
            bpy.ops.object.mode_set(mode='OBJECT')
        report = fix_objects(context, objects)
        store_results(s, checks.run_checks(context, objects, s.flatness_tolerance_mm,
                                              foil_gap_mm=s.foil_gap_mm))
        self.report({'INFO'}, report)
        return {'FINISHED'}
