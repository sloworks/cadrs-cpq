<?php
declare(strict_types=1);

namespace Cpq\Core;

/**
 * The server's words and number styles in one language: quote PDF, emails, and messages shown to people.
 * Each language is a file src/Lang/<code>.php with the same keys as en.php; a language not listed gets English.
 * Labels from the package, price lines and extras are picked elsewhere (Labels).
 */
final class I18n
{
    /** Add a code here and a file in src/Lang/ to add a language. */
    public const LANGUAGES = ['en', 'fi'];

    /** @var array<string,array<string,string>> */
    private static array $files = [];

    public readonly string $language;

    public function __construct(string $language)
    {
        $this->language = self::supported($language);
    }

    /** "fi", "fi-FI" -> fi; anything not translated -> en. */
    public static function supported(?string $language): string
    {
        $base = strtolower(substr((string) $language, 0, 2));
        return in_array($base, self::LANGUAGES, true) ? $base : 'en';
    }

    /**
     * The first supported language of ?lang=, then the Accept-Language header (the pages send the language
     * the person chose), then $default.
     */
    public static function fromRequest(?string $param, ?string $acceptLanguage, string $default): string
    {
        if ($param !== null && $param !== '' && in_array(strtolower(substr($param, 0, 2)), self::LANGUAGES, true)) {
            return self::supported($param);
        }
        foreach (explode(',', (string) $acceptLanguage) as $part) {
            $code = strtolower(substr(trim(explode(';', $part)[0]), 0, 2));
            if (in_array($code, self::LANGUAGES, true)) {
                return $code;
            }
        }
        return self::supported($default);
    }

    /** @return array<string,string> every key of a language file */
    public static function messages(string $language): array
    {
        return self::$files[$language] ??= require __DIR__ . '/../Lang/' . self::supported($language) . '.php';
    }

    /** @param array<string,mixed> $vars strings, numbers or Msgs */
    public function t(string $key, array $vars = []): string
    {
        $s = self::messages($this->language)[$key] ?? self::messages('en')[$key] ?? $key;
        $vars = array_map(fn ($v) => $v instanceof Msg ? $this->msg($v) : (string) $v, $vars);
        return strtr($s, array_combine(array_map(fn ($k) => '{' . $k . '}', array_keys($vars)), $vars) ?: []);
    }

    public function msg(Msg $m): string
    {
        return match ($m->key) {
            '@value' => $this->value((float) $m->vars['v'], (string) $m->vars['kind']),
            '@list' => implode(', ', array_map(fn ($v) => $v instanceof Msg ? $this->msg($v) : (string) $v, $m->vars)),
            default => $this->t($m->key, $m->vars),
        };
    }

    /** en "1 234.50 EUR" (unchanged), fi "1 234,50 €". */
    public function money(int $minor, string $currency): string
    {
        if ($this->language === 'en') {
            return Money::format($minor, $currency);
        }
        $d = Money::decimals($currency);
        $cur = strtoupper($currency);
        return number_format($minor / 10 ** $d, $d, ',', ' ') . ' ' . ($cur === 'EUR' ? '€' : $cur);
    }

    /** Y-m-d as en 2026-12-14, fi 14.12.2026. */
    public function date(string $ymd): string
    {
        if ($this->language !== 'fi' || !preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $ymd, $m)) {
            return $ymd;
        }
        return (int) $m[3] . '.' . (int) $m[2] . '.' . $m[1];
    }

    public function number(int|float $v): string
    {
        $s = Configurator::number($v);
        return $this->language === 'fi' ? str_replace('.', ',', $s) : $s;
    }

    /** A value with its unit: CADrs stores lengths in mm and angles in degrees. */
    public function value(float $v, string $kind): string
    {
        return $this->number($v) . match ($kind) {
            'length' => ' mm',
            'angle' => ' ' . $this->t('unitDeg'),
            default => '',
        };
    }

    /** The seller's id with its name; in Finnish a business id (1234567-8) is a Y-tunnus, anything else an ALV-numero. */
    public function vatId(string $id): string
    {
        if ($this->language === 'fi' && !preg_match('/^\d{7}-\d$/', $id)) {
            return "ALV-numero $id";
        }
        return $this->t('vatId') . " $id";
    }
}
