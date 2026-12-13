<?php
declare(strict_types=1);

require __DIR__ . '/../src/bootstrap.php';

use Cpq\Http\App;
use Cpq\Infra\Db;
use Cpq\Infra\FileStore;
use Cpq\Infra\PackageService;

$configFile = __DIR__ . '/../config/config.php';
if (!is_file($configFile)) {
    http_response_code(500);
    echo 'Copy config/config.example.php to config/config.php and fill it in.';
    exit;
}
$config = require $configFile;
$db = Db::connect($config['db']);
$app = new App($db, $config, new PackageService($db, new FileStore($config['storageDir'])));

$path = $_SERVER['PATH_INFO'] ?? (string) parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
if (!str_starts_with($path, '/api/')) {
    $path = '/api' . $path;
}
$headers = [];
foreach ($_SERVER as $k => $v) {
    if (str_starts_with($k, 'HTTP_')) {
        $headers[strtolower(str_replace('_', '-', substr($k, 5)))] = (string) $v;
    }
}
$headers['authorization'] ??= (string) ($_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '');

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$body = '';
$bodyFile = null;
if ($method === 'PUT') {
    // Stream uploads to a temp file instead of holding them in memory.
    $bodyFile = tempnam(sys_get_temp_dir(), 'cpq');
    $in = fopen('php://input', 'rb');
    $out = fopen($bodyFile, 'wb');
    stream_copy_to_stream($in, $out);
    fclose($in);
    fclose($out);
} else {
    $body = (string) file_get_contents('php://input');
}

try {
    $app->handle($method, $path, $_GET, $headers, $body, $bodyFile)->send();
} finally {
    if ($bodyFile !== null) {
        @unlink($bodyFile);
    }
}
