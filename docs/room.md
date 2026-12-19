# Room mode

The customer can put products in an empty room on the product page: a floor of
3 × 5 m up to 10 × 20 m in 1 m steps and two walls 3 m high, each product configured on its own,
moved on the floor and turned about the vertical. The price and the quote add up every product in
the room. **Settings › Room** turns it on (`roomEnabled`, off by default); when off, or until the
customer presses **Room**, the page is the single-product page it was.

Decided by Markku (2026-12-18): floor and walls have colours now, textures and wall openings later;
products may not overlap or cross a wall, judged by each product's footprint box; the layout is saved
with the quote and opens again from its link; each product names its floor plane in the package,
since models are not all built facing the same way. Rooms that are not rectangles (an L, for
example) will come, so a room is a floor outline and walls on some of its edges, and the rectangle
is the first shape that makes one.

## Phases

| Phase | What the customer gets | State |
| --- | --- | --- |
| 1 | Room on/off in Settings; floor size and colours; the configured product stands in the room and is dragged and turned; it cannot leave the floor | built (PR 31) |
| 2 | Several products: add from the catalogue, select one to configure it in the panel, copy, remove; overlap refused; one price for the room | built (PR 31) |
| 3 | Room quote: every product as its own block of lines, one total, the room picture; layout saved with the quote and opened from its link | built (PR 31) |
| 4 | Snapping to walls and to other products, saved layouts by link without a quote, textures, wall openings | |

## Coordinates

Metres and degrees, `y` up, the floor at `y` = 0, positions on the floor as `[x, z]`. The
rectangle puts its origin in the corner where its two walls meet, `x` along the back wall (the
room's width) and `z` along the left wall (its length). A product's place is
the centre of its footprint box on the floor, and `rotation` turns it about `y`, counter-clockwise
seen from above, 0 as it comes from the package's floor frame.

## Layout JSON

What the page keeps and, from phase 3, sends with a room quote:

```json
{
  "format": "cpq-room", "version": 1,
  "room": {
    "shape": { "kind": "rectangle", "width": 5, "length": 8 },
    "outline": [[0, 0], [5, 0], [5, 8], [0, 8]],
    "walls": [{ "from": 3, "to": 0, "height": 3 }, { "from": 0, "to": 1, "height": 3 }],
    "floorColor": "#d9d3c7", "wallColor": "#efede8"
  },
  "items": [
    { "id": "i1", "product": "table-basic", "version": "3f2a9c…", "values": { "a1…": "r1…" },
      "quantity": 1, "extras": ["DELIVERY"], "x": 2.4, "z": 3.1, "rotation": 90 }
  ]
}
```

- `outline` is the floor: a simple polygon (no edge crosses another), its corners in order. It is
  what the room is; everything else reads it, nothing assumes four corners.
- `walls` stand on edges of the outline, each from corner `from` to the next corner `to`, with its
  own `height`; an edge without a wall is open. Openings (doors, windows) will go on a wall later.
- `shape` is how the customer made the room and what the room's controls edit: `rectangle` with
  `width` 3-10 and `length` 5-20, whole metres, walls 3 m on the back (`z` = 0) and left (`x` = 0)
  edges. A later shape (an L) is another `kind` with its own measures that writes `outline` and
  `walls` the same way; the server and the collision check need only `outline` and `walls`.
- An item is one configuration exactly as the single-product page sends it (`values`, `quantity`,
  `extras`), plus its place. `version` pins the package, as a quote does, so a layout opened later
  shows what was quoted; the server checks each item again as it checks a single product.
- The page keeps the layout until it is reloaded; a room quote stores it (below).

## Quote storage (phase 3)

A room quote is one row of `quotes` with the room beside it (`POST /api/room/quotes`, SQL in
`db/updates/2026-12-18-room-quotes.sql`):

- `quotes.room_json` (TEXT NULL): the layout above. NULL for a single-product quote, which stays as
  it is today.
- `quote_items` (quote_id, position, product_id, version, combination_key, values_json,
  extras_json, quantity, product_name, part_number, price_json): one row per item. The quote's own
  product columns hold the first item, so lists and ownership keep working; a package version a room
  quote uses cannot be deleted, as for a single quote.
- The quote has quantity 1 and is named "Room, N products". Its `price_json` merges the items'
  priced lines, each labelled "Product: line" with its quantity times the item's, and their discounts
  likewise (`Core\RoomQuote`), so the PDF, the order handler's edit and the emails need no change.
  The PDF's Configuration lists each product with its quantity, part number and options.
- The picture is the room as the customer last looked at it (same budget, ≤ 700 000 data-URL
  characters).
- The customer's link (`quote.html?id=…&t=…`) shows the quote and **Open the room in 3D**, which
  loads the layout on the product page (`/?room=<id>&t=<secret>`) into a new, unsaved room. It uses
  each product's published version, not the quoted one: a product whose options are no longer built
  shows the configurator's message.

Open: who may edit a room quote whose products have different owners (now: the first product's
owners and super admins, as for its product columns); the order handler edits lines, not the layout.

## Package: the floor plane and the footprint

Each product's CADrs model has a plane named **`cpq-floor-plane`**: the floor it stands on (Markku,
2026-12-18). **Publish product package…** writes where that plane is in each combination's GLB, so
the CPQ stands the model on the room's floor whichever way the model was built. When the model has
no such plane, CADrs warns at publishing and writes none, and the CPQ stands the model on its
footprint box: +Y up, the lowest point of its box on the floor.

The format is in [package-format.md](package-format.md#floor-plane-room-mode):

```json
"floor": { "name": "cpq-floor-plane", "origin": [0, 0, 0], "normal": [0, 1, 0], "xAxis": [1, 0, 0] }
```

- In the GLB's frame (metres, +Y up), like `explode`. `normal` points from the floor into the
  product; `xAxis` is the plane's own x and becomes the direction of `rotation` 0. Without `xAxis`
  the CPQ takes the GLB's x (its z when x is the normal).
- The CPQ puts `origin` on the room's floor with `normal` up. The footprint is the model's box in the
  floor frame, worked out from the GLB; the package carries no footprint. A product taller than the
  walls is still allowed.
- The check answer carries it as `floor` (null without one), always with an `xAxis`.

## Viewer

The room lives in the product page (`web/src/room.ts`), not in the shared CADrs viewer
(`web/viewer/`), which stays a one-model viewer; it borrows the viewer's navigation
(`CadControls`), so turning and zooming the room feel the same. It has its own canvas over the
viewer's while the room is open.

- While the room is open the view is as tall as the browser window allows, so the whole room shows
  without scrolling; closed, the product view keeps its 4:3 shape, never taller than the window.
- The room is lit as the product view is (environment light only, tone-mapping exposure 0.62), so a
  product looks the same in both; there is no extra sun light and so no shadows.

- Left-drag on a product moves it on the floor; elsewhere, left-drag turns the view as in the viewer.
- The selected product turns by 15° with the buttons, by 90° with Shift, and with `Q`/`E`.
- A move or a turn that would put the footprint outside the outline or over another product's
  footprint is refused: the product stays at its last allowed place, or slides along the wall or
  product it met. The test is the
  footprint's four corners inside the outline and no outline edge crossing the footprint, so it holds
  for an outline with inside corners too.
- Changing an option swaps the model and keeps its place; if the new footprint no longer fits, it
  moves to the nearest free place, and is shown red with a message when there is none.
- **Add product** lists the catalogue's products (the pinned one on a pinned page) and puts the new
  one at the free place nearest the middle of the floor; **Copy** puts a copy of the selected one,
  with its options, beside it; **Remove** or Delete takes the selected one out. Selecting a product,
  in the room or in the room's price list, hands it to the option panel; the category tabs are hidden
  while the room is open, so a click there cannot drop the room.
- While the room is open, the quote form quotes the whole room and says so; closed, it quotes the
  product shown, as before. **+ Add product** opens a short list (at most 200 px, scrolling) with
  its categories folded when there are several; a click on a category opens it, a click on a
  product adds it and closes the list, as do Escape and a click elsewhere.
- Back to **Product only**, the category tabs show the product the panel and the 3D view show.

## Pricing

The panel shows the selected product's price as before, and under it the room's: a line per
product (name, quantity, price with VAT) and the room's total from `POST /api/room/check` (items
in, each item's check and price, and their sum out; at most 50 items), so the page never adds money
itself. Each item is priced as a single product is, with its own discounts. A product whose price
lines are hidden (Products › **Hide price lines**) shows only its price here, as on its own, and in
the room quote's PDF is one row (name, quantity, sum) in place of its lines.

Open (phase 3): whether a minimum-order discount should count the whole room's total rather than
each product's, and whether extras priced once per order are counted once per room. Both change
`room/check`, not the page.

## Settings

| Setting | Default | |
| --- | --- | --- |
| `roomEnabled` | `0` | Shows the **Room** button on the product page |
| `roomFloorColor` | `#d9d3c7` | Floor colour |
| `roomWallColor` | `#efede8` | Wall colour |

The customer can change both colours in the room; the admin's are where a room starts.
