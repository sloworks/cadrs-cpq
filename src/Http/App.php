<?php
declare(strict_types=1);

namespace Cpq\Http;

use Cpq\Core\Bom;
use Cpq\Core\Configurator;
use Cpq\Core\Labels;
use Cpq\Core\Manifest;
use Cpq\Core\ManifestError;
use Cpq\Core\QuoteText;
use Cpq\Infra\Access;
use Cpq\Infra\AdminAuth;
use Cpq\Infra\FileStore;
use Cpq\Infra\Forbidden;
use Cpq\Infra\LabelRepository;
use Cpq\Infra\Mailer;
use Cpq\Infra\OptionRepository;
use Cpq\Infra\PackageService;
use Cpq\Infra\PriceRepository;
use Cpq\Infra\ProductOwners;
use Cpq\Infra\QuoteService;
use Cpq\Infra\SettingsRepository;
use Cpq\Infra\UploadError;

/**
 * JSON API. Kept free of globals so tests can call handle() directly and a
 * WordPress plugin can later wrap the same class.
 *
 * Public:
 *   GET  /api/products/{id}?lang=en                 options, labels, rules and commercial options of the published version
 *   POST /api/products/{id}/check                   {values, quantity?, extras?} -> key, messages, BOM, price preview
 *   GET  /api/products/{id}/files/{version}/{path}  a package file (GLB), cached forever
 *   POST /api/products/{id}/quotes                  {values, quantity, extras?, name, email, note?, language, image?} -> stored quote
 *   GET  /api/quotes/{id}?t=<secret>                the customer's quote, from the link in their email
 *   GET  /api/quotes/{id}/pdf?t=<secret>
 *   POST /api/quotes/{id}/accept                    {t}
 * Admin sign-in (no session needed):
 *   GET  /api/admin/me                              {signedIn, email, super, needsSetup, priceListId}
 *   POST /api/admin/setup                           {token, email, password}: the first admin, with the config's admin token
 *   POST /api/admin/login                           {email, password} -> session cookie
 *   POST /api/admin/logout
 * Admin (session cookie plus header X-CPQ-Admin: 1, or Authorization: Bearer <admin token>, which acts as a super admin).
 * Every signed-in user reads everything; a write answers 403 to a user who may not make it (docs/admin-users.md).
 *   POST /api/admin/packages[?owners=a@x,b@y]       body = product.json with files -> {version, status, needed}; a new product's owners are the uploader and these
 *   PUT  /api/admin/packages/{id}/{version}/files/{path}   body = file bytes
 *   POST /api/admin/packages/{id}/{version}/publish
 *   POST /api/admin/packages/{id}/{version}/delete  an unpublished version no quote uses, and the files only it used -> {deleted, removedFiles}
 *   GET  /api/admin/products                        products with their package versions, owners and canEdit
 *   PUT  /api/admin/products/{id}/owners            {owners: [email]}: at least one, each an existing user
 *   GET  /api/admin/products/{id}/labels            the package's labels beside the admin's edits, by language
 *   PUT  /api/admin/products/{id}/labels            {target, language, text} or {language, labels: {target: text}}; "" removes an edit
 *   GET  /api/admin/price-lists/{id}                with canEditList and each line's editable
 *   PUT  /api/admin/price-lists/{id}                {name, currency, lines, discounts}; only changed lines are checked against the user
 *   GET  /api/admin/options                         commercial options, each with editable
 *   PUT  /api/admin/options                         [{code, label, productId?, always?}]; only changed extras are checked against the user
 *   GET  /api/admin/settings
 *   PUT  /api/admin/settings                        seller details, order handler email, quote defaults (super admin)
 *   GET  /api/admin/users                           [{email, super, active, createdAt}]
 *   POST /api/admin/users                           {email, password, super?} (super admin)
 *   PUT  /api/admin/users                           {email, active?, super?, password?} (super admin, not on their own account)
 *   POST /api/admin/account/password                {current, password}: the signed-in user's own
 *   GET  /api/admin/quotes                          each with canEdit
 *   GET  /api/admin/quotes/{id}                     the quote with its price lines, for editing
 *   PUT  /api/admin/quotes/{id}                     (owners of the quote's product) {quantity, lines, discount, missing, validUntil, message, customerName, customerEmail}
 *   GET  /api/admin/quotes/{id}/pdf
 *   POST /api/admin/quotes/{id}/send                email the quote to the customer
 */
final class App
{
    private PackageService $packages;
    private PriceRepository $prices;
    private LabelRepository $labels;
    private OptionRepository $options;
    private SettingsRepository $settings;
    private AdminAuth $auth;
    private QuoteService $quotes;
    private ProductOwners $owners;

    /** @param array<string,mixed> $config */
    public function __construct(private readonly \PDO $db, private readonly array $config, PackageService $packages, FileStore $files, Mailer $mailer)
    {
        $this->packages = $packages;
        $this->prices = new PriceRepository($db);
        $this->labels = new LabelRepository($db);
        $this->options = new OptionRepository($db);
        $this->settings = new SettingsRepository($db);
        $this->auth = new AdminAuth($db);
        $this->owners = new ProductOwners($db);
        $this->quotes = new QuoteService($db, $files, $mailer, $this->settings, (string) ($config['baseUrl'] ?? ''));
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
                $sub = substr($path, strlen('/api/admin'));
                if (in_array($sub, ['/me', '/setup', '/login', '/logout'], true)) {
                    return $this->signIn($method, $sub, $headers, $body);
                }
                if (!$this->isAdmin($method, $headers)) {
                    return Response::error('Sign in as admin.', 401);
                }
                $token = $this->sessionCookie($headers);
                $email = preg_match('/^Bearer\s/', $headers['authorization'] ?? '') === 1 ? null : $this->auth->session($token);
                $access = new Access($email ?? 'admin token', $email === null || ($this->auth->user($email)['super'] ?? false),
                    $this->owners, $this->packages, $this->options);
                try {
                    return $this->admin($method, $sub, $query, $body, $bodyFile, $access, $email === null ? '' : $token);
                } catch (Forbidden $e) {
                    return Response::error($e->getMessage(), 403);
                }
            }
            if (preg_match('#^/api/products/([A-Za-z0-9._-]+)(/.*)?$#', $path, $m)) {
                return $this->product($method, $m[1], $m[2] ?? '', $query, $body, $headers);
            }
            if (preg_match('#^/api/quotes/([A-Za-z0-9]+)(/pdf|/accept)?$#', $path, $m)) {
                return $this->customerQuote($method, $m[1], $m[2] ?? '', $query, $body);
            }
            return Response::error('Not found.', 404);
        } catch (ManifestError | UploadError | \InvalidArgumentException | \JsonException $e) {
            return Response::error($e->getMessage(), 422);
        }
    }

    /** @param array<string,string> $headers */
    private function product(string $method, string $id, string $rest, array $query, string $body, array $headers = []): Response
    {
        if ($method === 'GET' && preg_match('#^/files/([A-Za-z0-9._-]+)/(.+)$#', $rest, $m)) {
            $file = $this->packages->filePath($id, $m[1], $m[2]);
            if ($file === null || !is_file($file)) {
                return Response::error('Not found.', 404);
            }
            $type = str_ends_with($m[2], '.glb') ? 'model/gltf-binary' : (str_ends_with($m[2], '.json') ? 'application/json' : (str_ends_with($m[2], '.png') ? 'image/png' : 'application/octet-stream'));
            // Package versions never change, so files can be cached for good.
            $out = ['Content-Type' => $type, 'Cache-Control' => 'public, max-age=31536000, immutable', 'Vary' => 'Accept-Encoding'];
            if ($type !== 'image/png' && str_contains($headers['accept-encoding'] ?? '', 'gzip')) {
                return new Response(200, '', $out + ['Content-Encoding' => 'gzip'], self::gzipped($file));
            }
            return new Response(200, '', $out, $file);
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
        $name = Labels::merge($m->product['name'] ?? null, $over['product'] ?? [], $fallback);
        $rules = [];
        foreach ($m->rules as $r) {
            if (isset($r['then']['restrict']) && ($r['enabled'] ?? true) !== false) {
                $rules[] = ['name' => $r['name'], 'when' => $r['when'] ?? ['always' => true], 'then' => $r['then'],
                    'message' => Labels::pick($r['message'] ?? null, $lang, $fallback)];
            }
        }
        return [
            'product' => ['id' => $m->id(), 'version' => $m->version(), 'name' => $name[$lang] ?? $name[$fallback] ?? reset($name) ?: $m->id()],
            'inputs' => $inputs,
            'rules' => $rules,
            'combinations' => array_values(array_filter($m->combinations, fn ($c) => in_array($c['key'], $m->builtKeys(), true))),
            'currency' => $this->priceList()['currency'] ?? null,
            'options' => $this->offeredOptions($m->id()),
        ];
    }

    /** Commercial options offered on this product that have a price line. @return list<array{code:string,label:string,amount:int,always:bool}> */
    private function offeredOptions(string $productId): array
    {
        $list = $this->prices->get((string) ($this->config['priceList'] ?? 'default'));
        $amounts = array_column($list['lines'] ?? [], 'amount', 'code');
        $out = [];
        foreach ($this->options->forProduct($productId) as $o) {
            if (isset($amounts[$o['code']])) {
                $out[] = ['code' => $o['code'], 'label' => $o['label'], 'amount' => (int) $amounts[$o['code']], 'always' => $o['always']];
            }
        }
        return $out;
    }

    /**
     * Each customer option as "label, value" in the quote's language, for the quote PDF.
     * @param array<string,mixed> $values @return list<array{0:string,1:string}>
     */
    private function describe(Manifest $m, array $values, string $lang): array
    {
        $out = [];
        $t = new QuoteText($lang);
        foreach ($this->publicConfig($m, $lang)['inputs'] as $in) {
            $v = $values[$in['id']] ?? null;
            $text = match ($in['type']) {
                'checkbox' => $t->t($v ? 'yes' : 'no'),
                'list' => (function () use ($in, $v) {
                    foreach ($in['rows'] as $r) {
                        if ($r['id'] === $v) {
                            return $r['label'];
                        }
                    }
                    return (string) $v;
                })(),
                default => $t->number((float) $v) . (isset($in['unit']) ? ' ' . $in['unit'] : ''),
            };
            $out[] = [(string) $in['label'], $text];
        }
        return $out;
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
            $chosen = array_map('strval', (array) ($req['extras'] ?? []));
            $result['extras'] = array_values(array_column(array_filter($this->offeredOptions($m->id()),
                fn ($o) => $o['always'] || in_array($o['code'], $chosen, true)), 'code'));
            $result['price'] = ['currency' => $pl['currency']] + $pl['pricing']->quote(
                $bom['bom'] ?? [],
                $result['extras'],
                max(1, min(100000, (int) ($req['quantity'] ?? 1))),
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
        $quantity = max(1, min(100000, (int) ($req['quantity'] ?? 1)));
        // Labels are keyed by base language (fi), browsers send fi-FI.
        $lang = strtolower(substr((string) ($req['language'] ?? $this->config['defaultLanguage'] ?? 'en'), 0, 2));
        $created = $this->quotes->create([
            'productId' => $m->id(), 'version' => $m->version(), 'key' => $checked['key'] ?? '',
            'values' => $checked['values'], 'extras' => $checked['extras'], 'quantity' => $quantity,
            'name' => mb_substr($name, 0, 255), 'email' => $email, 'note' => mb_substr(trim((string) ($req['note'] ?? '')), 0, 4000),
            'language' => $lang, 'priceListId' => (string) ($this->config['priceList'] ?? 'default'),
            'price' => $checked['price'], 'productName' => (string) $this->publicConfig($m, $lang)['product']['name'],
            'partNumber' => $checked['bom']['partNumber'] ?? null, 'options' => $this->describe($m, $checked['values'], $lang),
            'image' => self::jpegFromDataUrl((string) ($req['image'] ?? '')),
        ]);
        return Response::json($created + ['price' => $checked['price']], 201);
    }

    /** A gzip copy of a stored file, written beside it on first use: the hotel compresses neither PHP output nor .glb. */
    private static function gzipped(string $file): string
    {
        $gz = $file . '.gz';
        if (!is_file($gz)) {
            $tmp = $gz . '.' . bin2hex(random_bytes(4));
            file_put_contents($tmp, gzencode((string) file_get_contents($file), 9));
            rename($tmp, $gz);
        }
        return $gz;
    }

    /** The JPEG bytes of a data: URL from the 3D view, or null when it is missing, over about 1 MB or not a JPEG. */
    private static function jpegFromDataUrl(string $url): ?string
    {
        if (!preg_match('#^data:image/jpeg;base64,([A-Za-z0-9+/=]+)$#', $url, $m) || strlen($m[1]) > 1_400_000) {
            return null;
        }
        $bytes = base64_decode($m[1], true);
        $info = $bytes === false ? false : @getimagesizefromstring($bytes);
        return $info !== false && $info[2] === IMAGETYPE_JPEG ? $bytes : null;
    }

    /** @param array<string,string> $query */
    private function customerQuote(string $method, string $id, string $rest, array $query, string $body): Response
    {
        if ($method === 'POST' && $rest === '/accept') {
            return Response::json($this->quotes->accept($id, (string) ($this->jsonBody($body)['t'] ?? '')));
        }
        $token = (string) ($query['t'] ?? '');
        if ($method === 'GET' && $rest === '/pdf') {
            $pdf = $this->quotes->pdfForCustomer($id, $token);
            return $pdf === null ? Response::error('This link is not valid.', 404) : self::pdf($pdf, $id);
        }
        if ($method === 'GET' && $rest === '') {
            $view = $this->quotes->forCustomer($id, $token);
            return $view === null ? Response::error('This link is not valid.', 404) : Response::json($view);
        }
        return Response::error('Not found.', 404);
    }

    private static function pdf(string $bytes, string $id): Response
    {
        return new Response(200, $bytes, ['Content-Type' => 'application/pdf', 'Content-Disposition' => "inline; filename=\"quote-$id.pdf\"", 'Cache-Control' => 'private, no-store']);
    }

    /** @param array<string,string> $headers */
    private function signIn(string $method, string $path, array $headers, string $body): Response
    {
        $cookie = $this->sessionCookie($headers);
        if ($method === 'GET' && $path === '/me') {
            $email = $this->auth->session($cookie);
            return Response::json(['signedIn' => $email !== null, 'email' => $email, 'super' => $email !== null && ($this->auth->user($email)['super'] ?? false),
                'needsSetup' => !$this->auth->hasUsers(),
                'priceListId' => (string) ($this->config['priceList'] ?? 'default')]);
        }
        if ($method !== 'POST') {
            return Response::error('Not found.', 404);
        }
        if ($path === '/logout') {
            $this->auth->logout($cookie);
            return new Response(200, '{"ok":true}', ['Content-Type' => 'application/json', 'Set-Cookie' => $this->cookie('', 0)]);
        }
        $b = $this->jsonBody($body);
        if ($path === '/setup') {
            if ($this->auth->hasUsers()) {
                return Response::error('An admin already exists. Sign in instead.', 409);
            }
            $hash = (string) ($this->config['adminTokenSha256'] ?? '');
            $typed = (string) ($b['token'] ?? '');
            if (preg_match('/^[0-9a-f]{64}$/', $hash) !== 1) {
                return Response::error('adminTokenSha256 in config.php must be the 64-character sha256 of the token, not the command that makes it.', 500);
            }
            if (hash_equals($hash, strtolower($typed))) {
                return Response::error('Type the token itself here, not its sha256 from config.php.', 401);
            }
            if (!hash_equals($hash, hash('sha256', $typed))) {
                return Response::error('The setup token does not match adminTokenSha256 in config.php.', 401);
            }
            $this->auth->addUser((string) ($b['email'] ?? ''), (string) ($b['password'] ?? ''), true);
        }
        $token = $this->auth->login((string) ($b['email'] ?? ''), (string) ($b['password'] ?? ''));
        if ($token === null) {
            return Response::error('Wrong email or password, or too many tries: wait 15 minutes.', 401);
        }
        return new Response(200, '{"ok":true}', ['Content-Type' => 'application/json', 'Set-Cookie' => $this->cookie($token, AdminAuth::sessionSeconds())]);
    }

    private function cookie(string $value, int $seconds): string
    {
        return AdminAuth::COOKIE . "=$value; Path=/api/admin; Max-Age=$seconds; HttpOnly; SameSite=Strict" . (!empty($this->config['https']) ? '; Secure' : '');
    }

    /** @param array<string,string> $headers */
    private function sessionCookie(array $headers): string
    {
        foreach (explode(';', $headers['cookie'] ?? '') as $part) {
            [$k, $v] = array_pad(explode('=', trim($part), 2), 2, '');
            if ($k === AdminAuth::COOKIE) {
                return $v;
            }
        }
        return '';
    }

    /**
     * @param array<string,string> $query
     * @param string $token the session secret, "" for the bearer token
     * @throws Forbidden
     */
    private function admin(string $method, string $path, array $query, string $body, ?string $bodyFile, Access $access, string $token): Response
    {
        // The front controller streams PUT bodies to a file; JSON routes read it back.
        if ($body === '' && $bodyFile !== null && !str_contains($path, '/files/') && filesize($bodyFile) < 1_000_000) {
            $body = (string) file_get_contents($bodyFile);
        }
        if ($method === 'POST' && $path === '/packages') {
            return Response::json($this->startUpload($body, $query, $access));
        }
        if ($method === 'PUT' && preg_match('#^/packages/([A-Za-z0-9._-]+)/([A-Za-z0-9._-]+)/files/(.+)$#', $path, $m)) {
            $access->product($m[1]);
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
            $access->product($m[1]);
            $this->packages->publish($m[1], $m[2]);
            return Response::json(['published' => $m[2]]);
        }
        // POST like publish: the DELETE method was never checked on the web hotel.
        if ($method === 'POST' && preg_match('#^/packages/([A-Za-z0-9._-]+)/([A-Za-z0-9._-]+)/delete$#', $path, $m)) {
            $access->product($m[1]);
            try {
                return Response::json(['deleted' => $m[2], 'removedFiles' => $this->packages->delete($m[1], $m[2])]);
            } catch (\OutOfBoundsException $e) {
                return Response::error($e->getMessage(), 404);
            } catch (UploadError $e) {
                return Response::error($e->getMessage(), 409);
            }
        }
        if ($method === 'PUT' && preg_match('#^/products/([A-Za-z0-9._-]+)/labels$#', $path, $m)) {
            $access->product($m[1]);
            $b = $this->jsonBody($body);
            $texts = is_array($b['labels'] ?? null) ? $b['labels'] : [(string) ($b['target'] ?? '') => (string) ($b['text'] ?? '')];
            $this->labels->setMany($m[1], (string) ($b['language'] ?? ''), $texts);
            return Response::json(['ok' => true]);
        }
        if ($method === 'GET' && preg_match('#^/products/([A-Za-z0-9._-]+)/labels$#', $path, $m)) {
            $labels = $this->labelSheet($m[1]);
            return $labels === null ? Response::error('This product has no package yet.', 404) : Response::json($labels + ['canEdit' => $access->canEditProduct($m[1])]);
        }
        if ($method === 'PUT' && preg_match('#^/products/([A-Za-z0-9._-]+)/owners$#', $path, $m)) {
            if (!in_array($m[1], array_column($this->packages->products(), 'id'), true)) {
                return Response::error('Not found.', 404);
            }
            $access->product($m[1]);
            $this->owners->set($m[1], $this->ownerList((array) ($this->jsonBody($body)['owners'] ?? []), false));
            return Response::json(['owners' => $this->owners->of($m[1])]);
        }
        if ($method === 'GET' && $path === '/products') {
            $owners = $this->owners->all();
            return Response::json(array_map(fn ($p) => $p + ['owners' => $owners[$p['id']] ?? [], 'canEdit' => $access->canEditProduct($p['id'])], $this->packages->products()));
        }
        if ($method === 'GET' && preg_match('#^/price-lists/([A-Za-z0-9_-]+)$#', $path, $m)) {
            $list = $this->prices->get($m[1]) ?? ['id' => $m[1], 'name' => '', 'currency' => 'EUR', 'lines' => [], 'discounts' => []];
            $list['lines'] = array_map(fn ($l) => $l + ['editable' => $access->canEditPriceCode($l['code'])], $list['lines']);
            return Response::json($list + ['canEditList' => $access->super]);
        }
        if ($method === 'PUT' && preg_match('#^/price-lists/([A-Za-z0-9_-]+)$#', $path, $m)) {
            $new = $this->jsonBody($body);
            $this->checkPriceListEdit($this->prices->get($m[1]), $new, $access);
            $this->prices->save($m[1], $new, (float) ($this->config['defaultVatPercent'] ?? 25.5));
            return Response::json(['ok' => true]);
        }
        if ($path === '/options' && $method === 'GET') {
            return Response::json(array_map(fn ($o) => $o + ['editable' => $access->canEditExtra($o['productId'])], $this->options->all()));
        }
        if ($path === '/options' && $method === 'PUT') {
            $new = array_values($this->jsonBody($body));
            $this->checkOptionsEdit($new, $access);
            $this->options->save($new);
            return Response::json(array_map(fn ($o) => $o + ['editable' => $access->canEditExtra($o['productId'])], $this->options->all()));
        }
        if ($path === '/settings' && $method === 'GET') {
            return Response::json($this->settings->all() + ['defaultVatPercent' => (float) ($this->config['defaultVatPercent'] ?? 25.5)]);
        }
        if ($path === '/settings' && $method === 'PUT') {
            $access->super('the settings');
            $this->settings->save($this->jsonBody($body));
            return Response::json($this->settings->all());
        }
        if ($path === '/users' && $method === 'GET') {
            return Response::json($this->auth->users());
        }
        if ($path === '/users' && $method === 'POST') {
            $access->super('users');
            $b = $this->jsonBody($body);
            $this->auth->addUser((string) ($b['email'] ?? ''), (string) ($b['password'] ?? ''), !empty($b['super']));
            return Response::json($this->auth->users());
        }
        if ($path === '/users' && $method === 'PUT') {
            $access->super('users');
            return $this->editUser($this->jsonBody($body), $access);
        }
        if ($path === '/account/password' && $method === 'POST') {
            if ($token === '') {
                return Response::error('The admin token has no password; sign in as a user.', 422);
            }
            $b = $this->jsonBody($body);
            if (!$this->auth->passwordMatches($access->email, (string) ($b['current'] ?? ''))) {
                return Response::error('Your current password is not right.', 422);
            }
            $this->auth->setPassword($access->email, (string) ($b['password'] ?? ''), $token);
            return Response::json(['ok' => true]);
        }
        if ($method === 'GET' && $path === '/quotes') {
            return Response::json(array_map(fn ($q) => $q + ['canEdit' => $access->canEditProduct($q['productId'])], $this->quotes->list()));
        }
        if ($method === 'GET' && preg_match('#^/quotes/([A-Za-z0-9]+)$#', $path, $m)) {
            $quote = $this->quotes->forAdmin($m[1]);
            return $quote === null ? Response::error('Not found.', 404) : Response::json($quote + ['canEdit' => $access->canEditProduct($quote['productId'])]);
        }
        if ($method === 'PUT' && preg_match('#^/quotes/([A-Za-z0-9]+)$#', $path, $m)) {
            $this->quoteAccess($m[1], $access);
            return Response::json($this->quotes->edit($m[1], $this->jsonBody($body), $access->email));
        }
        if ($method === 'GET' && preg_match('#^/quotes/([A-Za-z0-9]+)/pdf$#', $path, $m)) {
            $pdf = $this->quotes->pdf($m[1]);
            return $pdf === null ? Response::error('Not found.', 404) : self::pdf($pdf, $m[1]);
        }
        if ($method === 'POST' && preg_match('#^/quotes/([A-Za-z0-9]+)/send$#', $path, $m)) {
            $this->quoteAccess($m[1], $access);
            try {
                $this->quotes->send($m[1]);
            } catch (\RuntimeException $e) {
                return Response::error('The email could not be sent: ' . $e->getMessage(), 502);
            }
            return Response::json(['ok' => true]);
        }
        return Response::error('Not found.', 404);
    }

    /**
     * @param array<string,string> $query
     * @return array<string,mixed>
     * @throws Forbidden
     */
    private function startUpload(string $body, array $query, Access $access): array
    {
        $id = Manifest::fromJson(Manifest::canonical($body))->id();
        $isNew = !in_array($id, array_column($this->packages->products(), 'id'), true);
        if (!$isNew) {
            $access->product($id);
        }
        $owners = $this->ownerList(array_filter(explode(',', (string) ($query['owners'] ?? '')), fn ($e) => trim($e) !== ''), true);
        $started = $this->packages->startUpload($body);
        if ($isNew) {
            // The uploader owns it too, or a user could not send the files it still needs.
            $this->owners->set($id, $access->email === 'admin token' ? $owners : array_merge([$access->email], $owners));
        }
        return $started;
    }

    /**
     * Lowercased emails of existing users.
     * @param array<mixed> $emails
     * @return list<string>
     */
    private function ownerList(array $emails, bool $mayBeEmpty): array
    {
        $out = [];
        foreach ($emails as $e) {
            $e = strtolower(trim((string) $e));
            if ($this->auth->user($e) === null) {
                throw new \InvalidArgumentException("$e has no admin account.");
            }
            $out[] = $e;
        }
        if (!$mayBeEmpty && $out === []) {
            throw new \InvalidArgumentException('A product needs at least one owner.');
        }
        return array_values(array_unique($out));
    }

    /** @throws Forbidden */
    private function quoteAccess(string $id, Access $access): void
    {
        $quote = $this->quotes->forAdmin($id);
        if ($quote !== null && !$access->canEditProduct($quote['productId'])) {
            throw new Forbidden("Only the owners of {$quote['productId']} or a super admin can change its quotes.");
        }
    }

    /**
     * @param array<string,mixed>|null $old
     * @param array<string,mixed> $new
     * @throws Forbidden
     */
    private function checkPriceListEdit(?array $old, array $new, Access $access): void
    {
        if ($access->super) {
            return;
        }
        $norm = fn (array $ls) => array_column(array_map(fn ($l) => [
            'code' => trim((string) ($l['code'] ?? '')), 'label' => (string) ($l['label'] ?? ''), 'amount' => (int) ($l['amount'] ?? 0),
            'unit' => (string) ($l['unit'] ?? 'each'), 'vat' => round((float) ($l['vatPercent'] ?? -1), 2),
        ], $ls), null, 'code');
        $discounts = fn (array $ds) => array_map(fn ($d) => [(string) ($d['label'] ?? ''), isset($d['percent']) ? (float) $d['percent'] : null,
            isset($d['amount']) ? (int) $d['amount'] : null, (int) ($d['minNet'] ?? 0)], $ds);
        if ($old === null || (string) ($new['name'] ?? '') !== $old['name'] || ($new['currency'] ?? '') !== $old['currency']
            || $discounts((array) ($new['discounts'] ?? [])) !== $discounts($old['discounts'])) {
            throw new Forbidden('Only a super admin can change the price list name, currency or discounts.');
        }
        $before = $norm($old['lines']);
        $after = $norm((array) ($new['lines'] ?? []));
        foreach (array_unique(array_merge(array_keys($before), array_keys($after))) as $code) {
            $code = (string) $code;
            if (($before[$code] ?? null) != ($after[$code] ?? null) && !$access->canEditPriceCode($code)) {
                throw new Forbidden("Price code $code also prices products you do not own; ask a super admin to change it.");
            }
        }
    }

    /**
     * @param list<mixed> $new
     * @throws Forbidden
     */
    private function checkOptionsEdit(array $new, Access $access): void
    {
        if ($access->super) {
            return;
        }
        $key = fn (array $o) => [trim((string) ($o['label'] ?? '')), ($p = trim((string) ($o['productId'] ?? ''))) === '' ? null : $p, !empty($o['always'])];
        $before = [];
        foreach ($this->options->all() as $o) {
            $before[$o['code']] = $o;
        }
        $after = [];
        foreach ($new as $o) {
            $after[trim((string) (is_array($o) ? ($o['code'] ?? '') : ''))] = is_array($o) ? $o : [];
        }
        foreach (array_unique(array_merge(array_keys($before), array_keys($after))) as $code) {
            $code = (string) $code;
            $b = $before[$code] ?? null;
            $a = $after[$code] ?? null;
            if ($b !== null && $a !== null && $key($b) === $key($a)) {
                continue;
            }
            foreach ([$b, $a] as $side) {
                if ($side !== null && !$access->canEditExtra($key($side)[1])) {
                    throw new Forbidden("Extra $code is shared or belongs to a product you do not own; ask a super admin to change it.");
                }
            }
        }
    }

    /**
     * @param array<string,mixed> $b
     */
    private function editUser(array $b, Access $access): Response
    {
        $email = strtolower(trim((string) ($b['email'] ?? '')));
        if ($this->auth->user($email) === null) {
            return Response::error('Not found.', 404);
        }
        $self = $email === strtolower($access->email);
        if ($self && ((isset($b['active']) && !$b['active']) || (isset($b['super']) && !$b['super']))) {
            return Response::error('You cannot deactivate or demote your own account; another super admin can.', 422);
        }
        if (isset($b['password']) && $b['password'] !== '') {
            $this->auth->setPassword($email, (string) $b['password']);
        }
        if (isset($b['super'])) {
            $this->auth->setSuper($email, (bool) $b['super']);
        }
        if (isset($b['active'])) {
            $this->auth->setActive($email, (bool) $b['active']);
        }
        return Response::json($this->auth->users());
    }

    /**
     * Every label of the product's published package (else its newest ready one) beside the
     * admin's edits. Edits whose input or option the package no longer has are listed as orphans.
     * @return array<string,mixed>|null
     */
    private function labelSheet(string $productId): ?array
    {
        $manifest = $this->packages->publishedManifest($productId);
        if ($manifest === null) {
            foreach ($this->packages->products() as $p) {
                // Versions come newest first.
                $ready = $p['id'] === $productId ? array_values(array_filter($p['versions'], fn ($v) => $v['status'] === 'ready')) : [];
                if ($ready !== []) {
                    $manifest = $this->packages->manifest($productId, $ready[0]['version']);
                }
            }
        }
        if ($manifest === null) {
            return null;
        }
        $fallback = (string) ($this->config['defaultLanguage'] ?? 'en');
        $over = $this->labels->overrides($productId);
        $items = [['target' => 'product', 'what' => 'Product name', 'package' => Labels::normalize($manifest->product['name'] ?? null, $fallback)]];
        foreach ($manifest->inputs as $id => $in) {
            $label = Labels::normalize($in['label'] ?? null, $fallback);
            $items[] = ['target' => "input:$id", 'what' => 'Option', 'package' => $label];
            foreach ($in['type'] === 'list' ? $in['rows'] : [] as $row) {
                $items[] = ['target' => "row:$id:{$row['id']}", 'what' => 'Choice of ' . ($label[$fallback] ?? reset($label) ?: $id), 'package' => Labels::normalize($row['label'] ?? null, $fallback)];
            }
        }
        $languages = [$fallback];
        foreach ($items as &$item) {
            $item['edits'] = (object) ($over[$item['target']] ?? []);
            $languages = array_merge($languages, array_keys($item['package']), array_keys($over[$item['target']] ?? []));
            unset($over[$item['target']]);
        }
        unset($item);
        $orphans = [];
        foreach ($over as $target => $edits) {
            $orphans[] = ['target' => $target, 'edits' => $edits];
            $languages = array_merge($languages, array_keys($edits));
        }
        return ['productId' => $productId, 'version' => $manifest->version(), 'defaultLanguage' => $fallback,
            'languages' => array_values(array_unique($languages)), 'items' => $items, 'orphans' => $orphans];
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
    private function isAdmin(string $method, array $headers): bool
    {
        // The bearer token is for tools/upload-package.php; people use the sign-in page.
        $hash = (string) ($this->config['adminTokenSha256'] ?? '');
        if (preg_match('/^Bearer\s+(\S+)$/', $headers['authorization'] ?? '', $m)) {
            return $hash !== '' && hash_equals($hash, hash('sha256', $m[1]));
        }
        if ($this->auth->session($this->sessionCookie($headers)) === null) {
            return false;
        }
        // A custom header cannot be sent cross-site without CORS, which this API never allows.
        return $method === 'GET' || ($headers['x-cpq-admin'] ?? '') === '1';
    }
}
