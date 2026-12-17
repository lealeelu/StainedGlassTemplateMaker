# Stained Glass Template Maker: Plan

A web page that takes a 3D `.obj` model and produces everything needed to build it in stained glass:

1. **A printable paper pattern**: every piece at 1:1 scale, labeled, with a scale bar so you can check the print size.
2. **A 3D-printable mold**: the shape of the model with slightly raised ribs along the piece boundaries, so cut glass pieces slot into their cells while you foil and solder.
3. **A cut list and materials list**: pieces by color, glass area per color, copper foil length, and a solder estimate.
4. **Assembly information**: piece map, neighbors, and (for 3D shapes) the angle between neighboring pieces.

A companion **Blender add-on** exports models in exactly the form the web page expects: the OBJ and its materials, sized in millimetres, with the correct settings, saved to a folder the user chooses. See "Blender add-on" below.

## Reference: the concept images

`concept images/lamp 1.jpg` shows the target output for a lampshade:
- A **3D-printed form** in the shape of the shade, with raised ribs marking each piece. The glass sits on the outside of the form.
- A **paper pattern** with the shade unrolled into radial strips, one per panel. Each piece is labeled (`P28`, `A34`, …) and there is a **0–150 mm scale bar**.

`concept images/lamp 2.jpg` shows the finished foiled and soldered shade: a fluted cone of about 12 panels. Each panel is a column of mostly rectangular pieces, with a color gradient (teal at the top, cream below) and decorative leaves along the scalloped bottom edge.

Main constraint: **glass is flat**. Every piece must be a flat (or very nearly flat) polygon. A curved surface is approximated by many small flat pieces, which is what the facets in lamp 2 are doing.

---

## Core concepts

| Term | Meaning |
|---|---|
| **Piece** | One flat polygon of glass. It is either one mesh face or a group of neighboring faces that lie in the same plane. |
| **Panel / strip** | A logical group of pieces, such as one vertical column of the lampshade. It drives the labels (`A1…A40`, `B1…`) and the pattern layout. |
| **Lead line / foil gap** | The space between neighboring pieces taken up by copper foil and solder, typically about 1 mm. On the mold it becomes a rib. On the pattern, each piece shrinks by half of it on every side. |
| **Rib** | A raised ridge on the mold along a piece boundary: about 1 mm wide and about 1.5–3 mm high. Glass rests against it. |
| **Simplification** | Reduces the number of mesh faces so the piece count is something you can actually cut. Controlled by a slider. |

### Where the pieces come from (in priority order)
1. **OBJ groups and materials** (`g` / `o` / `usemtl`): if the modeler already split the model into pieces, use that split. `usemtl` also gives the glass color.
2. **Coplanar face merging**: neighboring faces whose normals agree within a tolerance (default 1°) become one piece. For example, a quad exported as two triangles becomes one piece.
3. **Manual edit in the UI**: click faces to merge or split pieces, and paint colors.

---

## Tech stack

- **Vite + TypeScript**: static site with no backend. Everything runs in the browser, so models never leave the user's machine. Can be hosted on GitHub Pages.
- **three.js**: loads the OBJ (`OBJLoader` + `MTLLoader`), shows the 3D preview, and exports the mold (`STLExporter`; add 3MF later).
- **meshoptimizer** (WASM): fast simplification with quadric error metrics. It can lock boundary edges, which keeps rims straight. three.js's `SimplifyModifier` is the fallback.
- **manifold-3d** (WASM): reliable boolean operations to build a watertight mold (shell ∪ ribs, minus label engravings, splitting into printable parts).
- **SVG → PDF** (`jsPDF` + `svg2pdf.js`): the pattern is built as SVG first, so the same output works on screen, as SVG and as PDF.
- **Vitest** for geometry unit tests, **Playwright** for a few end-to-end checks.

### Proposed layout
```
src/
  main.ts                 app shell, file drop, wiring
  ui/                     panels: upload, sliders, piece list, settings
  io/objLoader.ts         OBJ + MTL → indexed mesh, units/scale
  mesh/
    halfEdge.ts           half-edge mesh structure (adjacency, boundaries)
    simplify.ts           slider % → target face count → meshoptimizer
    segment.ts            faces → pieces (groups, coplanar merge, manual edits)
    validate.ts           flatness, min size, sharp/concave corners
  pattern/
    flatten.ts            3D piece → 2D polygon (exact, since pieces are planar)
    layout.ts             arrange pieces on paper (strip layout, nesting)
    inset.ts              shrink by foil gap / grinder allowance
    labels.ts             naming scheme (A1, A2, B1…)
    svg.ts, pdf.ts        render, tile across Letter/A4 pages, scale bar
  mold/
    shell.ts              offset surface → solid form
    ribs.ts               ribs along piece boundaries
    split.ts              cut into pieces that fit the printer bed + alignment keys
    export.ts             STL / 3MF
  bom/materials.ts        glass area per color, foil length, solder
tests/
public/examples/          sample exports: flat panel, cone shade, bell shade (npm run examples)
blender_addon/
  stained_glass_export/
    blender_manifest.toml  extension metadata (Blender 4.2+)
    __init__.py            register panel, operators, preferences
    panel.py               sidebar UI
    export.py              OBJ/MTL export with fixed settings + .sg.json
    checks.py              model check (flatness, materials, size, corners)
  tests/                   run headless: blender -b --python tests/run.py
```

---

## UI sketch

```
┌───────────────────────────────┬──────────────────────────────┐
│  [ Drop .obj here ]            │  Tabs: 3D | Pattern | Mold |  │
│                               │        Cut list               │
│  Units:  (mm) (in) (cm)        │                              │
│  Target size: [ 250 ] mm  ↔    │   ┌──────────────────────┐   │
│                               │   │                      │   │
│  Simplification               │   │   live preview       │   │
│  0% ───────●──────── 95%       │   │                      │   │
│  Faces: 12,480 → 384           │   └──────────────────────┘   │
│  Pieces: 156                   │                              │
│                               │  ⚠ 3 pieces under min size    │
│  Foil gap:   [1.0] mm          │  ⚠ 2 non-flat pieces          │
│  Rib height: [2.0] mm          │                              │
│  Glass thick:[3.0] mm          │  [Export pattern PDF]         │
│  Printer bed:[256×256] mm      │  [Export mold STL]            │
│  Min piece:  [12] mm           │  [Export cut list CSV]        │
└───────────────────────────────┴──────────────────────────────┘
```

**Simplification slider:** 0% means no simplification (every face kept). Higher values remove that share of faces, so 90% keeps 10%. Moving the slider updates the piece count, the 3D preview and the warnings live. The work runs in a Web Worker so the UI stays responsive. Rim and boundary edges are locked so the top and bottom edges of a shade stay clean.

---

## Phased roadmap

### Phase 0: Scaffold ✅ done (2026-12-16)
- Vite + TS project, three.js viewer with orbit controls, drag-and-drop OBJ (+ optional MTL).
- Units and scale: OBJ files have no units, so default to Blender meters and allow a different unit or a target overall size (see "Blender input").
- Keep n-gons on import, so each Blender face stays one piece.
- Accept a whole exported project (drop the folder, or the `.obj` + `.mtl` + `.sg.json` together). When a `.sg.json` is present, read units, colors and settings from it and skip the unit question.
- **Blender add-on, first version:** sidebar panel, remembered output folder, one-click export with the fixed settings, mm scaling and the project file. The model check can start with flatness and missing materials.
- Half-edge mesh structure with tests (adjacency, boundary loops, manifold check).
- **Done when:** a model exported with the add-on and dropped onto the page shows in 3D with the right size in mm, its face count and its colors.

### Phase 1: Flat panel (simplest case) ✅ built (2026-12-17), waiting on a test print
Input: a flat OBJ, i.e. a planar mesh whose faces or groups are the pieces (a sun-catcher or window panel).
- Segmentation: groups/materials, then coplanar merge.
- ~~Simplification slider~~ moved to Phase 2: on a flat design every face is already a piece, so there is nothing to simplify.
- **Pattern:** 1:1 SVG/PDF, tiled across Letter/A4 pages with overlap marks and a scale bar on every page. Pieces labeled and filled with their color (optionally outline only, to save ink). Two versions: a *full cartoon* (assembled layout) and *cut pieces* (each piece inset by half the foil gap).
- **Mold:** a flat base plate (about 2 mm) with ribs along every internal boundary and a raised border wall around the outside. Each piece's label is engraved into the floor of its cell.
- **Cut list:** piece count, area per color (+15% waste by default), foil length (sum of all piece perimeters), solder estimate.
- **Validation:** pieces under the minimum size, very sharp angles (< ~30°) and deep inside curves, all of which are hard to cut in glass.
- **Done when:** a simple panel OBJ produces a pattern that measures correctly when printed, and a printed mold that the cut pieces fit into.

**What Phase 1 built:**
- Pieces: one face = one piece (optional merging of same-color flat neighbors), labeled A1, A2… in reading order, flattened exactly. Checks for narrow pieces, sharp corners, deep inside corners and holes.
- Pattern PDF: cover page (scale check, cut list), full-size pattern with lead lines, and cut pieces shrunk by half the foil gap. Each sheet picks portrait or landscape to use fewer pages; tiles overlap 10 mm with registration crosses. 3D models get their cut pieces packed onto pages.
- Mold STL for flat panels: base plate, ribs (cells = cut piece + clearance), border wall, labels engraved with a built-in stroke font (manifold-3d for the geometry).
- Cut list: glass per color with waste, copper foil, seams and a rough solder estimate; CSV download.
- **Decision:** rib width is not set on its own. It is what the foil gap leaves after the clearance on both sides, so the cut pieces always fit their cells. Defaults: 1.0 mm gap, 0.1 mm clearance → 0.8 mm ribs (two lines of a 0.4 mm nozzle).
- **Still to do for "done":** print the flat panel pattern and mold, and check the scale and the fit of real cut glass.

### Phase 2: Lampshade 🚧 in progress (started 2026-12-17)
- **Simplification slider** (moved from Phase 1). On hold: shown in the settings as a disabled slider marked *(experimental)* in red until it is built.
Input: an open surface of revolution, faceted or fluted (cone, bell, or like lamp 2).
- **Lampshade detection:** find the vertical axis and the two open boundary loops (top hole and bottom rim).
- **Panels:** split the shade into N columns around the axis, and number the rows from top to bottom. Labels like `A1…A40`, `B1…`, matching the concept pattern.
- **Flatness:** after simplification, every piece must be planar. Split non-planar quads, or warn, with an adjustable tolerance (e.g. 0.5 mm out of plane).
- **Pattern layout:** unroll each panel strip flat and fan the strips out radially, like the paper in lamp 1. Pieces are flattened one at a time, so they are exact. The strip layout is only there to make the pattern easy to read.
- **Mold:** ~~offset the surface inward by the glass thickness to get the *form*~~ the model surface is the form (see the decision below); thicken it into a printable shell (about 2–3 mm), and add ribs on the outer surface.
- **Fitting the printer:** a shade is usually larger than the bed. Split the mold into wedge segments (e.g. 2–4 panels each) with pin/socket or dovetail alignment keys. Choose the split count automatically from the bed size.
- Top ring / vase cap: leave an opening of the right diameter, with an optional lip.
- **Done when:** a cone and a fluted-shade OBJ each produce a strip pattern and a segmented mold that print and assemble.

**Built so far in Phase 2:**
- Lampshade detection: one or two open rims around a vertical axis, pieces all the way round. Columns are the pieces along the top opening, lettered A, B, … starting at the front (Blender -Y) and going round to the right; rows are numbered from the top (A1 is top of column A).
- Strip pattern: each column unrolled into a flat strip (each piece exact, turned to meet its neighbor along their shared edge), strips packed side by side on the pages, followed by the cut pieces grouped by color. The radial "fan" layout of lamp 1 is not done: side-by-side strips are easier to print and read.
- Lampshade mold: the model surface is the outside of a shell (2.5 mm, "Shade shell" setting), each face moved inward exactly so it stays flat; ribs between pieces; rim walls on a skirt that continues the surface past each rim; labels engraved in the cells, reading correctly from outside. Too big for the bed → cut into wedges along column lines (fewest parts that fit, 2 mm clear of the bed edge), with bosses and 2 mm holes across every cut for 1.75 mm filament dowels. Several parts download as one ZIP of STLs.
- **Decision:** the model is the *inside* surface of the glass, which is exactly the form. (The plan said to offset the surface inward by the glass thickness.) Glass pieces are prisms, so their inner faces must match the form's faces exactly; offsetting would make the cells smaller than the pattern pieces wherever the surface bends. Glass thickness is still used for checks.
- **Still to do:** the simplification slider; top ring / vase cap lip; printing a cone and a bell mold to check fit and the dowels.

### Phase 3: General 3D shapes
Input: any closed or open mesh (boxes, terrariums, animals, globes).
- **Segmentation into flat pieces:** variational shape approximation (VSA) or region growing by normal, to cover the surface with a target number of flat pieces. The slider maps to the target piece count.
- **Pattern layout:** lay out each piece separately with bin-packing/nesting onto glass-sheet-sized or paper-sized areas, grouped by color. Show neighbors with matching edge marks.
- **Assembly aids:** the dihedral angle at every shared edge (for a jig or bevel), an exploded-view assembly diagram, and a suggested build order.
- **Molds for closed shapes:** split into sections (e.g. top and bottom halves, or by region) that can each be built on their own form, then joined.
- Optional: export the model with the pieces colored, to check what it looks like before cutting.

### Later ideas
- Color painting tool and a glass sheet library (named colors, sheet sizes). Optimize cutting across sheets.
- Lead came mode as an alternative to copper foil (different gap widths and channel shapes).
- Decorative edge pieces (like the leaves in lamp 2) as overlay shapes.
- Save and load projects (JSON) in local storage.
- Template library: generate shades without an OBJ by entering panels, rows, height, top and bottom diameter, and profile curve.

---

## Key algorithms and open technical questions

1. **Simplification vs. flatness:** standard simplification optimizes shape error, not flatness. Plan: simplify first, then segment into planar regions. A non-planar quad is split into two triangles. This only applies when the slider is above 0%: at 0% the designer's own faces are kept exactly. For simplified designs, prefer four-sided pieces (e.g. merge triangle pairs back into near-planar quads after simplifying), because rectangular pieces like those in lamp 2 are much easier to cut than triangles.
2. **Mold offset:** a simple inward offset by vertex normals is fine for convex shades but can self-intersect in tight concave folds (deep flutes). Use manifold-3d to clean up, or use per-face offsets with mitred joins.
3. **Rib geometry:** each boundary edge becomes a thin prism lying on the surface, bisecting the angle between the two neighboring pieces. Union all ribs with the shell. Corners where several pieces meet need a small round post so ribs join cleanly.
4. **Tolerances:** cell width = piece + clearance (default 0.3 mm per side). Adjustable after a test print.
5. **Print scale accuracy:** the PDF must print at "Actual size / 100%". Put a scale bar and a 100 mm check square on every page, and warn about this in the UI.

---

## Defaults (all adjustable)

| Setting | Default |
|---|---|
| Foil gap (piece-to-piece) | 1.0 mm |
| Rib width / height | foil gap − 2 × clearance (0.8 mm) / 2.0 mm |
| Glass thickness | 3.0 mm |
| Mold shell thickness | 2.5 mm |
| Cell clearance | 0.1 mm per side |
| Minimum piece size | 12 mm (shortest dimension) |
| Flatness tolerance | 0.5 mm out of plane |
| Waste factor for glass area | 15% |
| Paper | Letter (A4 option) |
| Printer bed | 256 × 256 × 256 mm |

## Decisions
- **Labels:** letter per panel + number (`A1`, `A2`, `B1`…). The `P`/`A` prefixes in the concept pattern are ignored for now.
- **Labels are engraved into the mold:** each piece's label is cut into the floor of its cell (about 0.4 mm deep, sized to fit the cell, skipped with a warning if the cell is too small). They match the labels on the paper pattern.
- **Models come from Blender.** See "Blender input" below.
- **Quad-preferring simplification only applies to simplified designs.** When the slider is at 0%, the model's own faces are the pieces and are never changed.

## Blender input
- **Faces are pieces.** In Blender, an n-gon face is one glass piece. Import keeps n-gons (no triangulation), so a design made face by face in Blender comes through exactly.
- **Export settings to document for the user:** Blender's OBJ exporter with *Materials* on (writes the `.mtl` file, giving glass colors through `usemtl`), *Triangulate Faces* **off**, *Apply Modifiers* on. Object and material groups are not needed: `usemtl` already gives each face its glass.
- **Axes:** Blender is Z-up, and its OBJ export converts to Y-up by default (*Forward −Z, Up Y*). The loader assumes Y-up and has a "Z-up" toggle in case the export settings were changed.
- **Units:** Blender's default unit is 1 m, and OBJ carries no units. The loader defaults to "Blender meters" (a 0.25-unit shade = 250 mm), and the user can override it with a different unit or a target size.
- **Colors:** each material's diffuse color (`Kd`) becomes the glass color, and the material name becomes the color name in the cut list.
- The **Blender add-on** (below) applies all of these settings automatically. The manual export settings above stay documented as a fallback for people who don't install the add-on.

## Blender add-on: "Stained Glass Export"

A Blender add-on (Python, `bpy`) that exports a model in one click with everything the web page needs. It's packaged as a Blender 4.2+ extension (`blender_manifest.toml`), so it installs by dragging a zip into Blender.

### Where it appears
A **Stained Glass** tab in the 3D viewport sidebar (N panel):
```
┌ Stained Glass ───────────────────┐
│ Output folder: [ D:\Glass\      📁]│
│ Project name:  [ tulip_shade     ]│
│ Export: (●) Selected  ( ) Visible │
│ ☐ Open folder after export         │
│                                   │
│ Glass thickness: [3.0] mm          │
│ Foil gap:        [1.0] mm          │
│                                   │
│ [ Check model ]                    │
│   ✔ 156 faces, 4 materials         │
│   ⚠ 3 faces not flat  [Select]      │
│   ⚠ 2 faces have no material [Select]│
│                                   │
│ [ Export for Stained Glass ]       │
└───────────────────────────────────┘
```
- **Output folder:** chosen once with a folder picker and remembered in the add-on preferences, so it carries across .blend files. It can be overridden per project, and the override is saved in the .blend file.
- **Project name:** defaults to the .blend file name. The export goes to `<output folder>/<project name>/`.
- **Overwrite:** re-exporting replaces the previous files in that project folder (with an option to add a timestamp instead).

### What it writes
```
<output folder>/<project name>/
  <project name>.obj         the geometry
  <project name>.mtl         the materials (glass colors)
  <project name>.sg.json     the project file the web page reads first
```
**OBJ export settings** use Blender's built-in exporter (`bpy.ops.wm.obj_export`) with fixed settings, so the user never touches the dialog:
- *Triangulate Faces* off (faces with more than four sides stay as single pieces)
- *Apply Modifiers* on
- *Materials* on (each face's glass comes from `usemtl`); object/material groups off, since they add nothing
- Forward −Z, Up Y
- **Scaled to millimetres:** the global scale is calculated from the scene's unit settings (`unit_settings.scale_length × 1000`), so 1 OBJ unit = 1 mm whatever units the scene uses. This removes the need for the web page to guess units.
- UVs and normals off (not needed; keeps files small)

**Project file (`.sg.json`)** carries what OBJ/MTL can't:
- format version, units (`"mm"`), up axis, add-on and Blender versions, source .blend file name
- the model's overall dimensions in mm (so the web page can check the scale)
- materials: name and color (from the Principled BSDF base color, falling back to the viewport display color) and opacity
- the glass thickness and foil gap set in the panel, as starting values for the web page
- the results of the model check

### Model check (before export)
Runs when you press **Check model** and again automatically on export. Each problem gets a **Select** button that selects the affected faces in Edit Mode so they're easy to fix:
- **Faces not flat:** a vertex more than the tolerance (default 0.5 mm) out of the face's plane. Glass can't bend.
- **Faces with no material:** these would have no glass color.
- **Pieces too small:** shorter than the minimum piece size (default 12 mm).
- **Very sharp corners:** angle below ~30°, which is hard to cut.
- **Mesh problems:** non-manifold edges, duplicate vertices, zero-area faces.
- **Unapplied scale/rotation:** fine, since the export applies it, but shown as a note.

Problems are warnings: export still goes ahead, and they're listed in the project file so the web page can show them too.

### Later ideas for the add-on
- Mark faces into panels/strips (a face attribute such as `sg_panel`) so labels follow the designer's intent.
- A "Make planar" button that flattens slightly bent faces.
- A lampshade generator (panels, rows, top/bottom diameter, profile curve) that builds a ready-to-export mesh.
- Send straight to the web page (open it with the exported project loaded).
- **The mold is always the inside form.** Glass is laid on the *outside* of the mold, as in lamp 1. The mold is the model's surface offset inward by the glass thickness, with ribs on its outer face. Hollow molds that the glass sits inside are out of scope.
