<?php
declare(strict_types=1);

namespace Cpq\Infra;

use Cpq\Core\Labels;
use Cpq\Core\Pricing;
use Cpq\Core\UserError;

/**
 * Price lists. A line has a product id, or none to price every product; a product's own line wins.
 * A discount has a product id or a category id, or neither to apply to every product. Line and discount labels are per language: `label` holds the default language's text and
 * `labels_json` every language's, so a list saved before languages still reads.
 */
final class PriceRepository
{
    public function __construct(private readonly \PDO $db, private readonly string $defaultLanguage = 'en')
    {
    }

    /** Prices for $productId (null: only the shared lines) with labels in $lang (else the default language's). @return array{currency:string,pricing:Pricing}|null */
    public function load(string $priceListId, float $defaultVat, string $lang = 'en', ?string $productId = null): ?array
    {
        $q = $this->db->prepare('SELECT currency FROM price_lists WHERE id = ?');
        $q->execute([$priceListId]);
        $currency = $q->fetchColumn();
        if ($currency === false) {
            return null;
        }
        $lines = [];
        $q = $this->db->prepare("SELECT code, label, labels_json, amount, unit, vat_percent FROM price_lines WHERE price_list_id = ? AND product_id IN ('', ?) ORDER BY product_id");
        $q->execute([$priceListId, (string) $productId]);
        foreach ($q->fetchAll() as $r) {
            $lines[$r['code']] = ['amount' => (int) $r['amount'], 'unit' => $r['unit'], 'vatPercent' => (float) $r['vat_percent'],
                'label' => Labels::pick($this->labels($r), $lang, $this->defaultLanguage) ?? $r['code']];
        }
        $discounts = [];
        $q = $this->db->prepare("SELECT label, labels_json, percent, amount, min_net FROM discounts WHERE price_list_id = ?
            AND (product_id = '' AND category_id = '' OR product_id = ? OR category_id IN (SELECT category_id FROM product_categories WHERE product_id = ?)) ORDER BY min_net, id");
        $q->execute([$priceListId, (string) $productId, (string) $productId]);
        foreach ($q->fetchAll() as $r) {
            $d = ['minNet' => (int) $r['min_net'], 'label' => Labels::pick($this->labels($r), $lang, $this->defaultLanguage)];
            if ($r['percent'] !== null) {
                $d['percent'] = (float) $r['percent'];
            } else {
                $d['amount'] = (int) $r['amount'];
            }
            $discounts[] = $d;
        }
        return ['currency' => (string) $currency, 'pricing' => new Pricing($lines, $discounts, $defaultVat)];
    }

    /** The list as the admin page edits it, or null. @return array<string,mixed>|null */
    public function get(string $id): ?array
    {
        $q = $this->db->prepare('SELECT currency FROM price_lists WHERE id = ?');
        $q->execute([$id]);
        $list = $q->fetch();
        if ($list === false) {
            return null;
        }
        $q = $this->db->prepare('SELECT product_id, code, label, labels_json, amount, unit, vat_percent FROM price_lines WHERE price_list_id = ? ORDER BY product_id, code');
        $q->execute([$id]);
        $lines = array_map(fn ($r) => ['productId' => $r['product_id'] === '' ? null : $r['product_id'], 'code' => $r['code'], 'label' => $r['label'], 'labels' => (object) $this->labels($r), 'amount' => (int) $r['amount'],
            'unit' => $r['unit'], 'vatPercent' => (float) $r['vat_percent']], $q->fetchAll());
        $q = $this->db->prepare('SELECT product_id, category_id, label, labels_json, percent, amount, min_net FROM discounts WHERE price_list_id = ? ORDER BY min_net, id');
        $q->execute([$id]);
        $discounts = array_map(fn ($r) => array_filter(['productId' => $r['product_id'] === '' ? null : $r['product_id'], 'categoryId' => $r['category_id'] === '' ? null : $r['category_id'],
            'label' => $r['label'], 'labels' => (object) $this->labels($r), 'percent' => $r['percent'] === null ? null : (float) $r['percent'],
            'amount' => $r['amount'] === null ? null : (int) $r['amount'], 'minNet' => (int) $r['min_net']], fn ($v) => $v !== null), $q->fetchAll());
        return ['id' => $id, 'currency' => $list['currency'], 'lines' => $lines, 'discounts' => $discounts];
    }

    /** The list's currency, EUR before the list is saved. */
    public function currency(string $id): string
    {
        $q = $this->db->prepare('SELECT currency FROM price_lists WHERE id = ?');
        $q->execute([$id]);
        $c = $q->fetchColumn();
        return $c === false ? 'EUR' : (string) $c;
    }

    /** Sets the currency the amounts are in; the amounts stay as they are. */
    public function setCurrency(string $id, string $currency): void
    {
        $currency = strtoupper(trim($currency));
        if (!preg_match('/^[A-Z]{3}$/', $currency)) {
            throw new UserError('err.currency');
        }
        $this->db->beginTransaction();
        try {
            $this->db->prepare('DELETE FROM price_lists WHERE id = ? AND currency <> ?')->execute([$id, $currency]);
            $this->db->prepare('INSERT INTO price_lists (id, name, currency, valid_from, valid_to) SELECT ?, ?, ?, NULL, NULL WHERE NOT EXISTS (SELECT 1 FROM price_lists WHERE id = ?)')
                ->execute([$id, '', $currency, $id]);
            $this->db->commit();
        } catch (\Throwable $e) {
            $this->db->rollBack();
            throw $e;
        }
    }

    /**
     * Replaces a price list's lines and discounts with what the admin typed; the currency is kept unless given.
     * @param array{currency?:string,lines:list<array<string,mixed>>,discounts?:list<array<string,mixed>>} $list
     */
    public function save(string $id, array $list, float $defaultVat): void
    {
        $list['currency'] ??= $this->currency($id);
        if (!preg_match('/^[A-Z]{3}$/', $list['currency'])) {
            throw new UserError('err.currency');
        }
        $this->db->beginTransaction();
        try {
            $this->db->prepare('DELETE FROM price_lines WHERE price_list_id = ?')->execute([$id]);
            $this->db->prepare('DELETE FROM discounts WHERE price_list_id = ?')->execute([$id]);
            $this->db->prepare('DELETE FROM price_lists WHERE id = ?')->execute([$id]);
            $this->db->prepare('INSERT INTO price_lists (id, name, currency, valid_from, valid_to) VALUES (?, ?, ?, NULL, NULL)')
                ->execute([$id, '', $list['currency']]);
            $ins = $this->db->prepare('INSERT INTO price_lines (price_list_id, product_id, code, label, labels_json, amount, unit, vat_percent) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
            $seen = [];
            foreach ($list['lines'] as $l) {
                $code = trim((string) ($l['code'] ?? ''));
                $product = (string) ($l['productId'] ?? '');
                $unit = $l['unit'] ?? 'each';
                $vat = (float) ($l['vatPercent'] ?? $defaultVat);
                if ($code === '' || isset($seen[$product][$code])) {
                    throw $code === '' ? new UserError('err.lineNoCode') : new UserError('err.codeTwice', ['code' => $code]);
                }
                $seen[$product][$code] = true;
                if (!in_array($unit, ['each', 'm2', 'm', 'fixed'], true)) {
                    throw new UserError('err.unit', ['unit' => (string) $unit]);
                }
                if ($vat < 0 || $vat > 100) {
                    throw new UserError('err.codeVat', ['code' => $code]);
                }
                [$label, $labels] = $this->typed($l);
                $ins->execute([$id, $product, $code, $label, $labels, (int) $l['amount'], $unit, $vat]);
            }
            $ins = $this->db->prepare('INSERT INTO discounts (id, price_list_id, product_id, category_id, label, labels_json, percent, amount, min_net) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
            foreach ($list['discounts'] ?? [] as $i => $d) {
                $product = trim((string) ($d['productId'] ?? ''));
                $category = trim((string) ($d['categoryId'] ?? ''));
                if ($product !== '' && $category !== '') {
                    throw new UserError('err.discountScope');
                }
                if (isset($d['percent']) === isset($d['amount'])) {
                    throw new UserError('err.discountKind');
                }
                if (isset($d['percent']) && ($d['percent'] <= 0 || $d['percent'] > 100)) {
                    throw new UserError('err.discountPercent');
                }
                [$label, $labels] = $this->typed($d);
                // The id keeps the admin's order among discounts with the same minimum.
                $ins->execute([sprintf('%04d', $i) . bin2hex(random_bytes(6)), $id, mb_substr($product, 0, 64), mb_substr($category, 0, 32), $label, $labels, $d['percent'] ?? null, $d['amount'] ?? null, (int) ($d['minNet'] ?? 0)]);
            }
            $this->db->commit();
        } catch (\Throwable $e) {
            $this->db->rollBack();
            throw $e;
        }
    }

    /** @param array<string,mixed> $r a row @return array<string,string> language => label */
    private function labels(array $r): array
    {
        return Labels::stored($r['label'] ?? null, $r['labels_json'] ?? null, $this->defaultLanguage);
    }

    /**
     * The admin's labels, `labels` by language or a plain `label` in the default language, as the two columns.
     * @param array<string,mixed> $item @return array{0:?string,1:?string}
     */
    private function typed(array $item): array
    {
        return Labels::toColumns($item['labels'] ?? $item['label'] ?? null, $this->defaultLanguage);
    }
}
