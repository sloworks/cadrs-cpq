# CADrs product package, as the CPQ reads it

The CPQ reads the package that CADrs's **Publish product package…** writes (sloworks/cadrs PR 29,
`docs/product-package.md` there): a `.cadrs-product` ZIP holding `product.json`, `model.cadrs` and
`preview.png`. This page is what the CPQ needs on top of that: limits, rules and pre-built
combinations, which CADrs's work list (`docs/work/cpq.md`) has still to write.

See the plan: "CPQ tool for CADrs: plan" (Claude Doc).

## What a package is

```
product.json                       CADrs's manifest (version 1), plus `combinations`
model.cadrs                        the whole CADrs document; not in a `cpq` package
preview.png                        the document's thumbnail
combinations/<key>/model.glb       option B: one pre-built model per allowed combination
combinations/<key>/bom.json        option B: its BOM
```

CADrs publishes a package for one reader, named in `product.json`'s `target`: `cpq` (no
`model.cadrs`, part properties only the price code, Area m² and Length m) or `viewer` (drawings,
named views, measure hints, more properties). The CPQ refuses `viewer` on upload
(`manifest.target`) and takes a package without `target`, written before it, as `cpq`.

A package is immutable. The CPQ names its version by the content: the first 16 hex digits of the
sha256 of the manifest it receives, re-encoded in one canonical form (PHP's `json_encode` with
unescaped slashes and unicode, `.0` kept), so the same package uploaded twice, by either upload
route, is the same version and any change is a new one. Quotes store the product id, the version and the combination key, so a sent
quote can always be rebuilt.

### Upload

The package is not sent as one archive, because web hotels often limit uploads to 8-64 MB and the
table's models come to about 0.1-0.3 GB. The admin page's **Products** tab (in the browser) and
`tools/upload-package.php` (on the command line) both take the `.cadrs-product` file (or a folder
with the same contents) on the admin's computer and:

1. Adds `files` to `product.json`: every other entry's `path`, `size` in bytes and `sha256` in hex.
   CADrs does not write `files`.
2. Sends that manifest. The CPQ creates the version as `uploading` and answers with the files it
   still needs. A file whose `sha256` it already stores is reused, not sent again.
3. Sends each needed file in its own request. The CPQ checks its size and `sha256`.
4. When every listed file is stored the version is `ready`, and the admin can publish it.

If an upload stops, picking the package again sends only the files still missing. Files are stored by hash,
so versions share the files they have in common.

A version that is not published and that no quote refers to can be deleted (**Delete** beside it under
**Products**). The files only that version used are removed from storage with their `.gz` copies.

## product.json

```json
{
  "format": "cadrs-product",
  "version": 1,
  "name": "Table",
  "generator": "CADrs 0.1.0",
  "document": { "id": "3f2a…", "name": "Tables" },
  "studio": { "id": "9b1c…", "name": "Table" },
  "inputs": [
    { "id": "a1…", "name": "Top", "type": "list",
      "options": [ { "id": "r1…", "name": "Oak" }, { "id": "r2…", "name": "Glass" } ],
      "default": "r1…" },
    { "id": "a2…", "name": "Length", "type": "value", "unit": "mm", "default": 1600.0,
      "limits": { "min": 800, "max": 2400, "allowed": [] }, "step": 100 },
    { "id": "a3…", "name": "Height", "type": "value", "unit": "mm", "default": 740.0,
      "limits": { "min": null, "max": null, "allowed": [720, 740, 900] } },
    { "id": "a4…", "name": "Shelf", "type": "checkbox", "default": true }
  ],
  "rules": [
    { "name": "Glass up to 1800",
      "when": { "input": "a1…", "op": "=", "value": "r2…" },
      "then": { "restrict": "a2…", "max": 1800 } }
  ],
  "combinations": [
    { "key": "c0001", "values": { "a1…": "r1…", "a2…": 1600, "a3…": 740, "a4…": true } }
  ]
}
```

Everything above `rules` is CADrs PR 29 as written. The CPQ uses:

- `studio.id` as the product id, so prices and labels stay with the product when it is published
  again. `name` is the product's name.
- Input and option `id`s, which CADrs keeps when an input or option is renamed, for values, rules,
  combinations and label edits. They may hold only letters, digits, `_` and `-`.
- `name` as the starting label. An optional `label` (a string, or an object keyed by language,
  `{ "en": "Length", "fi": "Pituus" }`) on the product, an input or an option takes its place. The
  admin can edit or add any language in the CPQ; an edit wins and is kept when a new version is
  uploaded.

| type | fields |
| --- | --- |
| `value` | `unit` (`mm`, `deg`, or empty for a number), `default`, `limits`, `step` |
| `list` | `options` with `id` and `name`; `default` is an option id |
| `checkbox` | `default` (true/false) |

A `value` input is CADrs's Value input with its `ValueLimits` (sloworks/cadrs PR 27, part of #850;
PR 29 writes them empty until both are in):

- Values are in mm and degrees, as CADrs stores them.
- `limits.min` and `limits.max` include their ends (`null`: none); a non-empty `limits.allowed`
  lists the values it may take, and then each must lie in the range. Values are equal up to
  rounding (1e-9 relative), as in CADrs.
- `step` is not in CADrs. The pre-build adds it, or exports `allowed`, so that the set of
  combinations is finite: every `value` input needs `allowed`, or `min`, `max` and `step`.
- A refused value gets CADrs's message with the input's label in front: "Length: 3000 mm is above
  the maximum, 2400 mm."

## Rules (technical, from CADrs, upstream #850)

CADrs PR 29 writes `rules` empty until its rules exist; this is the shape proposed for it, CADrs's
rules list (spec: `docs/work/studio/config-rules.md` in sloworks/cadrs, PR 27) as JSON: an ordered list, each rule with a `name`, `enabled`
(default true), a condition `when` (default always) and an effect `then`.

Conditions:

| JSON | meaning |
| --- | --- |
| `{ "always": true }` | always |
| `{ "input": "<input id>", "op": ">", "value": 2000 }` | an input (by id), or a value driven by an earlier rule, compared with a value. `op`: `=` `≠` `<` `≤` `>` `≥` (or `!=` `<=` `>=`). Numbers compare as values; a list option id and true/false take only `=` and `≠`. |
| `{ "input": …, "op": …, "expression": "2 * #width" }` | compared with a CADrs expression; the CPQ cannot evaluate it |
| `{ "feature": "Pocket 1", "suppressed": true }` | a feature suppressed or not |
| `{ "all": […] }`, `{ "any": […] }`, `{ "not": {…} }` | combinations |

Effects:

| JSON | meaning |
| --- | --- |
| `{ "drive": "legs", "value": 6 }` or `{ "drive": "legs", "expression": "…" }` | drive a column (by name) to a value |
| `{ "suppress": "Pocket 1", "suppressed": true }` | drive a feature's suppression |
| `{ "restrict": "<input id>", "min": …, "max": …, "allowed": […] }` | restrict an input to a range (ends included) or allowed values; a list input takes `allowed` option ids only |

`message` (optional, a label like the inputs') is what the customer reads when the rule refuses a
combination; without it the CPQ shows the rule's name, the input's name and CADrs's message: "Glass up to 1800:
Length: 2000 mm is above the maximum, 1800 mm."

The CPQ runs the rules as CADrs does: in order, each condition seeing the earlier drives, and every
matched restriction then applies to the final values. CADrs has already applied the drives in the
pre-built files, so the CPQ uses them only to evaluate later conditions. A condition it cannot know
(a feature, an expression, a value driven by an expression) skips that rule; the combination lookup
still refuses what CADrs did not build. Commercial rules (prices, delivery, discounts) are never in
the package.

For now a rule may not drive an entry of `inputs`: the pre-built combination would then not be
what the customer chose. CADrs's own spec leaves open whether a drive wins over a
typed value.

## Combinations (option B)

`combinations` lists every pre-built combination: a `key` (letters, digits, `_`, `-`) and a value
for every input (an option id, true/false, or a number). Its files are
`combinations/<key>/model.glb` and `combinations/<key>/bom.json`, the paths CADrs's work list
plans. Only allowed combinations (no rule refuses them) are built. The CPQ finds a customer's
combination by its values, so the key's form is CADrs's choice.

Each `model.glb` should be about 100-300 KB, which puts the example table at about 0.1-0.3 GB.
Phase 0 measures the real sizes against this budget.

## Exploded view

`explode` (top level, on a combination in product.json, or in the combination's bom.json; the
combination's own in product.json wins, then bom.json's, then the top level) is the exploded view CADrs publishes
from an assembly of the product's parts: steps of `parts` (GLB node `extras.partId`), an `order`,
and either `direction` (unit vector) and `distance` (m) or `rotate: {point, axis, angle}` (m,
radians), all in the GLB's frame (+Y up). The product page sends a combination's steps with its
model (`explode` in the check answer) and its Explode button plays them; without steps it spreads
the parts from the centre.

## Floor plane (room mode)

`floor` is where the model's plane named `cpq-floor-plane` lies, for the room ([room.md](room.md)).
CADrs's **Publish product package…** writes it from that plane and warns when the model has none
(sloworks/cadrs, asked 2026-12-18). Like `explode`, it may be on a combination in product.json, in
the combination's bom.json, or at the top level of product.json; the combination's own wins, then
bom.json's, then the top level, so a plane that does not move between combinations is written once.

```json
"floor": { "name": "cpq-floor-plane", "origin": [0, 0, 0], "normal": [0, 1, 0], "xAxis": [1, 0, 0] }
```

| field | |
| --- | --- |
| `name` | the plane's name, `cpq-floor-plane`; not read, kept for people |
| `origin` | a point of the plane, m, in the GLB's frame (+Y up) |
| `normal` | unit vector from the floor into the product |
| `xAxis` | optional, the plane's own x, the product's 0° direction in the room; not parallel to `normal` |

A `floor` that is not well-formed is ignored, as is a missing one: the room then stands the model on
the lowest point of its box.

## bom.json

The shape of CADrs's `get_bom` answer, plus the values the rules drove and the part properties:

```json
{
  "properties": { "Part number": "TBL-1600-900-740-OAK", "Description": "Table 1600 × 900 × 740, oak top" },
  "derived": { "legs": 4 },
  "columns": ["Quantity", "Part number", "Description", "Material"],
  "rows": [
    { "quantity": 1, "parts": ["top"],
      "cells": { "Part number": "TOP-OAK-1600-900", "Description": "Oak top", "Material": "Oak" } },
    { "quantity": 4, "parts": ["leg-1", "leg-2", "leg-3", "leg-4"],
      "cells": { "Part number": "LEG-710", "Description": "Leg", "Material": "Steel" } }
  ],
  "parts": {
    "top": { "partNumber": "TOP-OAK-1600-900",
             "properties": { "Price code for CPQ": "TOP-OAK", "Area m²": 1.44, "Length m": 1.6 } },
    "leg-1": { "partNumber": "LEG-710", "properties": { "Price code for CPQ": "LEG", "Length m": 0.71 } }
  }
}
```

`properties` are the product's own (its part number and description), `rows` its parts; a row with
`"excluded": true` is left out. `parts` holds each part's properties by part id, and a row's
`parts` lists its part ids (the viewer's additions, `docs/viewer.md` on the viewer branch).
The BOM columns are the studio's manufacturing BOM as it is: price data is not a column.

The CPQ reads labels in camelCase: Part number → `partNumber`, Price code for CPQ → `priceCode`,
Area m² → `areaM2`, Length m → `lengthM`. Packages built before CADrs renamed the property carry it as Price code; the
CPQ reads that when Price code for CPQ is missing or empty.
A row's `priceCode`, `areaM2` and `lengthM` come from the first of its parts that has the
property (a row without part ids uses the parts with its part number), else from the row's cells.
A property may be plain or `{ "value", "unit" }`. The CPQ prices a row by `priceCode` when it has
one, otherwise by `partNumber`, so many part numbers can share one price, for example every oak top
size priced per m² under `TOP-OAK`. `areaM2` and `lengthM` are per part, multiplied by the row's quantity; a price line's unit picks
which (`m2` or `m`, per metre).
Commercial rules (prices, delivery, discounts) are never in the package.

In CADrs, Price code for CPQ is a custom document property per part; its value may use property templates
such as `TOP-{Material}`, and the pre-build writes the resolved value. The pre-build writes Area m²
(the part's largest flat face: faces in one plane facing one way, holes left out) and Length m (its
longest side) for each part in each combination; a typed property of the same name wins.

## Open

- CADrs PR 29's `limits` and `rules` are written empty until PR 27 and the rules list are in.
- Pre-built combinations, `step` and `bom.json` are on CADrs's work list (`docs/work/cpq.md`), not
  written yet; `tools/make-sample-package.py` writes a sample folder in this shape meanwhile.
- CADrs conditions compare with expressions (`2 * #width`); the CPQ evaluates only plain values.
