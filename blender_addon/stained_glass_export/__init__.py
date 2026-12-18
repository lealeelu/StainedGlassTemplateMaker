"""Stained Glass Export: one-click export of a model for the Stained Glass Template Maker web page.

Adds a "Stained Glass" tab to the 3D viewport sidebar (press N).
"""

import blf
import bpy
from bpy.props import (
    BoolProperty,
    CollectionProperty,
    EnumProperty,
    FloatProperty,
    IntProperty,
    PointerProperty,
    StringProperty,
)

from . import checks, export, fix_ops, trace_ops


def get_prefs(context):
    addon = context.preferences.addons.get(__package__)
    return addon.preferences if addon else None


def wrap_text(context, text: str, width_px: float) -> list:
    """Splits text into lines that fit width_px in the UI font. Blender labels don't wrap by themselves."""
    prefs = context.preferences
    blf.size(0, prefs.ui_styles[0].widget.points * prefs.system.ui_scale)
    lines, line = [], ''
    for word in text.split():
        trial = f'{line} {word}' if line else word
        if line and blf.dimensions(0, trial)[0] > width_px:
            lines.append(line)
            line = word
        else:
            line = trial
    if line:
        lines.append(line)
    return lines or ['']


def draw_wrapped(layout, context, text: str, icon: str, width_px: float):
    """A label that wraps onto several lines, with the icon on the first line only."""
    col = layout.column(align=True)
    for i, line in enumerate(wrap_text(context, text, width_px)):
        col.label(text=line, icon=icon if i == 0 else 'BLANK1')


class SG_Preferences(bpy.types.AddonPreferences):
    bl_idname = __package__

    output_folder: StringProperty(
        name='Output folder',
        description='Where exports go. Remembered across all .blend files',
        subtype='DIR_PATH',
    )

    def draw(self, context):
        self.layout.prop(self, 'output_folder')


class SG_CheckItem(bpy.types.PropertyGroup):
    check_id: StringProperty()
    severity: StringProperty()
    message: StringProperty()
    count: IntProperty()


class SG_Settings(bpy.types.PropertyGroup):
    """Per-project settings, saved in the .blend file."""

    use_custom_folder: BoolProperty(
        name='Use a different folder for this project',
        description='Export this .blend file somewhere other than the usual output folder',
    )
    custom_folder: StringProperty(name='Project folder', subtype='DIR_PATH')
    project_name: StringProperty(
        name='Project name',
        description='Name of the export folder and files. Empty uses the .blend file name',
    )
    export_scope: EnumProperty(
        name='Export',
        items=[
            ('SELECTED', 'Selected', 'Export the selected mesh objects'),
            ('VISIBLE', 'Visible', 'Export every visible mesh object'),
        ],
        default='SELECTED',
    )
    add_timestamp: BoolProperty(
        name='Keep old exports',
        description='Add the date and time to the folder name instead of replacing the last export',
    )
    open_folder: BoolProperty(name='Open folder after export', default=False)
    glass_thickness_mm: FloatProperty(
        name='Glass thickness', description='Starting value for the web page', default=3.0, min=0.5, max=20.0,
        precision=1, step=10)
    foil_gap_mm: FloatProperty(
        name='Foil gap', description='Space between pieces for copper foil and solder', default=1.0, min=0.0,
        max=10.0, precision=1, step=10)
    flatness_tolerance_mm: FloatProperty(
        name='Flatness tolerance', description='How far a corner may sit off its face before the face counts as bent',
        default=0.5, min=0.0, max=10.0, precision=2, step=5)
    check_results: CollectionProperty(type=SG_CheckItem)
    checked: BoolProperty(default=False)
    trace: PointerProperty(type=trace_ops.SG_TraceSettings)


def store_results(settings, results):
    settings.check_results.clear()
    for r in results:
        item = settings.check_results.add()
        item.check_id = r.id
        item.severity = r.severity
        item.message = r.message
        item.count = r.count
    settings.checked = True


class SG_OT_check(bpy.types.Operator):
    bl_idname = 'stained_glass.check'
    bl_label = 'Check Model'
    bl_description = 'Look for faces that would be a problem as glass pieces'

    def execute(self, context):
        s = context.scene.stained_glass
        objects = checks.target_objects(context, s.export_scope)
        if not objects:
            self.report({'WARNING'}, 'No mesh objects to check')
            return {'CANCELLED'}
        store_results(s, checks.run_checks(context, objects, s.flatness_tolerance_mm,
                                              foil_gap_mm=s.foil_gap_mm))
        return {'FINISHED'}


class SG_OT_select(bpy.types.Operator):
    bl_idname = 'stained_glass.select_problem'
    bl_label = 'Select'
    bl_description = 'Select these faces in Edit Mode'
    bl_options = {'REGISTER', 'UNDO'}

    check_id: StringProperty()

    def execute(self, context):
        s = context.scene.stained_glass
        objects = checks.target_objects(context, s.export_scope)
        # Without modifiers, so face numbers match what Edit Mode shows.
        results = checks.run_checks(context, objects, s.flatness_tolerance_mm, use_modifiers=False,
                                     foil_gap_mm=s.foil_gap_mm)
        match = next((r for r in results if r.id == self.check_id), None)
        if match is None or match.count == 0:
            self.report({'INFO'}, 'Not found on the editable mesh (it may come from a modifier)')
            return {'CANCELLED'}
        n = checks.select_faces(context, objects, match.faces)
        self.report({'INFO'}, f'Selected {n} face{"" if n == 1 else "s"}')
        return {'FINISHED'}


class SG_OT_export(bpy.types.Operator):
    bl_idname = 'stained_glass.export'
    bl_label = 'Export for Stained Glass'
    bl_description = 'Write the OBJ, MTL and project file to the output folder'

    def execute(self, context):
        s = context.scene.stained_glass
        try:
            result = export.export_project(context, s, get_prefs(context))
        except export.ExportError as e:
            self.report({'ERROR'}, str(e))
            return {'CANCELLED'}
        store_results(s, result.checks)
        warnings = sum(1 for r in result.checks if r.severity == 'warning')
        note = f' ({warnings} warning{"" if warnings == 1 else "s"})' if warnings else ''
        self.report({'INFO'}, f'Exported {result.face_count} faces to {result.folder}{note}')
        if s.open_folder:
            bpy.ops.wm.path_open(filepath=result.folder)
        return {'FINISHED'}


class SG_PT_panel(bpy.types.Panel):
    bl_label = 'Stained Glass'
    bl_idname = 'VIEW3D_PT_stained_glass'
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'UI'
    bl_category = 'Stained Glass'

    def draw(self, context):
        layout = self.layout
        s = context.scene.stained_glass
        prefs = get_prefs(context)

        col = layout.column(align=True)
        if s.use_custom_folder:
            col.prop(s, 'custom_folder', text='')
        elif prefs is not None:
            col.prop(prefs, 'output_folder', text='')
        col.prop(s, 'use_custom_folder', text='Different folder for this file')

        try:
            layout.prop(s, 'project_name', text='Name', placeholder=export.default_project_name())
        except TypeError:  # older Blender without placeholder text
            layout.prop(s, 'project_name', text='Name')
        layout.row().prop(s, 'export_scope', expand=True)

        box = layout.box()
        box.prop(s, 'glass_thickness_mm', text='Glass thickness (mm)')
        box.prop(s, 'foil_gap_mm', text='Foil gap (mm)')
        box.prop(s, 'flatness_tolerance_mm', text='Flatness tolerance (mm)')

        row = layout.row(align=True)
        row.operator(SG_OT_check.bl_idname, icon='CHECKMARK')
        row.operator(fix_ops.SG_OT_fix.bl_idname, icon='TOOL_SETTINGS')
        if s.checked:
            box = layout.box()
            col = box.column()
            ui = context.preferences.system.ui_scale
            # Room for text: the sidebar width includes the category tabs and the panel and box
            # padding (about 80 px together), and each line starts after an icon and its gap.
            # Measured against Blender 5.2 screenshots.
            text_width = context.region.width - 80 * ui
            icon_width = 30 * ui
            select_share = 0.7  # warnings put a Select button beside the text
            warnings = [r for r in s.check_results if r.severity == 'warning']
            for r in s.check_results:
                if r.count:
                    split = col.split(factor=select_share)
                    icon = 'ERROR' if r.severity == 'warning' else 'INFO'
                    draw_wrapped(split, context, r.message, icon, text_width * select_share - icon_width)
                    op = split.operator(SG_OT_select.bl_idname, text='Select')
                    op.check_id = r.check_id
                else:
                    draw_wrapped(col, context, r.message, 'INFO', text_width - icon_width)
            if not warnings:
                col.label(text='No problems found', icon='CHECKMARK')

        layout.separator()
        col = layout.column(align=True)
        col.prop(s, 'add_timestamp')
        col.prop(s, 'open_folder')
        row = layout.row()
        row.scale_y = 1.5
        row.operator(SG_OT_export.bl_idname, icon='EXPORT')


classes = (
    SG_Preferences,
    SG_CheckItem,
    trace_ops.SG_TraceSettings,
    SG_Settings,
    SG_OT_check,
    fix_ops.SG_OT_fix,
    SG_OT_select,
    SG_OT_export,
    SG_PT_panel,
    trace_ops.SG_OT_reset_levels,
    trace_ops.SG_OT_trace,
    trace_ops.SG_OT_make_pieces,
    trace_ops.SG_PT_trace,
)


def register():
    for cls in classes:
        bpy.utils.register_class(cls)
    bpy.types.Scene.stained_glass = PointerProperty(type=SG_Settings)
    bpy.app.handlers.save_pre.append(trace_ops._pack_levels)


def unregister():
    if trace_ops._pack_levels in bpy.app.handlers.save_pre:
        bpy.app.handlers.save_pre.remove(trace_ops._pack_levels)
    trace_ops.free_previews()
    del bpy.types.Scene.stained_glass
    for cls in reversed(classes):
        bpy.utils.unregister_class(cls)
