"""Blender side of tracing a drawing: settings, the Trace operator and its panel."""

import os
import time

import bpy
import numpy as np
from mathutils import Vector
from bpy.props import BoolProperty, FloatProperty, PointerProperty, StringProperty

from . import checks, image_cleanup, image_trace, pieces2d

PREVIEW_SIDE = 1200  # px; the levels preview is scaled down to this for speed
MAX_SIDE = 3000  # px; larger photos are scaled down first: plenty for lead lines, and quicker
TRACE_TAG = 'stained_glass_trace'  # custom property marking objects a trace made
LEVELS_TAG = 'stained_glass_levels'  # the levelled copy of the drawing shown in the viewport


def _levels_changed(self, context):
    update_levels_preview(context.scene)


class SG_TraceSettings(bpy.types.PropertyGroup):
    image_path: StringProperty(
        name='Drawing', description='Photo or scan of a line drawing', subtype='FILE_PATH',
        update=_levels_changed)
    width_mm: FloatProperty(
        name='Width', description='Width of the finished panel, border included', default=400.0,
        min=10.0, max=5000.0, precision=0, step=1000, update=_levels_changed)
    level_black: FloatProperty(
        name='Black', description='Everything this dark or darker becomes black: raise it to '
        'darken light pencil lines', default=0.0, min=0.0, max=1.0, precision=2, step=1,
        subtype='FACTOR', update=_levels_changed)
    level_white: FloatProperty(
        name='White', description='Everything this light or lighter becomes white: lower it to '
        'clear grey paper, shading and smudges', default=1.0, min=0.0, max=1.0, precision=2,
        step=1, subtype='FACTOR', update=_levels_changed)
    level_gamma: FloatProperty(
        name='Midtones', description='Above 1 lightens the greys (drops shading), below 1 '
        'darkens them (strengthens faint lines)', default=1.0, min=0.1, max=10.0, precision=2,
        step=5, update=_levels_changed)
    remove_ruled: BoolProperty(
        name='Remove notebook lines', description='Find and remove the ruled lines of lined paper',
        default=True)
    strong: FloatProperty(
        name='Line darkness', description='How dark a mark must be to count as a line. Raise it '
        'to drop shading, lower it to pick up light lines', default=0.30, min=0.05, max=0.9,
        precision=2, step=1, subtype='FACTOR')
    weak: FloatProperty(
        name='Faint ends', description='Fainter marks are kept where they join a line. Lower it '
        'to keep more of light lines', default=0.18, min=0.02, max=0.9, precision=2, step=1,
        subtype='FACTOR')
    gap_percent: FloatProperty(
        name='Close gaps', description='Join line ends this close to another line, as a share '
        'of the drawing size', default=2.5, min=0.0, max=10.0, precision=1, step=10,
        subtype='PERCENTAGE')
    extend_ends: BoolProperty(
        name='Extend loose ends', description='Carry lines that stop in the open straight on to '
        'the next line or the border, so every piece is closed', default=True)
    border: BoolProperty(
        name='Add border', description='Put a rectangle round the drawing', default=True)
    smooth: FloatProperty(
        name='Smoothing', description='How much hand wobble to smooth out', default=2.0,
        min=0.0, max=10.0, precision=1, step=10)
    show_reference: BoolProperty(
        name='Show photo behind', description='Place the photo behind the traced lines',
        default=True)
    snap_mm: FloatProperty(
        name='Snap', description='Points this close are merged into one', default=0.5,
        min=0.01, max=10.0, precision=2, step=10)
    min_piece_mm2: FloatProperty(
        name='Smallest piece', description='Pieces smaller than this (in mm²) are merged into '
        'their neighbour: they would be too small to cut', default=40.0, min=0.0, max=10000.0,
        precision=0, step=100)
    show_options: BoolProperty(name='Options', default=False)
    last_report: StringProperty()


def load_pixels(path):
    """The image as an HxWx3 float array, top row first."""
    img = bpy.data.images.load(path, check_existing=True)
    w, h = img.size
    if w == 0 or h == 0:
        raise ValueError('Could not read the image')
    px = np.empty(w * h * img.channels, np.float32)
    img.pixels.foreach_get(px)
    rgb = px.reshape(h, w, img.channels)[::-1, :, :3]
    return img, np.ascontiguousarray(rgb)


def shrink(rgb, max_side=MAX_SIDE):
    """Scales the image down so the longer side is at most max_side. Each new pixel takes the
    darkest of the block it replaces, so thin light pencil lines keep their darkness.
    Returns (image, factor)."""
    f = int(np.ceil(max(rgb.shape[:2]) / max_side))
    if f <= 1:
        return rgb, 1
    h, w = rgb.shape[0] // f * f, rgb.shape[1] // f * f
    return rgb[:h, :w].reshape(h // f, f, w // f, f, -1).min((1, 3)), f


_cache = {}  # path -> (image, preview-size rgb, grey); only the last drawing is kept
_previews = None  # bpy.utils.previews collection holding the levels graph
_graph_key = [None]  # what the graph was last drawn for


def levels_of(t):
    return t.level_black, t.level_white, t.level_gamma


def _drawing(path):
    if path not in _cache:
        img, rgb = load_pixels(path)
        small, _ = shrink(rgb, PREVIEW_SIDE)
        _cache.clear()
        _cache[path] = (img, small, small.mean(2))
    return _cache[path]


def histogram_icon(t):
    """icon_id of the levels graph for the current drawing, or 0."""
    global _previews
    path = bpy.path.abspath(t.image_path)
    if not t.image_path or not os.path.isfile(path):
        return 0
    if path not in _cache:
        # Panels may not load images while drawing (after opening a file, say): do it just after.
        scene = bpy.context.scene
        bpy.app.timers.register(lambda: update_levels_preview(scene), first_interval=0.01)
        return 0
    _, _, grey = _cache[path]
    if _previews is None:
        import bpy.utils.previews as previews
        _previews = previews.new()
    pv = _previews.get('levels') or _previews.new('levels')
    key = (path, *levels_of(t))
    if _graph_key[0] != key:
        g = image_cleanup.histogram_image(grey, *levels_of(t))
        pv.image_size = (g.shape[1], g.shape[0])
        pv.image_pixels_float = g.ravel()
        _graph_key[0] = key
    return pv.icon_id


def free_previews():
    global _previews
    if _previews is not None:
        import bpy.utils.previews as previews
        previews.remove(_previews)
        _previews = None
    _graph_key[0] = None
    _cache.clear()


def levels_image(name, rgb):
    """The image datablock showing the levelled drawing, made or resized to fit rgb."""
    h, w = rgb.shape[:2]
    img = next((i for i in bpy.data.images if i.get(LEVELS_TAG)), None)
    if img is not None and tuple(img.size) != (w, h):
        bpy.data.images.remove(img)
        img = None
    if img is None:
        img = bpy.data.images.new(name, w, h, alpha=False)
        img[LEVELS_TAG] = True
    px = np.ones((h, w, 4), np.float32)
    px[..., :3] = rgb[::-1]
    img.pixels.foreach_set(px.ravel())
    img.update()
    return img


def update_levels_preview(scene):
    """Shows the drawing with its levels applied in the viewport: behind the traced lines once
    traced, before that on its own, so the effect of the sliders can be judged first."""
    t = scene.stained_glass.trace
    path = bpy.path.abspath(t.image_path)
    if not t.image_path or not os.path.isfile(path):
        return
    try:
        src, small, _ = _drawing(path)
    except (RuntimeError, ValueError):
        return
    name = f'{os.path.splitext(os.path.basename(path))[0]} (levels)'
    img = levels_image(name, image_cleanup.apply_levels(small, *levels_of(t)))
    shown = [o for o in scene.objects if o.type == 'EMPTY' and o.data == img]
    if not shown:
        # Not traced yet: stand the photo up where the panel will be, its width the panel's.
        ob = bpy.data.objects.new(name, None)
        ob.empty_display_type = 'IMAGE'
        ob.data = img
        ob.rotation_euler = (np.pi / 2, 0, 0)
        ob.color[3] = 0.75
        ob.use_empty_image_alpha = True
        ob.hide_select = True
        ob[TRACE_TAG] = True  # a trace replaces it
        ob['levels_preview'] = True
        scene.collection.objects.link(ob)
        shown = [ob]
    for ob in shown:
        if ob.get('levels_preview'):
            h, w = small.shape[:2]
            width = t.width_mm / checks.mm_per_unit(scene)
            ob.empty_display_size = width * max(1.0, h / w)  # the longer side
            ob.location = (width / 2, 1.0 / checks.mm_per_unit(scene), width * h / w / 2)
    for area in getattr(bpy.context.screen, 'areas', ()):
        area.tag_redraw()


def remove_previous(scene):
    for ob in list(scene.objects):
        if ob.get(TRACE_TAG):
            data = ob.data
            bpy.data.objects.remove(ob)
            if isinstance(data, bpy.types.Curve) and data.users == 0:
                bpy.data.curves.remove(data)


def make_curve(context, name, lines, to_blender, bevel_bu):
    curve = bpy.data.curves.new(name, 'CURVE')
    curve.dimensions = '3D'
    curve.bevel_depth = bevel_bu
    curve.bevel_resolution = 2
    for line in lines:
        pts = to_blender(line)
        sp = curve.splines.new('POLY')
        sp.points.add(len(pts) - 1)
        co = np.hstack([pts, np.ones((len(pts), 1))]).astype(np.float32)
        sp.points.foreach_set('co', co.ravel())
    ob = bpy.data.objects.new(name, curve)
    ob[TRACE_TAG] = True
    context.collection.objects.link(ob)
    return ob


def make_reference(context, img, shape, to_blender, mm_to_bu, s_mm):
    h, w = shape
    ob = bpy.data.objects.new(f'{img.name} (photo)', None)
    ob.empty_display_type = 'IMAGE'
    ob.data = img
    ob.empty_display_size = max(w, h) * s_mm * mm_to_bu  # the longer side
    centre = to_blender(np.array([[w / 2, h / 2]]))[0]
    ob.location = (centre[0], 1.0 * mm_to_bu, centre[2])  # just behind the lines from the front
    ob.rotation_euler = (np.pi / 2, 0, 0)  # stand it up on the XZ plane
    ob.color[3] = 0.5
    ob.use_empty_image_alpha = True
    ob.hide_select = True
    ob[TRACE_TAG] = True
    context.collection.objects.link(ob)
    return ob


def run_trace(context, t):
    """Cleans and traces t.image_path into the scene. Returns a report string."""
    path = bpy.path.abspath(t.image_path)
    if not t.image_path or not os.path.isfile(path):
        raise ValueError('Choose a drawing to trace first')
    start = time.time()
    img, rgb = load_pixels(path)
    full_h, full_w = rgb.shape[:2]
    small, f = shrink(rgb)
    small = image_cleanup.apply_levels(small, *levels_of(t))

    cs = image_cleanup.CleanupSettings(
        strong=t.strong, weak=min(t.weak, t.strong), remove_ruled=t.remove_ruled)
    clean = image_cleanup.cleanup(small, cs)
    if not clean.ink.any():
        raise ValueError('No lines found. Try a lower Line darkness')
    ink_h, ink_w = clean.ink.shape
    size = max(ink_h, ink_w)
    ts = image_trace.TraceSettings(
        gap=t.gap_percent / 100 * size if t.gap_percent > 0 else 1e-6,
        extend_ends=t.extend_ends, border=t.border, smooth=t.smooth)
    result = image_trace.trace(clean.ink, ts)

    # Pixels of the shrunken image -> mm, the panel's bottom-left corner at the origin.
    pts = np.vstack(result.lines)
    x0, y0, x1, y1 = result.border or (pts[:, 0].min(), pts[:, 1].min(),
                                       pts[:, 0].max(), pts[:, 1].max())
    s_mm = t.width_mm / max(x1 - x0, 1e-6)  # mm per shrunken pixel
    mm_to_bu = 1.0 / checks.mm_per_unit(context.scene)

    def to_blender(xy):
        x = (xy[:, 0] - x0) * s_mm * mm_to_bu
        z = (y1 - xy[:, 1]) * s_mm * mm_to_bu
        return np.stack([x, np.zeros_like(x), z], 1)

    lines, merged, loose = pieces2d.clean_lines(result.lines, t.snap_mm / s_mm)
    if not lines:
        raise ValueError('No closed shapes found. Try a larger Close gaps')

    remove_previous(context.scene)
    name = os.path.splitext(os.path.basename(path))[0]
    for ob in context.selected_objects:
        ob.select_set(False)
    curve = make_curve(context, f'{name} (traced)', lines, to_blender, 0.5 * mm_to_bu)
    curve.display_type = 'BOUNDS'
    if t.show_reference:
        # The reference is the full photo; f shrunken px per full px keeps it lined up.
        # The levelled copy, so moving the sliders later still shows behind the lines.
        _, preview, _ = _drawing(path)
        img = levels_image(f'{os.path.splitext(img.name)[0]} (levels)',
                           image_cleanup.apply_levels(preview, *levels_of(t)))
        make_reference(context, img, (full_h / f, full_w / f), to_blender, mm_to_bu, s_mm)
    curve.select_set(True)
    context.view_layer.objects.active = curve

    height = (y1 - y0) * s_mm
    parts = [f'{len(lines)} lines, {t.width_mm:.0f} x {height:.0f} mm']
    if clean.ruled_lines:
        parts.append(f'{clean.ruled_lines} notebook lines removed')
    if result.joined:
        parts.append(f'{result.joined} gaps closed')
    if result.extended:
        parts.append(f'{result.extended} ends extended')
    if merged:
        parts.append(f'{merged} close points merged')
    if loose:
        parts.append(f'{loose} loose ends deleted')
    parts.append(f'{time.time() - start:.0f} s')
    return ', '.join(parts)


PIECES_TAG = 'stained_glass_pieces'
PIECE_VIEW_ALPHA = 0.5
PALETTE = [  # placeholder glass colours (linear RGB), so neighbouring pieces look different
    ('Glass Amber', (0.80, 0.45, 0.08)),
    ('Glass Blue', (0.10, 0.30, 0.75)),
    ('Glass Green', (0.15, 0.55, 0.20)),
    ('Glass Rose', (0.80, 0.25, 0.35)),
    ('Glass Violet', (0.40, 0.22, 0.70)),
    ('Glass Teal', (0.08, 0.55, 0.55)),
]


def curve_lines_mm(ob, scene):
    """The curve's splines as 2D lines (x, z) in mm, in world space."""
    mm = checks.mm_per_unit(scene)
    mw = ob.matrix_world
    lines = []
    for sp in ob.data.splines:
        if sp.type == 'BEZIER':
            bp = sp.bezier_points
            n = len(bp)
            if n < 2:
                continue
            segs = range(n if sp.use_cyclic_u else n - 1)
            res = max(2, sp.resolution_u)
            pts = []
            for i in segs:
                a, b = bp[i], bp[(i + 1) % n]
                p0, p1, p2, p3 = (np.array(v) for v in (a.co, a.handle_right, b.handle_left, b.co))
                for t in np.linspace(0, 1, res + 1)[:-1]:
                    pts.append((1 - t) ** 3 * p0 + 3 * (1 - t) ** 2 * t * p1
                               + 3 * (1 - t) * t ** 2 * p2 + t ** 3 * p3)
            pts.append(np.array(bp[0].co if sp.use_cyclic_u else bp[-1].co))
            local = np.array(pts)
        else:
            local = np.array([p.co[:3] for p in sp.points])
            if sp.use_cyclic_u and len(local) > 2:
                local = np.vstack([local, local[:1]])
        if len(local) < 2:
            continue
        world = np.array([mw @ Vector(p) for p in local])
        lines.append(world[:, [0, 2]] * mm)
    return lines


def glass_material(name, rgb):
    mat = bpy.data.materials.get(name)
    if mat is None:
        mat = bpy.data.materials.new(name)
        if mat.node_tree is None:  # Blender < 5 creates materials without nodes
            mat.use_nodes = True
        bsdf = next((n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
        if bsdf is not None:
            bsdf.inputs['Base Color'].default_value = (*rgb, 1.0)
        mat.diffuse_color = (*rgb, 1.0)
    make_see_through(mat)
    return mat


def make_see_through(mat):
    """See-through in the viewport (Solid and Material Preview), so the drawing behind shows
    where a piece went wrong. The export reads a typed-in Alpha as the glass opacity; an Alpha
    fed by a node counts as opaque, so the see-through is fed from a Value node."""
    mat.diffuse_color = (*mat.diffuse_color[:3], PIECE_VIEW_ALPHA)
    if hasattr(mat, 'surface_render_method'):
        mat.surface_render_method = 'BLENDED'
    else:  # Blender < 4.2
        mat.blend_method = 'BLEND'
    tree = mat.node_tree
    bsdf = next((n for n in tree.nodes if n.type == 'BSDF_PRINCIPLED'), None) if tree else None
    if bsdf is None or bsdf.inputs['Alpha'].is_linked:
        return
    value = tree.nodes.new('ShaderNodeValue')
    value.name = value.label = 'Viewport see-through'
    value.outputs[0].default_value = PIECE_VIEW_ALPHA
    value.location = (bsdf.location.x - 250, bsdf.location.y - 300)
    tree.links.new(value.outputs[0], bsdf.inputs['Alpha'])


def colour_pieces(faces):
    """Greedy colouring so pieces sharing an edge get different colours."""
    owner = {}
    for i, f in enumerate(faces):
        for a, b in zip(f, f[1:] + f[:1]):
            owner.setdefault((min(a, b), max(a, b)), []).append(i)
    nbrs = [set() for _ in faces]
    for fs in owner.values():
        for i in fs:
            nbrs[i].update(j for j in fs if j != i)
    colour = [-1] * len(faces)
    for i in sorted(range(len(faces)), key=lambda k: -len(nbrs[k])):
        used = {colour[j] for j in nbrs[i]}
        colour[i] = next(c for c in range(len(PALETTE) + len(faces)) if c not in used) % len(PALETTE)
    return colour


def source_curve(context):
    ob = context.active_object
    if ob is not None and ob.type == 'CURVE':
        return ob
    traced = [o for o in context.scene.objects if o.type == 'CURVE' and o.get(TRACE_TAG)]
    return traced[0] if traced else None


def run_make_pieces(context, t):
    src = source_curve(context)
    if src is None:
        raise ValueError('Select the traced curve (or trace a drawing first)')
    lines = curve_lines_mm(src, context.scene)
    res = pieces2d.make_pieces(lines, snap=t.snap_mm, min_area=t.min_piece_mm2)
    if not res.faces:
        raise ValueError('The lines do not enclose any pieces')

    for ob in list(context.scene.objects):
        if ob.get(PIECES_TAG) == src.name:
            data = ob.data
            bpy.data.objects.remove(ob)
            if data.users == 0:
                bpy.data.meshes.remove(data)

    to_bu = 1.0 / checks.mm_per_unit(context.scene)
    v = res.vertices * to_bu
    mesh = bpy.data.meshes.new(f'{src.name.replace(" (traced)", "")} pieces')
    # Counter-clockwise in (x, z) seen from the front, so every face points at the viewer (-Y).
    mesh.from_pydata([(x, 0.0, z) for x, z in v], [], res.faces)
    colour = colour_pieces(res.faces)
    for name, rgb in PALETTE:
        mesh.materials.append(glass_material(name, rgb))
    mesh.polygons.foreach_set('material_index', colour)
    mesh.validate()
    mesh.update()

    ob = bpy.data.objects.new(mesh.name, mesh)
    ob[PIECES_TAG] = src.name
    if src.get(TRACE_TAG):
        ob[TRACE_TAG] = True  # a new trace replaces these pieces too
    context.collection.objects.link(ob)
    for o in context.selected_objects:
        o.select_set(False)
    src.hide_set(True)
    ob.select_set(True)
    context.view_layer.objects.active = ob

    areas = [abs(pieces2d._signed_area(res.vertices[f])) for f in res.faces]
    parts = [f'{len(res.faces)} pieces', f'smallest {min(areas):.0f} mm²']
    if res.bridges:
        parts.append(f'{res.bridges} enclosed shapes joined to the lines round them')
    if res.merged:
        parts.append(f'{res.merged} slivers merged')
    if res.dangling:
        parts.append('loose line ends dropped')
    return ', '.join(parts)


class SG_OT_make_pieces(bpy.types.Operator):
    bl_idname = 'stained_glass.make_pieces'
    bl_label = 'Make Pieces'
    bl_description = ('Fill the closed shapes of the traced lines (or the selected curve) with '
                      'one flat face per glass piece. The curve is hidden, not deleted')
    bl_options = {'REGISTER', 'UNDO'}

    def execute(self, context):
        t = context.scene.stained_glass.trace
        if context.object and context.object.mode != 'OBJECT':
            bpy.ops.object.mode_set(mode='OBJECT')
        try:
            report = run_make_pieces(context, t)
        except ValueError as e:
            self.report({'ERROR'}, str(e))
            return {'CANCELLED'}
        t.last_report = report
        self.report({'INFO'}, report)
        return {'FINISHED'}


class SG_OT_reset_levels(bpy.types.Operator):
    bl_idname = 'stained_glass.reset_levels'
    bl_label = 'Reset Levels'
    bl_description = 'Put the drawing back as it was photographed'
    bl_options = {'REGISTER', 'UNDO'}

    def execute(self, context):
        t = context.scene.stained_glass.trace
        t.level_black, t.level_white, t.level_gamma = 0.0, 1.0, 1.0
        return {'FINISHED'}


class SG_OT_trace(bpy.types.Operator):
    bl_idname = 'stained_glass.trace_image'
    bl_label = 'Trace Drawing'
    bl_description = ('Turn the lines of a drawing into curves: removes notebook lines and '
                      'shading, closes gaps and joins loose ends. Replaces the last trace')
    bl_options = {'REGISTER', 'UNDO'}

    def execute(self, context):
        t = context.scene.stained_glass.trace
        if context.window:
            context.window.cursor_set('WAIT')
        try:
            report = run_trace(context, t)
        except ValueError as e:
            self.report({'ERROR'}, str(e))
            return {'CANCELLED'}
        finally:
            if context.window:
                context.window.cursor_set('DEFAULT')
        t.last_report = report
        self.report({'INFO'}, report)
        return {'FINISHED'}


class SG_PT_trace(bpy.types.Panel):
    bl_label = 'Trace Drawing'
    bl_idname = 'VIEW3D_PT_stained_glass_trace'
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'UI'
    bl_category = 'Stained Glass'
    bl_options = {'DEFAULT_CLOSED'}

    def draw(self, context):
        from . import draw_wrapped  # avoid an import cycle at load time

        layout = self.layout
        t = context.scene.stained_glass.trace
        layout.prop(t, 'image_path', text='')
        icon = histogram_icon(t)
        if icon:
            box = layout.box()
            box.label(text='Levels')
            box.template_icon(icon_value=icon, scale=5.0)
            col = box.column(align=True)
            col.prop(t, 'level_black', slider=True)
            col.prop(t, 'level_gamma')
            col.prop(t, 'level_white', slider=True)
            box.operator(SG_OT_reset_levels.bl_idname, icon='LOOP_BACK')
        layout.prop(t, 'width_mm', text='Width (mm)')
        layout.prop(t, 'remove_ruled')

        box = layout.box()
        box.prop(t, 'show_options', icon='TRIA_DOWN' if t.show_options else 'TRIA_RIGHT',
                 emboss=False)
        if t.show_options:
            col = box.column(align=True)
            col.prop(t, 'strong', slider=True)
            col.prop(t, 'weak', slider=True)
            col = box.column(align=True)
            col.prop(t, 'gap_percent', slider=True)
            col.prop(t, 'smooth')
            col = box.column(align=True)
            col.prop(t, 'extend_ends')
            col.prop(t, 'border')
            col.prop(t, 'show_reference')
            col = box.column(align=True)
            col.prop(t, 'snap_mm', text='Snap (mm)')
            col.prop(t, 'min_piece_mm2', text='Smallest piece (mm²)')

        row = layout.row()
        row.scale_y = 1.4
        row.operator(SG_OT_trace.bl_idname, icon='GREASEPENCIL')
        row = layout.row()
        row.scale_y = 1.4
        row.operator(SG_OT_make_pieces.bl_idname, icon='MOD_TRIANGULATE')
        if t.last_report:
            ui = context.preferences.system.ui_scale
            draw_wrapped(layout, context, t.last_report, 'INFO', context.region.width - 70 * ui)


classes = (SG_TraceSettings, SG_OT_reset_levels, SG_OT_trace, SG_OT_make_pieces, SG_PT_trace)


@bpy.app.handlers.persistent
def _pack_levels(*_):
    for img in bpy.data.images:
        if img.get(LEVELS_TAG) and img.is_dirty:
            img.pack()
