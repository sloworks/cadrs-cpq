<?php
declare(strict_types=1);

namespace Cpq\Core;

/** Amounts are integer minor units; how many depends on the currency (ISO 4217). */
final class Money
{
    private const DECIMALS = ['BIF' => 0, 'CLP' => 0, 'DJF' => 0, 'GNF' => 0, 'ISK' => 0, 'JPY' => 0, 'KMF' => 0, 'KRW' => 0,
        'PYG' => 0, 'RWF' => 0, 'UGX' => 0, 'VND' => 0, 'VUV' => 0, 'XAF' => 0, 'XOF' => 0, 'XPF' => 0,
        'BHD' => 3, 'IQD' => 3, 'JOD' => 3, 'KWD' => 3, 'LYD' => 3, 'OMR' => 3, 'TND' => 3];

    public static function decimals(string $currency): int
    {
        return self::DECIMALS[strtoupper($currency)] ?? 2;
    }

    /** "1 234.50 EUR", the quote's English style. */
    public static function format(int $minor, string $currency): string
    {
        $d = self::decimals($currency);
        return number_format($minor / 10 ** $d, $d, '.', ' ') . ' ' . strtoupper($currency);
    }
}
