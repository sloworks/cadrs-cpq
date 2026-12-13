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

    /** The manifest re-encoded, so the upload tool and the admin page's upload of one package get one version. */
    public static function canonical(string $json): string
    {
        $data = json_decode($json, true, 64, JSON_THROW_ON_ERROR);
        if (!is_array($data)) {
            throw new ManifestError('The manifest must be a JSON object.');
        }
        return json_encode($data, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION);
    }

    /** @param array<string,mixed> $d */
    public static function fromArray(array $d, ?string $version = null): self
    {
        if (($d['format'] ?? null) !== self::FORMAT) {
            throw new ManifestError('Not a CADrs product package (format cadrs-product).');
        }
        if (!is_int($d['version'] ?? null) || $d['version'] > self::VERSION) {
            throw new ManifestError('Unsupported product package version ' . json_encode($d['version'] ?? null) . '.');
        }
        $studio = $d['studio']['id'] ?? null;
        if (!is_string($studio) || !preg_match(self::ID, $studio)) {
            throw new ManifestError('studio.id is missing or has characters other than letters, digits, _ and -.');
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
                throw new ManifestError("inputs[$i].id is missing or has characters other than letters, digits, _ and -.");
            }
            if (isset($inputs[$id])) {
                throw new ManifestError("Input $id appears twice.");
            }
            $inputs[$id] = self::input($id, $in);
        }

        $rules = Rules::validate(array_values($d['rules'] ?? []), $inputs);

        $files = [];
        foreach ($d['files'] ?? [] as $i => $f) {
            $path = $f['path'] ?? null;
            if (!is_string($path) || !preg_match('#^[A-Za-z0-9_-][A-Za-z0-9._-]*(/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$#', $path) || str_contains($path, '..')) {
                throw new ManifestError("files[$i].path is not a plain relative path.");
            }
            if (!is_int($f['size'] ?? null) || $f['size'] < 0 || !is_string($f['sha256'] ?? null) || !preg_match('/^[0-9a-f]{64}$/', $f['sha256'])) {
                throw new ManifestError("File $path needs a size in bytes and a 64-character lowercase sha256.");
            }
            $files[$path] = ['size' => $f['size'], 'sha256' => $f['sha256']];
        }

        $combinations = [];
        foreach ($d['combinations'] ?? [] as $i => $c) {
            $key = $c['key'] ?? null;
            if (!is_string($key) || !preg_match(self::ID, $key)) {
                throw new ManifestError("combinations[$i].key is missing or has characters other than letters, digits, _ and -.");
            }
            if (!is_array($c['values'] ?? null) || array_diff_key($inputs, $c['values']) !== [] || array_diff_key($c['values'], $inputs) !== []) {
                throw new ManifestError("Combination $key needs a value for every input and no others.");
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
                    throw new ManifestError("Value input {$out['name']} has unit " . json_encode($in['unit']) . '; CADrs writes mm, deg or an empty unit.');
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
                        throw new ManifestError("Value input {$out['name']} needs a step above 0.");
                    }
                }
                if (!isset($out['allowed']) && !isset($out['min'], $out['max'], $out['step'])) {
                    throw new ManifestError("Value input {$out['name']} needs allowed values, or a minimum, maximum and step.");
                }
                $l = ValueLimits::fromArray($out);
                if (($p = $l->problem($kind) ?? $l->check($out['default'], $kind)) !== null) {
                    throw new ManifestError("Value input {$out['name']}: $p.");
                }
                break;
            case 'list':
                $out['rows'] = [];
                foreach ($in['options'] ?? [] as $o) {
                    if (!is_string($o['id'] ?? null) || !preg_match(self::ID, $o['id'])) {
                        throw new ManifestError("An option of list input {$out['name']} has an id other than letters, digits, _ and -.");
                    }
                    $out['rows'][] = ['id' => $o['id'], 'name' => (string) ($o['name'] ?? $o['id']), 'label' => $o['label'] ?? $o['name'] ?? $o['id']];
                }
                if ($out['rows'] === []) {
                    throw new ManifestError("List input {$out['name']} has no options.");
                }
                $out['default'] = $in['default'] ?? $out['rows'][0]['id'];
                if (!in_array($out['default'], array_column($out['rows'], 'id'), true)) {
                    throw new ManifestError("List input {$out['name']}: the default is not one of its options.");
                }
                break;
            case 'checkbox':
                $out['default'] = (bool) ($in['default'] ?? false);
                break;
            default:
                throw new ManifestError("Input {$out['name']} has unknown type " . json_encode($out['type']) . '.');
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

    /** Default value of every input. @return array<string,mixed> */
    public function defaults(): array
    {
        return array_map(fn ($in) => $in['default'], $this->inputs);
    }
}
