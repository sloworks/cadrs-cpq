<?php
declare(strict_types=1);

namespace Cpq\Core;

/**
 * A combination's `bom.json`, written in the shape of CADrs's `get_bom` (properties, columns,
 * rows of cells keyed by property label), as the rows Pricing reads.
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
        $rows = [];
        foreach ((array) ($cadrs['rows'] ?? []) as $r) {
            if (!empty($r['excluded'])) {
                continue;
            }
            $row = self::keyed((array) ($r['cells'] ?? []));
            $row['quantity'] = $r['quantity'] ?? $row['quantity'] ?? 1;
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
     * @param array<string,mixed> $cells
     * @return array<string,mixed>
     */
    private static function keyed(array $cells): array
    {
        $out = [];
        foreach ($cells as $label => $v) {
            $out[self::key((string) $label)] = $v;
        }
        return $out;
    }
}
