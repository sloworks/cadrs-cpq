# Deploy on the web hotel

How to put the CPQ on sloworks.fi's web hotel. The hotel was checked with `tools/hosting-check`
on 2026-12-14: LiteSpeed (reads Apache `.htaccess`), PHP 8.4, MariaDB 10.6, 32 MB uploads,
`/api` rewrite works, `mail()` arrives. Node is not needed on the hotel; the pages are built
before upload.

## Limits of this hotel and what the CPQ does about them

| Limit | Effect | What the CPQ does |
|---|---|---|
| Request bodies from about 5 MB (PUT 5 MB, POST 6 MB) get WordPress's 404 page | a large upload or quote request fails with an HTML page | package files go up one by one (GLBs are 20-300 KB); the quote picture is kept under 700 000 characters (about 500 KB) and the server refuses over about 1 MB; if the hotel still refuses a quote request, the page sends it again without the picture; the admin page names an oversize package file |
| `.glb` has no Content-Type and nothing is compressed | models load slower | `api.php` serves package files with their type and gzips GLB and JSON itself (a `.gz` copy beside each stored file, made on first request); `public/.htaccess` sets the `.glb` type and asks for compression of pages and scripts |

A single package file over about 4 MB will not upload here; keep GLBs to the 100-300 KB budget
in `docs/package-format.md`.

## Where it goes

The pages call `/api/...` from the root of their domain, and the WordPress site owns the root of
sloworks.fi, so the CPQ needs **its own subdomain**, e.g. `cpq.sloworks.fi`:

```
~/cpq/                  # outside public_html
  config/config.php
  src/
  db/schema.sql
  storage/              # writable by PHP; package files and their .gz copies
  public/               # the subdomain's document root
```

In the control panel, create the subdomain with document root `~/cpq/public` and turn on its
free TLS certificate (Let's Encrypt). If the panel only allows document roots inside
`public_html`, use `public_html/cpq/` as the root and keep the other folders in `~/cpq/`; then
put the contents of `public/` (not the folder) in `public_html/cpq/` and set `$appDir` at the top
of its `api.php` to `~/cpq` written out in full (e.g. `/home/<account>/cpq`). If that folder
already has a `.htaccess` (the panel writes one with the PHP version), keep its lines and add
the CPQ's below them.

## First install

1. Build on your own computer: `cd web && npm ci && npm run build`. This writes `public/assets/`.
2. Upload `config/`, `src/`, `db/` and `public/` (with `public/.htaccess` and `public/assets/`;
   some FTP programs hide files starting with a dot). Create an empty `storage/` folder.
   `web/`, `tests/`, `tools/` and `node_modules/` stay at home.
3. Control panel: create a MariaDB database and user, then import `db/schema.sql` in phpMyAdmin.
4. Copy `config/config.example.php` to `config/config.php` on the hotel and set:
   - `db`: `mysql:host=localhost;dbname=<database>;charset=utf8mb4`, the user and password
   - `adminTokenSha256`: `php -r 'echo hash("sha256", "<long random token>"), PHP_EOL;'`
   - `baseUrl`: `https://cpq.sloworks.fi`
   - `mail.from`: an address on sloworks.fi, or the hotel's mail server may drop the quotes
5. Open `https://cpq.sloworks.fi/admin.html`, create the first admin with the token, then fill
   in **Settings** and **Prices** and upload a product under **Products**.

## Check it

```sh
# 200, Content-Type: application/json
curl -sI https://cpq.sloworks.fi/api/products/<product id>
# Content-Type: model/gltf-binary and Content-Encoding: gzip
curl -sI -H 'Accept-Encoding: gzip' "https://cpq.sloworks.fi/<modelUrl from the page's check request>"
# 404, not the file
curl -sI https://cpq.sloworks.fi/config/config.php
```

Then ask for a quote on the configurator page and see that the PDF, with its picture, reaches the
customer's and the order handler's inbox.

## When the page says the request did not reach the CPQ

`/api/...` answered with an HTML page, not the CPQ's JSON, so `api.php` never ran:

```sh
curl -i https://cpq.sloworks.fi/api/products/table-basic       # JSON (even an error) = fine
curl -i https://cpq.sloworks.fi/api.php/products/table-basic   # JSON here but not above = the rewrite
curl -sI https://cpq.sloworks.fi/assets/app.js                 # 200 = the document root is public/
```

- `public/.htaccess` missing: FTP programs often skip files starting with a dot.
- The subdomain's root is not `public/`, so `.htaccess` and `api.php` are one folder too deep.
- The root sits inside `public_html/` and the CPQ's `.htaccess` is missing: WordPress's
  `.htaccess` above it then answers with its 404 page.
- The hotel's own Finnish 404 page ("Haettua dokumenttia ei löytynyt") for `/api/...`: the
  rewrite did not run. Check that the CPQ's lines are in `.htaccess` in the same folder as
  `api.php`, and that no earlier line says `RewriteEngine Off`.

A JSON `No published product with this id.` instead means the page asks for `table-basic`; open
it with `?product=<id>` or publish that product.

## Updates

Build again, upload `public/assets/` and `src/`, and any other files the change lists. A change
to `db/schema.sql` says in its pull request which statements to run in phpMyAdmin;
`schema.sql` itself is for an empty database only.
