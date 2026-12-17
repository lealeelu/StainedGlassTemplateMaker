# Stained Glass Template Maker

Turns a 3D model into what you need to build it in stained glass: a 1:1 paper pattern, a 3D-printable mold with ribs between the pieces, and a cut list. See [PLAN.md](PLAN.md) for the full plan and roadmap.

**Status:** Phase 0. You can load a model (from the Blender add-on or a plain OBJ), see it in 3D with its glass colors and true size, and check it for problems. Patterns, molds and cut lists come in Phase 1.

## Web page

```sh
npm install
npm run dev        # http://localhost:5173
```

Drop the folder the Blender add-on exported (or an `.obj` with its `.mtl`) onto the page, or click one of the examples.

| Command | What it does |
|---|---|
| `npm run dev` | Start the page locally |
| `npm run build` | Typecheck and build the static site into `dist/` |
| `npm test` | Unit tests (Vitest) |
| `npm run test:blender` | Blender add-on tests, run headless in Blender |
| `npm run examples` | Rebuild the example models in `public/examples/` with the add-on |
| `npm run build:addon` | Package the add-on as `build/stained_glass_export-<version>.zip` |

The Blender scripts look for Blender on `PATH`, then in the standard install folder. Set `BLENDER` to its full path to use a specific install.

## Blender add-on

1. Run `npm run build:addon`.
2. In Blender (4.2 or newer): **Edit → Preferences → Get Extensions → ⌄ → Install from Disk…** and choose the zip from `build/`. Or drag the zip into the Blender window.
3. In the 3D viewport, press **N** and open the **Stained Glass** tab.
4. Pick an output folder (remembered for all .blend files), select your model and press **Export for Stained Glass**.

Each export writes `<folder>/<name>/<name>.obj`, `.mtl` and `.sg.json`. The model is scaled so 1 unit = 1 mm. Each face stays one piece (no triangles), and the glass colors come from each material's base color.

**Check Model** lists faces that aren't flat, faces with no material and zero-area faces. **Select** next to a problem selects those faces in Edit Mode.

### Modelling tips
- One face = one piece of glass. Faces with more than four sides are fine.
- Glass is flat: keep every face flat (Mesh → Clean Up → Make Planar Faces helps).
- Give every face a material. Its Base Color becomes the glass color.

## Layout

```
src/            web page (TypeScript, three.js)
  io/           OBJ, MTL and project-file readers, units
  mesh/         half-edge mesh, face geometry, checks
  viewer/       3D preview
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
