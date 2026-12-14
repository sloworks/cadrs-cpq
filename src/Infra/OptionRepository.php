<?php
declare(strict_types=1);

namespace Cpq\Infra;

/**
 * Commercial options: extras the customer can add (delivery, assembly), priced by a price line of the same code.
 * An option with `always` is added to every quote of its products and cannot be left out.
 */
final class OptionRepository
{
    public function __construct(private readonly \PDO $db)
    {
    }

    /** @return list<array{code:string,label:string,productId:?string,always:bool}> */
    public function all(): array
    {
        return array_map(fn ($r) => ['code' => $r['code'], 'label' => $r['label'], 'productId' => $r['product_id'], 'always' => (bool) $r['always_included']],
            $this->db->query('SELECT code, label, product_id, always_included FROM commercial_options ORDER BY sort, code')->fetchAll());
    }

    /** @return list<array{code:string,label:string,productId:?string,always:bool}> */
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
            $ins = $this->db->prepare('INSERT INTO commercial_options (code, label, product_id, always_included, sort) VALUES (?, ?, ?, ?, ?)');
            $seen = [];
            foreach (array_values($options) as $i => $o) {
                $code = trim((string) ($o['code'] ?? ''));
                if (!preg_match('/^[A-Za-z0-9._-]{1,64}$/', $code)) {
                    throw new \InvalidArgumentException("Option code \"$code\": use letters, digits, dot, dash or underscore.");
                }
                if (isset($seen[$code])) {
                    throw new \InvalidArgumentException("Option code $code is listed twice.");
                }
                $seen[$code] = true;
                $product = trim((string) ($o['productId'] ?? ''));
                $ins->execute([$code, trim((string) ($o['label'] ?? '')) ?: $code, $product === '' ? null : $product, !empty($o['always']) ? 1 : 0, $i]);
            }
            $this->db->commit();
        } catch (\Throwable $e) {
            $this->db->rollBack();
            throw $e;
        }
    }
}
