<?php
declare(strict_types=1);

namespace Cpq\Core;

/** A validated product package manifest (docs/package-format.md, format version 0). */
final class Manifest
{
    public const FORMAT = 'cadrs-cpq-package';
    public const FORMAT_VERSION = 0;

    /**
     * @param array<string,mixed> $product
     * @param array<string,array<string,mixed>> $inputs keyed by input id, in manifest order
     * @param list<array<string,mixed>> $rules
     * @param list<string> $keyInputs
     * @param array<string,array{size:int,sha256:string}> $files keyed by path
     * @param array<string,mixed> $raw
     */
    private function __construct(
        public readonly array $product,
        public readonly array $inputs,
        public readonly array $rules,
        public readonly array $keyInputs,
        public readonly array $files,
        public readonly array $raw,
    ) {
    }

    public static function fromJson(string $json): self
    {
        $data = json_decode($json, true, 64, JSON_THROW_ON_ERROR);
        if (!is_array($data)) {
            throw new ManifestError('The manifest must be a JSON object.');
        }
        return self::fromArray($data);
    }

    /** @param array<string,mixed> $d */
    public static function fromArray(array $d): self
    {
        if (($d['format'] ?? null) !== self::FORMAT) {
            throw new ManifestError('Not a CADrs CPQ package manifest.');
        }
        if (($d['formatVersion'] ?? null) !== self::FORMAT_VERSION) {
            throw new ManifestError('Unsupported formatVersion ' . json_encode($d['formatVersion'] ?? null) . '.');
        }
        $product = $d['product'] ?? null;
        foreach (['id', 'version'] as $f) {
            if (!is_array($product) || !is_string($product[$f] ?? null) || !preg_match('/^[A-Za-z0-9._-]{1,64}$/', $product[$f])) {
                throw new ManifestError("product.$f is missing or has characters other than letters, digits, . _ -");
            }
        }

        $inputs = [];
        foreach ($d['inputs'] ?? [] as $i => $in) {
            $id = is_array($in) ? ($in['id'] ?? null) : null;
            if (!is_string($id) || !preg_match('/^[A-Za-z_][A-Za-z0-9_]*$/', $id)) {
                throw new ManifestError("inputs[$i].id is missing or not a valid name.");
            }
            if (isset($inputs[$id])) {
                throw new ManifestError("Input $id appears twice.");
            }
            $type = $in['type'] ?? null;
            if ($type === 'value') {
                $stepped = isset($in['allowed']) || (isset($in['min'], $in['max'], $in['step']));
                if (!$stepped) {
                    throw new ManifestError("Value input $id needs either allowed values or min, max and step.");
                }
                if (isset($in['allowed']) && (!is_array($in['allowed']) || $in['allowed'] === [])) {
                    throw new ManifestError("Value input $id has an empty allowed list.");
                }
                if (isset($in['step']) && (float) $in['step'] <= 0) {
                    throw new ManifestError("Value input $id needs a step above 0.");
                }
            } elseif ($type === 'list') {
                if (!is_array($in['rows'] ?? null) || $in['rows'] === []) {
                    throw new ManifestError("List input $id has no rows.");
                }
                foreach ($in['rows'] as $row) {
                    if (!is_string($row['id'] ?? null) || !preg_match('/^[A-Za-z0-9-]+$/', $row['id'])) {
                        throw new ManifestError("A row of list input $id has an id other than letters, digits and -.");
                    }
                }
            } elseif ($type !== 'checkbox') {
                throw new ManifestError("Input $id has unknown type " . json_encode($type) . '.');
            }
            $inputs[$id] = $in;
        }

        $rules = [];
        foreach ($d['rules'] ?? [] as $i => $r) {
            $kind = $r['kind'] ?? null;
            if (!in_array($kind, ['drive', 'restrict'], true) || !is_string($r['when'] ?? null)) {
                throw new ManifestError("rules[$i] needs kind drive or restrict, and a when condition.");
            }
            if ($kind === 'restrict' && !is_string($r['require'] ?? null)) {
                throw new ManifestError("Restrict rule rules[$i] needs a require condition.");
            }
            $exprs = $kind === 'restrict' ? [$r['when'], $r['require']] : [$r['when']];
            foreach ($exprs as $expr) {
                foreach (Expression::identifiers($expr) as $ref) {
                    if (!isset($inputs[$ref])) {
                        throw new ManifestError("Rule " . ($r['id'] ?? $i) . " refers to unknown input $ref.");
                    }
                }
            }
            $rules[] = $r;
        }

        $keyInputs = $d['combinations']['keyInputs'] ?? array_keys($inputs);
        foreach ($keyInputs as $k) {
            if (!isset($inputs[$k])) {
                throw new ManifestError("combinations.keyInputs names unknown input $k.");
            }
        }

        $files = [];
        foreach ($d['files'] ?? [] as $i => $f) {
            $path = $f['path'] ?? null;
            if (!is_string($path) || !preg_match('#^[A-Za-z0-9_-]+(/[A-Za-z0-9._-]+)*$#', $path) || str_contains($path, '..')) {
                throw new ManifestError("files[$i].path is not a plain relative path.");
            }
            if (!is_int($f['size'] ?? null) || $f['size'] < 0 || !is_string($f['sha256'] ?? null) || !preg_match('/^[0-9a-f]{64}$/', $f['sha256'])) {
                throw new ManifestError("File $path needs a size in bytes and a 64-character lowercase sha256.");
            }
            $files[$path] = ['size' => $f['size'], 'sha256' => $f['sha256']];
        }

        return new self($product, $inputs, $rules, array_values($keyInputs), $files, $d);
    }

    public function id(): string
    {
        return $this->product['id'];
    }

    public function version(): string
    {
        return $this->product['version'];
    }

    /** Combination keys that have a pre-built model in the package. @return list<string> */
    public function builtKeys(): array
    {
        $keys = [];
        foreach (array_keys($this->files) as $path) {
            if (preg_match('#^combinations/(.+)\.glb$#', $path, $m)) {
                $keys[] = $m[1];
            }
        }
        sort($keys);
        return $keys;
    }

    /** Default value of every input. @return array<string,mixed> */
    public function defaults(): array
    {
        $out = [];
        foreach ($this->inputs as $id => $in) {
            $out[$id] = $in['default'] ?? match ($in['type']) {
                'value' => $in['allowed'][0] ?? $in['min'],
                'list' => $in['rows'][0]['id'],
                'checkbox' => false,
            };
        }
        return $out;
    }
}
