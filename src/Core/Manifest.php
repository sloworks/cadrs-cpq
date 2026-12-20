<?php
declare(strict_types=1);

namespace Cpq\Core;

/**
 * A validated product package manifest: CADrs's `product.json` (format `cadrs-product`,
 * version 1) with the CPQ's `files` list and the pre-built `combinations`
 * (docs/package-format.md).
 */
final class Manifest
{
    public const FORMAT = 'cadrs-product';
    public const VERSION = 1;
    /** The `target` CADrs's Publish product package writes for the CPQ. */
    public const TARGET = 'cpq';
    private const ID = '/^[A-Za-z0-9_-]{1,64}$/';

    /**
     * @param array<string,mixed> $product id, version, name
     * @param array<string,array<string,mixed>> $inputs keyed by input id, in manifest order, normalized
     * @param list<array<string,mixed>> $rules
     * @param list<array{key:string,values:array<string,mixed>}> $combinations
     * @param array<string,array{size:int,sha256:string}> $files keyed by path
     * @param array<string,mixed> $raw
     */
    private function __construct(
        public readonly array $product,
        public readonly array $inputs,
        public readonly array $rules,
        public readonly array $combinations,
        public readonly array $files,
        public readonly array $raw,
    ) {
    }

    /** The version is the hash of the canonical manifest: CADrs's product.json has none. */
    public static function fromJson(string $json): self
    {
        $canonical = self::canonical($json);
        return self::fromArray(json_decode($canonical, true, 64, JSON_THROW_ON_ERROR), substr(hash('sha256', $canonical), 0, 16));
    }

    /**
     * A manifest read back from the database, with the version it was stored under. Hazard: do not
     * rehash it as fromJson() does; a database that changes characters (a latin1 table turns U+FFFD
     * into "?") gives another version, whose files the customer page then asks for in vain.
     */
    public static function stored(string $json, string $version): self
    {
        return self::fromArray(json_decode($json, true, 64, JSON_THROW_ON_ERROR), $version);
    }

    /** The manifest re-encoded, so the upload tool and the admin page's upload of one package get one version. */
    public static function canonical(string $json): string
    {
        $data = json_decode($json, true, 64, JSON_THROW_ON_ERROR);
        if (!is_array($data)) {
            throw new ManifestError('manifest.object');
        }
        return json_encode($data, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION);
    }

    /** @param array<string,mixed> $d */
    public static function fromArray(array $d, ?string $version = null): self
    {
        if (($d['format'] ?? null) !== self::FORMAT) {
            throw new ManifestError('manifest.format');
        }
        if (!is_int($d['version'] ?? null) || $d['version'] > self::VERSION) {
            throw new ManifestError('manifest.version', ['version' => json_encode($d['version'] ?? null)]);
        }
        // CADrs publishes for the CPQ or for the full viewer; a package from before `target` is the CPQ's.
        if (($d['target'] ?? self::TARGET) !== self::TARGET) {
            throw new ManifestError('manifest.target', ['target' => json_encode($d['target'])]);
        }
        $studio = $d['studio']['id'] ?? null;
        if (!is_string($studio) || !preg_match(self::ID, $studio)) {
            throw new ManifestError('manifest.studioId');
        }
        $product = [
            'id' => $studio,
            'version' => $version ?? substr(hash('sha256', json_encode($d, JSON_THROW_ON_ERROR)), 0, 16),
            'name' => $d['label'] ?? $d['name'] ?? $studio,
        ];

        $inputs = [];
        foreach ($d['inputs'] ?? [] as $i => $in) {
            $id = is_array($in) ? ($in['id'] ?? null) : null;
            if (!is_string($id) || !preg_match(self::ID, $id)) {
                throw new ManifestError('manifest.inputId', ['i' => $i]);
            }
            if (isset($inputs[$id])) {
                throw new ManifestError('manifest.inputTwice', ['id' => $id]);
            }
            $inputs[$id] = self::input($id, $in);
        }

        $rules = Rules::validate(array_values($d['rules'] ?? []), $inputs);

        $files = [];
        foreach ($d['files'] ?? [] as $i => $f) {
            $path = $f['path'] ?? null;
            if (!is_string($path) || !preg_match('#^[A-Za-z0-9_-][A-Za-z0-9._-]*(/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$#', $path) || str_contains($path, '..')) {
                throw new ManifestError('manifest.filePath', ['i' => $i]);
            }
            if (!is_int($f['size'] ?? null) || $f['size'] < 0 || !is_string($f['sha256'] ?? null) || !preg_match('/^[0-9a-f]{64}$/', $f['sha256'])) {
                throw new ManifestError('manifest.fileHash', ['path' => (string) $path]);
            }
            $files[$path] = ['size' => $f['size'], 'sha256' => $f['sha256']];
        }

        $combinations = [];
        foreach ($d['combinations'] ?? [] as $i => $c) {
            $key = $c['key'] ?? null;
            if (!is_string($key) || !preg_match(self::ID, $key)) {
                throw new ManifestError('manifest.combinationKey', ['i' => $i]);
            }
            if (!is_array($c['values'] ?? null) || array_diff_key($inputs, $c['values']) !== [] || array_diff_key($c['values'], $inputs) !== []) {
                throw new ManifestError('manifest.combinationValues', ['key' => $key]);
            }
            $combinations[] = ['key' => $key, 'values' => $c['values']];
        }

        return new self($product, $inputs, $rules, $combinations, $files, $d);
    }

    /**
     * CADrs's input as the CPQ uses it: `label` (else CADrs's name), a value's `kind` from its
     * unit and its `limits` at the top, a list's options as `rows`.
     *
     * @param array<string,mixed> $in
     * @return array<string,mixed>
     */
    private static function input(string $id, array $in): array
    {
        $out = ['id' => $id, 'name' => (string) ($in['name'] ?? $id), 'type' => $in['type'] ?? null];
        $out['label'] = $in['label'] ?? $out['name'];
        switch ($out['type']) {
            case 'value':
                $kind = ['mm' => 'length', 'deg' => 'angle', '' => 'number'][$in['unit'] ?? ''] ?? null;
                if ($kind === null) {
                    throw new ManifestError('manifest.unit', ['name' => $out['name'], 'unit' => json_encode($in['unit'])]);
                }
                $limits = (array) ($in['limits'] ?? []);
                $out += ['kind' => $kind, 'default' => (float) ($in['default'] ?? 0)];
                foreach (['min', 'max'] as $f) {
                    if (isset($limits[$f])) {
                        $out[$f] = (float) $limits[$f];
                    }
                }
                if (!empty($limits['allowed'])) {
                    $out['allowed'] = array_map('floatval', $limits['allowed']);
                }
                if (isset($in['step'])) {
                    $out['step'] = (float) $in['step'];
                    if ($out['step'] <= 0) {
                        throw new ManifestError('manifest.step', ['name' => $out['name']]);
                    }
                }
                if (!isset($out['allowed']) && !isset($out['min'], $out['max'], $out['step'])) {
                    throw new ManifestError('manifest.limits', ['name' => $out['name']]);
                }
                $l = ValueLimits::fromArray($out);
                if (($p = $l->problem($kind) ?? $l->check($out['default'], $kind)) !== null) {
                    throw new ManifestError('manifest.valueProblem', ['name' => $out['name'], 'problem' => $p]);
                }
                break;
            case 'list':
                $out['rows'] = [];
                foreach ($in['options'] ?? [] as $o) {
                    if (!is_string($o['id'] ?? null) || !preg_match(self::ID, $o['id'])) {
                        throw new ManifestError('manifest.rowId', ['name' => $out['name']]);
                    }
                    $out['rows'][] = ['id' => $o['id'], 'name' => (string) ($o['name'] ?? $o['id']), 'label' => $o['label'] ?? $o['name'] ?? $o['id']];
                }
                if ($out['rows'] === []) {
                    throw new ManifestError('manifest.noRows', ['name' => $out['name']]);
                }
                $out['default'] = $in['default'] ?? $out['rows'][0]['id'];
                if (!in_array($out['default'], array_column($out['rows'], 'id'), true)) {
                    throw new ManifestError('manifest.listDefault', ['name' => $out['name']]);
                }
                break;
            case 'checkbox':
                $out['default'] = (bool) ($in['default'] ?? false);
                break;
            default:
                throw new ManifestError('manifest.type', ['name' => $out['name'], 'type' => json_encode($out['type'])]);
        }
        return $out;
    }

    public function id(): string
    {
        return $this->product['id'];
    }

    public function version(): string
    {
        return $this->product['version'];
    }

    public function modelPath(string $key): string
    {
        return "combinations/$key/model.glb";
    }

    public function bomPath(string $key): string
    {
        return "combinations/$key/bom.json";
    }

    /** Combination keys that have a pre-built model in the package. @return list<string> */
    public function builtKeys(): array
    {
        $keys = [];
        foreach ($this->combinations as $c) {
            if (isset($this->files[$this->modelPath($c['key'])])) {
                $keys[] = $c['key'];
            }
        }
        sort($keys);
        return $keys;
    }

    /**
     * The floor plane of combination `$key` in its GLB's frame (its own in product.json, else
     * `$bomFloor` from its bom.json, else the product's), or null when none is well-formed:
     * `origin`, `normal` and optionally `xAxis`, the two axes non-zero and not parallel (docs/room.md).
     * The plane is CADrs's `cpq-floor-plane`; without one the room stands the model on its box.
     *
     * @return array{origin:list<float>,normal:list<float>,xAxis:list<float>}|null
     */
    public function floor(?string $key, mixed $bomFloor = null): ?array
    {
        $floor = is_array($bomFloor) ? $bomFloor : ($this->raw['floor'] ?? null);
        foreach ($this->raw['combinations'] ?? [] as $c) {
            if (($c['key'] ?? null) === $key && is_array($c['floor'] ?? null)) {
                $floor = $c['floor'];
            }
        }
        $vec = fn ($v) => is_array($v) && count($v) === 3 && array_is_list($v) && array_filter($v, fn ($x) => !is_int($x) && !is_float($x)) === []
            ? array_map('floatval', $v) : null;
        if (!is_array($floor)) {
            return null;
        }
        [$o, $n, $x] = [$vec($floor['origin'] ?? null), $vec($floor['normal'] ?? null), $vec($floor['xAxis'] ?? null)];
        if ($o === null || $n === null) {
            return null;
        }
        // Without its own x axis the plane takes the GLB's x, or its z where x is the normal.
        $x ??= abs($n[0]) > 0.9 * sqrt($n[0] ** 2 + $n[1] ** 2 + $n[2] ** 2) ? [0.0, 0.0, 1.0] : [1.0, 0.0, 0.0];
        $cross = [$n[1] * $x[2] - $n[2] * $x[1], $n[2] * $x[0] - $n[0] * $x[2], $n[0] * $x[1] - $n[1] * $x[0]];
        $len = fn ($v) => sqrt($v[0] ** 2 + $v[1] ** 2 + $v[2] ** 2);
        if ($len($n) < 1e-9 || $len($x) < 1e-9 || $len($cross) < 1e-6 * $len($n) * $len($x)) {
            return null;
        }
        return ['origin' => $o, 'normal' => $n, 'xAxis' => $x];
    }

    /**
     * The exploded view's steps for combination `$key` (its own in product.json, else `$bomSteps`
     * from its bom.json, else the product's), keeping only well-formed ones: `parts` and either
     * `direction` + `distance` or `rotate` (docs/package-format.md).
     *
     * @return list<array<string,mixed>>
     */
    public function explode(?string $key, mixed $bomSteps = null): array
    {
        $steps = is_array($bomSteps) && $bomSteps !== [] ? $bomSteps : ($this->raw['explode'] ?? []);
        foreach ($this->raw['combinations'] ?? [] as $c) {
            if (($c['key'] ?? null) === $key && is_array($c['explode'] ?? null) && $c['explode'] !== []) {
                $steps = $c['explode'];
            }
        }
        $vec = fn ($v) => is_array($v) && count($v) === 3 && array_is_list($v) && array_filter($v, fn ($x) => !is_int($x) && !is_float($x)) === []
            ? array_map('floatval', $v) : null;
        $num = fn ($v) => is_int($v) || is_float($v) ? (float) $v : null;
        $out = [];
        foreach (is_array($steps) ? $steps : [] as $i => $s) {
            $parts = $s['parts'] ?? null;
            if (!is_array($parts) || $parts === [] || array_filter($parts, fn ($p) => !is_string($p)) !== []) {
                continue;
            }
            $step = ['parts' => array_values($parts), 'order' => is_int($s['order'] ?? null) ? $s['order'] : $i];
            $r = $s['rotate'] ?? null;
            if (is_array($r) && $vec($r['point'] ?? null) && $vec($r['axis'] ?? null) && $num($r['angle'] ?? null) !== null) {
                $step['rotate'] = ['point' => $vec($r['point']), 'axis' => $vec($r['axis']), 'angle' => $num($r['angle'])];
            } elseif ($vec($s['direction'] ?? null) && $num($s['distance'] ?? null) !== null) {
                $step['direction'] = $vec($s['direction']);
                $step['distance'] = $num($s['distance']);
            } else {
                continue;
            }
            $out[] = $step;
        }
        return $out;
    }

    /** Default value of every input. @return array<string,mixed> */
    public function defaults(): array
    {
        return array_map(fn ($in) => $in['default'], $this->inputs);
    }
}
