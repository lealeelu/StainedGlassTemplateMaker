# Stained Glass Template Maker

Turns a 3D model into what you need to build it in stained glass: a 1:1 paper pattern, a 3D-printable mold with ribs between the pieces, and a cut list. See [PLAN.md](PLAN.md) for the full plan and roadmap.

**Status:** Phase 2 (lampshades) in progress. Load a model and get:
- a **pattern PDF**: cover page with a scale check and the cut list, then the full-size pattern. Flat panels get the panel in place plus cut pieces shrunk by half the foil gap. Lampshades get each column unrolled into a strip, plus the cut pieces grouped by color. Everything is tiled across Letter or A4 pages.
- a **3D-printable mold** (STL): for flat panels, a plate with ribs between the pieces, split into parts that lock together with dovetail tabs if it's bigger than your printer; for lampshades, the inside form as a shell with ribs, split into parts with dowel holes if it's bigger than your printer. Each label is engraved in its cell.
- a **cut list**: glass per color, copper foil and solder (also as CSV)
- checks for pieces that are hard to cut: too narrow, sharp corners, deep inside corners, holes

Lampshade pieces are labeled by column and row: A1 is the top piece of column A, which faces front (Blender's -Y); B is to its right. The model is taken as the inside surface of the glass, which is the mold's form.

The simplification slider is on hold and not in the settings menu yet.

## Web page

**Live site:** https://lealeelu.github.io/StainedGlassTemplateMaker/ (deployed automatically from `main` by `.github/workflows/pages.yml`, after the unit tests pass).

```sh
npm install
npm run dev        # http://localhost:5173
```

Drop the folder the Blender add-on exported (or an `.obj` with its `.mtl`) onto the page, or click one of the examples. Links like `/?example=flat_panel&tab=pattern` open an example on a given tab (`model`, `pattern`, `mold` or `cutlist`).

**Printing the pattern:** always print at 100% / Actual size. Every page has a 100 mm scale bar, and the cover has 50 mm and 1 inch squares to measure.

| Command | What it does |
|---|---|
| `npm run dev` | Start the page locally |
| `npm run build` | Typecheck and build the static site into `dist/` |
| `npm run preview` | Serve the built site the way GitHub Pages does, under `/StainedGlassTemplateMaker/` |
| `npm test` | Unit tests (Vitest) |
| `npm run test:blender` | Blender add-on tests, run headless in Blender |
| `npm run examples` | Rebuild the example models in `public/examples/` with the add-on |
| `npm run build:addon` | Package the add-on as `build/stained_glass_export-<version>.zip` |

The Blender scripts look for Blender on `PATH`, then in the standard install folder. Set `BLENDER` to its full path to use a specific install.

## Blender add-on

1. Download the zip: from the **Blender add-on** link on the web page (always the latest version) or from the repo's **Releases** page (numbered versions). Or build it yourself with `npm run build:addon`, which puts it in `build/`.
2. In Blender (4.2 or newer): **Edit → Preferences → Get Extensions → ⌄ → Install from Disk…** and choose the zip. Or drag the zip into the Blender window.
3. In the 3D viewport, press **N** and open the **Stained Glass** tab.
4. Pick an output folder (remembered for all .blend files), select your model and press **Export for Stained Glass**.

To publish a numbered release, raise `version` in `blender_manifest.toml`, commit and push, then push a matching tag: `git tag v0.2.0 && git push origin v0.2.0`. GitHub builds the zip and attaches it to the release.

Each export writes `<folder>/<name>/<name>.obj`, `.mtl` and `.sg.json`. The model is scaled so 1 unit = 1 mm. Each face stays one piece (no triangles), and the glass colors come from each material's base color.

**Check Model** lists faces that aren't flat, faces with no material and zero-area faces. **Select** next to a problem selects those faces in Edit Mode.

### Tracing a drawing

The **Trace Drawing** panel (in the same tab) turns a photo or scan of a line drawing into curves on the front (XZ) plane:

1. Choose the image, set the finished **Width** in mm (border included) and press **Trace Drawing**.
2. The lines arrive as one curve object, with the photo behind it for comparison. Tracing again replaces the last trace.

Once a drawing is chosen it appears in the viewport with a **Levels** graph and sliders above the trace settings: raise **Black** to darken light pencil, lower **White** to clear grey paper and shading, and drag **Midtones** in between. The picture in the viewport follows the sliders, so you can see the result before tracing, and the trace uses the adjusted drawing.

Along the way it evens out the lighting, removes notebook ruled lines, drops light shading and specks, joins small gaps, and carries lines that stop in the open on to the next line or the border so every piece is closed. Photos over 3000 px are scaled down first.

If light lines go missing, lower **Line darkness** (or **Faint ends**) under Options. If shading comes through as lines, raise it. Darkening faint lines on paper before taking the photo works best of all.

Then press **Make Pieces**. It fills every closed shape of the traced curve (or any selected curve) with one flat face per piece of glass, each with a placeholder glass color, and hides the curve. Glass can't have holes, so a shape sitting inside a piece (an eye, say) gets a line added from it to the surrounding lines. Pieces smaller than **Smallest piece** are merged into a neighbour. The pieces are see-through in the viewport so the photo behind shows any mistakes: fix them in Edit Mode (they still export as solid glass). The result is ready to check and export like any other model. Recolor the pieces by changing their materials.

### Checking and fixing
**Check Model** lists what the web page would warn about: faces that aren't flat or have no material, pieces narrower than 12 mm, corners sharper than 30°, deep inside corners, pieces too thin for the foil gap, and faces turned the other way (which make the page read a flat panel as a 3D shape). **Select** beside a problem selects those faces in Edit Mode so you can fix them by hand.

**Fix Model** does the quick repairs: it applies location, rotation and scale, merges points closer than 0.1 mm, deletes loose points and edges and specks under 1 mm², turns every face the same way, and puts a flat panel's points exactly in one plane.

### Modelling tips
- One face = one piece of glass. Faces with more than four sides are fine.
- Glass is flat: keep every face flat (Mesh → Clean Up → Make Planar Faces helps).
- Give every face a material. Its Base Color becomes the glass color.

## Layout

```
src/            web page (TypeScript, three.js)
  io/           OBJ, MTL and project-file readers, units, ZIP writer
  mesh/         half-edge mesh, face geometry, checks
  geom/         2D polygon helpers, manifold-3d loader
  pieces/       faces → labeled, flattened glass pieces; piece checks
  pattern/      cut pieces, layouts, page tiling, SVG and PDF output
  mold/         flat and lampshade molds, stroke font for engraving, STL writer
  shade/        lampshade detection: axis, columns and rows
  bom/          cut list
  viewer/       3D previews of the model and the mold
blender_addon/  the Blender add-on and its headless tests
scripts/        helpers for running Blender
public/examples sample exports
tests/          unit tests
  test-files/   hand-made Blender files and their committed exports
```

### Test files
`tests/test-files/square.blend` is a real Blender file: one 30 mm blue square in a scene using millimetre units, plus 3D-print helper boxes that must not be exported. Two tests use it:
- `npm run test:blender` opens `square.blend`, exports it, and compares the result with the committed export in `tests/test-files/square/`.
- `npm test` loads that committed export through the web page's own code.

If the add-on's output changes on purpose, re-export `square.blend` from Blender (name `square`, output folder `tests/test-files`) and commit the new files.
