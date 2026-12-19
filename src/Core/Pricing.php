<?php
declare(strict_types=1);

namespace Cpq\Core;

/**
 * List-price calculation. Amounts are integer minor units (cents) to avoid rounding drift.
 *
 * Price lines are keyed by price code: a BOM part number, or a code the admin gives a
 * commercial option (delivery, assembly). Units:
 *   each : amount × BOM quantity
 *   m2   : amount × areaM2 × BOM quantity (for example an oak top priced per m²)
 *   m    : amount × lengthM × BOM quantity (for example a leg or rail priced per metre)
 *   fixed: amount once per configured product, whatever the quantity in the BOM
 *
 * The server always recalculates on a quote request; the browser's figure is a preview.
 */
final class Pricing
{
    /**
     * @param array<string,array{amount:int,unit?:string,vatPercent?:float,label?:string}> $priceLines
     * @param list<array{percent?:float,amount?:int,minNet?:int,label?:string}> $discounts the ones that apply to this product
     */
    public function __construct(
        private readonly array $priceLines,
        private readonly array $discounts = [],
        private readonly float $defaultVatPercent = 25.5,
    ) {
    }

    /**
     * @param list<array<string,mixed>> $bom rows from combinations/<key>.json
     * @param list<string> $extraCodes price codes of commercial options the customer chose
     * @return array{lines:list<array<string,mixed>>,missing:list<string>,net:int,discount:int,discounts:list<array{label:?string,percent?:float,amount:int}>,vat:int,gross:int}
     *   discounts: each one applied, for the page and the PDF; discount is their sum, capped at net
     */
    public function quote(array $bom, array $extraCodes = [], int $quantity = 1, string $baseCode = 'BASE'): array
    {
        $lines = [];
        $missing = [];

        $add = function (string $code, float $qty, float $area, float $length = 0) use (&$lines, &$missing): void {
            $p = $this->priceLines[$code] ?? null;
            if ($p === null) {
                $missing[] = $code;
                return;
            }
            $unit = $p['unit'] ?? 'each';
            $factor = match ($unit) {
                'm2' => $area * $qty,
                'm' => $length * $qty,
                'fixed' => 1.0,
                default => $qty,
            };
            $lines[] = [
                'code' => $code,
                'label' => $p['label'] ?? $code,
                'unit' => $unit,
                'factor' => round($factor, 4),
                'unitAmount' => $p['amount'],
                'net' => (int) round($p['amount'] * $factor),
                'vatPercent' => (float) ($p['vatPercent'] ?? $this->defaultVatPercent),
            ];
        };

        if (isset($this->priceLines[$baseCode])) {
            $add($baseCode, 1, 0);
        }
        foreach ($bom as $row) {
            $code = (string) ($row['priceCode'] ?? $row['partNumber'] ?? '');
            if ($code === '') {
                continue;
            }
            $add($code, (float) ($row['quantity'] ?? 1), (float) ($row['areaM2'] ?? 0), (float) ($row['lengthM'] ?? 0));
        }
        foreach ($extraCodes as $code) {
            $add($code, 1, 0);
        }

        foreach ($lines as &$l) {
            $l['net'] *= $quantity;
        }
        unset($l);

        $net = array_sum(array_column($lines, 'net'));

        $applied = [];
        foreach ($this->discounts as $d) {
            if ($net < ($d['minNet'] ?? 0)) {
                continue;
            }
            $amount = isset($d['percent']) ? (int) round($net * $d['percent'] / 100) : (int) ($d['amount'] ?? 0);
            $applied[] = ['label' => $d['label'] ?? null] + (isset($d['percent']) ? ['percent' => (float) $d['percent']] : []) + ['amount' => $amount];
        }

        return ['lines' => $lines, 'missing' => array_values(array_unique($missing))]
            + self::totals($lines, array_sum(array_column($applied, 'amount'))) + ['discounts' => $applied];
    }

    /**
     * Marks every line as part of one row the customer sees in place of the lines: the quote PDF
     * prints `group` with the lines' sum, for a product whose price lines are hidden.
     *
     * @param array<string,mixed> $price Pricing::quote()'s shape
     * @param int $quantity how many of the product the row stands for, beyond the quote's own quantity
     * @return array<string,mixed>
     */
    public static function grouped(array $price, string $group, int $quantity = 1): array
    {
        $price['lines'] = array_map(fn (array $l) => ['group' => $group, 'groupQuantity' => $quantity] + $l, $price['lines']);
        return $price;
    }

    /**
     * Totals of priced lines; the discount is capped at the net.
     * @param list<array{net:int,vatPercent:float}> $lines
     * @return array{net:int,discount:int,vat:int,gross:int}
     */
    public static function totals(array $lines, int $discount): array
    {
        $net = array_sum(array_column($lines, 'net'));
        $discount = max(0, min($discount, $net));

        // Spread the discount over lines in proportion, so VAT is right when rates differ.
        $vat = 0;
        foreach ($lines as $l) {
            $share = $net > 0 ? $l['net'] - $discount * $l['net'] / $net : 0;
            $vat += $share * $l['vatPercent'] / 100;
        }
        $vat = (int) round($vat);

        return ['net' => $net, 'discount' => $discount, 'vat' => $vat, 'gross' => $net - $discount + $vat];
    }
}
