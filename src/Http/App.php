<?php
declare(strict_types=1);

namespace Cpq\Http;

use Cpq\Core\Bom;
use Cpq\Core\Configurator;
use Cpq\Core\Labels;
use Cpq\Core\Manifest;
use Cpq\Core\ManifestError;
use Cpq\Infra\Db;
use Cpq\Infra\LabelRepository;
use Cpq\Infra\PackageService;
use Cpq\Infra\PriceRepository;
use Cpq\Infra\UploadError;

/**
 * JSON API. Kept free of globals so tests can call handle() directly and a
 * WordPress plugin can later wrap the same class.
 *
 * Public:
 *   GET  /api/products/{id}?lang=en                 options, labels and rules of the published version
 *   POST /api/products/{id}/check                   {values, quantity?, extras?} -> key, messages, BOM, price preview
 *   GET  /api/products/{id}/files/{version}/{path}  a package file (GLB), cached forever
 *   POST /api/products/{id}/quotes                  {values, quantity, name, email, language} -> stored quote
 * Admin (Authorization: Bearer <admin token>):
 *   POST /api/admin/packages                        body = product.json with files -> {version, status, needed}
 *   PUT  /api/admin/packages/{id}/{version}/files/{path}   body = file bytes
 *   POST /api/admin/packages/{id}/{version}/publish
 *   PUT  /api/admin/products/{id}/labels            {target, language, text}
 *   PUT  /api/admin/price-lists/{id}                {name, currency, lines, discounts}
 */
final class App
{
    private PackageService $packages;
    private PriceRepository $prices;
    private LabelRepository $labels;

    /** @param array<string,mixed> $config */
    public function __construct(private readonly \PDO $db, private readonly array $config, PackageService $packages)
    {
        $this->packages = $packages;
        $this->prices = new PriceRepository($db);
        $this->labels = new LabelRepository($db);
    }

    /**
     * @param array<string,string> $query
     * @param array<string,string> $headers lowercase names
     * @param string|null $bodyFile path to the raw request body, for file uploads
     */
    public function handle(string $method, string $path, array $query, array $headers, string $body, ?string $bodyFile = null): Response
    {
        try {
            $path = '/' . trim($path, '/');
            if (str_starts_with($path, '/api/admin/')) {
                if (!$this->isAdmin($headers)) {
                    return Response::error('Sign in as admin.', 401);
                }
                return $this->admin($method, substr($path, strlen('/api/admin')), $body, $bodyFile);
            }
            if (preg_match('#^/api/products/([A-Za-z0-9._-]+)(/.*)?$#', $path, $m)) {
                return $this->product($method, $m[1], $m[2] ?? '', $query, $body);
            }
            return Response::error('Not found.', 404);
        } catch (ManifestError | UploadError | \InvalidArgumentException | \JsonException $e) {
            return Response::error($e->getMessage(), 422);
        }
    }

    private function product(string $method, string $id, string $rest, array $query, string $body): Response
    {
        if ($method === 'GET' && preg_match('#^/files/([A-Za-z0-9._-]+)/(.+)$#', $rest, $m)) {
            $file = $this->packages->filePath($id, $m[1], $m[2]);
            if ($file === null || !is_file($file)) {
                return Response::error('Not found.', 404);
            }
            $type = str_ends_with($m[2], '.glb') ? 'model/gltf-binary' : (str_ends_with($m[2], '.json') ? 'application/json' : (str_ends_with($m[2], '.png') ? 'image/png' : 'application/octet-stream'));
            // Package versions never change, so files can be cached for good.
            return new Response(200, '', ['Content-Type' => $type, 'Cache-Control' => 'public, max-age=31536000, immutable'], $file);
        }

        $manifest = $this->packages->publishedManifest($id);
        if ($manifest === null) {
            return Response::error('No published product with this id.', 404);
        }

        if ($method === 'GET' && $rest === '') {
            return Response::json($this->publicConfig($manifest, (string) ($query['lang'] ?? $this->config['defaultLanguage'] ?? 'en')));
        }
        if ($method === 'POST' && $rest === '/check') {
            return Response::json($this->check($manifest, $this->jsonBody($body)));
        }
        if ($method === 'POST' && $rest === '/quotes') {
            return $this->createQuote($manifest, $this->jsonBody($body));
        }
        return Response::error('Not found.', 404);
    }

    /** @return array<string,mixed> */
    private function publicConfig(Manifest $m, string $lang): array
    {
        $over = $this->labels->overrides($m->id());
        $fallback = (string) ($this->config['defaultLanguage'] ?? 'en');
        $inputs = [];
        foreach ($m->inputs as $id => $in) {
            $label = Labels::merge($in['label'] ?? null, $over["input:$id"] ?? [], $fallback);
            $out = array_intersect_key($in, array_flip(['id', 'type', 'kind', 'default', 'min', 'max', 'step', 'allowed']));
            if ($in['type'] === 'value' && $in['kind'] !== 'number') {
                $out['unit'] = $in['kind'] === 'length' ? 'mm' : 'deg';
            }
            $out['label'] = $label[$lang] ?? $label[$fallback] ?? $id;
            if ($in['type'] === 'list') {
                $out['rows'] = array_map(function (array $row) use ($id, $over, $lang, $fallback) {
                    $l = Labels::merge($row['label'] ?? null, $over["row:$id:{$row['id']}"] ?? [], $fallback);
                    return ['id' => $row['id'], 'label' => $l[$lang] ?? $l[$fallback] ?? $row['id']];
                }, $in['rows']);
            }
            $inputs[] = $out;
        }
        $rules = [];
        foreach ($m->rules as $r) {
            if (isset($r['then']['restrict']) && ($r['enabled'] ?? true) !== false) {
                $rules[] = ['name' => $r['name'], 'when' => $r['when'] ?? ['always' => true], 'then' => $r['then'],
                    'message' => Labels::pick($r['message'] ?? null, $lang, $fallback)];
            }
        }
        return [
            'product' => ['id' => $m->id(), 'version' => $m->version(), 'name' => Labels::pick($m->product['name'] ?? null, $lang, $fallback) ?? $m->id()],
            'inputs' => $inputs,
            'rules' => $rules,
            'combinations' => array_values(array_filter($m->combinations, fn ($c) => in_array($c['key'], $m->builtKeys(), true))),
            'currency' => $this->priceList()['currency'] ?? null,
        ];
    }

    /** @param array<string,mixed> $req @return array<string,mixed> */
    private function check(Manifest $m, array $req): array
    {
        $result = (new Configurator($m))->check((array) ($req['values'] ?? []));
        if (!$result['ok']) {
            return $result;
        }
        $bom = null;
        $file = $result['key'] === null ? null : $this->packages->filePath($m->id(), $m->version(), $m->bomPath($result['key']));
        if ($file !== null && is_file($file)) {
            $bom = Bom::fromCadrs(json_decode((string) file_get_contents($file), true, 64, JSON_THROW_ON_ERROR));
        }
        $result['bom'] = $bom;
        $result['modelUrl'] = $result['key'] !== null && isset($m->files[$m->modelPath($result['key'])])
            ? "/api/products/{$m->id()}/files/{$m->version()}/" . $m->modelPath($result['key']) : null;
        $pl = $this->priceList();
        if ($pl !== null && $bom !== null) {
            $result['price'] = ['currency' => $pl['currency']] + $pl['pricing']->quote(
                $bom['bom'] ?? [],
                array_map('strval', (array) ($req['extras'] ?? [])),
                max(1, (int) ($req['quantity'] ?? 1)),
            );
        }
        return $result;
    }

    /** @param array<string,mixed> $req */
    private function createQuote(Manifest $m, array $req): Response
    {
        $name = trim((string) ($req['name'] ?? ''));
        $email = trim((string) ($req['email'] ?? ''));
        if ($name === '' || !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            return Response::error('Enter your name and a valid email address.', 422);
        }
        // The server always recalculates; the browser's price is only a preview.
        $checked = $this->check($m, $req);
        if (!$checked['ok'] || !isset($checked['price'])) {
            return Response::json(['error' => 'This configuration cannot be quoted.', 'messages' => $checked['messages']], 422);
        }
        $id = bin2hex(random_bytes(8));
        $this->db->prepare('INSERT INTO quotes (id, product_id, version, combination_key, values_json, quantity, customer_name, customer_email, language, price_list_id, price_json, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            ->execute([
                $id, $m->id(), $m->version(), $checked['key'] ?? '', json_encode($checked['values'], JSON_THROW_ON_ERROR),
                max(1, (int) ($req['quantity'] ?? 1)), $name, $email, (string) ($req['language'] ?? 'en'),
                (string) ($this->config['priceList'] ?? 'default'), json_encode($checked['price'], JSON_THROW_ON_ERROR), 'requested', Db::now(),
            ]);
        // Next: quote PDF and emails to the customer and the order handler.
        return Response::json(['id' => $id, 'status' => 'requested', 'price' => $checked['price']], 201);
    }

    private function admin(string $method, string $path, string $body, ?string $bodyFile): Response
    {
        // The front controller streams PUT bodies to a file; JSON routes read it back.
        if ($body === '' && $bodyFile !== null && !str_contains($path, '/files/') && filesize($bodyFile) < 1_000_000) {
            $body = (string) file_get_contents($bodyFile);
        }
        if ($method === 'POST' && $path === '/packages') {
            return Response::json($this->packages->startUpload($body));
        }
        if ($method === 'PUT' && preg_match('#^/packages/([A-Za-z0-9._-]+)/([A-Za-z0-9._-]+)/files/(.+)$#', $path, $m)) {
            $tmp = $bodyFile;
            if ($tmp === null) {
                $tmp = tempnam(sys_get_temp_dir(), 'cpq');
                file_put_contents($tmp, $body);
            }
            try {
                return Response::json($this->packages->putFile($m[1], $m[2], $m[3], $tmp));
            } finally {
                if ($bodyFile === null) {
                    @unlink($tmp);
                }
            }
        }
        if ($method === 'POST' && preg_match('#^/packages/([A-Za-z0-9._-]+)/([A-Za-z0-9._-]+)/publish$#', $path, $m)) {
            $this->packages->publish($m[1], $m[2]);
            return Response::json(['published' => $m[2]]);
        }
        if ($method === 'PUT' && preg_match('#^/products/([A-Za-z0-9._-]+)/labels$#', $path, $m)) {
            $b = $this->jsonBody($body);
            $this->labels->set($m[1], (string) ($b['target'] ?? ''), (string) ($b['language'] ?? ''), (string) ($b['text'] ?? ''));
            return Response::json(['ok' => true]);
        }
        if ($method === 'PUT' && preg_match('#^/price-lists/([A-Za-z0-9_-]+)$#', $path, $m)) {
            $this->prices->save($m[1], $this->jsonBody($body), (float) ($this->config['defaultVatPercent'] ?? 25.5));
            return Response::json(['ok' => true]);
        }
        return Response::error('Not found.', 404);
    }

    /** @return array{currency:string,pricing:\Cpq\Core\Pricing}|null */
    private function priceList(): ?array
    {
        return $this->prices->load((string) ($this->config['priceList'] ?? 'default'), (float) ($this->config['defaultVatPercent'] ?? 25.5));
    }

    /** @return array<string,mixed> */
    private function jsonBody(string $body): array
    {
        $d = json_decode($body === '' ? '{}' : $body, true, 64, JSON_THROW_ON_ERROR);
        if (!is_array($d)) {
            throw new \InvalidArgumentException('Send a JSON object.');
        }
        return $d;
    }

    /** @param array<string,string> $headers */
    private function isAdmin(array $headers): bool
    {
        // Placeholder until the admin login page: a long random token from config.php.
        $hash = (string) ($this->config['adminTokenSha256'] ?? '');
        if (!preg_match('/^Bearer\s+(\S+)$/', $headers['authorization'] ?? '', $m) || $hash === '') {
            return false;
        }
        return hash_equals($hash, hash('sha256', $m[1]));
    }
}
