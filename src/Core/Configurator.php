<?php
declare(strict_types=1);

namespace Cpq\Core;

/**
 * Checks a customer's option values against a package: limits, allowed values,
 * the rules, and whether a pre-built combination exists.
 */
final class Configurator
{
    public function __construct(private readonly Manifest $manifest)
    {
    }

    /**
     * @param array<string,mixed> $values values from the customer; missing inputs take their default
     * @return array{values:array<string,mixed>,key:string,ok:bool,messages:list<string>}
     */
    public function check(array $values): array
    {
        $clean = [];
        $messages = [];
        foreach ($this->manifest->defaults() as $id => $default) {
            $raw = array_key_exists($id, $values) ? $values[$id] : $default;
            [$value, $error] = $this->normalize($id, $raw);
            $clean[$id] = $value;
            if ($error !== null) {
                $messages[] = $error;
            }
        }

        if ($messages === []) {
            $messages = Rules::check($this->manifest->rules, $this->manifest->inputs, $clean);
        }

        $key = self::key($this->manifest->keyInputs, $clean);
        if ($messages === [] && $this->manifest->files !== [] && !in_array($key, $this->manifest->builtKeys(), true)) {
            $messages[] = 'This combination has no model yet.';
        }

        return ['values' => $clean, 'key' => $key, 'ok' => $messages === [], 'messages' => $messages];
    }

    /**
     * @param list<string> $keyInputs
     * @param array<string,mixed> $values
     */
    public static function key(array $keyInputs, array $values): string
    {
        $parts = [];
        foreach ($keyInputs as $id) {
            $v = $values[$id];
            $parts[] = match (true) {
                is_bool($v) => $v ? '1' : '0',
                is_float($v) || is_int($v) => self::number($v),
                default => (string) $v,
            };
        }
        return implode('_', $parts);
    }

    public static function number(int|float $v): string
    {
        if ((float) (int) $v === (float) $v) {
            return (string) (int) $v;
        }
        return rtrim(rtrim(sprintf('%.6F', $v), '0'), '.');
    }

    /** @return array{0:mixed,1:?string} */
    private function normalize(string $id, mixed $raw): array
    {
        $in = $this->manifest->inputs[$id];
        $name = Labels::pick($in['label'] ?? null, 'en') ?? $id;
        switch ($in['type']) {
            case 'checkbox':
                return [filter_var($raw, FILTER_VALIDATE_BOOLEAN), null];
            case 'list':
                foreach ($in['rows'] as $row) {
                    if ($row['id'] === $raw) {
                        return [$raw, null];
                    }
                }
                return [$raw, "$name: unknown choice."];
            default:
                if (!is_numeric($raw)) {
                    return [$raw, "$name: enter a number."];
                }
                $v = (float) $raw;
                $error = ValueLimits::fromArray($in)->check($v, $in['kind']);
                if ($error !== null) {
                    return [$v, "$name: $error."];
                }
                if (isset($in['step']) && !isset($in['allowed'])) {
                    $steps = ($v - (float) $in['min']) / (float) $in['step'];
                    if (abs($steps - round($steps)) > 1e-6) {
                        return [$v, "$name: " . ValueLimits::show($v, $in['kind']) . ' is not in steps of ' . ValueLimits::show((float) $in['step'], $in['kind']) . ' from ' . ValueLimits::show((float) $in['min'], $in['kind']) . '.'];
                    }
                }
                return [$v, null];
        }
    }
}
