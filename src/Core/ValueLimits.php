<?php
declare(strict_types=1);

namespace Cpq\Core;

/**
 * A Value input's range (ends included) and allowed values, as CADrs's `ValueLimits`
 * (cadrs_core::configuration) checks them, with the same messages.
 */
final class ValueLimits
{
    /** @param list<float> $allowed */
    public function __construct(
        public readonly ?float $min = null,
        public readonly ?float $max = null,
        public readonly array $allowed = [],
    ) {
    }

    /** @param array<string,mixed> $a an input or a restrict effect: min, max, allowed */
    public static function fromArray(array $a): self
    {
        return new self(
            isset($a['min']) ? (float) $a['min'] : null,
            isset($a['max']) ? (float) $a['max'] : null,
            array_map('floatval', $a['allowed'] ?? []),
        );
    }

    /** Why $x breaks them ("2000 mm is above the maximum, 1800 mm"), or null. */
    public function check(float $x, string $kind): ?string
    {
        if ($this->min !== null && $x < $this->min - self::tolerance($this->min)) {
            return self::show($x, $kind) . ' is below the minimum, ' . self::show($this->min, $kind);
        }
        if ($this->max !== null && $x > $this->max + self::tolerance($this->max)) {
            return self::show($x, $kind) . ' is above the maximum, ' . self::show($this->max, $kind);
        }
        if ($this->allowed !== [] && !array_filter($this->allowed, fn ($a) => self::same($a, $x))) {
            $list = implode(', ', array_map(fn ($a) => self::show($a, $kind), $this->allowed));
            return self::show($x, $kind) . " is not one of the allowed values ($list)";
        }
        return null;
    }

    /** Why they can't be used: a minimum above the maximum, an allowed value outside them. */
    public function problem(string $kind): ?string
    {
        if ($this->min !== null && $this->max !== null && $this->min > $this->max) {
            return 'the minimum, ' . self::show($this->min, $kind) . ', is above the maximum, ' . self::show($this->max, $kind);
        }
        $range = new self($this->min, $this->max);
        foreach ($this->allowed as $a) {
            if (($e = $range->check($a, $kind)) !== null) {
                return "an allowed value: $e";
            }
        }
        return null;
    }

    /** Equal up to rounding, as CADrs compares values (1 cm and 10 mm, both stored in mm). */
    public static function same(float $a, float $b): bool
    {
        return abs($a - $b) <= self::tolerance($a);
    }

    private static function tolerance(float $x): float
    {
        return 1e-9 * max(abs($x), 1.0);
    }

    /** A value with its unit: CADrs stores lengths in mm and angles in degrees. */
    public static function show(float $v, string $kind): string
    {
        return Configurator::number($v) . match ($kind) {
            'length' => ' mm',
            'angle' => ' deg',
            default => '',
        };
    }
}
