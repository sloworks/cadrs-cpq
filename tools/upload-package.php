<?php
declare(strict_types=1);

/**
 * Uploads a product package to a CPQ server: CADrs's `.cadrs-product` file or a folder holding
 * `product.json`. It adds the size and sha256 of every other file to the manifest, sends it,
 * then sends each file the server still needs. Run it again after a break and it sends only
 * what is missing.
 *
 *   php tools/upload-package.php <file.cadrs-product | folder> <https://example.com> <admin token> [--publish]
 */

if ($argc < 4) {
    fwrite(STDERR, "Usage: php tools/upload-package.php <file.cadrs-product | folder> <base url> <admin token> [--publish]\n");
    exit(1);
}
[$_, $source, $base, $token] = $argv;
$publish = in_array('--publish', $argv, true);
$base = rtrim($base, '/');

function request(string $method, string $url, string $token, string $body, string $type): array
{
    $ctx = stream_context_create(['http' => [
        'method' => $method,
        'header' => "Authorization: Bearer $token\r\nContent-Type: $type\r\nContent-Length: " . strlen($body) . "\r\n",
        'content' => $body,
        'ignore_errors' => true,
        'timeout' => 120,
    ]]);
    $res = @file_get_contents($url, false, $ctx);
    $status = 0;
    foreach ($http_response_header ?? [] as $h) {
        if (preg_match('#^HTTP/\S+\s+(\d+)#', $h, $m)) {
            $status = (int) $m[1];
        }
    }
    $data = json_decode((string) $res, true);
    if ($status < 200 || $status >= 300) {
        throw new RuntimeException("$method $url: HTTP $status " . ($data['error'] ?? (string) $res));
    }
    return is_array($data) ? $data : [];
}

require __DIR__ . '/../src/bootstrap.php';
$package = new Cpq\Infra\PackageSource($source);
$manifest = $package->manifest();
$start = request('POST', "$base/api/admin/packages", $token, $manifest, 'application/json');
$product = $start['product'];
$version = $start['version'];
$needed = $start['needed'];
echo "$product $version: " . count($needed) . " files to send\n";

foreach ($needed as $i => $path) {
    $bytes = $package->read($path);
    $url = "$base/api/admin/packages/" . rawurlencode($product) . '/' . rawurlencode($version) . '/files/' . implode('/', array_map('rawurlencode', explode('/', $path)));
    for ($try = 1; ; $try++) {
        try {
            $r = request('PUT', $url, $token, $bytes, 'application/octet-stream');
            break;
        } catch (RuntimeException $e) {
            if ($try >= 3) {
                throw $e;
            }
            sleep($try * 2);
        }
    }
    if (($i + 1) % 50 === 0 || $i + 1 === count($needed)) {
        echo '  ' . ($i + 1) . '/' . count($needed) . " sent, status {$r['status']}\n";
    }
}

if ($publish) {
    request('POST', "$base/api/admin/packages/" . rawurlencode($product) . '/' . rawurlencode($version) . '/publish', $token, '', 'application/json');
    echo "Published $product $version\n";
}
