# cadrs-cpq

Configure, price, quote for products modelled in CADrs. A standalone PHP + MySQL app with a
TypeScript/three.js customer page, made to run on an ordinary Linux web hotel.

CADrs publishes each product as a `.cadrs-product` package (**Publish product package…**; see
[docs/package-format.md](docs/package-format.md)): its `product.json` with options, limits and
rules, plus a pre-built GLB model and BOM for every allowed combination. The CPQ shows the models, checks the rules, prices the BOM, and stores quote requests.

## Layout

| Path | What |
| --- | --- |
| `src/Core` | Pure logic: manifest, CADrs value limits and rules, combination keys, labels, pricing. No IO. |
| `src/Infra` | Database, file store by sha256, package upload, price lists, label edits |
| `src/Http/App.php` | JSON API (routes are listed at the top of the file) |
| `public/` | Web root: `index.html`, `api.php`, `.htaccess`, built `assets/` |
| `web/` | Customer page source (TypeScript, three.js), built with esbuild |
| `web/viewer/` | The CADrs viewer, shared by the product page and the standalone `public/viewer.html` ([docs/viewer.md](docs/viewer.md)) |
| `db/schema.sql` | Tables, for MySQL/MariaDB (and SQLite in tests) |
| `tools/make-sample-package.py` | Writes a sample table package folder until CADrs writes pre-built combinations |
| `tools/upload-package.php` | Uploads a `.cadrs-product` file or folder: manifest first, then only the missing files |

## Run locally

```sh
cd web && npm install && npm run build && cd ..
cp config/config.example.php config/config.php      # set db dsn, storageDir, adminTokenSha256
php -r 'require "src/bootstrap.php"; $c = require "config/config.php"; Cpq\Infra\Db::install(Cpq\Infra\Db::connect($c["db"]), "db/schema.sql");'
php -S localhost:8000 -t public tools/dev-router.php

python3 tools/make-sample-package.py samples/table-basic            # 945 combinations, about 7 MB
php tools/upload-package.php samples/table-basic http://localhost:8000 <admin token> --publish
curl -X PUT -H 'Authorization: Bearer <admin token>' localhost:8000/api/admin/price-lists/default \
  -d '{"name":"Default","currency":"EUR","lines":[{"code":"BASE","amount":10000,"unit":"fixed"},{"code":"TOP-OAK","amount":20000,"unit":"m2"},{"code":"TOP-BIRCH","amount":15000,"unit":"m2"},{"code":"TOP-GLASS","amount":30000,"unit":"m2"},{"code":"LEG","amount":2500},{"code":"FRAME","amount":8000}]}'
```

Open http://localhost:8000. Amounts are in cents.

On a web hotel: upload everything, point the domain's web root at `public/`, keep `config/`, `src/`
and the storage folder outside it, and run `db/schema.sql` in phpMyAdmin.

## Tests

```sh
php tests/run.php                       # core logic and the API end to end on SQLite
cd web && npx tsc --noEmit && npm test
```

## Not built yet

Admin pages (today the admin side is the JSON API with a token), quote PDF and emails, option
groups and commercial options, cost roll-up, and the WordPress wrapper.
