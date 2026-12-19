# Deploy on the web hotel

How to put the CPQ on sloworks.fi's web hotel. The hotel was checked with `tools/hosting-check`
on 2026-12-14: LiteSpeed (reads Apache `.htaccess`), PHP 8.4, MariaDB 10.6, 32 MB uploads,
`/api` rewrite works, `mail()` arrives. Node is not needed on the hotel; the pages are built
before upload.

## Limits of this hotel and what the CPQ does about them

| Limit | Effect | What the CPQ does |
|---|---|---|
| Request bodies over 1 MiB (1 048 576 bytes) get the web server's HTML 413, on every path, before PHP runs (measured 2026-12-19; PHP's own 32 MB limit never applies; earlier, from about 5 MB, WordPress's 404) | a large upload or quote request fails with an HTML page | package files go up one by one, and a file (or product.json) over 512 KB goes in 512 KB pieces (halved on a 413); the admin page keeps 4 requests going at once to `/api/admin/uploads/{id}` that the server puts back together and checks against its sha256 (admin page and `tools/upload-package.php`); the quote picture is kept under 700 000 characters (about 500 KB) and the server refuses over about 1 MB; if the hotel still refuses a quote request, the page sends it again without the picture |
| `.glb` has no Content-Type and nothing is compressed | models load slower | `api.php` serves package files with their type and gzips GLB and JSON itself (a `.gz` copy beside each stored file, made on first request in 1 MB pieces, so a large GLB fits the memory limit); `public/.htaccess` sets the `.glb` type and asks for compression of pages and scripts |

Large packages need no hotel settings: no request is over 512 KB. A file sent in pieces is
kept in `storage/uploads/` until its last piece arrives (pieces left for a day are removed), so
the hotel's disk needs room for the biggest file twice while it uploads. Keep GLBs to the
100-300 KB budget in `docs/package-format.md` anyway, for the customers' page.

## Where it goes

The pages call `/api/...` from the root of their domain, and the WordPress site owns the root of
sloworks.fi, so the CPQ needs **its own subdomain**, e.g. `cpq.sloworks.fi`. The hotel's panel
only takes document roots inside `public_html`, so the live install (2026-12-14) is:

```
/home/<account>/cpq/                # outside public_html
  config/config.php
  src/
  db/schema.sql
  storage/                          # writable by PHP; package files and their .gz copies
/home/<account>/public_html/cpq/    # the subdomain's document root
  index.html  admin.html  quote.html  api.php  .htaccess  assets/
```

- In the control panel, create the subdomain with document root
  `/home/<account>/public_html/cpq` and turn on its free TLS certificate (Let's Encrypt).
- Copy what is **inside** `public/` straight into that folder, not a `public/` folder within it:
  `api.php` and `.htaccess` must sit next to `index.html` in the document root.
- Set `$appDir` at the top of that `api.php` to the app folder as an absolute path,
  `'/home/<account>/cpq'`. It must start with `/`: without it PHP looks for
  `home/<account>/cpq/src/bootstrap.php` under the web root and stops with a `require` error.
- The panel may already have put a `.htaccess` (PHP version) and a `php.ini` in the folder. Keep
  both, and add the lines of the CPQ's `.htaccess` below the panel's lines.

A panel that allows a document root outside `public_html` can use `/home/<account>/cpq/public`
instead; then upload `public/` as it is and leave `$appDir` alone.

## First install

A fresh install, on an empty database and empty folders, goes up as one **install package**.

1. Build it on your own computer (Node 20 or newer):

   ```sh
   node tools/make-install-package.mjs --app-dir /home/<account>/cpq
   ```

   This runs `npm ci` (first time) and `npm run build` in `web/`, then writes
   `cpq-install-<date>.zip` with a `README.txt` and three folders:

   | In the zip | Goes to | What |
   |---|---|---|
   | `app-folder/` | `/home/<account>/cpq/` | `src/`, `config/config.example.php`, an empty `storage/` |
   | `document-root/` | `/home/<account>/public_html/cpq/` | `index.html`, `admin.html`, `quote.html`, `viewer.html`, `api.php`, `.htaccess`, `assets/` |
   | `database/schema.sql` | phpMyAdmin | every table, at the version the package was built from |

   `--app-dir` writes `$appDir` into `api.php`; without it, set `$appDir` by hand after upload.
   `--out <file>` names the zip; `--no-build` packs `public/assets/` as it is. The package holds no
   password, token or hash: `config/config.php` is never packed.
2. Upload `app-folder/` into `/home/<account>/cpq/` and the **contents** of `document-root/` into
   the document root (with `.htaccess`; some FTP programs hide files starting with a dot). Make
   `storage/` writable by PHP.
3. Control panel: create a MariaDB database and user. In phpMyAdmin pick that database and
   **Import** `database/schema.sql` (or paste it into the **SQL** tab), once. It makes every table
   at today's version, so the files in `db/updates/` and an update package's SQL are **not** run on
   a fresh install; they are for a database made by an older `schema.sql`.
4. Copy `config/config.example.php` to `config/config.php` on the hotel and set:
   - `db`: `mysql:host=localhost;dbname=<database>;charset=utf8mb4`, the user and password
   - `adminTokenSha256`: the sha256 of a long random token (see below)
   - `baseUrl`: `https://cpq.sloworks.fi`
   - `mail.from`: `'Quotes <quotes@sloworks.fi>'` (name, then the address in `< >`), with an
     address on sloworks.fi, or the hotel's mail server may drop the quotes
5. Run the checks under **Check it**.
6. Open `https://cpq.sloworks.fi/admin.html`, create the first admin with the token (a super
   admin, [admin-users.md](admin-users.md)), then fill in **Settings** and **Prices**, upload a
   product under **Products**, and add the other admins under **Users**. **Settings › Room** turns
   on the room on the product page ([Room mode](#room-mode)).

Without Node on your computer, the same layout by hand: `src/`, `config/config.example.php` and an
empty `storage/` to the app folder, the contents of `public/` (after a build elsewhere) to the
document root, `db/schema.sql` into phpMyAdmin. `web/`, `tests/`, `tools/` and `node_modules/`
never go to the hotel.

### The admin token and its hash

Make up a long random token and keep it. `config.php` holds only its sha256; the setup form on
`admin.html` (and `tools/upload-package.php`) takes the token itself.

```sh
# Linux / macOS
printf %s '<token>' | sha256sum
```

```powershell
# Windows PowerShell
$t = '<token>'
-join ([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($t)) | ForEach-Object { $_.ToString('x2') })
```

Paste only the 64 characters of hex into config.php:
`'adminTokenSha256' => '<64 hex characters>',` (not the command, and without the ` -` that `sha256sum` prints after it). `echo` without `-n`
hashes a newline too and gives a different hash. The setup form says which of the two was mixed up.

## Check it

In this order; each step needs the one before it:

```sh
# 1. PHP runs api.php and finds config/ and src/: JSON {"error":"Not found."}
curl -i https://cpq.sloworks.fi/api.php
# 2. The document root is the right folder: 200
curl -sI https://cpq.sloworks.fi/index.html
# 3. The built pages were uploaded: 200
curl -sI https://cpq.sloworks.fi/assets/app.js
# 4. The rewrite works: JSON (even an error)
curl -i https://cpq.sloworks.fi/api/products/table-basic
# 5. Secrets are not served: 404
curl -sI https://cpq.sloworks.fi/config/config.php
```

| Answer | Cause |
|---|---|
| 1 gives `api.php: no src/bootstrap.php under $appDir` or a PHP `require` error | `$appDir` is wrong or does not start with `/` |
| 1 gives `Copy config/config.example.php ...` | `config/config.php` is missing under `$appDir` |
| 1 or 2 give the hotel's 404 page | the subdomain's document root is not the folder holding `api.php`, or the files sit one folder deeper (`public/` uploaded as a folder) |
| 3 gives 404 | `public/assets/` was not built or not uploaded |
| 4 gives an HTML 404 page | see below |

Once a product is published: `curl -sI -H 'Accept-Encoding: gzip' "https://cpq.sloworks.fi/<modelUrl
from the page's check request>"` gives `Content-Type: model/gltf-binary` and `Content-Encoding:
gzip`. Then ask for a quote on the configurator page and see that the PDF, with its picture,
reaches the customer's and the order handler's inbox.

The configurator page saying **No published product with this id.** means the install works and
no product is published yet: go on to the first product.

## First product and prices

Until CADrs pre-builds combinations, use the sample table:

```sh
python3 tools/make-sample-package.py samples/table-basic
```

On **Products**, pick the `samples/table-basic` folder (or a `.cadrs-product` zip of it, such as
`sample-table.cadrs-product`), with **Use the new version when uploaded** ticked. Add a price line under **Prices** for each of
these codes (`BASE` is the CPQ's own, the others are on the sample's BOM rows); a code without
one shows as unpriced on the quote:

| Code | What | Typical unit |
|---|---|---|
| `BASE` | the table itself, once per product | once per product |
| `TOP-OAK`, `TOP-BIRCH`, `TOP-GLASS` | table top by material | per m² |
| `LEG` | one leg | each |
| `FRAME` | the frame | each |

A per m² line is multiplied by each part's Area m² and a per m line by its Length m; CADrs writes both
for every part when it publishes (sloworks/cadrs PR 40), and a part's typed property wins.

The configurator at `https://cpq.sloworks.fi` then shows the table and takes quote requests.

Each upload of a changed package makes a new version. **Use this version** picks the one customers
get; **Delete** removes a version that is not in use and that no quote uses, with the stored files
only it used. **Unpublish** hides the whole product from customers and keeps everything;
**Publish** brings it back.

## When the page says the request did not reach the CPQ

`/api/...` answered with an HTML page, not the CPQ's JSON, so `api.php` never ran. Run the checks
above in order first; if 1 to 3 pass and 4 does not, it is the rewrite:

- `.htaccess` missing in the document root: FTP programs often skip files starting with a dot.
- The CPQ's lines are not in the `.htaccess` next to `api.php`: WordPress's `.htaccess` in
  `public_html` then answers with its 404 page.
- The hotel's own Finnish 404 page ("Haettua dokumenttia ei löytynyt") for `/api/...`: the
  rewrite did not run. Check that no earlier line in `.htaccess` says `RewriteEngine Off`.

## Updates

An existing install gets an **update package** (`cpq-update-<date>.zip`, its `README.txt` lists
where each part goes): `app-folder/src/`, `document-root/assets/` and the `.html` pages, and
`database/update-hotel-<date>.sql`. That SQL holds every `db/updates/` file since the hotel install
(2026-12-14) in order and is safe to run again; run it in phpMyAdmin **before** copying the new
`src/`. An update package never holds `api.php`, `.htaccess`, `config/config.php` or `storage/`:
leave those on the hotel as they are.

`db/updates/2026-12-16-all-since-hotel-install.sql` is that cumulative SQL as the latest update
package carries it. Its steps so far:

| Step | Since | What |
| --- | --- | --- |
| 1-4 | 2026-12-14/16 | admin users and owners, always-included extras, labels per language, price lines per product |
| 5 | 2026-12-16 | categories |
| 6 | 2026-12-17 | quotes wait for the order handler by default |
| 7 | 2026-12-18 | unpublished products, hidden extras, discounts per product or category |
| 8 | 2026-12-18b | idle sign-out: the sessions' last activity |
| 9 | 2026-12-18e | room quotes: `quotes.room_json` and the `quote_items` table |
| 10 | 2026-12-19 | price lines shown or hidden per product: `products.price_lines` |

Each update package also bumps the `?v=` on the pages' scripts and styles, so browsers fetch the new
ones; a page still acting old after an update wants a hard refresh (Ctrl+F5).

A change to `db/schema.sql` comes with a dated file in `db/updates/` holding the same change for an
existing database; `schema.sql` itself is for an empty database only.

## Room mode

**Settings › Room** turns on the room on the product page (off by default) and sets the floor and
wall colours a new room starts with; nothing else needs configuring. With it on, customers open a
room from the 3D view, place, move and turn several products in it, and ask for one quote for the
whole room, with a picture of it; the quote page's **Open the room in 3D** opens that room again.
[room.md](room.md) has the details.

The room stands each product on the plane named `cpq-floor-plane` in its CADrs model, which
**Publish product package…** writes into the package; CADrs warns at publishing when the model has
none, and the room then stands the product on the lowest point of its box. A product that faces the
wrong way or floats in the room wants that plane added or turned in CADrs and the package published
again ([package-format.md](package-format.md#floor-plane-room-mode)).
