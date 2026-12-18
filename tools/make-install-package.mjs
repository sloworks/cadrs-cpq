// Builds the pages and writes a full install package for an empty web hotel (docs/deploy.md).
// node tools/make-install-package.mjs [--app-dir /home/<account>/cpq] [--out cpq-install.zip] [--no-build]
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i < 0 ? null : args[i + 1]; };
const today = new Date().toISOString().slice(0, 10);
const out = opt('--out') ?? `cpq-install-${today}.zip`;
const appDir = opt('--app-dir');
if (appDir !== null && !appDir.startsWith('/')) {
  console.error('--app-dir must be an absolute path starting with /, e.g. /home/<account>/cpq');
  process.exit(1);
}

if (!args.includes('--no-build')) {
  const web = join(root, 'web');
  for (const cmd of [existsSync(join(web, 'node_modules')) ? null : 'npm ci', 'npm run build'].filter(Boolean)) {
    if (spawnSync(cmd, { cwd: web, stdio: 'inherit', shell: true }).status !== 0) process.exit(1);
  }
}
for (const built of ['app.js', 'admin.js', 'quote.js', 'viewer.js', 'viewer.css', 'pdf.worker.min.mjs']) {
  if (!existsSync(join(root, 'public', 'assets', built))) {
    console.error(`public/assets/${built} is missing: run the build (cd web && npm ci && npm run build).`);
    process.exit(1);
  }
}

// fflate comes with the pages' dependencies, so it is loaded after npm ci.
const { zipSync, strToU8 } = createRequire(join(root, 'web', 'package.json'))('fflate');
const files = {};
const add = (zipPath, bytes) => { files[zipPath] = [bytes, { mtime: new Date() }]; };
// skip: paths relative to base that never go into the package.
const addTree = (base, to, skip = [], dir = base) => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const rel = relative(base, full).split(sep).join('/');
    if (skip.includes(rel)) continue;
    if (statSync(full).isDirectory()) addTree(base, to, skip, full);
    else add(`${to}${rel}`, readFileSync(full));
  }
};

addTree(join(root, 'src'), 'app-folder/src/');
add('app-folder/config/config.example.php', readFileSync(join(root, 'config', 'config.example.php')));
add('app-folder/storage/', new Uint8Array(0));
// public/samples/ holds local test packages and is git-ignored.
addTree(join(root, 'public'), 'document-root/', ['samples']);
add('database/schema.sql', readFileSync(join(root, 'db', 'schema.sql')));

if (appDir !== null) {
  const api = readFileSync(join(root, 'public', 'api.php'), 'utf8');
  const set = api.replace(/^\$appDir = .*;$/m, `$appDir = '${appDir.replace(/'/g, "\\'")}';`);
  if (set === api) { console.error('api.php has no $appDir line to set.'); process.exit(1); }
  add('document-root/api.php', strToU8(set));
}

const appDirNote = appDir ?? '/home/<account>/cpq';
add('README.txt', strToU8(`CPQ full install (${today}), for an empty database and empty folders.
Steps and checks: docs/deploy.md, "First install". Updates come as separate update packages.

app-folder/              -> ${appDirNote}/   (outside public_html)
   config/config.example.php: copy to config/config.php there and fill it in (database, adminTokenSha256, baseUrl, mail.from).
   storage/: must be writable by PHP.
document-root/           -> public_html/cpq/   (the subdomain's document root; contents, not the folder)
   Includes .htaccess and api.php; FTP programs may hide .htaccess.
   ${appDir === null ? 'Set $appDir at the top of api.php to ' + appDirNote + ' (absolute, starting with /).' : '$appDir in api.php is already set to ' + appDir + '.'}
database/schema.sql      -> phpMyAdmin, the new empty cpq database, Import (or SQL tab): run it once.
   It makes every table at today's version; do NOT run the db/updates files or an update package's SQL after it.

Then open admin.html, create the first admin with the token, fill in Settings and Prices and upload a product.
Admin > Settings > Room turns on the room on the product page (off by default); products stand on their
"cpq-floor-plane" from CADrs, or on the lowest point of their box without one.

The package holds no passwords, token or hash: those go only into config/config.php on the hotel.
`));

writeFileSync(out, zipSync(files, { level: 9 }));
console.log(`${out}: ${Object.keys(files).length} entries`);
