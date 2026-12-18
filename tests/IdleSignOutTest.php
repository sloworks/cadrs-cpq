<?php
declare(strict_types=1);

use Cpq\Http\App;
use Cpq\Infra\Db;
use Cpq\Infra\FileStore;
use Cpq\Infra\Mail;
use Cpq\Infra\Mailer;
use Cpq\Infra\PackageService;

// Sign-out after no activity (Settings › Sign-in, adminIdleMinutes), on SQLite.
$db = Db::connect(['dsn' => 'sqlite::memory:']);
Db::install($db, __DIR__ . '/../db/schema.sql');
$files = new FileStore(sys_get_temp_dir() . '/cpq-idle-store-' . getmypid());
$app = new App($db, ['adminTokenSha256' => hash('sha256', 'secret'), 'priceList' => 'default', 'defaultVatPercent' => 25.5, 'defaultLanguage' => 'en'],
    new PackageService($db, $files), $files, new class implements Mailer {
        public function send(Mail $mail): void
        {
        }
    });
$json = fn ($r) => json_decode($r->body, true);
$signIn = function () use ($app): array {
    $r = $app->handle('POST', '/api/admin/login', [], [], json_encode(['email' => 'boss@shop.test', 'password' => 'boss password 1']));
    preg_match('/^cpq_admin=([0-9a-f]+);/', $r->headers['Set-Cookie'] ?? '', $c);
    return ['cookie' => "cpq_admin={$c[1]}", 'x-cpq-admin' => '1', 'token' => $c[1]];
};
// Moves the session's last request back in time.
$idleFor = function (array $who, int $seconds) use ($db): void {
    $db->prepare('UPDATE admin_sessions SET last_seen_at = ? WHERE token_sha = ?')
        ->execute([gmdate('Y-m-d\TH:i:s\Z', time() - $seconds), hash('sha256', $who['token'])]);
};
$seen = function (array $who) use ($db): ?int {
    $q = $db->prepare('SELECT last_seen_at FROM admin_sessions WHERE token_sha = ?');
    $q->execute([hash('sha256', $who['token'])]);
    $v = $q->fetchColumn();
    return $v === false || $v === null ? null : time() - (int) strtotime((string) $v);
};

$app->handle('POST', '/api/admin/setup', [], [], json_encode(['token' => 'secret', 'email' => 'boss@shop.test', 'password' => 'boss password 1']));
$boss = $signIn();
$me = $json($app->handle('GET', '/api/admin/me', [], $boss, ''));
check($me['signedIn'] === true && $me['idleMinutes'] === 60, 'idle sign-out defaults to 60 minutes');
check($json($app->handle('GET', '/api/admin/settings', [], $boss, ''))['adminIdleMinutes'] === '60', 'settings show the idle limit');

$idleFor($boss, 59 * 60);
check($app->handle('GET', '/api/admin/quotes', [], $boss, '')->status === 200, 'a session idle for less than the limit works');
check($seen($boss) !== null && $seen($boss) < 5, 'a request counts as activity');
$idleFor($boss, 30);
$app->handle('GET', '/api/admin/quotes', [], $boss, '');
check($seen($boss) >= 30, 'last activity is not written on every request');

$idleFor($boss, 61 * 60);
check($app->handle('GET', '/api/admin/quotes', [], $boss, '')->status === 401, 'a session idle for longer than the limit is refused');
check($json($app->handle('GET', '/api/admin/me', [], $boss, ''))['signedIn'] === false, 'and is signed out');
check($seen($boss) === null, 'the idle session is deleted');

$boss = $signIn();
foreach (['-1', '481', 'abc', '1.5'] as $bad) {
    check($app->handle('PUT', '/api/admin/settings', [], $boss, json_encode(['adminIdleMinutes' => $bad]))->status === 422, "idle limit $bad is refused");
}
check($app->handle('PUT', '/api/admin/settings', [], $boss, json_encode(['adminIdleMinutes' => '5']))->status === 200, 'super admin sets the idle limit');
check($json($app->handle('GET', '/api/admin/me', [], $boss, ''))['idleMinutes'] === 5, 'the page gets the new limit');
$idleFor($boss, 6 * 60);
check($app->handle('GET', '/api/admin/quotes', [], $boss, '')->status === 401, 'the new limit applies to open sessions');

$boss = $signIn();
foreach (['0', ''] as $off) {
    $app->handle('PUT', '/api/admin/settings', [], $boss, json_encode(['adminIdleMinutes' => $off]));
    $idleFor($boss, 7 * 3600);
    check($app->handle('GET', '/api/admin/quotes', [], $boss, '')->status === 200 && $json($app->handle('GET', '/api/admin/me', [], $boss, ''))['idleMinutes'] === 0,
        "idle limit \"$off\" never signs out");
}

$db->prepare('UPDATE admin_sessions SET last_seen_at = NULL')->execute();
$app->handle('PUT', '/api/admin/settings', [], $boss, json_encode(['adminIdleMinutes' => '1']));
check($app->handle('GET', '/api/admin/quotes', [], $boss, '')->status === 200 && $seen($boss) !== null, 'a session from before last_seen_at counts as seen now');
