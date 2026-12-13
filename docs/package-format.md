# CADrs product package format (draft v0)

Status: draft for review. This is the contract between CADrs (phase 1: "Publish product package" and
"Pre-build command") and the CPQ (phase 2). Once it is agreed, both sides can be built in parallel.

See the plan: "CPQ tool for CADrs: plan" (Claude Doc).

## What a package is

A package is one product version: a folder that CADrs writes, holding a manifest and the files it lists.
The CPQ never edits it.

```
manifest.json            required: product, inputs, rules, BOM columns, file list with hashes
combinations/<key>.glb   option B: one pre-built model per allowed combination
combinations/<key>.json  option B: BOM rows for that combination
thumbnails/<key>.png     optional: small picture per combination
studio.cadrs             option A only (later): the studio for the in-browser viewer
```

A package is immutable. A new model version means a new package with a new `version`.
Quotes store `product.id` + `product.version` + the combination key, so a sent quote can always be rebuilt.

### Upload

The package is not sent as one archive, because web hotels often limit uploads to 8-64 MB and the
table's models come to about 0.1-0.3 GB. The manifest goes first, then each file goes on its own:

1. Upload `manifest.json`. The CPQ creates the product version as `uploading` and answers with the
   files it still needs. It compares each file's `sha256` with the files it already stores, so a file
   that is the same as in an earlier version is reused, not sent again.
2. Upload each needed file in its own request, under its path from the manifest. The CPQ checks its
   size and `sha256` and refuses a file that does not match.
3. When every listed file is stored, the version becomes `ready`, and the admin can publish it.

If an upload stops, running it again sends only the files still missing. Files are stored by hash,
so versions share the files they have in common. The admin side first offers a page that uploads a
chosen folder this way; later CADrs can call the same endpoints directly.

## manifest.json

```json
{
  "format": "cadrs-cpq-package",
  "formatVersion": 0,
  "product": {
    "id": "table-basic",
    "version": "2026-12-20.1",
    "name": "Table",
    "cadrsDocument": "table.cadrs",
    "cadrsVersion": "V3",
    "units": "mm"
  },
  "inputs": [
    { "id": "length", "label": { "en": "Length", "fi": "Pituus" }, "type": "value", "unit": "mm",
      "default": 1600, "min": 800, "max": 2400, "step": 100 },
    { "id": "width", "label": "Width", "type": "value", "unit": "mm",
      "default": 900, "min": 600, "max": 1200, "step": 100 },
    { "id": "height", "label": "Height", "type": "value", "unit": "mm",
      "default": 740, "allowed": [720, 740, 900] },
    { "id": "top", "label": "Top", "type": "list", "default": "oak",
      "rows": [
        { "id": "oak", "label": "Oak" },
        { "id": "birch", "label": "Birch" },
        { "id": "glass", "label": "Glass" }
      ] }
  ],
  "rules": [
    { "id": "six-legs", "kind": "drive",
      "when": "length > 2000", "set": { "legs": 6 },
      "message": "Tables over 2000 mm get 6 legs." },
    { "id": "glass-max", "kind": "restrict",
      "when": "top == 'glass'", "require": "length <= 1800",
      "message": "Glass tops are made up to 1800 mm." }
  ],
  "bomColumns": ["partNumber", "description", "quantity", "material", "areaM2"],
  "combinations": {
    "keyInputs": ["length", "width", "height", "top"],
    "count": 945
  },
  "files": [
    { "path": "combinations/1600_900_740_oak.glb", "size": 184213,
      "sha256": "9f2c…" },
    { "path": "combinations/1600_900_740_oak.json", "size": 1210,
      "sha256": "41ab…" }
  ]
}
```

`files` lists every file of the package except the manifest itself, with its size in bytes and its
SHA-256 in hex. Only two entries are shown here.

### Inputs

Mirrors CADrs configuration inputs. `id` is the CADrs input name. The CPQ maps each input to a customer
option and adds pictures and order.

Labels are optional. `label` is either a plain string or an object keyed by language code
(`{ "en": "Length", "fi": "Pituus" }`), read from CADrs when the input or list row has one. The CPQ
imports them as the starting labels, and the admin can edit or add any language in the CPQ. An edit in
the CPQ wins and is kept when a new package version is uploaded; a label the admin never touched follows
the new package. With no label at all, the CPQ shows the input `id` until the admin sets one.

| type | fields |
| --- | --- |
| `value` | `unit`, `default`, and either `min`/`max`/`step` or `allowed` (list) |
| `list` | `rows` with `id` (CADrs list row) and `label` |
| `checkbox` | `default` (true/false) |

For option B every `value` input must be stepped (`step` or `allowed`), so the set of combinations is finite.

### Rules (technical, from CADrs, upstream #850)

| kind | meaning |
| --- | --- |
| `limit` | covered by `min`/`max`/`allowed` on the input; no separate rule needed |
| `drive` | when the condition holds, CADrs sets a derived value (not a customer option) |
| `restrict` | when `when` holds, `require` must also hold, or the combination is refused with `message` |

Expressions use input ids, numbers, quoted strings, `== != < <= > >=`, `and`, `or`, `not`, parentheses.
The CPQ only evaluates `restrict` rules (to show the message); CADrs has already applied `drive`
rules in the pre-built files. Commercial rules (prices, delivery, discounts) are never in the package.

### Combination key

Input values in `keyInputs` order, joined with `_`, booleans as `0`/`1`:
`1600_900_740_oak`. Only allowed combinations (all `restrict` rules pass) are built: in the
example, 17 lengths × 7 widths × 3 heights × 2 wooden tops + 11 lengths × 7 × 3 glass tops = 945.
The CPQ checks a combination by looking it up, and uses the rules only to explain why one is missing.

### Size budget

Each combination's GLB should be about 100-300 KB, which puts the example table at about 0.1-0.3 GB.
Phase 0 measures the real sizes against this budget.

## combinations/&lt;key&gt;.json (BOM)

```json
{
  "key": "1600_900_740_oak",
  "partNumber": "TBL-1600-900-740-OAK",
  "description": "Table 1600 × 900 × 740, oak top",
  "derived": { "legs": 4 },
  "bom": [
    { "partNumber": "TOP-OAK-1600-900", "priceCode": "TOP-OAK", "description": "Oak top", "quantity": 1,
      "material": "Oak", "areaM2": 1.44 },
    { "partNumber": "LEG-740", "description": "Leg", "quantity": 4, "material": "Steel" }
  ]
}
```

The CPQ prices BOM rows by `priceCode` when a row has one, otherwise by `partNumber`, and can use
quantities such as `areaM2` for formulas. `priceCode` lets many part numbers share one price, for
example every oak top size priced per m² under `TOP-OAK`.
