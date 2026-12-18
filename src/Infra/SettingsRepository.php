<?php
declare(strict_types=1);

namespace Cpq\Infra;

use Cpq\Core\I18n;
use Cpq\Core\UserError;

/** Seller details and quote defaults the admin edits. */
final class SettingsRepository
{
    public const DEFAULTS = [
        'sellerName' => '',
        'sellerAddress' => '',
        'sellerEmail' => '',
        'sellerPhone' => '',
        'sellerVatId' => '',
        'orderHandlerEmail' => '',
        // Language of the order handler's emails: en or fi.
        'orderHandlerLanguage' => 'en',
        'quoteValidDays' => '30',
        // "1": the quote goes to the customer at once; "0": the order handler checks it and sends it from the admin.
        // Replaces autoSendQuotes, whose default "1" sent quotes out unchecked.
        'sendQuotesAtOnce' => '0',
        // Terms on quotes in a language with no terms of its own; quoteTerms<Lang> (quoteTermsFi) per language, see termsKey().
        'quoteTerms' => '',
        // Minutes without activity before an admin is signed out; "0" or "" never.
        'adminIdleMinutes' => '60',
        // "1": the product page offers the room (docs/room.md).
        'roomEnabled' => '0',
        'roomFloorColor' => '#d9d3c7',
        'roomWallColor' => '#efede8',
    ];

    /** Longest idle limit: a session ends after AdminAuth's 8 hours anyway. */
    public const MAX_IDLE_MINUTES = 480;

    public function __construct(private readonly \PDO $db)
    {
    }

    /** DEFAULTS plus quoteTerms<Lang> for every language but English. @return array<string,string> */
    public static function defaults(): array
    {
        $out = self::DEFAULTS;
        foreach (I18n::LANGUAGES as $lang) {
            if ($lang !== 'en') {
                $out[self::termsKey($lang)] = '';
            }
        }
        return $out;
    }

    /** fi -> quoteTermsFi. */
    public static function termsKey(string $lang): string
    {
        return 'quoteTerms' . ucfirst($lang);
    }

    /** @return array<string,string> */
    public function all(): array
    {
        $out = self::defaults();
        foreach ($this->db->query('SELECT name, value FROM settings')->fetchAll() as $r) {
            if (array_key_exists($r['name'], $out)) {
                $out[$r['name']] = (string) $r['value'];
            }
        }
        return $out;
    }

    /** Seconds without activity before an admin is signed out, 0 for never. */
    public function idleSeconds(): int
    {
        $q = $this->db->prepare('SELECT value FROM settings WHERE name = ?');
        $q->execute(['adminIdleMinutes']);
        $v = $q->fetchColumn();
        return 60 * (int) ($v === false ? self::DEFAULTS['adminIdleMinutes'] : $v);
    }

    /** The room's starting colours when the product page offers the room, else null. @return array{floorColor:string,wallColor:string}|null */
    public function room(): ?array
    {
        $s = $this->all();
        return $s['roomEnabled'] === '1' ? ['floorColor' => $s['roomFloorColor'], 'wallColor' => $s['roomWallColor']] : null;
    }

    /** @param array<string,mixed> $values only known names are saved */
    public function save(array $values): void
    {
        foreach (['sellerEmail', 'orderHandlerEmail'] as $k) {
            if (($values[$k] ?? '') !== '' && !filter_var($values[$k], FILTER_VALIDATE_EMAIL)) {
                throw new UserError("err.$k");
            }
        }
        if (isset($values['quoteValidDays']) && (!ctype_digit((string) $values['quoteValidDays']) || (int) $values['quoteValidDays'] < 1)) {
            throw new UserError('err.validDays');
        }
        if (isset($values['adminIdleMinutes']) && trim((string) $values['adminIdleMinutes']) !== ''
            && (!ctype_digit(trim((string) $values['adminIdleMinutes'])) || (int) $values['adminIdleMinutes'] > self::MAX_IDLE_MINUTES)) {
            throw new UserError('err.idleMinutes', ['max' => self::MAX_IDLE_MINUTES]);
        }
        foreach (['roomFloorColor', 'roomWallColor'] as $k) {
            if (isset($values[$k]) && !preg_match('/^#[0-9a-fA-F]{6}$/', trim((string) $values[$k]))) {
                throw new UserError('err.roomColor');
            }
        }
        if (isset($values['orderHandlerLanguage']) && !in_array($values['orderHandlerLanguage'], I18n::LANGUAGES, true)) {
            throw new UserError('err.handlerLanguage', ['list' => implode(', ', I18n::LANGUAGES)]);
        }
        $this->db->beginTransaction();
        try {
            foreach (array_intersect_key($values, self::defaults()) as $k => $v) {
                $v = is_bool($v) ? ($v ? '1' : '0') : trim((string) $v);
                $this->db->prepare('DELETE FROM settings WHERE name = ?')->execute([$k]);
                $this->db->prepare('INSERT INTO settings (name, value) VALUES (?, ?)')->execute([$k, $v]);
            }
            $this->db->commit();
        } catch (\Throwable $e) {
            $this->db->rollBack();
            throw $e;
        }
    }
}
