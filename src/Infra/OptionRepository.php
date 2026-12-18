<?php
declare(strict_types=1);

namespace Cpq\Infra;

use Cpq\Core\Labels;
use Cpq\Core\UserError;

/**
 * Commercial options: extras the customer can add (delivery, assembly), priced by a price line of the same code.
 * An option with `always` is added to every quote of its products and cannot be left out; a `hidden` one is neither offered nor added.
 * Labels are per language, kept as PriceRepository keeps them.
 */
final class OptionRepository
{
    public function __construct(private readonly \PDO $db, private readonly string $defaultLanguage = 'en')
    {
    }

    /** @return list<array{code:string,label:string,labels:array<string,string>,productId:?string,always:bool,hidden:bool}> */
    public function all(): array
    {
        return array_map(fn ($r) => ['code' => $r['code'], 'label' => $r['label'], 'labels' => Labels::stored($r['label'], $r['labels_json'], $this->defaultLanguage),
            'productId' => $r['product_id'], 'always' => (bool) $r['always_included'], 'hidden' => (bool) $r['hidden']],
            $this->db->query('SELECT code, label, labels_json, product_id, always_included, hidden FROM commercial_options ORDER BY sort, code')->fetchAll());
    }

    /** @return list<array{code:string,label:string,labels:array<string,string>,productId:?string,always:bool,hidden:bool}> */
    public function forProduct(string $productId): array
    {
        return array_values(array_filter($this->all(), fn ($o) => $o['productId'] === null || $o['productId'] === $productId));
    }

    /** @param list<array<string,mixed>> $options replaces the whole list, in this order */
    public function save(array $options): void
    {
        $this->db->beginTransaction();
        try {
            $this->db->exec('DELETE FROM commercial_options');
            $ins = $this->db->prepare('INSERT INTO commercial_options (code, label, labels_json, product_id, always_included, hidden, sort) VALUES (?, ?, ?, ?, ?, ?, ?)');
            $seen = [];
            foreach (array_values($options) as $i => $o) {
                $code = trim((string) ($o['code'] ?? ''));
                if (!preg_match('/^[A-Za-z0-9._-]{1,64}$/', $code)) {
                    throw new UserError('err.optionCode', ['code' => $code]);
                }
                if (isset($seen[$code])) {
                    throw new UserError('err.optionTwice', ['code' => $code]);
                }
                $seen[$code] = true;
                $product = trim((string) ($o['productId'] ?? ''));
                [$label, $labels] = Labels::toColumns($o['labels'] ?? $o['label'] ?? null, $this->defaultLanguage);
                $ins->execute([$code, $label ?? $code, $labels, $product === '' ? null : $product, !empty($o['always']) ? 1 : 0, !empty($o['hidden']) ? 1 : 0, $i]);
            }
            $this->db->commit();
        } catch (\Throwable $e) {
            $this->db->rollBack();
            throw $e;
        }
    }
}
