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

// Discounts per category and per product; each that applies is listed by its label.
$chairValues = ['seatWidth' => 480, 'seatHeight' => 450, 'upholstery' => 'fabric', 'colour' => 'grey', 'armrests' => false];
$tableValues = ['length' => 1800, 'width' => 900, 'height' => 740, 'top' => 'oak'];
$list = $body($chairApp->handle('GET', '/api/admin/price-lists/default', [], $auth, ''));
unset($list['products'], $list['canEditList']);
$list['discounts'] = [['categoryId' => $seating, 'labels' => ['en' => 'Seating sale', 'fi' => 'Istuinale'], 'percent' => 10, 'minNet' => 0],
    ['productId' => 'table-basic', 'labels' => ['en' => 'Table deal'], 'amount' => 1000, 'minNet' => 0],
    ['labels' => ['en' => 'Everyone'], 'percent' => 5, 'minNet' => 0]];
check($chairApp->handle('PUT', '/api/admin/price-lists/default', [], $auth, json_encode($list))->status === 200, 'discounts: saved per category, product and for all');
$saved = $body($chairApp->handle('GET', '/api/admin/price-lists/default', [], $auth, ''))['discounts'];
check(array_map(fn ($d) => [$d['categoryId'] ?? null, $d['productId'] ?? null], $saved) === [[$seating, null], [null, 'table-basic'], [null, null]], 'discounts: scope read back in order');
$both = $list;
$both['discounts'][0]['productId'] = 'chair-basic';
check($chairApp->handle('PUT', '/api/admin/price-lists/default', [], $auth, json_encode($both))->status === 422, 'discounts: one product or one category, not both');
$c = $body($chairApp->handle('POST', '/api/products/chair-basic/check', [], [], json_encode(['values' => $chairValues])))['price'];
check(array_column($c['discounts'], 'label') === ['Seating sale', 'Everyone'] && $c['discounts'][0]['amount'] === (int) round($c['net'] * 0.10)
    && $c['discount'] === $c['discounts'][0]['amount'] + $c['discounts'][1]['amount'], 'discounts: the chair gets its category\'s and the shared one');
$tp = $body($chairApp->handle('POST', '/api/products/table-basic/check', [], [], json_encode(['values' => $tableValues])))['price'];
check(array_column($tp['discounts'], 'label') === ['Table deal', 'Everyone'] && $tp['discounts'][0]['amount'] === 1000 && !isset($tp['discounts'][0]['percent']), 'discounts: the table gets its own and the shared one, not seating\'s');
$fi = $body($chairApp->handle('POST', '/api/products/chair-basic/check', ['lang' => 'fi'], [], json_encode(['values' => $chairValues])))['price'];
check($fi['discounts'][0]['label'] === 'Istuinale', 'discounts: labels in the page language');
$q = $body($chairApp->handle('POST', '/api/products/chair-basic/quotes', [], [], json_encode(['values' => $chairValues, 'name' => 'A', 'email' => 'a@example.com'])));
$pdfText = function (string $pdf): string {
    preg_match_all('#stream\n(.*?)\nendstream#s', $pdf, $m);
    return implode('', array_map(fn ($d) => (string) @gzuncompress($d), $m[1]));
};
$text = $pdfText($chairApp->handle('GET', "/api/admin/quotes/{$q['id']}/pdf", [], $auth, '')->body);
check(str_contains($text, 'Seating sale -10 %') && str_contains($text, 'Everyone -5 %'), 'discounts: the PDF names each');
$detail = $body($chairApp->handle('GET', "/api/admin/quotes/{$q['id']}", [], $auth, ''));
$edit = ['quantity' => 1, 'lines' => $detail['price']['lines'], 'discount' => $detail['price']['discount'], 'missing' => [], 'validUntil' => '2099-01-01', 'customerName' => 'A', 'customerEmail' => 'a@example.com'];
$kept = $body($chairApp->handle('PUT', "/api/admin/quotes/{$q['id']}", [], $auth, json_encode($edit)));
check(count($kept['price']['discounts'] ?? []) === 2, 'discounts: an edit that keeps the sum keeps the named discounts');
$edit['discount'] = 100;
$one = $body($chairApp->handle('PUT', "/api/admin/quotes/{$q['id']}", [], $auth, json_encode($edit)));
$text = $pdfText($chairApp->handle('GET', "/api/admin/quotes/{$q['id']}/pdf", [], $auth, '')->body);
check(!isset($one['price']['discounts']) && !str_contains($text, 'Seating sale') && str_contains($text, 'Discount'), 'discounts: a changed sum prints one Discount line');
$chairDb->prepare('DELETE FROM quotes WHERE id = ?')->execute([$q['id']]);
$list['discounts'] = [];
$chairApp->handle('PUT', '/api/admin/price-lists/default', [], $auth, json_encode($list));

// Unpublished: kept for the admin, gone for customers; publishing again brings it back.
check($chairApp->handle('PUT', '/api/admin/products/chair-basic/published', [], $auth, json_encode(['published' => false]))->status === 200, 'unpublish: accepted');
$pub = $body($chairApp->handle('GET', '/api/products', [], [], ''));
check(array_column($pub['products'], 'id') === ['table-basic'] && !in_array('chair-basic', array_merge(...array_column($pub['categories'], 'products')), true), 'unpublish: gone from the customer list and its categories');
check($chairApp->handle('GET', '/api/products/chair-basic', [], [], '')->status === 404
    && $chairApp->handle('POST', '/api/products/chair-basic/check', [], [], json_encode(['values' => $chairValues]))->status === 404
    && $chairApp->handle('POST', '/api/products/chair-basic/quotes', [], [], json_encode(['values' => $chairValues, 'name' => 'A', 'email' => 'a@example.com']))->status === 404, 'unpublish: no page, price or quote for customers');
$adminView = array_column($body($chairApp->handle('GET', '/api/admin/products', [], $auth, '')), null, 'id')['chair-basic'];
check($adminView['hidden'] === true && $adminView['published'] !== null && $chairApp->handle('GET', '/api/admin/products/chair-basic/labels', [], $auth, '')->status === 200, 'unpublish: the admin still has it, with its version in use');
$chairApp->handle('PUT', '/api/admin/products/chair-basic/published', [], $auth, json_encode(['published' => true]));
check(in_array('chair-basic', array_column($body($chairApp->handle('GET', '/api/products', [], [], ''))['products'], 'id'), true), 'unpublish: published again');
check($chairApp->handle('PUT', '/api/admin/products/nothing/published', [], $auth, json_encode(['published' => false]))->status === 404, 'unpublish: an unknown product is not found');

// Hidden extras: kept in admin, neither offered nor added to quotes, even when always included.
$list['lines'][] = ['code' => 'GIFT', 'amount' => 500, 'unit' => 'fixed'];
$list['lines'][] = ['code' => 'WRAP', 'amount' => 300, 'unit' => 'fixed'];
$chairApp->handle('PUT', '/api/admin/price-lists/default', [], $auth, json_encode($list));
$chairApp->handle('PUT', '/api/admin/options', [], $auth, json_encode([['code' => 'GIFT', 'label' => 'Gift card', 'hidden' => true, 'always' => true], ['code' => 'WRAP', 'label' => 'Wrapping']]));
check(array_column($body($chairApp->handle('GET', '/api/admin/options', [], $auth, '')), 'hidden', 'code') === ['GIFT' => true, 'WRAP' => false], 'hidden extra: admin reads the flag back');
check(array_column($body($chairApp->handle('GET', '/api/products/chair-basic', [], [], ''))['options'], 'code') === ['WRAP'], 'hidden extra: not offered on the page');
$r = $body($chairApp->handle('POST', '/api/products/chair-basic/check', [], [], json_encode(['values' => $chairValues, 'extras' => ['GIFT', 'WRAP']])));
check($r['extras'] === ['WRAP'] && !in_array('GIFT', array_column($r['price']['lines'], 'code'), true), 'hidden extra: not priced even when sent or always included');
$chairApp->handle('PUT', '/api/admin/options', [], $auth, json_encode([]));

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
