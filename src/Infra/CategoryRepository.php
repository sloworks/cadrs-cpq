<?php
declare(strict_types=1);

namespace Cpq\Infra;

use Cpq\Core\Labels;
use Cpq\Core\UserError;

/**
 * Product categories for the customer page. Every product is in at least one: a new product goes into
 * the first category (made as "Products" when there is none), and no edit may leave a product in none.
 */
final class CategoryRepository
{
    public function __construct(private readonly \PDO $db, private readonly string $defaultLanguage = 'en')
    {
    }

    /** In order, each with its products. @return list<array{id:string,label:string,labels:array<string,string>,products:list<string>}> */
    public function all(): array
    {
        $members = [];
        foreach ($this->db->query('SELECT product_id, category_id FROM product_categories ORDER BY product_id')->fetchAll() as $r) {
            $members[$r['category_id']][] = $r['product_id'];
        }
        return array_map(fn ($r) => ['id' => $r['id'], 'label' => $r['label'], 'labels' => Labels::stored($r['label'], $r['labels_json'], $this->defaultLanguage),
            'products' => $members[$r['id']] ?? []], $this->db->query('SELECT id, label, labels_json FROM categories ORDER BY sort, id')->fetchAll());
    }

    /** @return list<string> category ids of the product, in category order */
    public function of(string $productId): array
    {
        return array_values(array_column(array_filter($this->all(), fn ($c) => in_array($productId, $c['products'], true)), 'id'));
    }

    /**
     * Replaces the categories, in this order: an entry without id is new, a missing one is removed.
     * @param list<array<string,mixed>> $categories
     * @param list<string> $productIds every product, each of which must keep a category
     */
    public function save(array $categories, array $productIds): void
    {
        $this->db->beginTransaction();
        try {
            $old = array_column($this->all(), null, 'id');
            $keep = [];
            $up = $this->db->prepare('UPDATE categories SET label = ?, labels_json = ?, sort = ? WHERE id = ?');
            $ins = $this->db->prepare('INSERT INTO categories (id, label, labels_json, sort) VALUES (?, ?, ?, ?)');
            foreach (array_values($categories) as $i => $c) {
                [$label, $labels] = Labels::toColumns($c['labels'] ?? $c['label'] ?? null, $this->defaultLanguage);
                if ($label === null || trim($label) === '') {
                    throw new UserError('err.categoryName');
                }
                $id = (string) ($c['id'] ?? '');
                if ($id !== '' && isset($old[$id])) {
                    $up->execute([$label, $labels, $i, $id]);
                } else {
                    $id = bin2hex(random_bytes(6));
                    $ins->execute([$id, $label, $labels, $i]);
                }
                $keep[$id] = true;
            }
            $del = $this->db->prepare('DELETE FROM product_categories WHERE category_id = ?');
            $delCat = $this->db->prepare('DELETE FROM categories WHERE id = ?');
            foreach (array_diff_key($old, $keep) as $id => $_) {
                $del->execute([$id]);
                $delCat->execute([$id]);
            }
            foreach ($productIds as $p) {
                if ($this->of($p) === []) {
                    $name = $old[array_key_first(array_diff_key($old, $keep))]['label'] ?? '';
                    throw new UserError('err.categoryLast', ['product' => $p, 'category' => $name]);
                }
            }
            $this->db->commit();
        } catch (\Throwable $e) {
            $this->db->rollBack();
            throw $e;
        }
    }

    /** @param list<string> $categoryIds at least one, each existing */
    public function setForProduct(string $productId, array $categoryIds): void
    {
        $ids = array_values(array_unique(array_map('strval', $categoryIds)));
        $known = array_column($this->all(), 'id');
        if ($ids === []) {
            throw new UserError('err.categoryNone');
        }
        foreach ($ids as $id) {
            if (!in_array($id, $known, true)) {
                throw new UserError('err.categoryUnknown', ['category' => $id]);
            }
        }
        $this->db->beginTransaction();
        try {
            $this->db->prepare('DELETE FROM product_categories WHERE product_id = ?')->execute([$productId]);
            $ins = $this->db->prepare('INSERT INTO product_categories (product_id, category_id) VALUES (?, ?)');
            foreach ($ids as $id) {
                $ins->execute([$productId, $id]);
            }
            $this->db->commit();
        } catch (\Throwable $e) {
            $this->db->rollBack();
            throw $e;
        }
    }

    /** Puts a product in no category into the first one, making "Products" when there is none. */
    public function ensure(string $productId): void
    {
        if ($this->of($productId) !== []) {
            return;
        }
        $first = $this->db->query('SELECT id FROM categories ORDER BY sort, id')->fetchColumn();
        if ($first === false) {
            $first = 'products';
            $this->db->prepare('INSERT INTO categories (id, label, labels_json, sort) VALUES (?, ?, ?, 0)')
                ->execute([$first, 'Products', json_encode(['en' => 'Products', 'fi' => 'Tuotteet'])]);
        }
        $this->db->prepare('INSERT INTO product_categories (product_id, category_id) VALUES (?, ?)')->execute([$productId, (string) $first]);
    }
}
