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

    /** An empty text removes the edit, so the package's label shows again. */
    public function set(string $product, string $target, string $language, string $text): void
    {
        $this->setMany($product, $language, [$target => $text]);
    }

    /**
     * Saves several edits in one language, all or none.
     * @param array<string,string> $texts target => text
     */
    public function setMany(string $product, string $language, array $texts): void
    {
        if (!preg_match('/^[a-z]{2}(-[A-Z]{2})?$/', $language)) {
            throw new \InvalidArgumentException("Language $language is not a code like en or fi.");
        }
        foreach ($texts as $target => $text) {
            if (!preg_match('/^(product|input:[A-Za-z0-9_-]+|row:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+)$/', (string) $target)) {
                throw new \InvalidArgumentException("Bad label target $target.");
            }
            if (!is_string($text) || mb_strlen(trim($text)) > 255) {
                throw new \InvalidArgumentException('A label can be at most 255 characters.');
            }
        }
        $this->db->beginTransaction();
        try {
            foreach ($texts as $target => $text) {
                $this->write($product, (string) $target, $language, trim($text));
            }
            $this->db->commit();
        } catch (\Throwable $e) {
            $this->db->rollBack();
            throw $e;
        }
    }

    private function write(string $product, string $target, string $language, string $text): void
    {
        $this->db->prepare('DELETE FROM label_overrides WHERE product_id = ? AND target = ? AND language = ?')->execute([$product, $target, $language]);
        if ($text !== '') {
            $this->db->prepare('INSERT INTO label_overrides (product_id, target, language, text) VALUES (?, ?, ?, ?)')->execute([$product, $target, $language, $text]);
        }
    }
}
