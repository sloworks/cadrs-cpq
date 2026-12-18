<?php
declare(strict_types=1);

use Cpq\Http\App;
use Cpq\Infra\Db;
use Cpq\Infra\FileStore;
use Cpq\Infra\Mail;
use Cpq\Infra\Mailer;
use Cpq\Infra\PackageService;
use Cpq\Infra\PackageSource;

// Several admin users and product owners (docs/admin-users.md), end to end on SQLite.
$pkg = sys_get_temp_dir() . '/cpq-users-pkg-' . getmypid();
$store = sys_get_temp_dir() . '/cpq-users-store-' . getmypid();
exec('python3 -I ' . escapeshellarg(__DIR__ . '/../tools/make-sample-package.py') . ' ' . escapeshellarg($pkg) . ' --small', $out, $code);
check($code === 0, 'users: sample package generated');

$db = Db::connect(['dsn' => 'sqlite::memory:']);
Db::install($db, __DIR__ . '/../db/schema.sql');
$mailer = new class implements Mailer {
    public function send(Mail $mail): void
    {
    }
};
$files = new FileStore($store);
$app = new App($db, ['adminTokenSha256' => hash('sha256', 'secret'), 'priceList' => 'default', 'defaultVatPercent' => 25.5, 'defaultLanguage' => 'en'],
    new PackageService($db, $files), $files, $mailer);
$json = fn ($r) => json_decode($r->body, true);
$signIn = function (string $email, string $password) use ($app): ?array {
    $r = $app->handle('POST', '/api/admin/login', [], [], json_encode(['email' => $email, 'password' => $password]));
    return preg_match('/^cpq_admin=([0-9a-f]+);/', $r->headers['Set-Cookie'] ?? '', $c) ? ['cookie' => "cpq_admin={$c[1]}", 'x-cpq-admin' => '1'] : null;
};

$app->handle('POST', '/api/admin/setup', [], [], json_encode(['token' => 'secret', 'email' => 'boss@shop.test', 'password' => 'boss password 1']));
$boss = $signIn('boss@shop.test', 'boss password 1');
check($json($app->handle('GET', '/api/admin/me', [], $boss, ''))['super'] === true, 'the setup admin is a super admin');

$r = $app->handle('POST', '/api/admin/users', [], $boss, json_encode(['email' => 'Anna@shop.test', 'password' => 'anna password 1']));
check($r->status === 200 && array_column($json($r), 'super', 'email') === ['anna@shop.test' => false, 'boss@shop.test' => true], 'super admin adds a user');
check($app->handle('POST', '/api/admin/users', [], $boss, json_encode(['email' => 'anna@shop.test', 'password' => 'another password']))->status === 422, 'an email has one account');
$app->handle('POST', '/api/admin/users', [], $boss, json_encode(['email' => 'ben@shop.test', 'password' => 'ben password 12']));
$anna = $signIn('anna@shop.test', 'anna password 1');
$ben = $signIn('ben@shop.test', 'ben password 12');
check($anna !== null && $ben !== null && $json($app->handle('GET', '/api/admin/me', [], $anna, ''))['super'] === false, 'new users sign in, not super');
check($app->handle('POST', '/api/admin/users', [], $anna, json_encode(['email' => 'x@shop.test', 'password' => 'long enough password']))->status === 403, 'a user cannot add users');
check($app->handle('PUT', '/api/admin/settings', [], $anna, json_encode(['sellerName' => 'X']))->status === 403, 'a user cannot change settings');
check($app->handle('GET', '/api/admin/settings', [], $anna, '')->status === 200, 'a user reads settings');

// Anna uploads a new product and names Ben as a second owner.
$manifest = (new PackageSource($pkg))->manifest();
$check = fn ($r, $what) => check($r->status === 200, "$what (HTTP {$r->status} {$r->body})");
$r = $app->handle('POST', '/api/admin/packages', ['owners' => 'ben@shop.test'], $anna, $manifest);
$start = $json($r);
$check($r, 'a user uploads a new product');
foreach ($start['needed'] as $path) {
    $app->handle('PUT', "/api/admin/packages/table-basic/{$start['version']}/files/$path", [], $anna, file_get_contents("$pkg/$path"));
}
$check($app->handle('POST', "/api/admin/packages/table-basic/{$start['version']}/publish", [], $anna, ''), 'the uploader publishes');
check($app->handle('POST', '/api/admin/packages', ['owners' => 'nobody@shop.test'], $anna, json_encode(['studio' => ['id' => 'x']] + json_decode($manifest, true)))->status === 422, 'owners must have accounts');

// Boss uploads a second product with the same parts (and price codes) and owns it alone.
$two = json_decode($manifest, true);
$two['studio']['id'] = 'table-two';
$s2 = $json($app->handle('POST', '/api/admin/packages', ['owners' => 'boss@shop.test'], $boss, json_encode($two)));
$app->handle('POST', "/api/admin/packages/table-two/{$s2['version']}/publish", [], $boss, '');
$products = array_column($json($app->handle('GET', '/api/admin/products', [], $ben, '')), null, 'id');
check($products['table-basic']['owners'] === ['anna@shop.test', 'ben@shop.test'] && $products['table-basic']['canEdit'] === true
    && $products['table-two']['owners'] === ['boss@shop.test'] && $products['table-two']['canEdit'] === false, 'every user sees every product, with its owners');

check($app->handle('POST', '/api/admin/packages', [], $anna, json_encode($two))->status === 403, 'a user cannot upload a version of a product they do not own');
check($app->handle('POST', "/api/admin/packages/table-two/{$s2['version']}/publish", [], $anna, '')->status === 403, 'nor publish it');
check($app->handle('POST', "/api/admin/packages/table-two/{$s2['version']}/delete", [], $anna, '')->status === 403, 'nor delete its versions');
check($app->handle('PUT', '/api/admin/products/table-two/labels', [], $anna, json_encode(['target' => 'product', 'language' => 'en', 'text' => 'Mine']))->status === 403, 'nor edit its labels');
check($json($app->handle('GET', '/api/admin/products/table-two/labels', [], $anna, ''))['canEdit'] === false, 'labels read with canEdit false');
check($app->handle('PUT', '/api/admin/products/table-two/owners', [], $anna, json_encode(['owners' => ['anna@shop.test']]))->status === 403, 'nor take it over');
$check($app->handle('PUT', '/api/admin/products/table-basic/labels', [], $ben, json_encode(['target' => 'product', 'language' => 'en', 'text' => 'Ben table'])), 'a second owner edits labels');
check($app->handle('PUT', '/api/admin/products/table-basic/owners', [], $ben, json_encode(['owners' => []]))->status === 422, 'a product keeps an owner');
$check($app->handle('PUT', '/api/admin/products/table-basic/owners', [], $ben, json_encode(['owners' => ['anna@shop.test']])), 'an owner changes the owners');
check($app->handle('PUT', '/api/admin/products/table-basic/labels', [], $ben, json_encode(['target' => 'product', 'language' => 'en', 'text' => 'x']))->status === 403, 'a removed owner can no longer edit');
$check($app->handle('PUT', '/api/admin/products/table-basic/labels', [], $boss, json_encode(['target' => 'product', 'language' => 'en', 'text' => ''])), 'a super admin edits any product');

// Prices: the boss writes the list; Anna changes only codes no product of someone else uses.
$list = ['name' => 'Default', 'currency' => 'EUR', 'lines' => [
    ['code' => 'BASE', 'amount' => 10000, 'unit' => 'fixed', 'vatPercent' => 25.5],
    ['code' => 'TOP-OAK', 'amount' => 20000, 'unit' => 'm2', 'vatPercent' => 25.5],
    ['code' => 'ANNA-ONLY', 'amount' => 500, 'unit' => 'each', 'vatPercent' => 25.5],
], 'discounts' => [['percent' => 5, 'minNet' => 100000]]];
$check($app->handle('PUT', '/api/admin/price-lists/default', [], $boss, json_encode($list)), 'super admin saves prices');
$got = $json($app->handle('GET', '/api/admin/price-lists/default', [], $anna, ''));
check(array_column($got['lines'], 'editable', 'code') === ['ANNA-ONLY' => true, 'BASE' => false, 'TOP-OAK' => false] && $got['canEditList'] === false, 'lines say which the user may change');
$edit = $list;
$edit['lines'][2]['amount'] = 700;
$edit['lines'][] = ['code' => 'NEW-ONE', 'amount' => 100, 'unit' => 'each', 'vatPercent' => 25.5];
$check($app->handle('PUT', '/api/admin/price-lists/default', [], $anna, json_encode($edit)), 'a user changes and adds codes no other owner uses');
$edit['lines'][1]['amount'] = 1;
check($app->handle('PUT', '/api/admin/price-lists/default', [], $anna, json_encode($edit))->status === 403, 'a code that also prices another owner\'s product is refused');
$edit['lines'][1]['amount'] = 20000;
$edit['lines'][0]['amount'] = 1;
check($app->handle('PUT', '/api/admin/price-lists/default', [], $anna, json_encode($edit))->status === 403, 'BASE prices every product');
$edit['lines'][0]['amount'] = 10000;
$edit['discounts'] = [];
check($app->handle('PUT', '/api/admin/price-lists/default', [], $anna, json_encode($edit))->status === 403, 'discounts are the super admin\'s');
check(array_column($json($app->handle('GET', '/api/admin/price-lists/default', [], $boss, ''))['lines'], 'amount', 'code')['ANNA-ONLY'] === 700, 'the allowed edit was saved');

// Labels per language: the page sends every line back as GET gave it; only a changed language's text counts.
$list['lines'][0]['labels'] = ['en' => 'Base', 'fi' => 'Perushinta'];
$list['discounts'][0]['labels'] = ['en' => 'Big order', 'fi' => 'Iso tilaus'];
$list['lines'][2]['amount'] = 700;
$check($app->handle('PUT', '/api/admin/price-lists/default', [], $boss, json_encode($list)), 'super admin saves labels in two languages');
$asSent = $json($app->handle('GET', '/api/admin/price-lists/default', [], $anna, ''));
$check($app->handle('PUT', '/api/admin/price-lists/default', [], $anna, json_encode($asSent)), 'unchanged labels in two languages are not a change');
$asSent['lines'][array_search('BASE', array_column($asSent['lines'], 'code'), true)]['labels'] = ['en' => 'Base', 'fi' => 'Perus'];
check($app->handle('PUT', '/api/admin/price-lists/default', [], $anna, json_encode($asSent))->status === 403, 'a changed Finnish label on BASE is refused');

// Extras: shared ones are the super admin's, a product's belong to its owners.
$extras = [['code' => 'DELIVERY', 'label' => 'Delivery'], ['code' => 'TWO-KIT', 'label' => 'Kit', 'productId' => 'table-two']];
$check($app->handle('PUT', '/api/admin/options', [], $boss, json_encode($extras)), 'super admin saves extras');
check(array_column($json($app->handle('GET', '/api/admin/options', [], $anna, '')), 'editable', 'code') === ['DELIVERY' => false, 'TWO-KIT' => false], 'extras say which the user may change');
$mine = [...$extras, ['code' => 'ANNA-KIT', 'label' => 'Kit', 'productId' => 'table-basic', 'always' => true]];
$check($app->handle('PUT', '/api/admin/options', [], $anna, json_encode($mine)), 'a user adds an extra to their product');
check($app->handle('PUT', '/api/admin/options', [], $anna, json_encode([...$mine, ['code' => 'ALL', 'label' => 'All']]))->status === 403, 'a user cannot add a shared extra');
$moved = $mine;
$moved[1]['productId'] = 'table-basic';
check($app->handle('PUT', '/api/admin/options', [], $anna, json_encode($moved))->status === 403, 'nor move another owner\'s extra');
check($app->handle('PUT', '/api/admin/options', [], $anna, json_encode(array_slice($mine, 1)))->status === 403, 'nor remove a shared one');

// Quotes: all see them, the product's owners change them.
$app->handle('PUT', '/api/admin/settings', [], $boss, json_encode(['orderHandlerEmail' => 'orders@shop.test', 'sendQuotesAtOnce' => false]));
$q = $json($app->handle('POST', '/api/products/table-two/quotes', [], [], json_encode(['values' => ['length' => 1800, 'top' => 'oak'], 'name' => 'C', 'email' => 'c@example.com'])));
$listed = array_column($json($app->handle('GET', '/api/admin/quotes', [], $anna, '')), 'canEdit', 'id');
check(isset($q['id']) && $listed[$q['id']] === false, 'a user sees a quote of another owner\'s product, not editable');
check($app->handle('POST', "/api/admin/quotes/{$q['id']}/send", [], $anna, '')->status === 403, 'and cannot send it');
check($app->handle('PUT', "/api/admin/quotes/{$q['id']}", [], $anna, '{}')->status === 403, 'nor edit it');
$check($app->handle('POST', "/api/admin/quotes/{$q['id']}/send", [], $boss, ''), 'its owner sends it');

// Account management.
check($app->handle('PUT', '/api/admin/users', [], $boss, json_encode(['email' => 'boss@shop.test', 'active' => false]))->status === 422, 'a super admin cannot deactivate themself');
check($app->handle('PUT', '/api/admin/users', [], $anna, json_encode(['email' => 'ben@shop.test', 'active' => false]))->status === 403, 'a user cannot deactivate others');
$check($app->handle('PUT', '/api/admin/users', [], $boss, json_encode(['email' => 'ben@shop.test', 'active' => false])), 'super admin deactivates a user');
check($app->handle('GET', '/api/admin/products', [], $ben, '')->status === 401 && $signIn('ben@shop.test', 'ben password 12') === null, 'a deactivated user is signed out and cannot sign in');
$app->handle('PUT', '/api/admin/users', [], $boss, json_encode(['email' => 'ben@shop.test', 'active' => true, 'password' => 'ben new password']));
check($signIn('ben@shop.test', 'ben new password') !== null && $signIn('ben@shop.test', 'ben password 12') === null, 'reactivated with a reset password');
check($app->handle('PUT', '/api/admin/users', [], $boss, json_encode(['email' => 'ben@shop.test', 'password' => 'short']))->status === 422, 'a reset password is long enough');
check($app->handle('POST', '/api/admin/account/password', [], $anna, json_encode(['current' => 'wrong', 'password' => 'anna password 2']))->status === 422, 'own password change needs the current one');
$check($app->handle('POST', '/api/admin/account/password', [], $anna, json_encode(['current' => 'anna password 1', 'password' => 'anna password 2'])), 'a user changes their own password');
check($app->handle('GET', '/api/admin/me', [], $anna, '')->status === 200 && $signIn('anna@shop.test', 'anna password 2') !== null, 'and stays signed in');
$check($app->handle('PUT', '/api/admin/users', [], $boss, json_encode(['email' => 'anna@shop.test', 'super' => true])), 'super admin makes another super admin');
$check($app->handle('PUT', '/api/admin/settings', [], $anna, json_encode(['sellerName' => 'X'])), 'who then changes settings');
check($app->handle('POST', '/api/admin/packages/table-two/' . $s2['version'] . '/publish', [], ['authorization' => 'Bearer secret'], '')->status === 200, 'the admin token acts as a super admin');

exec('rm -rf ' . escapeshellarg($pkg) . ' ' . escapeshellarg($store));
