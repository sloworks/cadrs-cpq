<?php
/**
 * Web hotel check for the CADrs CPQ: upload this folder (index.php and .htaccess) to the hotel,
 * set KEY below, open https://<your site>/<folder>/?key=<KEY>, and delete the folder when done.
 */
declare(strict_types=1);

// Set this to a long random string before uploading; the page refuses to run while it is empty.
const KEY = '';

const MIN_PHP = '8.1.0';

header('Cache-Control: no-store');
header('X-Robots-Tag: noindex');

$given = (string) ($_GET['key'] ?? $_POST['key'] ?? $_SERVER['HTTP_X_CHECK_KEY'] ?? '');
if (KEY === '' || !hash_equals(KEY, $given)) {
    http_response_code(403);
    header('Content-Type: text/plain; charset=utf-8');
    echo KEY === '' ? "Edit index.php and set KEY first.\n" : "Wrong or missing ?key=\n";
    exit;
}

$path = $_SERVER['PATH_INFO'] ?? '';
if ($path !== '') {
    echoRequest($path);
    exit;
}

if (($_POST['action'] ?? '') === 'mysql') {
    json(mysqlCheck((string) $_POST['host'], (string) $_POST['db'], (string) $_POST['user'], (string) $_POST['pass']));
}
if (($_POST['action'] ?? '') === 'mail') {
    json(mailCheck((string) $_POST['to'], (string) $_POST['from']));
}

/** Answers the browser's request tests: method, headers seen, body size and hash. */
function echoRequest(string $path): void
{
    $file = tempnam(sys_get_temp_dir(), 'chk');
    $in = fopen('php://input', 'rb');
    $out = fopen($file, 'wb');
    $n = stream_copy_to_stream($in, $out);
    fclose($in);
    fclose($out);
    $sha = hash_file('sha256', $file);
    @unlink($file);
    json([
        'path' => $path,
        'method' => $_SERVER['REQUEST_METHOD'] ?? '',
        'bytes' => $n,
        'sha256' => $sha,
        'authorization' => (string) ($_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? ''),
        'xCpqAdmin' => (string) ($_SERVER['HTTP_X_CPQ_ADMIN'] ?? ''),
    ]);
}

function json(array $v): never
{
    header('Content-Type: application/json');
    echo json_encode($v, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
    exit;
}

function bytes(string $ini): int
{
    $v = trim((string) ini_get($ini));
    if ($v === '' || $v === '-1') {
        return PHP_INT_MAX;
    }
    $n = (int) $v;
    return match (strtolower(substr($v, -1))) {
        'g' => $n << 30,
        'm' => $n << 20,
        'k' => $n << 10,
        default => $n,
    };
}

function disabled(string $fn): bool
{
    $list = array_map('trim', explode(',', (string) ini_get('disable_functions')));
    return !function_exists($fn) || in_array($fn, $list, true);
}

function mysqlCheck(string $host, string $db, string $user, string $pass): array
{
    $out = [];
    try {
        $pdo = new PDO("mysql:host=$host;dbname=$db;charset=utf8mb4", $user, $pass, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
        $version = (string) $pdo->query('SELECT VERSION()')->fetchColumn();
        $out[] = ['MySQL version', $version, version_compare(preg_replace('/-.*/', '', $version), '5.7', '>=') || stripos($version, 'mariadb') !== false ? 'ok' : 'fail'];
        $t = 'cpq_hosting_check_' . bin2hex(random_bytes(4));
        $pdo->exec("CREATE TABLE $t (id VARCHAR(64) NOT NULL PRIMARY KEY, body MEDIUMTEXT NOT NULL) DEFAULT CHARSET=utf8mb4");
        $text = str_repeat('ä€😀', 100000);
        $pdo->prepare("INSERT INTO $t VALUES (?, ?)")->execute(['a', $text]);
        $back = (string) $pdo->query("SELECT body FROM $t WHERE id = 'a'")->fetchColumn();
        $pdo->exec("DROP TABLE $t");
        $out[] = ['Create table, 900 KB utf8mb4 text, drop', $back === $text ? 'round-trips' : 'text changed on the way', $back === $text ? 'ok' : 'fail'];
        $engine = (string) ($pdo->query("SELECT @@default_storage_engine")->fetchColumn() ?: '?');
        $out[] = ['Default storage engine', $engine, strcasecmp($engine, 'InnoDB') === 0 ? 'ok' : 'warn'];
        $packet = (int) $pdo->query('SELECT @@max_allowed_packet')->fetchColumn();
        $out[] = ['max_allowed_packet', round($packet / 1048576, 1) . ' MB', $packet >= 4 << 20 ? 'ok' : 'warn'];
    } catch (Throwable $e) {
        $out[] = ['MySQL', $e->getMessage(), 'fail'];
    }
    return ['rows' => $out];
}

function mailCheck(string $to, string $from): array
{
    if (disabled('mail')) {
        return ['rows' => [['mail()', 'disabled on this hotel', 'fail']]];
    }
    if (!filter_var($to, FILTER_VALIDATE_EMAIL)) {
        return ['rows' => [['mail()', 'not an email address: ' . $to, 'fail']]];
    }
    $headers = $from !== '' ? "From: $from\r\n" : '';
    $ok = mail($to, 'CADrs CPQ hosting check', "If this arrived, the hotel's mail() works.\nSent " . date('c') . "\n", $headers . 'Content-Type: text/plain; charset=utf-8');
    return ['rows' => [['mail() to ' . $to, $ok ? 'accepted; check the inbox and the spam folder' : 'refused', $ok ? 'ok' : 'fail']]];
}

$rows = [];
$add = function (string $what, string $value, string $status) use (&$rows): void {
    $rows[] = [$what, $value, $status];
};

$add('PHP version', PHP_VERSION, version_compare(PHP_VERSION, MIN_PHP, '>=') ? (version_compare(PHP_VERSION, '8.2.0', '>=') ? 'ok' : 'warn') : 'fail');
$add('PHP SAPI / server', PHP_SAPI . ' / ' . ($_SERVER['SERVER_SOFTWARE'] ?? '?'), 'info');
foreach (['pdo_mysql' => 'fail', 'mbstring' => 'fail', 'json' => 'fail', 'zlib' => 'fail', 'zip' => 'warn', 'openssl' => 'info', 'gd' => 'info', 'curl' => 'info'] as $ext => $missing) {
    $add("Extension $ext", extension_loaded($ext) ? 'loaded' : 'missing', extension_loaded($ext) ? 'ok' : $missing);
}
$add('upload_max_filesize', (string) ini_get('upload_max_filesize'), bytes('upload_max_filesize') >= 8 << 20 ? 'ok' : 'warn');
$add('post_max_size', (string) ini_get('post_max_size'), bytes('post_max_size') >= 8 << 20 ? 'ok' : 'warn');
$add('memory_limit', (string) ini_get('memory_limit'), bytes('memory_limit') >= 128 << 20 ? 'ok' : 'warn');
$add('max_execution_time', ini_get('max_execution_time') . ' s', ((int) ini_get('max_execution_time') === 0 || (int) ini_get('max_execution_time') >= 30) ? 'ok' : 'warn');
$add('mail()', disabled('mail') ? 'disabled' : 'available', disabled('mail') ? 'fail' : 'ok');

$tmp = sys_get_temp_dir();
$add('Temp folder writable', $tmp, is_writable($tmp) ? 'ok' : 'fail');

$docRoot = rtrim((string) ($_SERVER['DOCUMENT_ROOT'] ?? ''), '/');
$above = dirname($docRoot !== '' ? $docRoot : __DIR__);
$probe = $above . '/cpq-hosting-check-' . bin2hex(random_bytes(3));
$canAbove = @mkdir($probe) && @file_put_contents("$probe/x", 'x') === 1;
@unlink("$probe/x");
@rmdir($probe);
$add('Folder outside the web root writable', $above, $canAbove ? 'ok' : 'warn');
$free = @disk_free_space(__DIR__);
$add('Free disk (as PHP sees it)', $free === false ? 'unknown' : round($free / 1073741824, 1) . ' GB', 'info');
$add('HTTPS', (($_SERVER['HTTPS'] ?? '') !== '' && ($_SERVER['HTTPS'] ?? '') !== 'off') || ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https' ? 'yes' : 'no', (($_SERVER['HTTPS'] ?? '') !== '' && ($_SERVER['HTTPS'] ?? '') !== 'off') || ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https' ? 'ok' : 'warn');

$node = 'not found';
if (!disabled('shell_exec')) {
    $v = trim((string) @shell_exec('node -v 2>/dev/null; command -v node 2>/dev/null'));
    $node = $v !== '' ? str_replace("\n", ' at ', $v) : 'not on PATH for PHP (the panel may still offer a Node app)';
} else {
    $node = 'shell_exec disabled, cannot look (check the control panel)';
}
$add('Node.js (not needed by the CPQ)', $node, 'info');

// A static .glb, to see the Content-Type and compression the server gives it.
$glb = __DIR__ . '/test.glb';
if (!is_file($glb)) {
    $data = '';
    for ($i = 0; $i < 20000; $i++) {
        $data .= pack('g3', sin($i) * 0.5, cos($i) * 0.5, $i / 20000);
    }
    @file_put_contents($glb, "glTF" . $data);
}
$add('Write a file in this folder', is_file($glb) ? 'test.glb ' . filesize($glb) . ' bytes' : 'cannot write', is_file($glb) ? 'ok' : 'warn');

$self = strtok((string) ($_SERVER['REQUEST_URI'] ?? ''), '?');
$base = rtrim(str_ends_with($self, '.php') ? dirname($self) : $self, '/');
?><!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex">
<title>CADrs CPQ hosting check</title>
<style>
body{font:15px/1.4 system-ui,sans-serif;max-width:1000px;margin:2em auto;padding:0 1em;color:#222}
table{border-collapse:collapse;width:100%;margin:.5em 0 1.5em}td,th{border-bottom:1px solid #ddd;padding:.35em .5em;text-align:left;vertical-align:top}
.ok{color:#176b2c}.warn{color:#9a6200}.fail{color:#b3261e;font-weight:600}.info{color:#555}
input{font:inherit;padding:.25em;margin:.15em .3em .15em 0}button{font:inherit;padding:.3em .8em}
textarea{width:100%;height:14em;font:12px monospace}
</style></head><body>
<h1>CADrs CPQ hosting check</h1>
<p>Delete this folder from the hotel when you are done: it shows details of the server.</p>

<h2>PHP</h2>
<table id="php"><tr><th>Check</th><th>Value</th><th>Result</th></tr>
<?php foreach ($rows as [$w, $v, $s]): ?>
<tr><td><?= htmlspecialchars($w) ?></td><td><?= htmlspecialchars($v) ?></td><td class="<?= $s ?>"><?= $s ?></td></tr>
<?php endforeach; ?>
</table>

<h2>Requests (run in your browser)</h2>
<table id="http"><tr><th>Check</th><th>Value</th><th>Result</th></tr></table>

<h2>MySQL</h2>
<p>Create an empty database and user in the hotel's control panel, then fill these in. A test table is created and dropped.</p>
<form id="mysql"><input name="host" value="localhost" placeholder="host"><input name="db" placeholder="database"><input name="user" placeholder="user"><input name="pass" type="password" placeholder="password"><button>Test MySQL</button></form>
<table id="mysqlOut"></table>

<h2>Email</h2>
<p>The From address should be on the hotel's own domain, or its mail server may drop it.</p>
<form id="mail"><input name="to" placeholder="your email" size="28"><input name="from" placeholder="quotes@yourdomain.fi" size="28"><button>Send test email</button></form>
<table id="mailOut"></table>

<h2>Report</h2>
<p>Copy this and paste it into the thread.</p>
<textarea id="report" readonly></textarea>

<script>
const KEY = <?= json_encode($given) ?>;
const BASE = <?= json_encode($base) ?>;
const tables = ['php', 'http', 'mysqlOut', 'mailOut'];

function row(table, what, value, status) {
  const tr = document.createElement('tr');
  for (const [t, c] of [[what, ''], [value, ''], [status, status]]) {
    const td = document.createElement('td'); td.textContent = t; if (c) td.className = c; tr.appendChild(td);
  }
  document.getElementById(table).appendChild(tr);
  report();
}

function report() {
  const lines = [];
  for (const id of tables) {
    for (const tr of document.querySelectorAll('#' + id + ' tr')) {
      const c = [...tr.children].map(td => td.textContent);
      if (tr.firstElementChild.tagName === 'TD') lines.push(c.join(' | '));
    }
  }
  document.getElementById('report').value = 'CADrs CPQ hosting check ' + new Date().toISOString() + '\n' + lines.join('\n');
}

async function sha256(buf) {
  const h = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function body(n) {
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i += 65536) crypto.getRandomValues(b.subarray(i, Math.min(n, i + 65536)));
  return b;
}

async function send(method, url, data, headers = {}) {
  const r = await fetch(url, { method, body: data, headers: { 'X-Check-Key': KEY, ...headers } });
  const text = await r.text();
  try { return { status: r.status, json: JSON.parse(text) }; } catch { return { status: r.status, text: text.slice(0, 200) }; }
}

async function run() {
  const api = BASE + '/api/echo';
  // Rewrite of /api/* to index.php, as the CPQ's .htaccess does.
  try {
    const r = await send('GET', api);
    row('http', 'mod_rewrite /api/* to PHP', r.json ? 'works' : 'HTTP ' + r.status + ' ' + (r.text || ''), r.json ? 'ok' : 'fail');
  } catch (e) { row('http', 'mod_rewrite /api/* to PHP', String(e), 'fail'); }

  for (const [label, size, method] of [['PUT 300 KB (one GLB)', 300 << 10, 'PUT'], ['PUT 5 MB', 5 << 20, 'PUT'], ['PUT 20 MB', 20 << 20, 'PUT'], ['POST 6 MB (quote with picture)', 6 << 20, 'POST']]) {
    const data = body(size);
    try {
      const r = await send(method, api, data, { 'Content-Type': 'application/octet-stream' });
      const good = r.json && r.json.method === method && r.json.bytes === size && r.json.sha256 === await sha256(data);
      row('http', label, r.json ? r.json.method + ' ' + r.json.bytes + ' bytes' + (good ? ', hash matches' : ', MISMATCH') : 'HTTP ' + r.status + ' ' + (r.text || ''), good ? 'ok' : (size > 5 << 20 ? 'warn' : 'fail'));
    } catch (e) { row('http', label, String(e), size > 5 << 20 ? 'warn' : 'fail'); }
  }

  try {
    const r = await send('GET', api, undefined, { 'Authorization': 'Bearer test-token-123', 'X-CPQ-Admin': '1' });
    const auth = r.json && r.json.authorization === 'Bearer test-token-123';
    row('http', 'Authorization header reaches PHP', auth ? 'yes' : JSON.stringify(r.json || r.text), auth ? 'ok' : 'fail');
    const x = r.json && r.json.xCpqAdmin === '1';
    row('http', 'X-CPQ-Admin header reaches PHP', x ? 'yes' : 'no', x ? 'ok' : 'fail');
  } catch (e) { row('http', 'Headers', String(e), 'fail'); }

  try {
    const r = await fetch(BASE + '/test.glb', { cache: 'no-store' });
    await r.arrayBuffer();
    const type = r.headers.get('content-type') || 'none';
    const enc = r.headers.get('content-encoding') || 'none';
    row('http', 'Static .glb Content-Type', type, r.ok ? 'info' : 'fail');
    row('http', 'Static .glb compression', enc, enc === 'none' ? 'warn' : 'ok');
  } catch (e) { row('http', 'Static .glb', String(e), 'fail'); }
}

for (const id of ['mysql', 'mail']) {
  document.getElementById(id).addEventListener('submit', async ev => {
    ev.preventDefault();
    const f = new FormData(ev.target); f.set('action', id); f.set('key', KEY);
    const out = document.getElementById(id + 'Out'); out.textContent = '';
    try {
      const r = await fetch(location.pathname, { method: 'POST', body: f });
      for (const [w, v, s] of (await r.json()).rows) row(id + 'Out', w, v, s);
    } catch (e) { row(id + 'Out', id, String(e), 'fail'); }
  });
}

report();
run();
</script>
</body></html>
