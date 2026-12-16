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
