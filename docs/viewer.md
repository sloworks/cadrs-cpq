# CADrs viewer

One viewer for the standalone page (`public/viewer.html`) and the product page. A settings object
(`Panels` in `web/viewer/src/ui.ts`) chooses which panels and tools are on: the standalone page
turns them all on, the product page uses `CPQ_PANELS` (model, navigation, explode). Spec: the Claude
Doc "CADrs viewer: spec".

The code in `web/viewer/` imports nothing from the CPQ (a test checks it), so it can move to
upstream CADrs (#682) and the CPQ then imports it at a pinned version. `web/src/viewer.ts` is the
CPQ's wrapper.

## Layout

| File | What |
|---|---|
| `format.ts` | `product.json` types, the viewer additions below, BOM normalising, CSV, view links |
| `source.ts` | Where files come from: ZIP in memory, a web folder, dropped files. A desktop shell supplies its own `PackageSource` |
| `product.ts` | An opened package: configurations, model and BOM per configuration, drawings |
| `core.ts` | three.js scene, cameras, parts, selection, hide/show/isolate, explode, view state |
| `section.ts` | Up to three cutting planes with caps in each part's colour (stencil) |
| `measure.ts` | Distance, edge length/radius/diameter, angle, minimum distance between parts |
| `geometry.ts` | Pure maths: explode offsets, edge chains, circle fit |
| `notes.ts` | The notes file: types, checks, merge, version and part prints. Pure data |
| `markup.ts` | Notes panel, pins, arrows, text and freehand on the 3D view and on sheets. Standalone only |
| `drawings.ts` | Drawing sheets: PDF (pdf.js) and DXF, each loaded only when such a drawing opens. Standalone only |
| `dxf.ts` | DXF to SVG: the entities CADrs's DXF export writes, blocks and dimensions included |
| `platform.ts` | Saved settings, file download, clipboard: a desktop shell supplies its own |
| `ui.ts` | `ViewerApp`: the panels around the core |
| `standalone.ts` | The standalone page: drag-and-drop, file picker, `?src=` |

## Embedding

```ts
const app = new ViewerApp(host, { panels: CPQ_PANELS, ground: true });
await app.showModel(glbBytes, bom);           // or app.open(product) for a whole package
app.onSelection((partIds) => …);
const png = app.snapshot();                   // data URL, for the quote PDF
```

`showConfiguration(key)` swaps the model of an opened package; camera, section, selection and
hidden parts carry over where part ids match.

## What it opens

The `.cadrs-product` ZIP, the same files as a folder (dropped, or on a server with
`viewer.html?src=<url of product.json or of the .cadrs-product>`), and on its own a DXF drawing. PDF
sheets open from inside a package (Markku, 2026-12-13: no PNG or JPEG; PDF only as a package's
sheet). `#view=<base64url JSON>` in the address opens a saved view. Nothing is uploaded.

It reads CADrs's `product.json` version 1 (sloworks/cadrs PR 29) and both BOM shapes: CADrs's
inline `bom` rows and the CPQ's `combinations/<key>/bom.json`. A combination's model is its
`model` entry, else `combinations/<key>/model.glb`.

### Viewer additions

All optional; a file without them still opens. Lengths are metres in model coordinates, as in the
GLB. CADrs writes none of them yet: they are on CADrs's `docs/work/cpq.md`.
`tools/make-sample-package.py` writes them all.

| Where | Field | Used for |
|---|---|---|
| GLB node | `extras.partId` | Stable part id across configurations (else the node name) |
| combination | `label` | Name in the configuration list (else built from the input values) |
| BOM row | `parts: [partId]` | Row ↔ parts selection (else matched by name) |
| combination or `bom.json` | `parts: {partId: {name, partNumber, material, mass, volume, properties, circles}}` | Properties panel; `circles` (`center`, `normal`, `radius`) make hole measures exact |
| combination, `bom.json` or manifest | `explode: [{parts, direction, distance, order}]` | Designed explode steps (else automatic from the centre) |
| manifest | `namedViews: [{name, camera: {position, target, up, projection, height}, hidden, isolated, section: [{normal, offset, flip}], explode, configuration}]` | Views from the file |
| manifest | `drawings: [{name, file, label}]` | Drawings list; a ZIP's `drawings/*.pdf` and `*.dxf` show up without it |

## Notes (markup and comments)

Users pin comments to a part, a point or a spot on a drawing sheet, and draw arrows, text and
freehand marks on a 3D view or a sheet. Each note keeps the view or sheet it was made on; **Show**
puts that back with its marks, and orbiting hides the marks again. Replies, resolve and delete
work per note. An arrow pins the note to the part its tip points at; a single selected part is
the pin otherwise.

Notes never go into the model file. **Save notes** downloads `<model>.notes.json`; opening it
together with the model (one drop or pick, or **Open notes** in the panel) shows them again, and a
second file merges by note id, the latest edit winning. The browser also keeps a working copy per
product, so a reload loses nothing; the panel says when changes are not yet in a notes file. A
notes file for another product is refused.

```json
{ "format": "cadrs-notes", "version": 1,
  "product": { "id": "<studio id or name>", "name": "Table", "version": "<hash of product.json>" },
  "notes": [{ "id": "…", "number": 1, "author": "…", "created": "<ISO time>", "text": "…",
    "version": "<product version>", "configuration": "<key>", "part": "<part id>", "partPrint": "…",
    "point": [x, y, z], "view": { <named view> }, "marks": [ … ], "replies": [ … ], "resolved": true },
    { "id": "…", "sheet": { "drawing": "drawings/table.pdf", "page": 1, "point": [0.6, 0.4] }, … }] }
```

- `point` is in the part's own frame (it follows explode), or model coordinates without a part.
- Marks on a view are in view units: from the view's centre, divided by its height, y down. On a
  sheet they are fractions of its width and height.
- Opened on a newer package (`version` differs), a note whose configuration, part or drawing is
  gone, or whose part's print (triangle count, size to 0.1 mm, part number) changed, is marked
  outdated: dashed pin, tag in the list. It is never dropped.

The CPQ page has no notes: `CPQ_PANELS.notes` is off and it does not pass `createNotes`, so the code
is not in its bundle. `app.notes` (`toFile`, `load`, a `change` event) is where a host can store
notes on a server later.

## Tests

```sh
cd web && npm test                 # format, ZIP, explode, edge chains, DXF, notes file (node)
python3 tools/make-sample-package.py public/samples/table.cadrs-product --small
python3 tools/make-sample-package.py public/samples/table --small
php -S 127.0.0.1:8123 -t public &
node web/viewer/test/e2e.mjs http://127.0.0.1:8123   # standalone page in Chromium
```

## Not built yet

Notes on a server for a shared link (decided: later, for the hosted setup), editing a note's text or
moving its marks after it is added, user views shared through a server, an indented BOM (needs
assembly levels in the BOM), dragging a section plane in the 3D view (the panel slider moves it),
DXF hatches and layers off/on.
