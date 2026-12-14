# Web hotel check

Checks that a web hotel can run the CPQ before anything else goes on it. Nothing here is part of
the app; delete the folder from the hotel afterwards.

## Run it

1. Open `index.php` and set `KEY` to a long random string (the page refuses to run without it).
2. Upload `index.php` and `.htaccess` to a new folder in the site, e.g. `public_html/cpq-check/`.
   Some FTP programs hide files starting with a dot: make sure `.htaccess` went up.
3. In the control panel, create an empty MySQL database and user for the test.
4. Open `https://<your site>/cpq-check/?key=<KEY>`. The PHP and request checks run on their own.
5. Fill in the MySQL form and the email form and press their buttons.
6. Copy the **Report** box into the project thread.
7. Delete the `cpq-check` folder and the test database user, or keep the database for the CPQ.

## What it checks

| Check | Needed because |
|---|---|
| PHP 8.1 or newer (8.2+ preferred) | the code uses readonly properties, `never`, `array_is_list` |
| `pdo_mysql`, `mbstring`, `json`, `zlib` | database, labels, API, quote PDF compression |
| `zip` | uploading a `.cadrs-product` file in the browser (a folder upload works without it) |
| `post_max_size` ≥ 8 MB | a quote request carries a picture of the 3D view (up to 4 MB as base64) |
| `memory_limit` ≥ 128 MB, `max_execution_time` ≥ 30 s | PDF writing, package upload |
| `mail()` and a test email | quotes go out by PHP's `mail()` |
| A writable folder above the web root | `config/`, `src/` and package storage stay out of reach of the web |
| `/api/*` rewritten to PHP (`.htaccess`, `mod_rewrite`) | every API call |
| PUT of 300 KB, 5 MB, 20 MB with the body intact | each package file is uploaded by PUT; some hotels' firewalls block PUT or cap bodies |
| POST of 6 MB | the quote request with its picture |
| `Authorization` and `X-CPQ-Admin` headers reach PHP | admin sign-in and the package upload tool |
| `.glb` content type and compression | how the 3D models are served to customers |
| MySQL 5.7+/MariaDB, utf8mb4, `MEDIUMTEXT`, `max_allowed_packet` ≥ 4 MB | the schema and stored manifests |
| Node.js | shown for information only: the CPQ needs no Node on the server (the page is built before upload) |

## Ask the hotel or look in the control panel

The script cannot see these:

- Can the domain's (or a subdomain's) web root point to a subfolder, so `public/` is the root?
- Is there a free TLS certificate (Let's Encrypt) for the domain or subdomain?
- Does the hotel's mail server need the From address on the same domain, and are SPF and DKIM
  set up for it (otherwise quotes land in spam)?
- Is there SSH or only FTP/SFTP? (FTP is enough; SSH makes updates easier.)
- Backups of files and MySQL: how often, and how to restore?
- Is there a cron or scheduled task feature? (Not needed now; useful later for clean-up.)
- Disk quota and any limit on the number of files (each product version adds a folder of GLBs).
