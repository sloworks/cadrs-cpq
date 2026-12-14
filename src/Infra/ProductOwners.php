<?php
declare(strict_types=1);

namespace Cpq\Infra;

/** Which admin users may change a product (docs/admin-users.md). */
final class ProductOwners
{
    public function __construct(private readonly \PDO $db)
    {
    }

    /** @return array<string,list<string>> product id => owner emails */
    public function all(): array
    {
        $out = [];
        foreach ($this->db->query('SELECT product_id, email FROM product_owners ORDER BY product_id, email')->fetchAll() as $r) {
            $out[$r['product_id']][] = $r['email'];
        }
        return $out;
    }

    /** @return list<string> */
    public function of(string $productId): array
    {
        return $this->all()[$productId] ?? [];
    }

    public function isOwner(string $productId, string $email): bool
    {
        $q = $this->db->prepare('SELECT 1 FROM product_owners WHERE product_id = ? AND email = ?');
        $q->execute([$productId, strtolower($email)]);
        return $q->fetchColumn() !== false;
    }

    /** @param list<string> $emails replaces the owners */
    public function set(string $productId, array $emails): void
    {
        $this->db->beginTransaction();
        try {
            $this->db->prepare('DELETE FROM product_owners WHERE product_id = ?')->execute([$productId]);
            $ins = $this->db->prepare('INSERT INTO product_owners (product_id, email) VALUES (?, ?)');
            foreach (array_unique(array_map('strtolower', $emails)) as $e) {
                $ins->execute([$productId, $e]);
            }
            $this->db->commit();
        } catch (\Throwable $e) {
            $this->db->rollBack();
            throw $e;
        }
    }
}
