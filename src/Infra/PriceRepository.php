<?php
declare(strict_types=1);

namespace Cpq\Infra;

use Cpq\Core\Pricing;

final class PriceRepository
{
    public function __construct(private readonly \PDO $db)
    {
    }

    /** @return array{currency:string,pricing:Pricing}|null */
    public function load(string $priceListId, float $defaultVat): ?array
    {
        $q = $this->db->prepare('SELECT currency FROM price_lists WHERE id = ?');
        $q->execute([$priceListId]);
        $currency = $q->fetchColumn();
        if ($currency === false) {
            return null;
        }
        $lines = [];
        $q = $this->db->prepare('SELECT code, label, amount, unit, vat_percent FROM price_lines WHERE price_list_id = ?');
        $q->execute([$priceListId]);
        foreach ($q->fetchAll() as $r) {
            $lines[$r['code']] = ['amount' => (int) $r['amount'], 'unit' => $r['unit'], 'vatPercent' => (float) $r['vat_percent'], 'label' => $r['label'] ?? $r['code']];
        }
        $discounts = [];
        $q = $this->db->prepare('SELECT label, percent, amount, min_net FROM discounts WHERE price_list_id = ?');
        $q->execute([$priceListId]);
        foreach ($q->fetchAll() as $r) {
            $d = ['minNet' => (int) $r['min_net'], 'label' => $r['label']];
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
        $q = $this->db->prepare('SELECT name, currency FROM price_lists WHERE id = ?');
        $q->execute([$id]);
        $list = $q->fetch();
        if ($list === false) {
            return null;
        }
        $q = $this->db->prepare('SELECT code, label, amount, unit, vat_percent FROM price_lines WHERE price_list_id = ? ORDER BY code');
        $q->execute([$id]);
        $lines = array_map(fn ($r) => ['code' => $r['code'], 'label' => $r['label'], 'amount' => (int) $r['amount'], 'unit' => $r['unit'], 'vatPercent' => (float) $r['vat_percent']], $q->fetchAll());
        $q = $this->db->prepare('SELECT label, percent, amount, min_net FROM discounts WHERE price_list_id = ? ORDER BY min_net');
        $q->execute([$id]);
        $discounts = array_map(fn ($r) => array_filter(['label' => $r['label'], 'percent' => $r['percent'] === null ? null : (float) $r['percent'],
            'amount' => $r['amount'] === null ? null : (int) $r['amount'], 'minNet' => (int) $r['min_net']], fn ($v) => $v !== null), $q->fetchAll());
        return ['id' => $id, 'name' => $list['name'], 'currency' => $list['currency'], 'lines' => $lines, 'discounts' => $discounts];
    }

    /**
     * Replaces a price list with what the admin typed.
     * @param array{name:string,currency:string,lines:list<array<string,mixed>>,discounts?:list<array<string,mixed>>} $list
     */
    public function save(string $id, array $list, float $defaultVat): void
    {
        if (!preg_match('/^[A-Z]{3}$/', $list['currency'] ?? '')) {
            throw new \InvalidArgumentException('currency must be a 3-letter code such as EUR.');
        }
        $this->db->beginTransaction();
        try {
            $this->db->prepare('DELETE FROM price_lines WHERE price_list_id = ?')->execute([$id]);
            $this->db->prepare('DELETE FROM discounts WHERE price_list_id = ?')->execute([$id]);
            $this->db->prepare('DELETE FROM price_lists WHERE id = ?')->execute([$id]);
            $this->db->prepare('INSERT INTO price_lists (id, name, currency, valid_from, valid_to) VALUES (?, ?, ?, NULL, NULL)')
                ->execute([$id, (string) $list['name'], $list['currency']]);
            $ins = $this->db->prepare('INSERT INTO price_lines (price_list_id, code, label, amount, unit, vat_percent) VALUES (?, ?, ?, ?, ?, ?)');
            $seen = [];
            foreach ($list['lines'] as $l) {
                $code = trim((string) ($l['code'] ?? ''));
                $unit = $l['unit'] ?? 'each';
                $vat = (float) ($l['vatPercent'] ?? $defaultVat);
                if ($code === '' || isset($seen[$code])) {
                    throw new \InvalidArgumentException($code === '' ? 'A price line has no code.' : "Price code $code is listed twice.");
                }
                $seen[$code] = true;
                if (!in_array($unit, ['each', 'm2', 'fixed'], true)) {
                    throw new \InvalidArgumentException("Unknown unit $unit.");
                }
                if ($vat < 0 || $vat > 100) {
                    throw new \InvalidArgumentException("$code: VAT must be 0 to 100 %.");
                }
                $ins->execute([$id, $code, ($l['label'] ?? '') === '' ? null : (string) $l['label'], (int) $l['amount'], $unit, $vat]);
            }
            $ins = $this->db->prepare('INSERT INTO discounts (id, price_list_id, label, percent, amount, min_net) VALUES (?, ?, ?, ?, ?, ?)');
            foreach ($list['discounts'] ?? [] as $d) {
                if (isset($d['percent']) === isset($d['amount'])) {
                    throw new \InvalidArgumentException('A discount is either a percent or an amount.');
                }
                if (isset($d['percent']) && ($d['percent'] <= 0 || $d['percent'] > 100)) {
                    throw new \InvalidArgumentException('A discount percent must be above 0 and at most 100.');
                }
                $ins->execute([bin2hex(random_bytes(8)), $id, $d['label'] ?? null, $d['percent'] ?? null, $d['amount'] ?? null, (int) ($d['minNet'] ?? 0)]);
            }
            $this->db->commit();
        } catch (\Throwable $e) {
            $this->db->rollBack();
            throw $e;
        }
    }
}
