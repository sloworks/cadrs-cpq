<?php
declare(strict_types=1);

namespace Cpq\Infra;

final class LabelRepository
{
    public function __construct(private readonly \PDO $db)
    {
    }

    /** @return array<string,array<string,string>> target => language => text */
    public function overrides(string $product): array
    {
        $q = $this->db->prepare('SELECT target, language, text FROM label_overrides WHERE product_id = ?');
        $q->execute([$product]);
        $out = [];
        foreach ($q->fetchAll() as $r) {
            $out[$r['target']][$r['language']] = $r['text'];
        }
        return $out;
    }

    public function set(string $product, string $target, string $language, string $text): void
    {
        if (!preg_match('/^(input:[A-Za-z0-9_]+|row:[A-Za-z0-9_]+:[A-Za-z0-9-]+)$/', $target) || !preg_match('/^[a-z]{2}(-[A-Z]{2})?$/', $language)) {
            throw new \InvalidArgumentException('Bad label target or language.');
        }
        $this->db->prepare('DELETE FROM label_overrides WHERE product_id = ? AND target = ? AND language = ?')->execute([$product, $target, $language]);
        if ($text !== '') {
            $this->db->prepare('INSERT INTO label_overrides (product_id, target, language, text) VALUES (?, ?, ?, ?)')->execute([$product, $target, $language, $text]);
        }
    }
}
