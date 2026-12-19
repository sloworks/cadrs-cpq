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

// The largest body sent whole: the hotel answers 413 to bodies over 1 MiB (docs/deploy.md), so
// bigger ones go to /api/admin/uploads in pieces and the request names the upload instead.
const CHUNK = 512 * 1024;

/** Sends $bytes in CHUNK pieces (each tried three times) and returns the upload id. */
function sendChunks(string $base, string $token, string $bytes): string
{
    $id = bin2hex(random_bytes(16));
    for ($at = 0; $at < strlen($bytes); $at += CHUNK) {
        for ($try = 1; ; $try++) {
            try {
                request('PUT', "$base/api/admin/uploads/$id?offset=$at", $token, substr($bytes, $at, CHUNK), 'application/octet-stream');
                break;
            } catch (RuntimeException $e) {
                if ($try >= 3) {
                    throw $e;
                }
                sleep($try * 2);
            }
        }
    }
    return $id;
}

require __DIR__ . '/../src/bootstrap.php';
$package = new Cpq\Infra\PackageSource($source);
$manifest = $package->manifest();
$start = strlen($manifest) > CHUNK
    ? request('POST', "$base/api/admin/packages?upload=" . sendChunks($base, $token, $manifest), $token, '', 'application/json')
    : request('POST', "$base/api/admin/packages", $token, $manifest, 'application/json');
$product = $start['product'];
$version = $start['version'];
$needed = $start['needed'];
echo "$product $version: " . count($needed) . " files to send\n";

foreach ($needed as $i => $path) {
    $bytes = $package->read($path);
    $url = "$base/api/admin/packages/" . rawurlencode($product) . '/' . rawurlencode($version) . '/files/' . implode('/', array_map('rawurlencode', explode('/', $path)));
    if (strlen($bytes) > CHUNK) {
        $r = request('PUT', "$url?upload=" . sendChunks($base, $token, $bytes), $token, '', 'application/octet-stream');
        continue;
    }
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
