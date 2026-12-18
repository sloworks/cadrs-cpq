<?php
declare(strict_types=1);

namespace Cpq\Core;

/**
 * A combination's `bom.json`, written in the shape of CADrs's `get_bom` (properties, columns,
 * rows of cells keyed by property label), as the rows Pricing reads. A row's Price code for CPQ
 * (`priceCode`; older packages' Price code), Area m² and Length m come from its parts' properties (`parts`) first, then from its own cells.
 */
final class Bom
{
    /**
     * @param array<string,mixed> $cadrs
     * @return array{partNumber:?string,description:?string,derived:array<string,mixed>,bom:list<array<string,mixed>>}
     */
    public static function fromCadrs(array $cadrs): array
    {
        $props = self::keyed((array) ($cadrs['properties'] ?? []));
        $parts = [];
        foreach ((array) ($cadrs['parts'] ?? []) as $id => $p) {
            $parts[(string) $id] = ['partNumber' => $p['partNumber'] ?? null]
                + self::keyed(array_map(self::plain(...), (array) ($p['properties'] ?? [])));
        }
        $rows = [];
        foreach ((array) ($cadrs['rows'] ?? []) as $r) {
            if (!empty($r['excluded'])) {
                continue;
            }
            $row = self::keyed((array) ($r['cells'] ?? []));
            $row['quantity'] = $r['quantity'] ?? $row['quantity'] ?? 1;
            foreach (['priceCode', 'areaM2', 'lengthM'] as $k) {
                $v = self::fromParts($parts, $r['parts'] ?? null, $row['partNumber'] ?? null, $k);
                if ($v !== null) {
                    $row[$k] = $v;
                }
            }
            $rows[] = $row;
        }
        return [
            'partNumber' => $props['partNumber'] ?? null,
            'description' => $props['description'] ?? null,
            'derived' => (array) ($cadrs['derived'] ?? []),
            'bom' => $rows,
        ];
    }

    /** "Part number" → partNumber, "Area m²" → areaM2. */
    public static function key(string $label): string
    {
        $words = preg_split('/[^A-Za-z0-9]+/', str_replace(['²', '³'], ['2', '3'], $label), -1, PREG_SPLIT_NO_EMPTY) ?: [];
        $out = '';
        foreach ($words as $i => $w) {
            $out .= $i === 0 ? strtolower($w) : ucfirst(strtolower($w));
        }
        return $out;
    }

    /**
     * The first non-empty value of property $key among a row's parts: by the row's part ids,
     * else the parts with the row's part number.
     * @param array<string,array<string,mixed>> $parts
     */
    private static function fromParts(array $parts, mixed $ids, mixed $partNumber, string $key): mixed
    {
        $mine = is_array($ids)
            ? array_map(fn ($id) => $parts[(string) $id] ?? [], $ids)
            : array_filter($parts, fn ($p) => $partNumber !== null && ($p['partNumber'] ?? null) === $partNumber);
        foreach ($mine as $p) {
            $v = $p[$key] ?? null;
            if ($v !== null && $v !== '') {
                return $v;
            }
        }
        return null;
    }

    /** A property value as CADrs writes it, plain or `{value, unit}`. */
    private static function plain(mixed $v): mixed
    {
        return is_array($v) && array_key_exists('value', $v) ? $v['value'] : $v;
    }

    /**
     * @param array<string,mixed> $cells
     * @return array<string,mixed>
     */
    private static function keyed(array $cells): array
    {
        $out = [];
        $forCpq = false;
        foreach ($cells as $label => $v) {
            $k = self::key((string) $label);
            // "Price code" is the property's name before CADrs renamed it, read when "Price code for CPQ" is empty.
            if ($k === 'priceCodeForCpq') {
                if ($v === null || $v === '') {
                    continue;
                }
                [$k, $forCpq] = ['priceCode', true];
            } elseif ($k === 'priceCode' && $forCpq) {
                continue;
            }
            $out[$k] = $v;
        }
        return $out;
    }
}
