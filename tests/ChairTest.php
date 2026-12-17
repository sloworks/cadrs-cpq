<?php
declare(strict_types=1);

use Cpq\Http\App;
use Cpq\Infra\Db;
use Cpq\Infra\FileStore;
use Cpq\Infra\Mail;
use Cpq\Infra\Mailer;
use Cpq\Infra\PackageService;
use Cpq\Infra\PackageSource;

// The sample chair package imports, its colour rules refuse, and its BOM prices per m².
$chair = sys_get_temp_dir() . '/cpq-chair-' . getmypid();
$chairStore = sys_get_temp_dir() . '/cpq-chair-store-' . getmypid();
exec('python3 -I ' . escapeshellarg(__DIR__ . '/../tools/make-sample-chair.py') . ' ' . escapeshellarg($chair), $out, $code);
check($code === 0, 'chair: package generated');

$chairDb = Db::connect(['dsn' => 'sqlite::memory:']);
Db::install($chairDb, __DIR__ . '/../db/schema.sql');
$chairFiles = new FileStore($chairStore);
$chairApp = new App($chairDb, ['adminTokenSha256' => hash('sha256', 'secret'), 'priceList' => 'default', 'defaultVatPercent' => 25.5, 'defaultLanguage' => 'en', 'baseUrl' => 'https://shop.test'],
    new PackageService($chairDb, $chairFiles), $chairFiles, new class implements Mailer {
        public function send(Mail $mail): void
        {
        }
    });
$auth = ['authorization' => 'Bearer secret'];
$body = fn ($r) => json_decode($r->body, true);

$src = new PackageSource($chair);
$start = $body($chairApp->handle('POST', '/api/admin/packages', [], $auth, $src->manifest()));
check(($start['status'] ?? null) === 'uploading' && count($start['needed']) === 217, 'chair: manifest accepted, 108 models + 108 BOMs + drawing needed');
foreach ($start['needed'] ?? [] as $path) {
    $last = $body($chairApp->handle('PUT', "/api/admin/packages/chair-basic/{$start['version']}/files/$path", [], $auth, $src->read($path)));
}
check(($last['status'] ?? null) === 'ready', 'chair: all files stored');
check($chairApp->handle('POST', "/api/admin/packages/chair-basic/{$start['version']}/publish", [], $auth, '')->status === 200, 'chair: published');

$chairApp->handle('PUT', '/api/admin/price-lists/default', [], $auth, json_encode(['name' => 'Default', 'currency' => 'EUR', 'lines' => [
    ['code' => 'BASE', 'amount' => 5000, 'unit' => 'fixed'],
    ['code' => 'SEAT-FABRIC', 'amount' => 12000, 'unit' => 'm2'],
    ['code' => 'BACK-FABRIC', 'amount' => 12000, 'unit' => 'm2'],
    ['code' => 'SEAT-LEATHER', 'amount' => 30000, 'unit' => 'm2'],
    ['code' => 'BACK-LEATHER', 'amount' => 30000, 'unit' => 'm2'],
    ['code' => 'LEG-CHAIR', 'amount' => 1500],
    ['code' => 'FRAME-CHAIR', 'amount' => 4000],
    ['code' => 'ARMREST', 'amount' => 3500],
]]));
$check = fn (array $v) => $body($chairApp->handle('POST', '/api/products/chair-basic/check', [], [], json_encode(['values' => $v])));

$r = $check(['seatWidth' => 480, 'seatHeight' => 450, 'upholstery' => 'fabric', 'colour' => 'grey', 'armrests' => false]);
// 50 + (0.2208 + 0.136) m² × 120 + 4 × 15 + 40 = 192.82
check($r['ok'] && $r['price']['net'] === 19282 && $r['bom']['partNumber'] === 'CHR-480-450-FABRIC-GREY', 'chair: fabric priced per m²');
$r = $check(['seatWidth' => 520, 'seatHeight' => 480, 'upholstery' => 'leather', 'colour' => 'cognac', 'armrests' => true]);
check($r['ok'] && str_ends_with($r['modelUrl'], '/combinations/520_480_leather_cognac_1/model.glb') && in_array('ARMREST', array_column($r['bom']['bom'], 'priceCode'), true), 'chair: leather with armrests');
$r = $check(['seatWidth' => 480, 'seatHeight' => 450, 'upholstery' => 'leather', 'colour' => 'grey', 'armrests' => false]);
check(!$r['ok'] && $r['messages'] === ['Leather comes in black and cognac.'], 'chair: leather colour rule');

// Table beside the chair: both listed, each with its own BASE and its own codes on the price page.
$tablePkg = sys_get_temp_dir() . '/cpq-chair-table-' . getmypid();
exec('python3 -I ' . escapeshellarg(__DIR__ . '/../tools/make-sample-package.py') . ' ' . escapeshellarg($tablePkg) . ' --small', $out, $code);
$tsrc = new PackageSource($tablePkg);
$t = $body($chairApp->handle('POST', '/api/admin/packages', [], $auth, $tsrc->manifest()));
foreach ($t['needed'] as $path) {
    $chairApp->handle('PUT', "/api/admin/packages/table-basic/{$t['version']}/files/$path", [], $auth, $tsrc->read($path));
}
$chairApp->handle('POST', "/api/admin/packages/table-basic/{$t['version']}/publish", [], $auth, '');
$listed = $body($chairApp->handle('GET', '/api/products', ['lang' => 'fi'], [], ''))['products'];
check($listed === [['id' => 'chair-basic', 'name' => 'Tuoli'], ['id' => 'table-basic', 'name' => 'Pöytä']], 'chair: both products listed in the page language');

$list = $body($chairApp->handle('GET', '/api/admin/price-lists/default', [], $auth, ''));
$codes = array_column($list['products'], 'codes', 'id');
sort($codes['chair-basic']);
check($codes['chair-basic'] === ['ARMREST', 'BACK-FABRIC', 'BACK-LEATHER', 'FRAME-CHAIR', 'LEG-CHAIR', 'SEAT-FABRIC', 'SEAT-LEATHER']
    && in_array('TOP-GLASS', $codes['table-basic'], true), 'chair: price page lists each product\'s codes');

unset($list['products'], $list['canEditList']);
$list['lines'][] = ['productId' => 'chair-basic', 'code' => 'BASE', 'amount' => 2000, 'unit' => 'fixed'];
$list['lines'][] = ['productId' => 'table-basic', 'code' => 'LEG-CHAIR', 'amount' => 1, 'unit' => 'each'];
check($chairApp->handle('PUT', '/api/admin/price-lists/default', [], $auth, json_encode($list))->status === 200, 'chair: product lines saved beside shared ones with the same code');
$saved = $body($chairApp->handle('GET', '/api/admin/price-lists/default', [], $auth, ''));
check(count(array_filter($saved['lines'], fn ($l) => $l['code'] === 'BASE')) === 2, 'chair: shared BASE and the chair\'s BASE both kept');
$r = $check(['seatWidth' => 480, 'seatHeight' => 450, 'upholstery' => 'fabric', 'colour' => 'grey', 'armrests' => false]);
check($r['price']['net'] === 19282 - 3000, 'chair: its own BASE wins, another product\'s line is not used');
$r = $body($chairApp->handle('POST', '/api/products/table-basic/check', [], [], json_encode(['values' => ['length' => 1800, 'width' => 900, 'height' => 740, 'top' => 'oak']])));
check(array_column($r['price']['lines'], 'net', 'code')['BASE'] === 5000, 'chair: the table keeps the shared BASE');
$dup = $saved;
unset($dup['products'], $dup['canEditList']);
$dup['lines'][] = ['productId' => 'chair-basic', 'code' => 'BASE', 'amount' => 1, 'unit' => 'fixed'];
check($chairApp->handle('PUT', '/api/admin/price-lists/default', [], $auth, json_encode($dup))->status === 422, 'chair: a code twice in one product is refused');

// Categories: new products land in "Products"; each keeps at least one.
$cats = $body($chairApp->handle('GET', '/api/admin/categories', [], $auth, ''));
check(count($cats) === 1 && $cats[0]['id'] === 'products' && $cats[0]['products'] === ['chair-basic', 'table-basic'], 'categories: imports land in Products');
$saved = $body($chairApp->handle('PUT', '/api/admin/categories', [], $auth, json_encode([
    ['id' => 'products', 'labels' => ['en' => 'Products', 'fi' => 'Tuotteet']], ['labels' => ['en' => 'Seating', 'fi' => 'Istuimet']], ['labels' => ['en' => 'Tables', 'fi' => 'Pöydät']]])));
[, $seating, $tables] = array_column($saved, 'id');
check($chairApp->handle('PUT', '/api/admin/products/chair-basic/categories', [], $auth, json_encode(['categories' => []]))->status === 422, 'categories: a product cannot be in none');
check($chairApp->handle('PUT', '/api/admin/products/chair-basic/categories', [], $auth, json_encode(['categories' => [$seating]]))->status === 200
    && $chairApp->handle('PUT', '/api/admin/products/table-basic/categories', [], $auth, json_encode(['categories' => [$tables, 'products']]))->status === 200, 'categories: products moved');
$r = $chairApp->handle('PUT', '/api/admin/categories', [], $auth, json_encode([['id' => 'products', 'labels' => ['en' => 'Products']], ['id' => $tables, 'labels' => ['en' => 'Tables']]]));
check($r->status === 422 && str_contains($body($r)['error'], 'chair-basic'), 'categories: removing the chair\'s only category is refused');
$pub = $body($chairApp->handle('GET', '/api/products', ['lang' => 'fi'], [], ''));
check(array_column($pub['categories'], 'products', 'name') === ['Tuotteet' => ['table-basic'], 'Istuimet' => ['chair-basic'], 'Pöydät' => ['table-basic']], 'categories: public list in order, in the page language');

// Removing a product takes its quotes, own price lines and categories with it; the other product keeps its own.
$chairApp->handle('PUT', '/api/admin/settings', [], $auth, json_encode(['currency' => 'sek']));
check($body($chairApp->handle('GET', '/api/admin/settings', [], $auth, ''))['currency'] === 'SEK' && $body($chairApp->handle('GET', '/api/admin/price-lists/default', [], $auth, ''))['currency'] === 'SEK', 'settings: currency set for the price list');
check($chairApp->handle('PUT', '/api/admin/settings', [], $auth, json_encode(['currency' => 'euro']))->status === 422, 'settings: a currency is three letters');
$r = $chairApp->handle('POST', '/api/products/chair-basic/quotes', [], [], json_encode(['values' => ['seatWidth' => 480, 'seatHeight' => 450, 'upholstery' => 'fabric', 'colour' => 'grey', 'armrests' => false], 'name' => 'A', 'email' => 'a@example.com']));
check($r->status === 201, 'remove: a chair quote exists');
$gone = $body($chairApp->handle('POST', '/api/admin/products/chair-basic/delete', [], $auth, ''));
check(($gone['quotes'] ?? 0) === 1 && $gone['removedFiles'] > 0, 'remove: the chair and its quote are removed');
$left = fn (string $sql) => (int) $chairDb->query($sql)->fetchColumn();
check($left("SELECT COUNT(*) FROM quotes WHERE product_id = 'chair-basic'") + $left("SELECT COUNT(*) FROM price_lines WHERE product_id = 'chair-basic'")
    + $left("SELECT COUNT(*) FROM product_categories WHERE product_id = 'chair-basic'") + $left("SELECT COUNT(*) FROM package_files WHERE product_id = 'chair-basic'") === 0, 'remove: nothing of the chair is left');
check(array_column($body($chairApp->handle('GET', '/api/admin/products', [], $auth, '')), 'id') === ['table-basic']
    && $body($chairApp->handle('POST', '/api/products/table-basic/check', [], [], json_encode(['values' => ['length' => 1800, 'width' => 900, 'height' => 740, 'top' => 'oak']])))['ok'], 'remove: the table still works');
check($chairApp->handle('POST', '/api/admin/products/chair-basic/delete', [], $auth, '')->status === 404, 'remove: a removed product is not found');
