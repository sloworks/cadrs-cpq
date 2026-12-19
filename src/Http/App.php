<?php
declare(strict_types=1);

namespace Cpq\Http;

use Cpq\Core\Bom;
use Cpq\Core\Configurator;
use Cpq\Core\I18n;
use Cpq\Core\Labels;
use Cpq\Core\Manifest;
use Cpq\Core\Pricing;
use Cpq\Core\RoomQuote;
use Cpq\Core\UserError;
use Cpq\Infra\Access;
use Cpq\Infra\AdminAuth;
use Cpq\Infra\CategoryRepository;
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
 * Messages come in the language of ?lang=, else the Accept-Language header the pages send (I18n::fromRequest).
 *
 * Public:
 *   GET  /api/products?lang=en                      {categories: [{id, name, products: [id]}], products: [{id, name}]}: published only (a version in use, not unpublished)
 *   GET  /api/products/{id}?lang=en                 options, labels, rules and commercial options of the published version; room: starting colours, or null when the room is off; priceLines: whether the page lists the price lines
 *   POST /api/products/{id}/check                   {values, quantity?, extras?} -> key, messages, BOM, price preview, explode, floor
 *   GET  /api/products/{id}/files/{version}/{path}  a package file (GLB), cached forever
 *   POST /api/products/{id}/quotes                  {values, quantity, extras?, name, email, note?, language, image?} -> stored quote
 *   POST /api/room/check                            {items: [{product, values, quantity?, extras?}]} -> each item's ok, messages and price, and the room's total (docs/room.md)
 *   POST /api/room/quotes                           {room, items: [{product, values, quantity?, extras?, x, z, rotation}], name, email, note?, language, image?} -> stored room quote
 *   GET  /api/quotes/{id}?t=<secret>                the customer's quote, from the link in their email; a room quote's layout in room
 *   GET  /api/quotes/{id}/pdf?t=<secret>
 *   POST /api/quotes/{id}/accept                    {t}
 * Admin sign-in (no session needed):
 *   GET  /api/admin/me                              {signedIn, email, super, needsSetup, priceListId, languages, defaultLanguage}
 *   POST /api/admin/setup                           {token, email, password}: the first admin, with the config's admin token
 *   POST /api/admin/login                           {email, password} -> session cookie
 *   POST /api/admin/logout
 * Admin (session cookie plus header X-CPQ-Admin: 1, or Authorization: Bearer <admin token>, which acts as a super admin).
 * Every signed-in user reads everything; a write answers 403 to a user who may not make it (docs/admin-users.md).
 *   POST /api/admin/packages[?owners=a@x,b@y]       body = product.json with files -> {version, status, needed}; a new product's owners are the uploader and these
 *   PUT  /api/admin/packages/{id}/{version}/files/{path}   body = file bytes, or ?upload={uploadId} for one sent in chunks
 *   PUT  /api/admin/uploads/{uploadId}?offset=N     body = the next chunk of a large body (16-64 hex id) -> {received}; POST /packages?upload= takes a chunked manifest
 *   POST /api/admin/packages/{id}/{version}/publish
 *   POST /api/admin/packages/{id}/{version}/delete  an unpublished version no quote uses, and the files only it used -> {deleted, removedFiles}
 *   GET  /api/admin/products                        products with their package versions, owners, categories and canEdit
 *   POST /api/admin/products/{id}/delete            the product with its versions and quotes (its owners) -> {deleted, quotes, removedFiles}
 *   PUT  /api/admin/products/{id}/published         {published: bool}: unpublished products are kept but customers neither see nor quote them
 *   PUT  /api/admin/products/{id}/price-lines       {shown: bool}: hidden lines leave customers totals only, on the page (no parts list either) and in the quote PDF
 *   PUT  /api/admin/products/{id}/owners            {owners: [email]}: at least one, each an existing user
 *   PUT  /api/admin/products/{id}/categories        {categories: [id]}: at least one
 *   GET  /api/admin/categories                      [{id, label, labels, products}] in order
 *   PUT  /api/admin/categories                      [{id?, labels}] (super admin): without id is new, left out is removed, unless a product would be in none
 *   GET  /api/admin/products/{id}/labels            the package's labels beside the admin's edits, by language
 *   PUT  /api/admin/products/{id}/labels            {target, language, text} or {language, labels: {target: text}}; "" removes an edit
 *   GET  /api/admin/price-lists/{id}                with canEditList, each line's productId (null: every product) and editable, and products: [{id, name, codes}] their BOMs' price codes
 *   PUT  /api/admin/price-lists/{id}                {lines, discounts, currency?}; each line has productId or null, each discount productId or categoryId or neither; each line and discount has labels: {en, fi}; only changed lines are checked against the user
 *   GET  /api/admin/options                         commercial options, each with editable
 *   PUT  /api/admin/options                         [{code, labels: {en, fi}, productId?, always?, hidden?}]; only changed extras are checked against the user
 *   GET  /api/admin/settings
 *   PUT  /api/admin/settings                        seller details, order handler email, quote defaults, currency (super admin)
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
    private FileStore $files;
    private PriceRepository $prices;
    private LabelRepository $labels;
    private OptionRepository $options;
    private CategoryRepository $categories;
    private SettingsRepository $settings;
    private AdminAuth $auth;
    private QuoteService $quotes;
    /** The language of this request's messages. */
    private I18n $t;
    private string $defaultLanguage;
    private ProductOwners $owners;

    /** @param array<string,mixed> $config */
    public function __construct(private readonly \PDO $db, private readonly array $config, PackageService $packages, FileStore $files, Mailer $mailer)
    {
        $this->packages = $packages;
        $this->files = $files;
        $this->defaultLanguage = I18n::supported((string) ($config['defaultLanguage'] ?? 'en'));
        $this->t = new I18n($this->defaultLanguage);
        $this->prices = new PriceRepository($db, $this->defaultLanguage);
        $this->labels = new LabelRepository($db);
        $this->options = new OptionRepository($db, $this->defaultLanguage);
        $this->settings = new SettingsRepository($db);
        $this->auth = new AdminAuth($db, fn (): int => $this->settings->idleSeconds());
        $this->owners = new ProductOwners($db);
        $this->categories = new CategoryRepository($db, $this->defaultLanguage);
        $this->quotes = new QuoteService($db, $files, $mailer, $this->settings, (string) ($config['baseUrl'] ?? ''));
    }

    /**
     * @param array<string,string> $query
     * @param array<string,string> $headers lowercase names
     * @param string|null $bodyFile path to the raw request body, for file uploads
     */
    public function handle(string $method, string $path, array $query, array $headers, string $body, ?string $bodyFile = null): Response
    {
        $this->t = new I18n(I18n::fromRequest($query['lang'] ?? null, $headers['accept-language'] ?? null, $this->defaultLanguage));
        try {
            $path = '/' . trim($path, '/');
            if (str_starts_with($path, '/api/admin/')) {
                $sub = substr($path, strlen('/api/admin'));
                if (in_array($sub, ['/me', '/setup', '/login', '/logout'], true)) {
                    return $this->signIn($method, $sub, $headers, $body);
                }
                if (!$this->isAdmin($method, $headers)) {
                    return $this->error('err.signIn', 401);
                }
                $token = $this->sessionCookie($headers);
                $email = preg_match('/^Bearer\s/', $headers['authorization'] ?? '') === 1 ? null : $this->auth->session($token);
                $access = new Access($email ?? 'admin token', $email === null || ($this->auth->user($email)['super'] ?? false),
                    $this->owners, $this->packages, $this->options);
                try {
                    return $this->admin($method, $sub, $query, $body, $bodyFile, $access, $email === null ? '' : $token);
                } catch (Forbidden $e) {
                    return Response::error($e->in($this->t), 403);
                }
            }
            if ($method === 'GET' && $path === '/api/products') {
                return Response::json($this->publishedProducts($this->t->language));
            }
            if ($method === 'POST' && $path === '/api/room/quotes') {
                return $this->createRoomQuote($this->jsonBody($body));
            }
            if ($method === 'POST' && $path === '/api/room/check') {
                return Response::json($this->roomCheck($this->jsonBody($body), $this->t->language));
            }
            if (preg_match('#^/api/products/([A-Za-z0-9._-]+)(/.*)?$#', $path, $m)) {
                return $this->product($method, $m[1], $m[2] ?? '', $query, $body, $headers);
            }
            if (preg_match('#^/api/quotes/([A-Za-z0-9]+)(/pdf|/accept)?$#', $path, $m)) {
                return $this->customerQuote($method, $m[1], $m[2] ?? '', $query, $body);
            }
            return $this->error('err.notFound', 404);
        } catch (UserError $e) {
            return Response::error($e->in($this->t), 422);
        } catch (\JsonException $e) {
            return $this->error('err.badJson', 422, ['reason' => $e->getMessage()]);
        } catch (\InvalidArgumentException $e) {
            return Response::error($e->getMessage(), 422);
        }
    }

    /** @param array<string,mixed> $vars */
    private function error(string $key, int $status, array $vars = []): Response
    {
        return Response::error($this->t->t($key, $vars), $status);
    }

    /** @param array<string,string> $headers */
    private function product(string $method, string $id, string $rest, array $query, string $body, array $headers = []): Response
    {
        if ($method === 'GET' && preg_match('#^/files/([A-Za-z0-9._-]+)/(.+)$#', $rest, $m)) {
            $file = $this->packages->filePath($id, $m[1], $m[2]);
            if ($file === null || !is_file($file)) {
                return $this->error('err.notFound', 404);
            }
            $type = str_ends_with($m[2], '.glb') ? 'model/gltf-binary' : (str_ends_with($m[2], '.json') ? 'application/json' : (str_ends_with($m[2], '.png') ? 'image/png' : 'application/octet-stream'));
            // Package versions never change, so files can be cached for good.
            $out = ['Content-Type' => $type, 'Cache-Control' => 'public, max-age=31536000, immutable', 'Vary' => 'Accept-Encoding'];
            if ($type !== 'image/png' && str_contains($headers['accept-encoding'] ?? '', 'gzip')) {
                return new Response(200, '', $out + ['Content-Encoding' => 'gzip'], self::gzipped($file));
            }
            return new Response(200, '', $out, $file);
        }

        $manifest = $this->packages->publishedManifest($id, true);
        if ($manifest === null) {
            return $this->error('err.noProduct', 404);
        }

        if ($method === 'GET' && $rest === '') {
            return Response::json($this->publicConfig($manifest, $this->t->language));
        }
        if ($method === 'POST' && $rest === '/check') {
            return Response::json($this->forCustomers($this->check($manifest, $this->jsonBody($body), $this->t->language), $manifest->id()));
        }
        if ($method === 'POST' && $rest === '/quotes') {
            return $this->createQuote($manifest, $this->jsonBody($body));
        }
        return $this->error('err.notFound', 404);
    }

    /** @return array<string,mixed> */
    /** Published products and the categories that hold any of them. @return array{categories:list<array<string,mixed>>,products:list<array{id:string,name:string}>} */
    private function publishedProducts(string $lang): array
    {
        $products = [];
        foreach ($this->packages->products() as $p) {
            $m = $p['published'] === null || $p['hidden'] ? null : $this->packages->publishedManifest($p['id'], true);
            if ($m !== null) {
                $products[] = ['id' => $m->id(), 'name' => $this->productName($m, $lang)];
            }
        }
        $ids = array_column($products, 'id');
        $categories = [];
        foreach ($this->categories->all() as $c) {
            $in = array_values(array_filter($ids, fn ($id) => in_array($id, $c['products'], true)));
            if ($in !== []) {
                $categories[] = ['id' => $c['id'], 'name' => Labels::pick($c['labels'], $lang, $this->defaultLanguage) ?? $c['label'], 'products' => $in];
            }
        }
        return ['categories' => $categories, 'products' => $products];
    }

    private function productName(Manifest $m, string $lang): string
    {
        $name = Labels::merge($m->product['name'] ?? null, $this->labels->overrides($m->id())['product'] ?? [], $this->defaultLanguage);
        return $name[$lang] ?? $name[$this->defaultLanguage] ?? $m->id();
    }

    private function publicConfig(Manifest $m, string $lang): array
    {
        $over = $this->labels->overrides($m->id());
        $fallback = $this->defaultLanguage;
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
            'currency' => $this->priceList($lang)['currency'] ?? null,
            'options' => $this->offeredOptions($m->id(), $lang),
            'languages' => I18n::LANGUAGES,
            'room' => $this->settings->room(),
            'priceLines' => $this->packages->priceLinesShown($m->id()),
        ];
    }

    /**
     * A check or quote answer as the customer gets it: without the price lines and the parts list
     * (its code stays) of a product whose lines are hidden (Products > Price lines), so the page cannot show them.
     *
     * @param array<string,mixed> $result with price?
     * @return array<string,mixed>
     */
    private function forCustomers(array $result, string $productId): array
    {
        if (!$this->packages->priceLinesShown($productId)) {
            if (isset($result['price'])) {
                $result['price']['lines'] = [];
            }
            if (isset($result['bom'])) {
                $result['bom']['bom'] = [];
            }
        }
        return $result;
    }

    /** Commercial options offered on this product that are not hidden and have a price line, labelled in $lang. @return list<array{code:string,label:string,amount:int,always:bool}> */
    private function offeredOptions(string $productId, string $lang): array
    {
        $list = $this->prices->get((string) ($this->config['priceList'] ?? 'default'));
        $amounts = [];
        foreach ($list['lines'] ?? [] as $l) {
            if ($l['productId'] === null || $l['productId'] === $productId) {
                $amounts[$l['code']] = $l['productId'] === null ? ($amounts[$l['code']] ?? $l['amount']) : $l['amount'];
            }
        }
        $out = [];
        foreach ($this->options->forProduct($productId) as $o) {
            if (isset($amounts[$o['code']]) && !$o['hidden']) {
                $out[] = ['code' => $o['code'], 'label' => Labels::pick($o['labels'], $lang, $this->defaultLanguage) ?? $o['code'],
                    'amount' => (int) $amounts[$o['code']], 'always' => $o['always']];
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
        $t = new I18n($lang);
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

    /** @param array<string,mixed> $req @return array<string,mixed> messages, price line and extra labels in $lang */
    private function check(Manifest $m, array $req, string $lang): array
    {
        $labels = array_column($this->publicConfig($m, $lang)['inputs'], 'label', 'id');
        $result = (new Configurator($m))->check((array) ($req['values'] ?? []), $lang, $labels);
        if (!$result['ok']) {
            return $result;
        }
        $bom = null;
        $raw = null;
        $file = $result['key'] === null ? null : $this->packages->filePath($m->id(), $m->version(), $m->bomPath($result['key']));
        if ($file !== null && is_file($file)) {
            $raw = json_decode((string) file_get_contents($file), true, 64, JSON_THROW_ON_ERROR);
            $bom = Bom::fromCadrs($raw);
        }
        $result['bom'] = $bom;
        $result['modelUrl'] = $result['key'] !== null && isset($m->files[$m->modelPath($result['key'])])
            ? "/api/products/{$m->id()}/files/{$m->version()}/" . $m->modelPath($result['key']) : null;
        $result['explode'] = $m->explode($result['key'], $raw['explode'] ?? null);
        $result['floor'] = $m->floor($result['key'], $raw['floor'] ?? null);
        $pl = $this->priceList($lang, $m->id());
        if ($pl !== null && $bom !== null) {
            $chosen = array_map('strval', (array) ($req['extras'] ?? []));
            $result['extras'] = array_values(array_column(array_filter($this->offeredOptions($m->id(), $lang),
                fn ($o) => $o['always'] || in_array($o['code'], $chosen, true)), 'code'));
            $result['price'] = ['currency' => $pl['currency']] + $pl['pricing']->quote(
                $bom['bom'] ?? [],
                $result['extras'],
                max(1, min(100000, (int) ($req['quantity'] ?? 1))),
            );
        }
        return $result;
    }

    /** Most products one room check prices. */
    public const ROOM_MAX_ITEMS = 50;

    /**
     * Each item checked and priced as a single product is, and the room's total: the sum of the
     * items' prices, null when any item is refused or has no price.
     *
     * @param array<string,mixed> $req
     * @return array{items:list<array<string,mixed>>,total:?array<string,mixed>}
     */
    private function roomCheck(array $req, string $lang): array
    {
        $items = $req['items'] ?? null;
        if (!is_array($items) || !array_is_list($items) || count($items) > self::ROOM_MAX_ITEMS) {
            throw new UserError('err.roomItems', ['max' => self::ROOM_MAX_ITEMS]);
        }
        $manifests = [];
        $out = [];
        $total = ['currency' => null, 'net' => 0, 'discount' => 0, 'vat' => 0, 'gross' => 0];
        $complete = true;
        foreach ($items as $item) {
            $id = is_array($item) ? (string) ($item['product'] ?? '') : '';
            $m = $manifests[$id] ??= ($id === '' ? null : $this->packages->publishedManifest($id, true));
            if ($m === null) {
                $out[] = ['product' => $id, 'ok' => false, 'messages' => [$this->t->t('err.noProduct')], 'price' => null];
                $complete = false;
                continue;
            }
            $r = $this->forCustomers($this->check($m, $item, $lang), $id);
            $price = $r['price'] ?? null;
            $out[] = ['product' => $id, 'ok' => $r['ok'], 'messages' => $r['messages'] ?? [], 'price' => $price];
            if (!$r['ok'] || $price === null || ($total['currency'] !== null && $total['currency'] !== $price['currency'])) {
                $complete = false;
                continue;
            }
            $total['currency'] = $price['currency'];
            foreach (['net', 'discount', 'vat', 'gross'] as $k) {
                $total[$k] += $price[$k];
            }
        }
        return ['items' => $out, 'total' => $complete && $out !== [] ? $total : null];
    }

    /** @param array<string,mixed> $req */
    private function createQuote(Manifest $m, array $req): Response
    {
        $name = trim((string) ($req['name'] ?? ''));
        $email = trim((string) ($req['email'] ?? ''));
        // The quote, its labels and its emails are in the page's language; labels are keyed by base language (fi), browsers send fi-FI.
        $lang = I18n::supported((string) ($req['language'] ?? $this->t->language));
        if ($name === '' || !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            return $this->error('err.nameEmail', 422);
        }
        // The server always recalculates; the browser's price is only a preview.
        $checked = $this->check($m, $req, $lang);
        if (!$checked['ok'] || !isset($checked['price'])) {
            return Response::json(['error' => $this->t->t('err.cannotQuote'), 'messages' => $checked['messages']], 422);
        }
        $quantity = max(1, min(100000, (int) ($req['quantity'] ?? 1)));
        $productName = (string) $this->publicConfig($m, $lang)['product']['name'];
        $price = $this->packages->priceLinesShown($m->id()) ? $checked['price'] : Pricing::grouped($checked['price'], $productName);
        $created = $this->quotes->create([
            'productId' => $m->id(), 'version' => $m->version(), 'key' => $checked['key'] ?? '',
            'values' => $checked['values'], 'extras' => $checked['extras'], 'quantity' => $quantity,
            'name' => mb_substr($name, 0, 255), 'email' => $email, 'note' => mb_substr(trim((string) ($req['note'] ?? '')), 0, 4000),
            'language' => $lang, 'priceListId' => (string) ($this->config['priceList'] ?? 'default'),
            'price' => $price, 'productName' => $productName,
            'partNumber' => $checked['bom']['partNumber'] ?? null, 'options' => $this->describe($m, $checked['values'], $lang),
            'image' => self::jpegFromDataUrl((string) ($req['image'] ?? '')),
        ]);
        return Response::json($this->forCustomers($created + ['price' => $checked['price']], $m->id()), 201);
    }

    /**
     * A quote for every product in a room: each checked and priced as a single product, merged into
     * one quote of quantity 1 with the layout beside it (docs/room.md).
     *
     * @param array<string,mixed> $req
     */
    private function createRoomQuote(array $req): Response
    {
        $name = trim((string) ($req['name'] ?? ''));
        $email = trim((string) ($req['email'] ?? ''));
        $lang = I18n::supported((string) ($req['language'] ?? $this->t->language));
        if ($name === '' || !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            return $this->error('err.nameEmail', 422);
        }
        $items = $req['items'] ?? null;
        if (!is_array($items) || !array_is_list($items) || $items === [] || count($items) > self::ROOM_MAX_ITEMS) {
            throw new UserError('err.roomItems', ['max' => self::ROOM_MAX_ITEMS]);
        }
        $room = RoomQuote::room($req['room'] ?? null);
        $num = fn ($v) => is_int($v) || is_float($v) ? (float) $v : 0.0;
        $rows = [];
        foreach ($items as $i => $item) {
            $m = is_array($item) ? $this->packages->publishedManifest((string) ($item['product'] ?? ''), true) : null;
            if ($m === null) {
                throw new UserError('err.noProduct');
            }
            $checked = $this->check($m, $item, $lang);
            $productName = (string) $this->publicConfig($m, $lang)['product']['name'];
            if (!$checked['ok'] || !isset($checked['price'])) {
                return Response::json(['error' => $this->t->t('err.cannotQuote'), 'messages' => array_map(fn ($msg) => "$productName: $msg", $checked['messages'] ?? [])], 422);
            }
            $quantity = max(1, min(100000, (int) ($item['quantity'] ?? 1)));
            $rows[] = [
                'productId' => $m->id(), 'version' => $m->version(), 'key' => $checked['key'] ?? '', 'values' => $checked['values'],
                'extras' => $checked['extras'], 'quantity' => $quantity, 'name' => $productName,
                'partNumber' => $checked['bom']['partNumber'] ?? null, 'options' => $this->describe($m, $checked['values'], $lang),
                'price' => $this->packages->priceLinesShown($m->id()) ? $checked['price'] : Pricing::grouped($checked['price'], $productName, $quantity),
                'x' => $num($item['x'] ?? 0), 'z' => $num($item['z'] ?? 0), 'rotation' => $num($item['rotation'] ?? 0),
            ];
        }
        $price = RoomQuote::price($rows);
        $layout = ['format' => 'cpq-room', 'version' => 1, 'room' => $room, 'items' => array_map(fn ($r, $i) => [
            'id' => 'i' . ($i + 1), 'product' => $r['productId'], 'version' => $r['version'], 'values' => $r['values'],
            'quantity' => $r['quantity'], 'extras' => $r['extras'], 'x' => $r['x'], 'z' => $r['z'], 'rotation' => $r['rotation'],
        ], $rows, array_keys($rows))];
        $first = $rows[0];
        $created = $this->quotes->create([
            'productId' => $first['productId'], 'version' => $first['version'], 'key' => $first['key'],
            'values' => $first['values'], 'extras' => $first['extras'], 'quantity' => 1,
            'name' => mb_substr($name, 0, 255), 'email' => $email, 'note' => mb_substr(trim((string) ($req['note'] ?? '')), 0, 4000),
            'language' => $lang, 'priceListId' => (string) ($this->config['priceList'] ?? 'default'),
            'price' => $price, 'productName' => (new I18n($lang))->t('roomName', ['count' => array_sum(array_column($rows, 'quantity'))]),
            'partNumber' => null, 'options' => RoomQuote::options($rows),
            'image' => self::jpegFromDataUrl((string) ($req['image'] ?? '')), 'room' => $layout, 'items' => $rows,
        ]);
        // Lines of hidden products stay out of the answer; the room page shows only totals.
        $shown = $price;
        $shown['lines'] = array_values(array_filter($price['lines'], fn ($l) => !isset($l['group'])));
        return Response::json($created + ['price' => $shown], 201);
    }

    /** A gzip copy of a stored file, written beside it on first use: the hotel compresses neither PHP output nor .glb. */
    private static function gzipped(string $file): string
    {
        $gz = $file . '.gz';
        if (!is_file($gz)) {
            // Streamed in 1 MB pieces: gzencode of a whole 70 MB GLB can exceed the hotel's memory limit.
            $tmp = $gz . '.' . bin2hex(random_bytes(4));
            $in = fopen($file, 'rb');
            $out = gzopen($tmp, 'wb6');
            while (!feof($in)) {
                gzwrite($out, (string) fread($in, 1 << 20));
            }
            fclose($in);
            gzclose($out);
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
            return $pdf === null ? $this->error('err.badLink', 404) : $this->pdf($pdf, $id);
        }
        if ($method === 'GET' && $rest === '') {
            $view = $this->quotes->forCustomer($id, $token);
            return $view === null ? $this->error('err.badLink', 404) : Response::json($view);
        }
        return $this->error('err.notFound', 404);
    }

    /** The PDF, named in the quote's language. */
    private function pdf(string $bytes, string $id): Response
    {
        $name = (new I18n($this->quotes->language($id)))->t('file', ['id' => $id]);
        return new Response(200, $bytes, ['Content-Type' => 'application/pdf', 'Content-Disposition' => "inline; filename=\"$name\"", 'Cache-Control' => 'private, no-store']);
    }

    /** @param array<string,string> $headers */
    private function signIn(string $method, string $path, array $headers, string $body): Response
    {
        $cookie = $this->sessionCookie($headers);
        if ($method === 'GET' && $path === '/me') {
            $email = $this->auth->session($cookie);
            return Response::json(['signedIn' => $email !== null, 'email' => $email, 'super' => $email !== null && ($this->auth->user($email)['super'] ?? false),
                'needsSetup' => !$this->auth->hasUsers(), 'idleMinutes' => intdiv($this->settings->idleSeconds(), 60),
                'priceListId' => (string) ($this->config['priceList'] ?? 'default'), 'languages' => I18n::LANGUAGES, 'defaultLanguage' => $this->defaultLanguage]);
        }
        if ($method !== 'POST') {
            return $this->error('err.notFound', 404);
        }
        if ($path === '/logout') {
            $this->auth->logout($cookie);
            return new Response(200, '{"ok":true}', ['Content-Type' => 'application/json', 'Set-Cookie' => $this->cookie('', 0)]);
        }
        $b = $this->jsonBody($body);
        if ($path === '/setup') {
            if ($this->auth->hasUsers()) {
                return $this->error('err.adminExists', 409);
            }
            $hash = (string) ($this->config['adminTokenSha256'] ?? '');
            $typed = (string) ($b['token'] ?? '');
            if (preg_match('/^[0-9a-f]{64}$/', $hash) !== 1) {
                return $this->error('err.tokenHashConfig', 500);
            }
            if (hash_equals($hash, strtolower($typed))) {
                return $this->error('err.tokenIsHash', 401);
            }
            if (!hash_equals($hash, hash('sha256', $typed))) {
                return $this->error('err.tokenWrong', 401);
            }
            $this->auth->addUser((string) ($b['email'] ?? ''), (string) ($b['password'] ?? ''), true);
        }
        $token = $this->auth->login((string) ($b['email'] ?? ''), (string) ($b['password'] ?? ''));
        if ($token === null) {
            return $this->error('err.login', 401);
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
        // A body too large for the hotel goes up in chunks first; the request that uses it then
        // names the upload (?upload=id) instead of carrying it.
        if ($method === 'PUT' && preg_match('#^/uploads/([0-9a-f]{16,64})$#', $path, $m)) {
            $tmp = $bodyFile;
            if ($tmp === null) {
                $tmp = tempnam(sys_get_temp_dir(), 'cpq');
                file_put_contents($tmp, $body);
            }
            try {
                return Response::json(['received' => $this->files->appendChunk($m[1], (int) ($query['offset'] ?? 0), $tmp)]);
            } finally {
                if ($bodyFile === null) {
                    @unlink($tmp);
                }
            }
        }
        $upload = isset($query['upload']) ? (string) $query['upload'] : null;
        if ($method === 'POST' && $path === '/packages') {
            if ($upload !== null) {
                $body = (string) file_get_contents($this->files->staged($upload));
            }
            $started = $this->startUpload($body, $query, $access);
            if ($upload !== null) {
                $this->files->dropStaged($upload);
            }
            return Response::json($started);
        }
        if ($method === 'PUT' && preg_match('#^/packages/([A-Za-z0-9._-]+)/([A-Za-z0-9._-]+)/files/(.+)$#', $path, $m)) {
            $access->product($m[1]);
            if ($upload !== null) {
                $result = $this->packages->putFile($m[1], $m[2], $m[3], $this->files->staged($upload));
                $this->files->dropStaged($upload);
                return Response::json($result);
            }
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
            } catch (\OutOfBoundsException) {
                return $this->error('err.noVersion', 404, ['product' => $m[1], 'version' => $m[2]]);
            } catch (UploadError $e) {
                return Response::error($e->in($this->t), 409);
            }
        }
        if ($method === 'POST' && preg_match('#^/products/([A-Za-z0-9._-]+)/delete$#', $path, $m)) {
            $access->product($m[1]);
            try {
                return Response::json(['deleted' => $m[1]] + $this->packages->deleteProduct($m[1]));
            } catch (\OutOfBoundsException) {
                return $this->error('err.notFound', 404);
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
            return $labels === null ? $this->error('err.noPackage', 404) : Response::json($labels + ['canEdit' => $access->canEditProduct($m[1])]);
        }
        if ($method === 'PUT' && preg_match('#^/products/([A-Za-z0-9._-]+)/owners$#', $path, $m)) {
            if (!in_array($m[1], array_column($this->packages->products(), 'id'), true)) {
                return $this->error('err.notFound', 404);
            }
            $access->product($m[1]);
            $this->owners->set($m[1], $this->ownerList((array) ($this->jsonBody($body)['owners'] ?? []), false));
            return Response::json(['owners' => $this->owners->of($m[1])]);
        }
        if ($method === 'PUT' && preg_match('#^/products/([A-Za-z0-9._-]+)/published$#', $path, $m)) {
            if (!in_array($m[1], array_column($this->packages->products(), 'id'), true)) {
                return $this->error('err.notFound', 404);
            }
            $access->product($m[1]);
            $this->packages->setHidden($m[1], empty($this->jsonBody($body)['published']));
            return Response::json(['published' => !empty($this->jsonBody($body)['published'])]);
        }
        if ($method === 'PUT' && preg_match('#^/products/([A-Za-z0-9._-]+)/price-lines$#', $path, $m)) {
            if (!in_array($m[1], array_column($this->packages->products(), 'id'), true)) {
                return $this->error('err.notFound', 404);
            }
            $access->product($m[1]);
            $shown = !empty($this->jsonBody($body)['shown']);
            $this->packages->setPriceLines($m[1], $shown);
            return Response::json(['shown' => $shown]);
        }
        if ($method === 'PUT' && preg_match('#^/products/([A-Za-z0-9._-]+)/categories$#', $path, $m)) {
            if (!in_array($m[1], array_column($this->packages->products(), 'id'), true)) {
                return $this->error('err.notFound', 404);
            }
            $access->product($m[1]);
            $this->categories->setForProduct($m[1], (array) ($this->jsonBody($body)['categories'] ?? []));
            return Response::json(['categories' => $this->categories->of($m[1])]);
        }
        if ($path === '/categories' && $method === 'GET') {
            return Response::json($this->categories->all());
        }
        if ($path === '/categories' && $method === 'PUT') {
            $access->super('forbid.categories');
            $this->categories->save(array_values($this->jsonBody($body)), array_column($this->packages->products(), 'id'));
            return Response::json($this->categories->all());
        }
        if ($method === 'GET' && $path === '/products') {
            $owners = $this->owners->all();
            return Response::json(array_map(fn ($p) => $p + ['owners' => $owners[$p['id']] ?? [], 'categories' => $this->categories->of($p['id']), 'canEdit' => $access->canEditProduct($p['id'])], $this->packages->products()));
        }
        if ($method === 'GET' && preg_match('#^/price-lists/([A-Za-z0-9_-]+)$#', $path, $m)) {
            $list = $this->prices->get($m[1]) ?? ['id' => $m[1], 'currency' => 'EUR', 'lines' => [], 'discounts' => []];
            $list['lines'] = array_map(fn ($l) => $l + ['editable' => $this->canEditLine($access, $l)], $list['lines']);
            $products = array_map(fn ($p) => ['id' => $p['id'], 'name' => $p['name'], 'codes' => $this->packages->priceCodes($p['id'])], $this->packages->products());
            return Response::json($list + ['canEditList' => $access->super, 'products' => $products]);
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
            return Response::json($this->settingsView());
        }
        if ($path === '/settings' && $method === 'PUT') {
            $access->super('forbid.settings');
            $b = $this->jsonBody($body);
            if (isset($b['currency']) && !preg_match('/^[A-Za-z]{3}$/', trim((string) $b['currency']))) {
                throw new UserError('err.currency');
            }
            $this->settings->save($b);
            if (isset($b['currency'])) {
                $this->prices->setCurrency($this->priceListId(), (string) $b['currency']);
            }
            return Response::json($this->settingsView());
        }
        if ($path === '/users' && $method === 'GET') {
            return Response::json($this->auth->users());
        }
        if ($path === '/users' && $method === 'POST') {
            $access->super('forbid.users');
            $b = $this->jsonBody($body);
            $this->auth->addUser((string) ($b['email'] ?? ''), (string) ($b['password'] ?? ''), !empty($b['super']));
            return Response::json($this->auth->users());
        }
        if ($path === '/users' && $method === 'PUT') {
            $access->super('forbid.users');
            return $this->editUser($this->jsonBody($body), $access);
        }
        if ($path === '/account/password' && $method === 'POST') {
            if ($token === '') {
                return $this->error('err.tokenNoPassword', 422);
            }
            $b = $this->jsonBody($body);
            if (!$this->auth->passwordMatches($access->email, (string) ($b['current'] ?? ''))) {
                return $this->error('err.currentPassword', 422);
            }
            $this->auth->setPassword($access->email, (string) ($b['password'] ?? ''), $token);
            return Response::json(['ok' => true]);
        }
        if ($method === 'GET' && $path === '/quotes') {
            return Response::json(array_map(fn ($q) => $q + ['canEdit' => $access->canEditProduct($q['productId'])], $this->quotes->list()));
        }
        if ($method === 'GET' && preg_match('#^/quotes/([A-Za-z0-9]+)$#', $path, $m)) {
            $quote = $this->quotes->forAdmin($m[1]);
            return $quote === null ? $this->error('err.notFound', 404) : Response::json($quote + ['canEdit' => $access->canEditProduct($quote['productId'])]);
        }
        if ($method === 'PUT' && preg_match('#^/quotes/([A-Za-z0-9]+)$#', $path, $m)) {
            $this->quoteAccess($m[1], $access);
            return Response::json($this->quotes->edit($m[1], $this->jsonBody($body), $access->email));
        }
        if ($method === 'GET' && preg_match('#^/quotes/([A-Za-z0-9]+)/pdf$#', $path, $m)) {
            $pdf = $this->quotes->pdf($m[1]);
            return $pdf === null ? $this->error('err.notFound', 404) : $this->pdf($pdf, $m[1]);
        }
        if ($method === 'POST' && preg_match('#^/quotes/([A-Za-z0-9]+)/send$#', $path, $m)) {
            $this->quoteAccess($m[1], $access);
            try {
                $this->quotes->send($m[1]);
            } catch (\RuntimeException $e) {
                return $this->error('err.mailFailed', 502, ['reason' => $e->getMessage()]);
            }
            return Response::json(['ok' => true]);
        }
        return $this->error('err.notFound', 404);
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
            $this->categories->ensure($id);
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
                throw new UserError('err.noUser', ['email' => $e]);
            }
            $out[] = $e;
        }
        if (!$mayBeEmpty && $out === []) {
            throw new UserError('err.noOwner');
        }
        return array_values(array_unique($out));
    }

    /**
     * An item's labels by language as saved, to tell a changed label from an unchanged one.
     * @param array<string,mixed> $item
     */
    private function labelKey(array $item): ?string
    {
        $typed = $item['labels'] ?? $item['label'] ?? null;
        $all = Labels::toColumns(is_object($typed) ? (array) $typed : $typed, $this->defaultLanguage)[1];
        if ($all === null) {
            return null;
        }
        $a = json_decode($all, true);
        ksort($a);
        return json_encode($a, JSON_UNESCAPED_UNICODE);
    }

    /** @throws Forbidden */
    private function quoteAccess(string $id, Access $access): void
    {
        $quote = $this->quotes->forAdmin($id);
        if ($quote !== null && !$access->canEditProduct($quote['productId'])) {
            throw new Forbidden('forbid.quote', ['product' => $quote['productId']]);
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
            'key' => ($l['productId'] ?? '') . "\n" . trim((string) ($l['code'] ?? '')),
            'productId' => ($l['productId'] ?? null) ?: null, 'code' => trim((string) ($l['code'] ?? '')), 'label' => $this->labelKey($l), 'amount' => (int) ($l['amount'] ?? 0),
            'unit' => (string) ($l['unit'] ?? 'each'), 'vat' => round((float) ($l['vatPercent'] ?? -1), 2),
        ], $ls), null, 'key');
        $discounts = fn (array $ds) => array_map(fn ($d) => [($d['productId'] ?? null) ?: null, ($d['categoryId'] ?? null) ?: null, $this->labelKey($d), isset($d['percent']) ? (float) $d['percent'] : null,
            isset($d['amount']) ? (int) $d['amount'] : null, (int) ($d['minNet'] ?? 0)], $ds);
        if ($old === null || (isset($new['currency']) && $new['currency'] !== $old['currency'])
            || $discounts((array) ($new['discounts'] ?? [])) !== $discounts($old['discounts'])) {
            throw new Forbidden('forbid.priceList');
        }
        $before = $norm($old['lines']);
        $after = $norm((array) ($new['lines'] ?? []));
        foreach (array_unique(array_merge(array_keys($before), array_keys($after))) as $key) {
            $line = $after[$key] ?? $before[$key];
            if (($before[$key] ?? null) != ($after[$key] ?? null) && !$this->canEditLine($access, $line)) {
                throw new Forbidden('forbid.priceCode', ['code' => $line['code']]);
            }
        }
    }

    /** A product's own line belongs to its owners; a shared line follows the products its code prices. @param array<string,mixed> $line */
    private function canEditLine(Access $access, array $line): bool
    {
        return ($line['productId'] ?? null) ? $access->canEditProduct((string) $line['productId']) : $access->canEditPriceCode((string) $line['code']);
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
        $key = fn (array $o) => [$this->labelKey($o), ($p = trim((string) ($o['productId'] ?? ''))) === '' ? null : $p, !empty($o['always']), !empty($o['hidden'])];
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
                    throw new Forbidden('forbid.extra', ['code' => $code]);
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
            return $this->error('err.notFound', 404);
        }
        $self = $email === strtolower($access->email);
        if ($self && ((isset($b['active']) && !$b['active']) || (isset($b['super']) && !$b['super']))) {
            return $this->error('err.ownAccount', 422);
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
        $fallback = $this->defaultLanguage;
        $over = $this->labels->overrides($productId);
        // kind and parent let the page say "Product name", "Option", "Choice of <option>" in its own language.
        $items = [['target' => 'product', 'kind' => 'product', 'package' => Labels::normalize($manifest->product['name'] ?? null, $fallback)]];
        foreach ($manifest->inputs as $id => $in) {
            $label = Labels::normalize($in['label'] ?? null, $fallback);
            $items[] = ['target' => "input:$id", 'kind' => 'input', 'package' => $label];
            foreach ($in['type'] === 'list' ? $in['rows'] : [] as $row) {
                $items[] = ['target' => "row:$id:{$row['id']}", 'kind' => 'row', 'parent' => $label[$fallback] ?? reset($label) ?: $id, 'package' => Labels::normalize($row['label'] ?? null, $fallback)];
            }
        }
        $languages = array_merge([$fallback], I18n::LANGUAGES);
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

    /** The price list with its line labels in $lang. @return array{currency:string,pricing:\Cpq\Core\Pricing}|null */
    /** @return array<string,mixed> the settings with the price list's currency */
    private function settingsView(): array
    {
        return $this->settings->all() + ['currency' => $this->prices->currency($this->priceListId()), 'defaultVatPercent' => (float) ($this->config['defaultVatPercent'] ?? 25.5)];
    }

    private function priceListId(): string
    {
        return (string) ($this->config['priceList'] ?? 'default');
    }

    private function priceList(string $lang, ?string $productId = null): ?array
    {
        return $this->prices->load((string) ($this->config['priceList'] ?? 'default'), (float) ($this->config['defaultVatPercent'] ?? 25.5), $lang, $productId);
    }

    /** @return array<string,mixed> */
    private function jsonBody(string $body): array
    {
        $d = json_decode($body === '' ? '{}' : $body, true, 64, JSON_THROW_ON_ERROR);
        if (!is_array($d)) {
            throw new UserError('err.jsonObject');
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
