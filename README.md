# cadrs-cpq

Configure, price, quote for products modelled in CADrs. A standalone PHP + MySQL app with a
TypeScript/three.js customer page, made to run on an ordinary Linux web hotel.

CADrs publishes each product as a `.cadrs-product` package (**Publish product package…**; see
[docs/package-format.md](docs/package-format.md)): its `product.json` with options, limits and
rules, plus a pre-built GLB model and BOM for every allowed combination. The CPQ shows the models, checks the rules, prices the BOM
and the extras the customer picks, and emails a PDF quote with a picture of the 3D view. The
customer accepts it online from the link in the email, or replies to the order handler.

## Layout

| Path | What |
| --- | --- |
| `src/Core` | Pure logic: manifest, CADrs value limits and rules, combination keys, labels, pricing, money, quote PDF. No IO. |
| `src/Infra` | Database, file store by sha256, package upload, price lists, extras, settings, admin sign-in and users, product owners, quotes and email |
| `src/Http/App.php`, `Response.php` | JSON API (routes are listed at the top of `App.php`) |
| `src/Lang/`, `web/src/i18n/` | The server's and the pages' words per language (English, Finnish); [docs/languages.md](docs/languages.md) |
| `src/bootstrap.php` | Class autoloader (no Composer) |
| `config/config.example.php` | Settings to copy to `config/config.php`: database, storage folder, admin token hash, base URL, mail |
| `public/` | Web root: `index.html` (configurator: category tabs and their published products, or `data-product` on `<main>` pins one); on phones (≤ 600 px wide) icon buttons, folded Extras/Price/Quote, a bottom price bar, a half-height 3D view with an enlarge button and A−/A+ text size, `admin.html`, `quote.html` (customer's accept page), `viewer.html` (standalone viewer), `api.php`, `.htaccess`, `assets/` (`style.css`; `app.js`, `admin.js`, `quote.js`, `viewer*.js`, `viewer.css`, `pdf.worker.min.mjs` are built) |
| `web/src/` | Page sources (TypeScript), built with esbuild: `main.ts` configurator, `admin.ts`, `quote.ts`, `viewer.ts` the product page's 3D view on the CADrs viewer, `package-reader.ts` reads a package folder or `.cadrs-product` in the browser, `room.ts` and `room-layout.ts` the room ([docs/room.md](docs/room.md)), `api.ts` |
| `web/viewer/` | The CADrs viewer, shared by the product page and the standalone `public/viewer.html` ([docs/viewer.md](docs/viewer.md)); its own words in `web/viewer/src/i18n/` |
| `db/schema.sql` | Tables, for MySQL/MariaDB (and SQLite in tests) |
| `db/updates/` | Statements to run once on a database made before a change to `schema.sql` |
| `tools/make-sample-package.py` | Writes a sample table package folder until CADrs writes pre-built combinations |
| `tools/make-sample-chair.py` | Writes a sample chair package: seat width and height, fabric or leather, colour, armrests |
| `tools/make-install-package.mjs` | Builds the pages and writes the full install zip for an empty hotel ([docs/deploy.md](docs/deploy.md#first-install)) |
| `tools/upload-package.php` | Uploads a `.cadrs-product` file or folder: manifest first, then only the missing files |
| `tools/dev-router.php` | Router for `php -S` in local runs |
| `tests/` | `run.php` runs every `*Test.php` (`CoreTest`, `ApiTest`, `UsersTest`, `IdleSignOutTest`, `LanguageTest`, `ChairTest`) |

## Run locally

```sh
cd web && npm install && npm run build && cd ..
cp config/config.example.php config/config.php      # set db dsn, storageDir, adminTokenSha256, baseUrl, mail
php -r 'require "src/bootstrap.php"; $c = require "config/config.php"; Cpq\Infra\Db::install(Cpq\Infra\Db::connect($c["db"]), "db/schema.sql");'
php -S localhost:8000 -t public tools/dev-router.php

python3 tools/make-sample-package.py samples/table-basic            # 945 combinations, about 8 MB
```

Open http://localhost:8000/admin.html, create the first admin with the token itself (`config.php`
holds only its sha256; [docs/deploy.md](docs/deploy.md#the-admin-token-and-its-hash) has the
commands), then:

1. **Products**: pick the `samples/table-basic` folder (or a `.cadrs-product` file). Large packages
   can also go up with `php tools/upload-package.php <file or folder> <base url> <admin token> --publish`.
   **Categories** group products on the customer page; each product is in at least one, and a new
   one goes into the first. **Use this version** picks the version customers get, and **Delete** removes one that is not in use and no quote uses, with the files only it
   used. **Unpublish** hides a product from customers and keeps everything; **Publish** brings it back. **Hide price lines** leaves customers the totals only: the page lists no lines and no parts list (the configuration's code, such as `CHR-480-450-FABRIC-GREY`, still shows) and the quote PDF prints the product as one row with its quantity and sum, its configuration and code as before (the order handler still edits the lines; emails and the accept page give only the total anyway); new products show their lines until hidden; **Show price lines** lists them again. **Remove product** deletes a product with all its versions and quotes, its labels and its own
   price lines and extras. Category tabs and a search box keep Products, Prices and Quotes short. **Edit labels** shows each label from CADrs beside your own, per language; yours wins and stays
   when a new version is uploaded.
2. **Prices**: price lines by code (BASE once per product; BOM rows by `priceCode` or part
   number; each, per m², per m or once per product), VAT per line, discounts for all products, a category or one product, from a minimum order (each shown by its label to the customer). Lines are
   under **All products** or under one product, whose own line wins for that product; each product's
   section offers the codes its BOM uses and the extras offered on it that have no line yet; **All
   products** offers the extras offered on every product. The currency is set in **Settings**.
   The sample table needs `BASE`, `TOP-OAK`, `TOP-BIRCH`, `TOP-GLASS`, `LEG` and `FRAME`; the sample chair
   needs `BASE`, `SEAT-FABRIC`, `BACK-FABRIC`, `SEAT-LEATHER`, `BACK-LEATHER` (per m²), `LEG-CHAIR`,
   `FRAME-CHAIR` and `ARMREST`.
3. **Extras**: delivery, assembly and the like, each priced by the price line with its code, offered
   on all products or one. **Always included** adds it to every quote of that product (screws not
   in the 3D model, say): the configurator shows it ticked with its price and the customer cannot
   untick it; the order handler can still change or remove the line when editing a quote.
   **Hidden** keeps an extra in the list but customers neither see it nor get it in quotes.
4. **Settings**: seller details for the PDF, the order handler's email and its language (English
   or Finnish), validity, terms (with Finnish terms for Finnish quotes), the currency, and whether quotes go to
   the customer at once or wait for the order handler (the default). **Sign-in** sets how many minutes
   without activity sign an admin out (60 by default, 0 never; [docs/admin-users.md](docs/admin-users.md#sign-out-after-no-activity)). Without an order handler email the
   seller email gets the order handler's mails. The customer's PDF, email and accept page
   are in the language of the configurator page: Finnish or English.
5. **Users**: a super admin (the first admin) adds users with a password, deactivates them, sets
   a new password, or makes them super admins. Everyone sees every product; only a product's
   owners (chosen at upload, changed with **Edit owners**) and super admins change it, its labels,
   extras, prices only it uses, and its quotes. [docs/admin-users.md](docs/admin-users.md) lists who
   changes what.
6. **Quotes**: **Edit** a quote before it goes out: price lines (price an unpriced item, change a
   price, add a line once per order such as delivery), quantity, discount, validity, the customer's
   name and email, and a message printed on the PDF and in the email. Saving prints the PDF again;
   a quote already sent gets a new accept link and waits to be sent again.

Every page has a language switch (English, Suomi); `?lang=fi` in the address picks one too, and
without either the browser's language is used. Price line, discount and extra labels have a field
per language on **Prices** and **Extras**; [docs/languages.md](docs/languages.md) has the details
and how to add a language.

The configurator is at http://localhost:8000. With `'mail' => ['transport' => 'file', ...]` emails
are written as `.eml` files instead of sent.

On a web hotel, follow [docs/deploy.md](docs/deploy.md) (the steps used for cpq.sloworks.fi); a fresh
install goes up as one zip from `node tools/make-install-package.mjs --app-dir /home/<account>/cpq`. The
CPQ gets its own subdomain whose document root holds the contents of `public/`, with `config/`,
`src/` and `storage/` outside it and `$appDir` in `api.php` set to their absolute path. Set
`mail.from` to `'Name <address>'` with an address on the hotel's own domain, or its mail server
may drop the quotes.

## Tests

```sh
php tests/run.php                       # core logic, the API end to end on SQLite, both languages' keys
cd web && npx tsc --noEmit && npm test  # the pages' language files and the viewer
```

## Not built yet

Changing the configuration of a quote on the admin page, several price lists or customer-specific
prices, label editing for rule messages, changing a quote's language on the admin page, SMTP sending, ERP hand-over, cost roll-up, and the WordPress wrapper.
