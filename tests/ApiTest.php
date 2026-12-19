<?php
declare(strict_types=1);

use Cpq\Core\Money;
use Cpq\Http\App;
use Cpq\Infra\Db;
use Cpq\Infra\FileStore;
use Cpq\Infra\Mail;
use Cpq\Infra\Mailer;
use Cpq\Infra\PackageService;
use Cpq\Infra\PackageSource;

// End to end on SQLite with the small sample package.
$pkg = sys_get_temp_dir() . '/cpq-test-pkg-' . getmypid();
$store = sys_get_temp_dir() . '/cpq-test-store-' . getmypid();
exec('python3 -I ' . escapeshellarg(__DIR__ . '/../tools/make-sample-package.py') . ' ' . escapeshellarg($pkg) . ' --small', $out, $code);
check($code === 0, 'sample package generated');

$db = Db::connect(['dsn' => 'sqlite::memory:']);
Db::install($db, __DIR__ . '/../db/schema.sql');
$config = ['adminTokenSha256' => hash('sha256', 'secret'), 'priceList' => 'default', 'defaultVatPercent' => 25.5, 'defaultLanguage' => 'en', 'baseUrl' => 'https://shop.test'];
$mailer = new class implements Mailer {
    /** @var list<Mail> */
    public array $sent = [];
    public bool $fail = false;
    public function send(Mail $mail): void
    {
        if ($this->fail) {
            throw new RuntimeException('mail server down');
        }
        $this->sent[] = $mail;
    }
};
$files = new FileStore($store);
$app = new App($db, $config, new PackageService($db, $files), $files, $mailer);
$admin = ['authorization' => 'Bearer secret'];
$json = fn ($r) => json_decode($r->body, true);

check($app->handle('POST', '/api/admin/packages', [], [], '{}')->status === 401, 'admin needs token');
check($app->handle('POST', '/api/admin/packages', [], ['authorization' => 'Bearer wrong'], '{}')->status === 401, 'wrong token refused');

$manifest = (new PackageSource($pkg))->manifest();
$m = json_decode($manifest, true);
$r = $app->handle('POST', '/api/admin/packages', [], $admin, $manifest);
$start = $json($r);
$version = $start['version'];
check($r->status === 200 && $start['status'] === 'uploading' && count($start['needed']) === count($m['files']), 'start upload lists all files');

// Send half, then "resume": only the rest is asked for.
$half = array_slice($start['needed'], 0, 10);
foreach ($half as $path) {
    $app->handle('PUT', "/api/admin/packages/table-basic/$version/files/$path", [], $admin, file_get_contents("$pkg/$path"));
}
$again = $json($app->handle('POST', '/api/admin/packages', [], $admin, $manifest));
check(count($again['needed']) === count($m['files']) - 10, 'resume asks only for missing files');

$r = $app->handle('PUT', "/api/admin/packages/table-basic/$version/files/{$again['needed'][0]}", [], $admin, 'not the file');
check($r->status === 422, 'wrong bytes refused');

// A body too large for the hotel goes up in chunks, then the request names the upload.
$chunked = function (string $bytes, int $parts) use ($app, $admin, $json): string {
    $id = bin2hex(random_bytes(16));
    $size = (int) ceil(strlen($bytes) / $parts);
    for ($at = 0; $at < strlen($bytes); $at += $size) {
        $r = $app->handle('PUT', "/api/admin/uploads/$id", ['offset' => (string) $at], $admin, substr($bytes, $at, $size));
        check($r->status === 200 && $json($r)['received'] === min($at + $size, strlen($bytes)), "chunk at $at received");
    }
    return $id;
};
$id = $chunked($manifest, 3);
check(count($json($app->handle('POST', '/api/admin/packages', ['upload' => $id], $admin, ''))['needed']) === count($again['needed']), 'a chunked manifest starts the same upload');
check($app->handle('POST', '/api/admin/packages', ['upload' => $id], $admin, '')->status === 422, 'a used upload is gone');
$path = $again['needed'][0];
$bytes = file_get_contents("$pkg/$path");
$id = bin2hex(random_bytes(16));
check($app->handle('PUT', "/api/admin/uploads/$id", ['offset' => '3'], $admin, substr($bytes, 3))->status === 422, 'a chunk of an upload not started is refused');
$app->handle('PUT', "/api/admin/uploads/$id", ['offset' => '0'], $admin, substr($bytes, 0, 5));
$app->handle('PUT', "/api/admin/uploads/$id", ['offset' => '10'], $admin, substr($bytes, 10));
$app->handle('PUT', "/api/admin/uploads/$id", ['offset' => '5'], $admin, substr($bytes, 5, 5));
$r = $json($app->handle('PUT', "/api/admin/packages/table-basic/$version/files/$path", ['upload' => $id], $admin, ''));
check($r['remaining'] === count($again['needed']) - 1, 'chunks that arrive out of order make the file');
$again['needed'] = array_values(array_diff($again['needed'], [$path]));
$path = $again['needed'][0];
$bytes = file_get_contents("$pkg/$path");
check($app->handle('PUT', '/api/admin/uploads/NOT-HEX', ['offset' => '0'], $admin, 'x')->status !== 200, 'a bad upload id is refused');
$id = $chunked($bytes, 4);
$r = $json($app->handle('PUT', "/api/admin/packages/table-basic/$version/files/$path", ['upload' => $id], $admin, ''));
check($r['remaining'] === count($again['needed']) - 1, 'a file sent in chunks is stored');

check($app->handle('POST', "/api/admin/packages/table-basic/$version/publish", [], $admin, '')->status === 422, 'cannot publish while uploading');
foreach ($again['needed'] as $path) {
    $last = $json($app->handle('PUT', "/api/admin/packages/table-basic/$version/files/$path", [], $admin, file_get_contents("$pkg/$path")));
}
check($last['status'] === 'ready' && $last['remaining'] === 0, 'version ready after all files');
check($app->handle('POST', "/api/admin/packages/table-basic/$version/publish", [], $admin, '')->status === 200, 'publish');

// A database that changes characters in the stored manifest (latin1 turns U+FFFD into "?") keeps the version.
$db->prepare("UPDATE package_versions SET manifest_json = REPLACE(manifest_json, '\"name\":', '\"name\":\"?\",\"was\":') WHERE product_id = 'table-basic' AND version = ?")->execute([$version]);
$cfg = $json($app->handle('GET', '/api/products/table-basic', [], [], ''));
check(($cfg['product']['version'] ?? null) === $version, 'a manifest changed by the database keeps its stored version');

check($json($app->handle('POST', '/api/admin/packages', [], $admin, $manifest))['version'] === $version, 'the same manifest is the same version');
$pretty = $app->handle('POST', '/api/admin/packages', [], $admin, json_encode(json_decode($manifest), JSON_PRETTY_PRINT));
check($pretty->status === 200 && $json($pretty)['version'] === $version, 'the same manifest written another way is the same version');

// A changed manifest is a new version sharing all files: nothing to send.
$v2 = $m;
$v2['name'] = 'Table 2';
$s2 = $json($app->handle('POST', '/api/admin/packages', [], $admin, json_encode($v2)));
check($s2['version'] !== $version && $s2['needed'] === [] && $s2['status'] === 'ready', 'unchanged files are not sent again');

// Labels
$app->handle('PUT', '/api/admin/products/table-basic/labels', [], $admin, json_encode(['target' => 'input:length', 'language' => 'fi', 'text' => 'Pöydän pituus']));
$fi = $json($app->handle('GET', '/api/products/table-basic', ['lang' => 'fi'], [], ''));
check($fi['inputs'][0]['label'] === 'Pöydän pituus' && $fi['inputs'][1]['label'] === 'Leveys', 'admin label wins, package label otherwise');
check($fi['inputs'][3]['rows'][2]['label'] === 'Lasi', 'row labels from package');
check($app->handle('PUT', '/api/admin/products/table-basic/labels', [], $admin, json_encode(['language' => 'fi', 'labels' => ['product' => 'Ruokapöytä', 'row:top:glass' => 'Karkaistu lasi', 'input:nope' => 'x', 'bad target' => 'y']]))->status === 422
    && $json($app->handle('GET', '/api/products/table-basic', ['lang' => 'fi'], [], ''))['product']['name'] === 'Pöytä', 'a bad target saves none of the edits');
$app->handle('PUT', '/api/admin/products/table-basic/labels', [], $admin, json_encode(['language' => 'fi', 'labels' => ['product' => 'Ruokapöytä', 'row:top:glass' => 'Karkaistu lasi', 'input:gone' => 'Vanha']]));
$fi = $json($app->handle('GET', '/api/products/table-basic', ['lang' => 'fi'], [], ''));
check($fi['product']['name'] === 'Ruokapöytä' && $fi['inputs'][3]['rows'][2]['label'] === 'Karkaistu lasi', 'product name and choice edited');
$sheet = $json($app->handle('GET', '/api/admin/products/table-basic/labels', [], $admin, ''));
$byTarget = array_column($sheet['items'], null, 'target');
check($sheet['version'] === $version && in_array('fi', $sheet['languages'], true) && $byTarget['input:length']['edits']['fi'] === 'Pöydän pituus'
    && $byTarget['row:top:glass']['package']['fi'] === 'Lasi' && $sheet['orphans'] === [['target' => 'input:gone', 'edits' => ['fi' => 'Vanha']]], 'label sheet: package beside edits, orphans apart');

$app->handle('POST', "/api/admin/packages/table-basic/{$s2['version']}/publish", [], $admin, '');
$fi = $json($app->handle('GET', '/api/products/table-basic', ['lang' => 'fi'], [], ''));
check($fi['product']['version'] === $s2['version'] && $fi['inputs'][0]['label'] === 'Pöydän pituus' && $fi['product']['name'] === 'Ruokapöytä', 'label edits survive a new package version');
$app->handle('PUT', '/api/admin/products/table-basic/labels', [], $admin, json_encode(['target' => 'product', 'language' => 'fi', 'text' => '']));
check($json($app->handle('GET', '/api/products/table-basic', ['lang' => 'fi'], [], ''))['product']['name'] === 'Pöytä', 'an empty edit brings back the package label');
$app->handle('POST', "/api/admin/packages/table-basic/$version/publish", [], $admin, '');

// Prices
$app->handle('PUT', '/api/admin/price-lists/default', [], $admin, json_encode([
    'name' => 'Default', 'currency' => 'EUR',
    'lines' => [
        ['code' => 'BASE', 'amount' => 10000, 'unit' => 'fixed'],
        ['code' => 'TOP-OAK', 'amount' => 20000, 'unit' => 'm2'],
        ['code' => 'TOP-BIRCH', 'amount' => 15000, 'unit' => 'm2'],
        ['code' => 'TOP-GLASS', 'amount' => 30000, 'unit' => 'm2'],
        ['code' => 'LEG', 'amount' => 2500],
        ['code' => 'FRAME', 'amount' => 8000],
    ],
]));
$r = $json($app->handle('POST', '/api/products/table-basic/check', [], [], json_encode(['values' => ['length' => 1800, 'width' => 900, 'height' => 740, 'top' => 'oak']])));
// 100 + 1.62 × 200 = 324 + 4 × 25 + 80 = 604.00
check($r['ok'] && $r['price']['net'] === 60400 && $r['price']['currency'] === 'EUR', 'price preview');
check(str_ends_with($r['modelUrl'], '/combinations/1800_900_740_oak/model.glb') && $r['bom']['derived']['legs'] === 4
    && $r['bom']['bom'][0]['priceCode'] === 'TOP-OAK' && $r['bom']['partNumber'] === 'TBL-1800-900-740-OAK', 'model url and BOM from CADrs cells');
check(array_column($r['explode'], 'parts') === [['top'], ['frame']] && $r['explode'][0]['distance'] === 0.35
    && $r['explode'][1]['rotate']['angle'] === 0.5, "the combination's exploded view from its bom.json");
$r = $json($app->handle('POST', '/api/products/table-basic/check', [], [], json_encode(['values' => ['length' => 2200, 'width' => 900, 'top' => 'glass']])));
check(!$r['ok'] && $r['messages'] === ['Glass tops are made up to 1800 mm.'], 'rule message on the public API');

$file = $app->handle('GET', "/api/products/table-basic/files/$version/combinations/1800_900_740_oak/model.glb", [], [], '');
check($file->status === 200 && substr((string) file_get_contents($file->file), 0, 4) === 'glTF', 'GLB served');
$gz = $app->handle('GET', "/api/products/table-basic/files/$version/combinations/1800_900_740_oak/model.glb", [], ['accept-encoding' => 'gzip, br'], '');
check($gz->headers['Content-Encoding'] === 'gzip' && $gz->headers['Content-Type'] === 'model/gltf-binary'
    && gzdecode((string) file_get_contents($gz->file)) === file_get_contents($file->file), 'GLB served gzipped when asked');

$r = $app->handle('POST', '/api/products/table-basic/quotes', [], [], json_encode(['values' => ['length' => 1800, 'top' => 'oak'], 'quantity' => 2, 'name' => 'Test', 'email' => 'test@example.com']));
check($r->status === 201 && $json($r)['price']['net'] === 120800 && $json($r)['status'] === 'requested', 'quote stored with server price, held for the order handler by default');
check(count($mailer->sent) === 0, 'a held quote does not reach the customer');
check($app->handle('POST', '/api/products/table-basic/quotes', [], [], json_encode(['values' => [], 'name' => 'X', 'email' => 'nope']))->status === 422, 'quote needs a valid email');

// Admin sign-in
$me = $json($app->handle('GET', '/api/admin/me', [], [], ''));
check($me['needsSetup'] === true && $me['signedIn'] === false, 'no admin yet');
check($app->handle('POST', '/api/admin/setup', [], [], json_encode(['token' => 'guess', 'email' => 'a@shop.test', 'password' => 'long enough password']))->status === 401, 'setup needs the config token');
$r = $app->handle('POST', '/api/admin/setup', [], [], json_encode(['token' => hash('sha256', 'secret'), 'email' => 'a@shop.test', 'password' => 'long enough password']));
check($r->status === 401 && str_contains($json($r)['error'] ?? '', 'not its sha256'), 'setup names a typed hash');
$cmdApp = new App($db, ['adminTokenSha256' => "php -r 'echo hash(\"sha256\", \"secret\");'"] + $config, new PackageService($db, $files), $files, $mailer);
$r = $cmdApp->handle('POST', '/api/admin/setup', [], [], json_encode(['token' => 'secret', 'email' => 'a@shop.test', 'password' => 'long enough password']));
check($r->status === 500 && str_contains($json($r)['error'] ?? '', '64-character'), 'setup names a command pasted as adminTokenSha256');
check($app->handle('POST', '/api/admin/setup', [], [], json_encode(['token' => 'secret', 'email' => 'a@shop.test', 'password' => 'short']))->status === 422, 'short password refused');
$r = $app->handle('POST', '/api/admin/setup', [], [], json_encode(['token' => 'secret', 'email' => 'A@shop.test', 'password' => 'long enough password']));
preg_match('/^cpq_admin=([0-9a-f]+);.*HttpOnly; SameSite=Strict$/', $r->headers['Set-Cookie'] ?? '', $cm);
check($r->status === 200 && isset($cm[1]), 'first admin created and signed in');
check($app->handle('POST', '/api/admin/setup', [], [], json_encode(['token' => 'secret', 'email' => 'b@shop.test', 'password' => 'long enough password']))->status === 409, 'setup only once');
$session = ['cookie' => "theme=dark; cpq_admin={$cm[1]}"];
$write = $session + ['x-cpq-admin' => '1'];
check($json($app->handle('GET', '/api/admin/me', [], $session, ''))['email'] === 'a@shop.test', 'session cookie signs in');
$products = $json($app->handle('GET', '/api/admin/products', [], $session, ''));
check($products[0]['id'] === 'table-basic' && $products[0]['published'] === $version && count($products[0]['versions']) === 2, 'products with versions');
check($app->handle('PUT', '/api/admin/settings', [], $session, '{}')->status === 401, 'a write needs the X-CPQ-Admin header');
check($app->handle('POST', '/api/admin/login', [], [], json_encode(['email' => 'a@shop.test', 'password' => 'wrong password!']))->status === 401, 'wrong password');
for ($i = 0; $i < 5; $i++) {
    $app->handle('POST', '/api/admin/login', [], [], json_encode(['email' => 'a@shop.test', 'password' => 'wrong password!']));
}
check($app->handle('POST', '/api/admin/login', [], [], json_encode(['email' => 'a@shop.test', 'password' => 'long enough password']))->status === 401, 'locked after five wrong passwords');
$db->exec("UPDATE admin_users SET locked_until = NULL");
check($app->handle('POST', '/api/admin/login', [], [], json_encode(['email' => 'a@shop.test', 'password' => 'long enough password']))->status === 200, 'right password signs in');

// Commercial options, VAT and discounts
$list = $json($app->handle('GET', '/api/admin/price-lists/default', [], $session, ''));
$list['currency'] = 'SEK';
$list['lines'][] = ['code' => 'DELIVERY', 'label' => 'Delivery', 'amount' => 5000, 'unit' => 'fixed', 'vatPercent' => 24];
$list['discounts'] = [['label' => 'Large order', 'percent' => 10, 'minNet' => 100000]];
check($app->handle('PUT', '/api/admin/price-lists/default', [], $write, json_encode($list))->status === 200, 'price list saved from the admin page');
$dup = $list;
$dup['lines'][] = $list['lines'][0];
check($app->handle('PUT', '/api/admin/price-lists/default', [], $write, json_encode($dup))->status === 422, 'a code twice is refused');
check($json($app->handle('GET', '/api/admin/price-lists/default', [], $session, ''))['currency'] === 'SEK', 'a failed save leaves the list');
check($app->handle('PUT', '/api/admin/options', [], $write, json_encode([['code' => 'DELIVERY', 'label' => 'Delivery to your door'], ['code' => 'ASSEMBLY', 'label' => 'Assembly', 'productId' => 'other']]))->status === 200, 'options saved');
$pub = $json($app->handle('GET', '/api/products/table-basic', [], [], ''));
check($pub['currency'] === 'SEK' && $pub['options'] === [['code' => 'DELIVERY', 'label' => 'Delivery to your door', 'amount' => 5000, 'always' => false]], 'offered options: priced, for this product');
$r = $json($app->handle('POST', '/api/products/table-basic/check', [], [], json_encode(['values' => ['length' => 1800, 'top' => 'oak'], 'quantity' => 2, 'extras' => ['DELIVERY', 'BASE', 'ASSEMBLY']])));
// 2 × 604 + 2 × 50 = 1308; 10 % off = 130.80
check($r['extras'] === ['DELIVERY'] && $r['price']['net'] === 130800 && $r['price']['discount'] === 13080, 'only offered extras are priced; discount from the threshold');

// Always-included extras
$list['lines'][] = ['code' => 'SCREWS', 'label' => 'Screw set', 'amount' => 800, 'unit' => 'each', 'vatPercent' => 24];
$app->handle('PUT', '/api/admin/price-lists/default', [], $write, json_encode($list));
$opts = [['code' => 'DELIVERY', 'label' => 'Delivery to your door'], ['code' => 'SCREWS', 'label' => 'Screws', 'always' => true], ['code' => 'ASSEMBLY', 'label' => 'Assembly', 'productId' => 'other', 'always' => true]];
$app->handle('PUT', '/api/admin/options', [], $write, json_encode($opts));
check(array_column($json($app->handle('GET', '/api/admin/options', [], $session, '')), 'always', 'code') === ['DELIVERY' => false, 'SCREWS' => true, 'ASSEMBLY' => true], 'admin reads the always flag back');
check(array_column($json($app->handle('GET', '/api/products/table-basic', [], [], ''))['options'], 'always', 'code') === ['DELIVERY' => false, 'SCREWS' => true], 'the page sees which extras are always included, only for its product');
$r = $json($app->handle('POST', '/api/products/table-basic/check', [], [], json_encode(['values' => ['length' => 1800, 'top' => 'oak'], 'quantity' => 2, 'extras' => []])));
$screws = array_values(array_filter($r['price']['lines'], fn ($l) => $l['code'] === 'SCREWS'));
check($r['extras'] === ['SCREWS'] && count($screws) === 1 && $screws[0]['net'] === 1600, 'an always-included extra is priced without being chosen; the other product\'s is not');
$mailer->sent = [];
$r = $app->handle('POST', '/api/products/table-basic/quotes', [], [], json_encode(['values' => ['length' => 1800, 'top' => 'oak'], 'quantity' => 1, 'extras' => [], 'name' => 'A', 'email' => 'a@example.com']));
$sq = $json($r);
preg_match_all('#stream\n(.*?)\nendstream#s', $app->handle('GET', "/api/admin/quotes/{$sq['id']}/pdf", [], $admin, '')->body, $streams);
$pdfText = implode('', array_map(fn ($d) => (string) @gzuncompress($d), $streams[1]));
check($r->status === 201 && in_array('SCREWS', array_column($sq['price']['lines'], 'code'), true) && str_contains($pdfText, 'Screw set'), 'the quote and its PDF carry the always-included extra');
$db->prepare('DELETE FROM quotes WHERE id = ?')->execute([$sq['id']]);
$app->handle('PUT', '/api/admin/options', [], $write, json_encode([['code' => 'DELIVERY', 'label' => 'Delivery to your door'], ['code' => 'ASSEMBLY', 'label' => 'Assembly', 'productId' => 'other']]));

// Quote with picture, PDF and emails
// Room (docs/room.md)
check($json($app->handle('GET', '/api/products/table-basic', [], [], ''))['room'] === null, 'the room is off by default');
check($app->handle('PUT', '/api/admin/settings', [], $write, json_encode(['roomFloorColor' => 'red']))->status === 422, 'room colours are #rrggbb');
$app->handle('PUT', '/api/admin/settings', [], $write, json_encode(['roomEnabled' => true, 'roomWallColor' => '#ffffff']));
check($json($app->handle('GET', '/api/products/table-basic', [], [], ''))['room'] === ['floorColor' => '#d9d3c7', 'wallColor' => '#ffffff'], 'the room on, with its colours');
$app->handle('PUT', '/api/admin/settings', [], $write, json_encode(['roomEnabled' => false]));
$roomItem = ['product' => 'table-basic', 'values' => $m['combinations'][0]['values'], 'quantity' => 1];
$one = $json($app->handle('POST', '/api/products/table-basic/check', [], [], json_encode($roomItem)));
$r = $json($app->handle('POST', '/api/room/check', [], [], json_encode(['items' => [$roomItem, ['quantity' => 2] + $roomItem]])));
check($r['items'][0]['ok'] && $r['total']['gross'] === 3 * $one['price']['gross'] && $r['total']['currency'] === $one['price']['currency'], "the room's total adds up its products");
$r = $json($app->handle('POST', '/api/room/check', [], [], json_encode(['items' => [$roomItem, ['product' => 'nothing']]])));
check(!$r['items'][1]['ok'] && $r['total'] === null, 'an unknown product leaves the room without a total');
check($app->handle('POST', '/api/room/check', [], [], json_encode(['items' => array_fill(0, 51, $roomItem)]))->status === 422, 'at most 50 products in a room');
$layoutRoom = ['shape' => ['kind' => 'rectangle', 'width' => 5, 'length' => 6], 'outline' => [[0, 0], [5, 0], [5, 6], [0, 6]],
    'walls' => [['from' => 3, 'to' => 0, 'height' => 3]], 'floorColor' => '#111111', 'wallColor' => 'bad'];
$roomBody = ['room' => $layoutRoom, 'items' => [$roomItem + ['x' => 1.5, 'z' => 2, 'rotation' => 90], ['quantity' => 2, 'x' => 3.5, 'z' => 4, 'rotation' => 0] + $roomItem],
    'name' => 'Room Buyer', 'email' => 'room@shop.test', 'language' => 'en'];
check($app->handle('POST', '/api/room/quotes', [], [], json_encode(['room' => ['outline' => [[0, 0]]]] + $roomBody))->status === 422, 'a room quote needs a valid outline');
$r = $app->handle('POST', '/api/room/quotes', [], [], json_encode($roomBody));
$rq = $json($r);
check($r->status === 201 && $rq['price']['gross'] === 3 * $one['price']['gross'], "the room quote's total is its products'");
$row = $db->query("SELECT * FROM quotes WHERE id = '{$rq['id']}'")->fetch();
$layout = json_decode($row['room_json'], true);
check((int) $row['quantity'] === 1 && $row['product_name'] === 'Room, 3 products' && $layout['items'][1]['quantity'] === 2 && $layout['items'][0]['rotation'] == 90
    && $layout['room']['floorColor'] === '#111111' && $layout['room']['wallColor'] === '#efede8', 'the room quote keeps the layout');
check((int) $db->query("SELECT COUNT(*) FROM quote_items WHERE quote_id = '{$rq['id']}'")->fetchColumn() === 2, 'a row per product of the room');
$view = $json($app->handle('GET', "/api/quotes/{$rq['id']}", ['t' => $row['token']], [], ''));
check($view['room']['items'][0]['product'] === 'table-basic', 'the customer link gives the layout back');
check(str_starts_with($app->handle('GET', "/api/quotes/{$rq['id']}/pdf", ['t' => $row['token']], [], '')->body, '%PDF')
    || $app->handle('GET', "/api/quotes/{$rq['id']}/pdf", ['t' => $row['token']], [], '')->status === 200, "the room quote's PDF");

// Price lines hidden per product: totals only on the page, one row for the product in the PDF
$pdfOf = function (string $id) use ($app, $admin): string {
    preg_match_all('#stream\n(.*?)\nendstream#s', $app->handle('GET', "/api/admin/quotes/$id/pdf", [], $admin, '')->body, $st);
    return implode('', array_map(fn ($d) => (string) @gzuncompress($d), $st[1]));
};
check($json($app->handle('GET', '/api/products/table-basic', [], [], ''))['priceLines'] === true, 'price lines are shown by default');
check($app->handle('PUT', '/api/admin/products/nothing/price-lines', [], $write, json_encode(['shown' => false]))->status === 404, 'price lines of an unknown product');
check($app->handle('PUT', '/api/admin/products/table-basic/price-lines', [], $write, json_encode(['shown' => false]))->status === 200, 'price lines hidden');
check($json($app->handle('GET', '/api/admin/products', [], $session, ''))[0]['priceLines'] === false, 'the admin reads the setting back');
check($json($app->handle('GET', '/api/products/table-basic', [], [], ''))['priceLines'] === false, 'the page is told');
$hid = $json($app->handle('POST', '/api/products/table-basic/check', [], [], json_encode($roomItem)));
check($hid['price']['lines'] === [] && $hid['bom']['bom'] === [] && $hid['bom']['partNumber'] === $one['bom']['partNumber'] && $hid['price']['gross'] === $one['price']['gross'], 'the check gives the total without lines or parts list');
check($json($app->handle('POST', '/api/room/check', [], [], json_encode(['items' => [$roomItem]])))['items'][0]['price']['lines'] === [], 'the room check too');
$r = $app->handle('POST', '/api/products/table-basic/quotes', [], [], json_encode($roomItem + ['quantity' => 2, 'name' => 'B', 'email' => 'b@example.com']));
$hq = $json($r);
$stored = $json($app->handle('GET', "/api/admin/quotes/{$hq['id']}", [], $session, ''));
$lineLabel = $one['price']['lines'][1]['label'];
check($r->status === 201 && $hq['price']['lines'] === [] && count($stored['price']['lines']) === count($one['price']['lines'])
    && array_unique(array_column($stored['price']['lines'], 'group')) === [$stored['productName']], 'the quote keeps its lines for the order handler, grouped under the product');
$text = $pdfOf($hq['id']);
check(str_contains($text, "({$stored['productName']})") && !str_contains($text, "($lineLabel)"), 'the PDF prints the product as one row, not its lines');
$edit = ['quantity' => 3, 'lines' => $stored['price']['lines'], 'discount' => 0, 'missing' => [], 'validUntil' => $stored['validUntil'],
    'message' => '', 'customerName' => 'B', 'customerEmail' => 'b@example.com'];
$edited = $json($app->handle('PUT', "/api/admin/quotes/{$hq['id']}", [], $write, json_encode($edit)));
check(($edited['price']['lines'][0]['group'] ?? null) === $stored['productName'] && !str_contains($pdfOf($hq['id']), "($lineLabel)"), 'an edit keeps the lines grouped');
$rows = Cpq\Core\QuoteDocument::rows($edited['price']['lines'], 3);
check(count($rows) === 1 && $rows[0]['net'] === $edited['price']['net'] && $rows[0]['factor'] === 1.0, "the product's row sums its lines");
$r = $json($app->handle('POST', '/api/room/quotes', [], [], json_encode($roomBody)));
$rs = $json($app->handle('GET', "/api/admin/quotes/{$r['id']}", [], $session, ''));
$rows = Cpq\Core\QuoteDocument::rows($rs['price']['lines'], 1);
check($r['price']['lines'] === [] && count($rows) === 2 && $rows[1]['factor'] === 2.0 && $rows[0]['net'] + $rows[1]['net'] === $rs['price']['net'], "a room quote's hidden products are a row each, with their quantity");
$app->handle('PUT', '/api/admin/products/table-basic/price-lines', [], $write, json_encode(['shown' => true]));
check($json($app->handle('POST', '/api/products/table-basic/check', [], [], json_encode($roomItem)))['price']['lines'] !== [], 'shown again');
foreach ([$hq['id'], $r['id']] as $gone) {
    $db->prepare('DELETE FROM quotes WHERE id = ?')->execute([$gone]);
    $db->prepare('DELETE FROM quote_items WHERE quote_id = ?')->execute([$gone]);
}

check($app->handle('PUT', '/api/admin/settings', [], $write, json_encode(['orderHandlerEmail' => 'not an email']))->status === 422, 'settings check emails');
$app->handle('PUT', '/api/admin/settings', [], $write, json_encode(['sellerName' => 'Sloworks Oy', 'sellerAddress' => "Katu 1\n00100 Helsinki", 'orderHandlerEmail' => 'orders@shop.test', 'quoteValidDays' => '14', 'quoteTerms' => 'Delivery in 4 weeks.', 'sendQuotesAtOnce' => true]));
$img = imagecreatetruecolor(64, 48);
imagefill($img, 0, 0, imagecolorallocate($img, 200, 180, 150));
ob_start();
imagejpeg($img);
$jpeg = (string) ob_get_clean();
$mailer->sent = [];
$r = $app->handle('POST', '/api/products/table-basic/quotes', [], [], json_encode(['values' => ['length' => 1800, 'top' => 'oak'], 'quantity' => 2, 'extras' => ['DELIVERY'],
    'name' => 'Matti Meikäläinen', 'email' => 'matti@example.com', 'note' => 'Deliver on Friday', 'image' => 'data:image/jpeg;base64,' . base64_encode($jpeg)]));
$q = $json($r);
check($r->status === 201 && $q['status'] === 'sent' && $q['validUntil'] === gmdate('Y-m-d', time() + 14 * 86400), 'quote sent at once');
[$toCustomer, $toHandler] = $mailer->sent + [null, null];
check($toCustomer?->to === 'matti@example.com' && $toCustomer->replyTo === 'orders@shop.test' && str_starts_with($toCustomer->attachments[0]['data'], '%PDF-1.4'), 'customer gets the PDF');
check($toHandler?->to === 'orders@shop.test' && str_contains($toHandler->text, 'Deliver on Friday') && $toHandler->replyTo === 'matti@example.com', 'order handler gets the PDF and the note');
$pdf = $toCustomer->attachments[0]['data'];
check(str_contains($pdf, '/Subtype /Image /Width 64 /Height 48') && str_contains($pdf, '/URI (https://shop.test/quote.html?id=' . $q['id']), 'PDF has the 3D picture and the accept link');
preg_match('#https://shop\.test/quote\.html\?id=(\w+)&t=(\w+)#', $toCustomer->text, $lm);
check(($lm[1] ?? '') === $q['id'], 'accept link in the email');
$t = $lm[2] ?? '';

check($app->handle('GET', "/api/quotes/{$q['id']}", ['t' => 'wrong'], [], '')->status === 404, 'a wrong secret sees nothing');
$view = $json($app->handle('GET', "/api/quotes/{$q['id']}", ['t' => $t], [], ''));
check($view['status'] === 'sent' && $view['gross'] === $q['price']['gross'] && $view['currency'] === 'SEK', 'customer sees the quote');
check($app->handle('GET', "/api/quotes/{$q['id']}/pdf", ['t' => $t], [], '')->body === $pdf, 'customer downloads the same PDF');
check($app->handle('POST', "/api/quotes/{$q['id']}/accept", [], [], json_encode(['t' => 'wrong']))->status === 422, 'accept needs the secret');
$mailer->sent = [];
$a = $json($app->handle('POST', "/api/quotes/{$q['id']}/accept", [], [], json_encode(['t' => $t])));
check($a['status'] === 'accepted' && count($mailer->sent) === 1 && str_starts_with($mailer->sent[0]->subject, 'Accepted quote'), 'accepted, order handler told');
check($json($app->handle('POST', "/api/quotes/{$q['id']}/accept", [], [], json_encode(['t' => $t])))['status'] === 'accepted' && count($mailer->sent) === 1, 'accepting twice changes nothing');

// Order handler checks first; mail failures
$app->handle('PUT', '/api/admin/settings', [], $write, json_encode(['sendQuotesAtOnce' => false]));
$mailer->sent = [];
$q2 = $json($app->handle('POST', '/api/products/table-basic/quotes', [], [], json_encode(['values' => [], 'name' => 'B', 'email' => 'b@example.com'])));
check($q2['status'] === 'requested' && count($mailer->sent) === 1 && $mailer->sent[0]->to === 'orders@shop.test', 'held for the order handler');
$mailer->fail = true;
check($app->handle('POST', "/api/admin/quotes/{$q2['id']}/send", [], $write, '')->status === 502, 'a failed email is reported');
$mailer->fail = false;
check($app->handle('POST', "/api/admin/quotes/{$q2['id']}/send", [], $write, '')->status === 200 && end($mailer->sent)->to === 'b@example.com', 'order handler sends it');
$quotes = $json($app->handle('GET', '/api/admin/quotes', [], $session, ''));
$statuses = array_column($quotes, 'status', 'id');
check(count($quotes) === 4 && $statuses[$q['id']] === 'accepted' && $statuses[$q2['id']] === 'sent', 'admin lists quotes');
check(str_starts_with($app->handle('GET', "/api/admin/quotes/{$q2['id']}/pdf", [], $session, '')->body, '%PDF'), 'admin downloads the PDF');
$db->prepare('UPDATE quotes SET valid_until = ? WHERE id = ?')->execute(['2020-01-01', $q2['id']]);
preg_match('#t=(\w+)#', end($mailer->sent)->text, $lm2);
check($app->handle('POST', "/api/quotes/{$q2['id']}/accept", [], [], json_encode(['t' => $lm2[1]]))->status === 422, 'an expired quote cannot be accepted');

// Held quotes: a priced product quote and a room quote, in both languages, created and accepted, mail only the order handler.
$app->handle('PUT', '/api/admin/settings', [], $write, json_encode(['sendQuotesAtOnce' => false]));
$mailer->sent = [];
$held = [];
foreach (['en', 'fi'] as $l) {
    $held[] = $json($app->handle('POST', '/api/products/table-basic/quotes', ['lang' => $l], [], json_encode(['values' => ['length' => 1800, 'top' => 'oak'], 'name' => 'H', 'email' => "held-$l@example.com", 'language' => $l])));
    $held[] = $json($app->handle('POST', '/api/room/quotes', [], [], json_encode(['email' => "room-$l@example.com", 'language' => $l] + $roomBody)));
}
foreach ($held as $h) {
    $tok = $db->query("SELECT token FROM quotes WHERE id = '{$h['id']}'")->fetchColumn();
    $app->handle('POST', "/api/quotes/{$h['id']}/accept", [], [], json_encode(['t' => $tok]));
}
check(array_column($held, 'status') === ['requested', 'requested', 'requested', 'requested'] && count($mailer->sent) === 8
    && array_unique(array_map(fn ($m) => $m->to, $mailer->sent)) === ['orders@shop.test'], 'held quotes and their acceptance mail only the order handler');

// Order handler edits a quote before it goes out
$app->handle('PUT', '/api/admin/settings', [], $write, json_encode(['sendQuotesAtOnce' => true]));
$mailer->sent = [];
$q3 = $json($app->handle('POST', '/api/products/table-basic/quotes', [], [], json_encode(['values' => ['length' => 1800, 'top' => 'oak'], 'name' => 'C', 'email' => 'c@exmaple.com',
    'image' => 'data:image/jpeg;base64,' . base64_encode($jpeg)])));
preg_match('#t=(\w+)#', $mailer->sent[0]->text, $lm3);
$e = $json($app->handle('GET', "/api/admin/quotes/{$q3['id']}", [], $session, ''));
check($e['status'] === 'sent' && $e['quantity'] === 1 && count($e['price']['lines']) === 4 && $e['options'][0][0] === 'Length', 'admin reads the quote to edit');
$edit = ['customerName' => 'C', 'customerEmail' => 'c@example.com', 'quantity' => 2, 'validUntil' => gmdate('Y-m-d', time() + 30 * 86400), 'message' => 'Oiled top included.',
    'discount' => 1000, 'missing' => [], 'lines' => array_merge($e['price']['lines'], [['code' => '', 'label' => 'Delivery to Espoo', 'unit' => 'order', 'factor' => 1, 'unitAmount' => 4000, 'vatPercent' => 25.5]])];
$edit['lines'][1]['unitAmount'] = 18000;
check($app->handle('PUT', "/api/admin/quotes/{$q3['id']}", [], $session, json_encode($edit))->status === 401, 'an edit needs the X-CPQ-Admin header');
$bad = $edit;
$bad['lines'][0]['vatPercent'] = 120;
$r = $app->handle('PUT', "/api/admin/quotes/{$q3['id']}", [], $write, json_encode($bad));
check($r->status === 422 && str_contains($json($r)['error'], 'Line 1'), 'a wrong line is named');
$mailer->sent = [];
$r = $app->handle('PUT', "/api/admin/quotes/{$q3['id']}", [], $write, json_encode($edit));
$e2 = $json($r);
// Lines × 2 (604 SEK + 1.62 m² × 20 SEK less on the oak = 571.60) + 40 delivery once = 1183.20, less 10.00 discount
check($r->status === 200 && $e2['price']['net'] === 118320 && $e2['price']['discount'] === 1000 && $e2['price']['gross'] === 118320 - 1000 + (int) round((118320 - 1000) * 0.255),
    'edited lines, quantity, a once-per-order line and a discount are priced');
check($e2['status'] === 'requested' && $e2['customerEmail'] === 'c@example.com' && $e2['editedBy'] === 'a@shop.test' && $mailer->sent === [], 'an edited quote waits to be sent again, nothing emailed');
check($app->handle('GET', "/api/quotes/{$q3['id']}", ['t' => $lm3[1]], [], '')->status === 404, 'the old accept link stops working after an edit');
$pdf3 = $app->handle('GET', "/api/admin/quotes/{$q3['id']}/pdf", [], $session, '')->body;
preg_match_all('#/FlateDecode >>\nstream\n(.*?)\nendstream#s', $pdf3, $streams);
$text3 = implode('', array_map(fn ($z) => (string) @gzuncompress($z), $streams[1]));
check(str_contains($pdf3, '/Subtype /Image /Width 64') && str_contains($text3, '(Oiled top included.) Tj') && str_contains($text3, '(Delivery to Espoo) Tj'), 'the PDF is printed again with the picture, message and new line');
$app->handle('POST', "/api/admin/quotes/{$q3['id']}/send", [], $write, '');
$sent3 = end($mailer->sent);
preg_match('#t=(\w+)#', $sent3->text, $lm3);
check($sent3->to === 'c@example.com' && str_contains($sent3->text, 'Oiled top included.') && str_contains($sent3->text, Money::format($e2['price']['gross'], 'SEK')), 'the edited quote is emailed with the message and new total');
check($json($app->handle('POST', "/api/quotes/{$q3['id']}/accept", [], [], json_encode(['t' => $lm3[1]])))['status'] === 'accepted', 'the new link accepts');
check($app->handle('PUT', "/api/admin/quotes/{$q3['id']}", [], $write, json_encode($edit))->status === 422, 'an accepted quote cannot be edited');
$past = $edit;
$past['validUntil'] = '2020-01-01';
check($app->handle('PUT', "/api/admin/quotes/{$q2['id']}", [], $write, json_encode($past))->status === 422, 'valid until cannot be in the past');

// A Finnish customer gets a Finnish PDF and email; the order handler's language is a setting
check($app->handle('PUT', '/api/admin/settings', [], $write, json_encode(['orderHandlerLanguage' => 'sv']))->status === 422, 'order handler language is en or fi');
$app->handle('PUT', '/api/admin/settings', [], $write, json_encode(['orderHandlerLanguage' => 'fi', 'quoteTermsFi' => 'Toimitus 4 viikossa.', 'sellerVatId' => '1234567-8']));
$mailer->sent = [];
$q4 = $json($app->handle('POST', '/api/products/table-basic/quotes', [], [], json_encode(['values' => ['length' => 1800, 'top' => 'oak'], 'quantity' => 2, 'name' => 'Maija', 'email' => 'maija@example.com',
    'note' => 'Toimitus perjantaina', 'language' => 'fi-FI'])));
[$fiCustomer, $fiHandler] = $mailer->sent + [null, null];
$fiPdf = $fiCustomer?->attachments[0]['data'] ?? '';
preg_match_all('#/FlateDecode >>\nstream\n(.*?)\nendstream#s', $fiPdf, $streams);
$text4 = implode('', array_map(fn ($z) => (string) @gzuncompress($z), $streams[1]));
$win = fn (string $s) => '(' . iconv('UTF-8', 'Windows-1252', $s) . ') Tj';
$fiTotal = number_format($q4['price']['gross'] / 100, 2, ',', ' ') . ' SEK';
check($fiCustomer?->subject === "Tarjouksesi {$q4['id']}: Pöytä" && str_contains($fiCustomer->text, "Hei Maija,") && str_contains($fiCustomer->text, "$fiTotal sis. ALV")
    && str_contains($fiCustomer->text, 'voimassa ' . date('j.n.Y', strtotime($q4['validUntil'])) . ' asti') && $fiCustomer->attachments[0]['name'] === "tarjous-{$q4['id']}.pdf", 'Finnish customer email');
check(str_contains($text4, $win('Tarjous')) && str_contains($text4, $win('Päiväys')) && str_contains($text4, $win('Y-tunnus 1234567-8')) && str_contains($text4, $win('Pöydän pituus'))
    && str_contains($text4, $win('À-hinta')) && str_contains($text4, $win('Toimitus 4 viikossa.')) && str_contains($text4, $win($fiTotal)) && !str_contains($text4, '(Unit price) Tj'), 'Finnish PDF: words, labels, terms and money');
check($fiHandler?->to === 'orders@shop.test' && str_starts_with($fiHandler->subject, "Uusi tarjous {$q4['id']}: 2 × Pöytä, Maija") && str_contains($fiHandler->text, "Tarjous: {$q4['id']} (suomi)")
    && str_contains($fiHandler->text, "Asiakkaan viesti:\nToimitus perjantaina"), 'Finnish order handler email');
$app->handle('PUT', '/api/admin/settings', [], $write, json_encode(['orderHandlerLanguage' => 'en']));
preg_match('#t=(\w+)#', $fiCustomer?->text ?? '', $lm4);
check($json($app->handle('GET', "/api/quotes/{$q4['id']}", ['t' => $lm4[1] ?? ''], [], ''))['language'] === 'fi', 'the accept page knows the language');
$mailer->sent = [];
$app->handle('POST', "/api/quotes/{$q4['id']}/accept", [], [], json_encode(['t' => $lm4[1] ?? '']));
check(str_starts_with($mailer->sent[0]->subject ?? '', 'Accepted quote') && str_contains($mailer->sent[0]->text, '(Finnish)'), 'order handler email in English names the quote language');

// Deleting versions: $version is published and quoted, $s2['version'] shares all its files.
$del = fn (string $v) => $app->handle('POST', "/api/admin/packages/table-basic/$v/delete", [], $admin, '');
check($del($version)->status === 409, 'the published version cannot be deleted');
$app->handle('POST', "/api/admin/packages/table-basic/{$s2['version']}/publish", [], $admin, '');
$r = $del($version);
check($r->status === 409 && str_contains($json($r)['error'], 'quotes refer'), 'a version that quotes refer to cannot be deleted');
$app->handle('POST', "/api/admin/packages/table-basic/$version/publish", [], $admin, '');
$v3 = $m;
$v3['name'] = 'Table 3';
$only = $v3['files'][0]['path'];
$onlyBytes = 'bytes only version 3 has';
$v3['files'][0]['sha256'] = hash('sha256', $onlyBytes);
$v3['files'][0]['size'] = strlen($onlyBytes);
$s3 = $json($app->handle('POST', '/api/admin/packages', [], $admin, json_encode($v3)));
check($s3['needed'] === [$only], 'version 3 needs only its own file');
$app->handle('PUT', "/api/admin/packages/table-basic/{$s3['version']}/files/$only", [], $admin, $onlyBytes);
$app->handle('GET', "/api/products/table-basic/files/{$s3['version']}/$only", [], ['accept-encoding' => 'gzip'], '');
$onlyFile = $files->path($v3['files'][0]['sha256']);
$shared = $files->path($m['files'][1]['sha256']);
check(is_file($onlyFile) && is_file("$onlyFile.gz"), 'version 3 file and its gzip copy stored');
$byVersion = array_column($json($app->handle('GET', '/api/admin/products', [], $admin, ''))[0]['versions'], null, 'version');
check($byVersion[$version]['quotes'] > 0 && $byVersion[$s3['version']]['quotes'] === 0, 'products list counts quotes per version');
$r = $del($s3['version']);
check($r->status === 200 && $json($r)['removedFiles'] === 1 && !is_file($onlyFile) && !is_file("$onlyFile.gz") && is_file($shared), 'deleting removes only the files no other version uses');
check($db->query("SELECT COUNT(*) FROM blobs WHERE sha256 = '{$v3['files'][0]['sha256']}'")->fetchColumn() == 0, 'its blob row goes too');
$r = $del($s2['version']);
check($r->status === 200 && $json($r)['removedFiles'] === 0 && is_file($shared), 'a version sharing every file removes none');
check($del($s2['version'])->status === 404, 'deleting again finds nothing');
check($app->handle('POST', "/api/admin/packages/table-basic/{$s2['version']}/publish", [], $admin, '')->status === 422, 'a deleted version cannot be published');
check($app->handle('POST', "/api/admin/packages/table-basic/$version/delete", [], [], '')->status === 401, 'deleting needs admin');
$view = $json($app->handle('GET', '/api/products/table-basic', [], [], ''));
check($view['product']['version'] === $version, 'the published version still serves');

// Languages: messages follow ?lang= or Accept-Language; price lines and extras have labels per language
$bad = json_encode(['values' => [], 'name' => 'X', 'email' => 'nope']);
check(($json($app->handle('POST', '/api/products/table-basic/quotes', [], ['accept-language' => 'fi-FI,fi;q=0.9,en;q=0.8'], $bad))['error'] ?? '') === 'Anna nimesi ja toimiva sähköpostiosoite.', 'a refusal in the page\'s language');
check(($json($app->handle('POST', '/api/products/table-basic/quotes', ['lang' => 'en'], ['accept-language' => 'fi'], $bad))['error'] ?? '') === 'Enter your name and a valid email address.', '?lang= wins over the header');
check(($json($app->handle('GET', '/api/products/nope', [], ['accept-language' => 'sv-SE, fi;q=0.5'], ''))['error'] ?? '') === 'Tällä tunnuksella ei ole julkaistua tuotetta.', 'the first supported language of the header');
$r = $json($app->handle('POST', '/api/products/table-basic/check', ['lang' => 'fi'], [], json_encode(['values' => ['length' => 3000]])));
check($r['messages'] === ['Pöydän pituus: 3000 mm ei ole sallittu arvo (sallitut: 1200 mm, 1800 mm, 2200 mm).'], 'a limit in Finnish, with the admin\'s Finnish label');
$r = $json($app->handle('POST', '/api/products/table-basic/check', ['lang' => 'fi'], [], json_encode(['values' => ['length' => 2200, 'width' => 900, 'top' => 'glass']])));
check($r['messages'] === ['Lasikansia tehdään 1800 mm asti.'], 'a rule\'s own message in Finnish');
check(str_contains($json($app->handle('PUT', '/api/admin/quotes/NOPE', [], ['accept-language' => 'fi'] + $admin, '{}'))['error'] ?? '', 'Tarjousta ei löydy'), 'an admin refusal in Finnish');

$list = $json($app->handle('GET', '/api/admin/price-lists/default', [], $admin, ''));
foreach ($list['lines'] as &$line) {
    if ($line['code'] === 'BASE') {
        $line['labels'] = ['en' => 'Frame and assembly', 'fi' => 'Runko ja kokoonpano'];
    }
    if ($line['code'] === 'DELIVERY') {
        $line['labels'] = ['en' => 'Delivery to your door', 'fi' => 'Kotiinkuljetus'];
    }
}
unset($line);
check($app->handle('PUT', '/api/admin/price-lists/default', [], $admin, json_encode($list))->status === 200, 'price list saved with labels per language');
$back = array_column($json($app->handle('GET', '/api/admin/price-lists/default', [], $admin, ''))['lines'], null, 'code');
check($back['BASE']['labels'] === ['en' => 'Frame and assembly', 'fi' => 'Runko ja kokoonpano'] && $back['BASE']['label'] === 'Frame and assembly', 'labels read back; label is the default language\'s');
$lineLabel = fn (string $lang) => array_column($json($app->handle('POST', '/api/products/table-basic/check', ['lang' => $lang], [], json_encode(['values' => ['length' => 1800, 'top' => 'oak']])))['price']['lines'], 'label', 'code')['BASE'] ?? null;
check($lineLabel('fi') === 'Runko ja kokoonpano' && $lineLabel('en') === 'Frame and assembly', 'the price preview names lines in the page\'s language');
$app->handle('PUT', '/api/admin/options', [], $admin, json_encode([['code' => 'DELIVERY', 'labels' => ['en' => 'Delivery', 'fi' => 'Toimitus']], ['code' => 'SCREWS', 'label' => 'Screws', 'always' => true]]));
$opt = fn (string $lang) => array_column($json($app->handle('GET', '/api/products/table-basic', ['lang' => $lang], [], ''))['options'], 'label', 'code');
check($opt('fi') === ['DELIVERY' => 'Toimitus', 'SCREWS' => 'Screws'] && $opt('en') === ['DELIVERY' => 'Delivery', 'SCREWS' => 'Screws'], 'extras in the page\'s language; one label only serves every language');
check(array_column($json($app->handle('GET', '/api/admin/options', [], $admin, '')), 'labels', 'code')['DELIVERY'] === ['en' => 'Delivery', 'fi' => 'Toimitus'], 'admin reads extras\' labels per language');
check($app->handle('PUT', '/api/admin/options', [], $admin, json_encode([['code' => 'X', 'labels' => ['Finnish' => 'x']]]))->status === 422, 'a label language must be a code');
$q5 = $json($app->handle('POST', '/api/products/table-basic/quotes', [], [], json_encode(['values' => ['length' => 1800, 'top' => 'oak'], 'extras' => ['DELIVERY'], 'name' => 'Matti', 'email' => 'matti@example.com', 'language' => 'fi'])));
$lines5 = array_column($json($app->handle('GET', "/api/admin/quotes/{$q5['id']}", [], $admin, ''))['price']['lines'], 'label', 'code');
check($lines5['BASE'] === 'Runko ja kokoonpano' && $lines5['DELIVERY'] === 'Kotiinkuljetus', 'a Finnish quote keeps Finnish line labels, an extra\'s from its price line');
check(str_contains($app->handle('GET', "/api/admin/quotes/{$q5['id']}/pdf", [], $admin, '')->headers['Content-Disposition'], "tarjous-{$q5['id']}.pdf"), 'the PDF is named in the quote\'s language');
$me = $json($app->handle('GET', '/api/admin/me', [], [], ''));
check($me['languages'] === ['en', 'fi'] && $me['defaultLanguage'] === 'en', 'the admin page learns the languages');

check($app->handle('POST', '/api/admin/logout', [], $session, '')->status === 200 && $app->handle('GET', '/api/admin/products', [], $session, '')->status === 401, 'sign out ends the session');

exec('rm -rf ' . escapeshellarg($pkg) . ' ' . escapeshellarg($store));
