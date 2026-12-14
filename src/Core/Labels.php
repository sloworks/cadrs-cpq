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

    /**
     * A label kept in two columns: `label`, the default language's text (all there was before languages),
     * and `labels_json`, every language's.
     * @return array<string,string>
     */
    public static function stored(?string $label, ?string $json, string $defaultLanguage): array
    {
        $all = $json === null || $json === '' ? null : json_decode($json, true);
        return is_array($all) ? self::normalize($all) : self::normalize($label, $defaultLanguage);
    }

    /**
     * What the admin typed (a string in the default language, or language => text) as the two columns; empty texts are dropped.
     * @return array{0:?string,1:?string} label, labels_json
     */
    public static function toColumns(mixed $typed, string $defaultLanguage): array
    {
        $all = [];
        foreach (is_array($typed) ? $typed : [$defaultLanguage => $typed] as $lang => $text) {
            $text = trim((string) $text);
            if ($text === '') {
                continue;
            }
            if (!is_string($lang) || !preg_match('/^[a-z]{2}(-[A-Z]{2})?$/', $lang)) {
                throw new UserError('err.language', ['language' => (string) $lang]);
            }
            if (mb_strlen($text) > 255) {
                throw new UserError('err.labelLength');
            }
            $all[$lang] = $text;
        }
        if ($all === []) {
            return [null, null];
        }
        return [$all[$defaultLanguage] ?? reset($all), json_encode($all, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE)];
    }
}
