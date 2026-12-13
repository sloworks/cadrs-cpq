<?php
declare(strict_types=1);

namespace Cpq\Core;

/**
 * Labels come from the package (a string, or an object keyed by language) and can be
 * overridden per language by the admin. An admin edit wins over the package.
 */
final class Labels
{
    /** @return array<string,string> language => text */
    public static function normalize(mixed $label, string $defaultLanguage = 'en'): array
    {
        if (is_string($label) && $label !== '') {
            return [$defaultLanguage => $label];
        }
        if (is_array($label)) {
            return array_filter($label, fn ($v, $k) => is_string($k) && is_string($v) && $v !== '', ARRAY_FILTER_USE_BOTH);
        }
        return [];
    }

    /**
     * @param array<string,string> $adminOverrides
     * @return array<string,string>
     */
    public static function merge(mixed $packageLabel, array $adminOverrides, string $defaultLanguage = 'en'): array
    {
        return array_replace(self::normalize($packageLabel, $defaultLanguage), $adminOverrides);
    }

    public static function pick(mixed $label, string $language, string $fallback = 'en'): ?string
    {
        $all = self::normalize($label, $fallback);
        return $all[$language] ?? $all[$fallback] ?? (reset($all) ?: null);
    }
}
