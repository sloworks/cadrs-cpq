<?php
declare(strict_types=1);

use Cpq\Http\App;
use Cpq\Infra\Db;
use Cpq\Infra\FileStore;
use Cpq\Infra\PackageService;
use Cpq\Infra\PackageSource;

// End to end on SQLite with the small sample package.
$pkg = sys_get_temp_dir() . '/cpq-test-pkg-' . getmypid();
$store = sys_get_temp_dir() . '/cpq-test-store-' . getmypid();
exec('python3 -I ' . escapeshellarg(__DIR__ . '/../tools/make-sample-package.py') . ' ' . escapeshellarg($pkg) . ' --small', $out, $code);
check($code === 0, 'sample package generated');

$db = Db::connect(['dsn' => 'sqlite::memory:']);
Db::install($db, __DIR__ . '/../db/schema.sql');
$config = ['adminTokenSha256' => hash('sha256', 'secret'), 'priceList' => 'default', 'defaultVatPercent' => 25.5, 'defaultLanguage' => 'en'];
$app = new App($db, $config, new PackageService($db, new FileStore($store)));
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

check($app->handle('POST', "/api/admin/packages/table-basic/$version/publish", [], $admin, '')->status === 422, 'cannot publish while uploading');
foreach ($again['needed'] as $path) {
    $last = $json($app->handle('PUT', "/api/admin/packages/table-basic/$version/files/$path", [], $admin, file_get_contents("$pkg/$path")));
}
check($last['status'] === 'ready' && $last['remaining'] === 0, 'version ready after all files');
check($app->handle('POST', "/api/admin/packages/table-basic/$version/publish", [], $admin, '')->status === 200, 'publish');

check($json($app->handle('POST', '/api/admin/packages', [], $admin, $manifest))['version'] === $version, 'the same manifest is the same version');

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
$r = $json($app->handle('POST', '/api/products/table-basic/check', [], [], json_encode(['values' => ['length' => 2200, 'width' => 900, 'top' => 'glass']])));
check(!$r['ok'] && $r['messages'] === ['Glass tops are made up to 1800 mm.'], 'rule message on the public API');

$file = $app->handle('GET', "/api/products/table-basic/files/$version/combinations/1800_900_740_oak/model.glb", [], [], '');
check($file->status === 200 && substr((string) file_get_contents($file->file), 0, 4) === 'glTF', 'GLB served');

$r = $app->handle('POST', '/api/products/table-basic/quotes', [], [], json_encode(['values' => ['length' => 1800, 'top' => 'oak'], 'quantity' => 2, 'name' => 'Test', 'email' => 'test@example.com']));
check($r->status === 201 && $json($r)['price']['net'] === 120800, 'quote stored with server price');
check($app->handle('POST', '/api/products/table-basic/quotes', [], [], json_encode(['values' => [], 'name' => 'X', 'email' => 'nope']))->status === 422, 'quote needs a valid email');

exec('rm -rf ' . escapeshellarg($pkg) . ' ' . escapeshellarg($store));
