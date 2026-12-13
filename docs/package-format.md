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
    "cadrsVersion": "V3"
  },
  "inputs": [
    { "id": "length", "label": { "en": "Length", "fi": "Pituus" }, "type": "value", "kind": "length",
      "default": 1600, "min": 800, "max": 2400, "step": 100 },
    { "id": "width", "label": "Width", "type": "value", "kind": "length",
      "default": 900, "min": 600, "max": 1200, "step": 100 },
    { "id": "height", "label": "Height", "type": "value", "kind": "length",
      "default": 740, "allowed": [720, 740, 900] },
    { "id": "top", "label": "Top", "type": "list", "default": "oak",
      "rows": [
        { "id": "oak", "label": "Oak" },
        { "id": "birch", "label": "Birch" },
        { "id": "glass", "label": "Glass" }
      ] }
  ],
  "rules": [
    { "name": "Six legs",
      "when": { "input": "length", "op": ">", "value": 2000 },
      "then": { "drive": "legs", "value": 6 } },
    { "name": "Glass up to 1800",
      "when": { "input": "top", "op": "=", "value": "glass" },
      "then": { "restrict": "length", "max": 1800 },
      "message": { "en": "Glass tops are made up to 1800 mm." } }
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
| `value` | `kind`, `default`, `min`, `max`, `allowed`, `step` |
| `list` | `rows` with `id` (the CADrs row name) and `label`; `default` is a row id |
| `checkbox` | `default` (true/false) |

A `value` input is CADrs's Value input with its `ValueLimits` (sloworks/cadrs PR 27, part of #850):

- `kind` is CADrs's `ValueKind`: `length` (mm), `angle` (degrees) or `number`. Values are always in
  those units, as CADrs stores them; there is no `unit` field.
- `min` and `max` include their ends; `allowed` lists the values it may take. Both may be given, and
  then every allowed value must lie in the range. Values are equal up to rounding (1e-9 relative),
  as in CADrs.
- `step` is not in CADrs: the pre-build command adds it (or exports `allowed`) so that the set of
  combinations is finite. Every `value` input needs `allowed`, or `min`, `max` and `step`.
- A refused value gets CADrs's message with the input's label in front: "Length: 3000 mm is above
  the maximum, 2400 mm."

### Rules (technical, from CADrs, upstream #850)

`rules` is CADrs's rules list for the configuration (spec: `docs/work/studio/config-rules.md` in
sloworks/cadrs, PR 27), exported as it is: an ordered list, each rule with a `name`, `enabled`
(default true), a condition `when` (default always) and an effect `then`.

Conditions:

| JSON | meaning |
| --- | --- |
| `{ "always": true }` | always |
| `{ "input": "length", "op": ">", "value": 2000 }` | an input, or a value driven by an earlier rule, compared with a value. `op`: `=` `≠` `<` `≤` `>` `≥` (or `!=` `<=` `>=`). Numbers compare as values; a list row id and true/false take only `=` and `≠`. |
| `{ "input": …, "op": …, "expression": "2 * #width" }` | compared with a CADrs expression; the CPQ cannot evaluate it |
| `{ "feature": "Pocket 1", "suppressed": true }` | a feature suppressed or not |
| `{ "all": […] }`, `{ "any": […] }`, `{ "not": {…} }` | combinations |

Effects:

| JSON | meaning |
| --- | --- |
| `{ "drive": "legs", "value": 6 }` or `{ "drive": "legs", "expression": "…" }` | drive an input or column to a value |
| `{ "suppress": "Pocket 1", "suppressed": true }` | drive a feature's suppression |
| `{ "restrict": "length", "min": …, "max": …, "allowed": […] }` | restrict an input to a range (ends included) or allowed values; a list input takes `allowed` row ids only |

`message` (optional, a label like the inputs') is what the customer reads when the rule refuses a
combination; without it the CPQ shows the rule's name and CADrs's message: "Glass up to 1800:
Length: 2000 mm is above the maximum, 1800 mm."

The CPQ runs the rules as CADrs does: in order, each condition seeing the earlier drives, and every
matched restriction then applies to the final values. CADrs has already applied the drives in the
pre-built files, so the CPQ uses them only to evaluate later conditions. A condition it cannot know
(a feature, an expression, a value driven by an expression) skips that rule; the combination lookup
still refuses what CADrs did not build. Commercial rules (prices, delivery, discounts) are never in
the package.

In format v0 a rule may not drive a customer option (an entry of `inputs`): the combination key
would then not be what the customer chose. CADrs's own spec leaves open whether a drive wins over a
typed value.

### Combination key

Input values in `keyInputs` order, joined with `_`, booleans as `0`/`1`:
`1600_900_740_oak`. Only allowed combinations (no rule refuses them) are built: in the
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

BOM columns are CADrs's BOM properties (`get_bom` columns) in camelCase: Part number →
`partNumber`, Description → `description`, Quantity → `quantity`, Material → `material`; any other
property is exported the same way (Area m² → `areaM2`).

The CPQ prices BOM rows by `priceCode` when a row has one, otherwise by `partNumber`, and can use
quantities such as `areaM2` for formulas. `priceCode` lets many part numbers share one price, for
example every oak top size priced per m² under `TOP-OAK`.

## Open

- A list row's `id` is its CADrs row name and goes into file names, so it may hold only letters,
  digits, `_` and `-`. Either CADrs row names follow that, or the export adds a separate `name`.
- CADrs conditions compare with expressions (`2 * #width`); the CPQ evaluates only plain values.
- CADrs's product package and pre-build commands are not in sloworks/cadrs yet (checked 2026-12-13):
  once pushed, check their output against this page.
