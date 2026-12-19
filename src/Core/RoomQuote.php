<?php
declare(strict_types=1);

namespace Cpq\Core;

/**
 * A room quote as one quote (docs/room.md): its products' prices merged into one list of lines, so
 * the PDF, the order handler's edit and the emails treat it as any quote of quantity 1.
 */
final class RoomQuote
{
    /** Most corners an outline may have. */
    public const MAX_CORNERS = 64;

    /**
     * Each product's lines labelled with its name, their quantity times the product's, and its
     * discounts likewise; totals over everything. Grouped lines (Pricing::grouped) get the item's
     * quantity and position, so each item is its own row in the PDF.
     *
     * @param list<array{name:string,quantity:int,price:array<string,mixed>}> $items each price is Pricing::quote() plus currency
     * @return array<string,mixed> Pricing::quote()'s shape plus currency
     */
    public static function price(array $items): array
    {
        $lines = [];
        $missing = [];
        $discounts = [];
        $discount = 0;
        $currency = null;
        foreach ($items as $n => $item) {
            $p = $item['price'];
            $currency ??= $p['currency'];
            if ($p['currency'] !== $currency) {
                throw new \InvalidArgumentException('A room quote is in one currency.');
            }
            foreach ($p['lines'] as $l) {
                $lines[] = ['label' => "{$item['name']}: {$l['label']}",
                    'factor' => round((float) $l['factor'] * ($l['unit'] === 'order' ? 1 : $item['quantity']), 4)]
                    + (isset($l['group']) ? ['groupQuantity' => $item['quantity'], 'groupItem' => $n] : []) + $l;
            }
            foreach ($p['missing'] ?? [] as $code) {
                $missing[] = $code;
            }
            foreach ($p['discounts'] ?? [] as $d) {
                $discounts[] = ['label' => "{$item['name']}: " . (trim((string) ($d['label'] ?? '')) ?: '–')] + $d;
            }
            $discount += (int) $p['discount'];
        }
        // Lines carry their product's quantity in factor; the quote's quantity is 1.
        return ['currency' => $currency, 'lines' => $lines, 'missing' => array_values(array_unique($missing))]
            + Pricing::totals($lines, $discount) + ['discounts' => $discounts];
    }

    /**
     * The Configuration rows of the PDF: each product's name and quantity, then its options.
     *
     * @param list<array{name:string,quantity:int,partNumber:?string,options:list<array{0:string,1:string}>}> $items
     * @return list<array{0:string,1:string}>
     */
    public static function options(array $items): array
    {
        $out = [];
        foreach ($items as $item) {
            $out[] = ["{$item['name']} × {$item['quantity']}", (string) ($item['partNumber'] ?? '')];
            foreach ($item['options'] as [$label, $value]) {
                $out[] = ["   $label", $value];
            }
        }
        return $out;
    }

    /**
     * The room part of a layout the page sent, kept only when well-formed: outline, walls, colours
     * and the shape it came from.
     *
     * @return array<string,mixed>
     * @throws UserError
     */
    public static function room(mixed $room): array
    {
        $num = fn ($v) => is_int($v) || is_float($v) ? (float) $v : null;
        $outline = is_array($room) ? ($room['outline'] ?? null) : null;
        if (!is_array($outline) || !array_is_list($outline) || count($outline) < 3 || count($outline) > self::MAX_CORNERS) {
            throw new UserError('err.roomLayout');
        }
        $points = [];
        foreach ($outline as $p) {
            $x = is_array($p) && array_is_list($p) && count($p) === 2 ? $num($p[0]) : null;
            $z = $x === null ? null : $num($p[1]);
            if ($z === null || abs($x) > 1000 || abs($z) > 1000) {
                throw new UserError('err.roomLayout');
            }
            $points[] = [$x, $z];
        }
        $walls = [];
        foreach (is_array($room['walls'] ?? null) ? $room['walls'] : [] as $w) {
            $from = $w['from'] ?? null;
            $to = $w['to'] ?? null;
            $h = $num($w['height'] ?? null);
            if (!is_int($from) || !is_int($to) || $from < 0 || $to < 0 || $from >= count($points) || $to >= count($points) || $h === null || $h <= 0 || $h > 20) {
                throw new UserError('err.roomLayout');
            }
            $walls[] = ['from' => $from, 'to' => $to, 'height' => $h];
        }
        $colour = fn ($v, $d) => is_string($v) && preg_match('/^#[0-9a-fA-F]{6}$/', $v) ? $v : $d;
        $shape = $room['shape'] ?? null;
        $shape = is_array($shape) && ($shape['kind'] ?? null) === 'rectangle' && is_int($shape['width'] ?? null) && is_int($shape['length'] ?? null)
            ? ['kind' => 'rectangle', 'width' => $shape['width'], 'length' => $shape['length']] : null;
        return ['shape' => $shape, 'outline' => $points, 'walls' => $walls,
            'floorColor' => $colour($room['floorColor'] ?? null, '#d9d3c7'), 'wallColor' => $colour($room['wallColor'] ?? null, '#efede8')];
    }
}
