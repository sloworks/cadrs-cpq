<?php
declare(strict_types=1);

namespace Cpq\Core;

/**
 * Lays out the customer's quote as a PDF, in the quote's language (I18n).
 *
 * $q keys:
 *   number, date, validUntil (Y-m-d), customerName, customerEmail,
 *   productName, partNumber?, options: list<array{0:string,1:string}>, quantity,
 *   price: Pricing::quote() result plus currency, acceptUrl?, image? (JPEG bytes), message? (from the order handler), language? (default en)
 * $seller keys: name, address, email, phone, vatId, terms (all optional strings)
 */
final class QuoteDocument
{
    private const LEFT = 40.0;
    private const RIGHT = 555.0;
    private const BOTTOM = 790.0;

    private Pdf $pdf;
    private float $y = 0;
    private I18n $t;

    /** @param array<string,mixed> $q @param array<string,string> $seller */
    public static function render(array $q, array $seller): string
    {
        $doc = new self(new I18n((string) ($q['language'] ?? 'en')));
        $doc->build($q, $seller);
        return $doc->pdf->output();
    }

    private function __construct(I18n $t)
    {
        $this->t = $t;
        $this->pdf = new Pdf();
        $this->pdf->addPage();
        $this->y = 50;
    }

    /** @param array<string,mixed> $q @param array<string,string> $seller */
    private function build(array $q, array $seller): void
    {
        $p = $this->pdf;
        $t = $this->t;
        $cur = (string) $q['price']['currency'];

        $p->text(self::LEFT, $this->y, $seller['name'] ?? '', 15, true);
        $p->textRight(self::RIGHT, $this->y, $t->t('quote'), 20, true);
        $top = $this->y + 16;
        $this->y = $top;
        foreach (array_filter(array_merge(preg_split('/\R/', $seller['address'] ?? '') ?: [], [$seller['email'] ?? '', $seller['phone'] ?? '', ($seller['vatId'] ?? '') !== '' ? $t->vatId($seller['vatId']) : ''])) as $l) {
            $p->text(self::LEFT, $this->y, $l, 9, false, 0.35);
            $this->y += 12;
        }
        $ry = $top;
        foreach ([[$t->t('quoteNo'), $q['number']], [$t->t('date'), $t->date((string) $q['date'])], [$t->t('validUntil'), $t->date((string) $q['validUntil'])]] as [$k, $v]) {
            $p->text(400, $ry, $k, 9, false, 0.35);
            $p->textRight(self::RIGHT, $ry, (string) $v, 9);
            $ry += 12;
        }
        $this->y = max($this->y, $ry) + 14;

        $p->text(self::LEFT, $this->y, $t->t('for'), 9, false, 0.35);
        $p->text(self::LEFT + 40, $this->y, (string) $q['customerName'], 10, true);
        $this->y += 12;
        $p->text(self::LEFT + 40, $this->y, (string) $q['customerEmail'], 9);
        $this->y += 26;

        $p->text(self::LEFT, $this->y, (string) $q['productName'], 14, true);
        if (($q['partNumber'] ?? '') !== '') {
            $p->textRight(self::RIGHT, $this->y, (string) $q['partNumber'], 9, false, 0.35);
        }
        $this->y += 10;
        if (($q['image'] ?? null) !== null) {
            try {
                $this->y += $p->jpeg((string) $q['image'], self::LEFT, $this->y, self::RIGHT - self::LEFT, 220) + 10;
            } catch (\InvalidArgumentException) {
                // A bad picture leaves the quote without one.
            }
        } else {
            $this->y += 6;
        }

        $this->heading($t->t('configuration'));
        foreach ($q['options'] as [$label, $value]) {
            $this->need(14);
            $p->text(self::LEFT, $this->y, (string) $label, 9.5, false, 0.35);
            $p->text(220, $this->y, (string) $value, 9.5);
            $this->y += 14;
        }
        $this->need(14);
        $p->text(self::LEFT, $this->y, $t->t('quantity'), 9.5, false, 0.35);
        $p->text(220, $this->y, (string) $q['quantity'], 9.5);
        $this->y += 20;

        $this->heading($t->t('price'));
        // Right edges of the number columns.
        [$qtyR, $unitR, $vatR] = [310.0, 395.0, 445.0];
        $p->text(self::LEFT, $this->y, $t->t('item'), 8.5, true, 0.35);
        $p->textRight($qtyR, $this->y, $t->t('quantity'), 8.5, true, 0.35);
        $p->textRight($unitR, $this->y, $t->t('unitPrice'), 8.5, true, 0.35);
        $p->textRight($vatR, $this->y, $t->t('vat'), 8.5, true, 0.35);
        $p->textRight(self::RIGHT, $this->y, $t->t('amount'), 8.5, true, 0.35);
        $this->y += 5;
        $p->line(self::LEFT, $this->y, self::RIGHT, $this->y);
        $this->y += 12;
        foreach (self::rows($q['price']['lines'], (int) $q['quantity']) as $l) {
            $label = $p->wrap((string) $l['label'], 200, 9.5);
            $this->need(13 * count($label));
            $qty = (float) $l['factor'] * ($l['unit'] === 'order' ? 1 : (int) $q['quantity']);
            $p->textRight($qtyR, $this->y, $t->number(round($qty, 2)) . match ((string) $l['unit']) { 'm2' => ' m²', 'm' => ' m', default => ' ' . $t->t('pcs') }, 9.5);
            $p->textRight($unitR, $this->y, $t->money((int) $l['unitAmount'], $cur), 9.5);
            // A product's row over lines of different VAT rates has no one rate.
            $p->textRight($vatR, $this->y, $l['vatPercent'] === null ? '' : $t->number((float) $l['vatPercent']) . ' %', 9.5);
            $p->textRight(self::RIGHT, $this->y, $t->money((int) $l['net'], $cur), 9.5);
            foreach ($label as $part) {
                $p->text(self::LEFT, $this->y, $part, 9.5);
                $this->y += 13;
            }
        }
        $p->line(self::LEFT, $this->y - 6, self::RIGHT, $this->y - 6);
        $this->y += 6;

        $price = $q['price'];
        $totals = [[$t->t('subtotal'), $price['net']]];
        $parts = (array) ($price['discounts'] ?? []);
        if ($parts !== [] && array_sum(array_column($parts, 'amount')) === (int) $price['discount']) {
            foreach ($parts as $d) {
                $label = trim((string) ($d['label'] ?? '')) ?: $t->t('discount');
                $totals[] = [isset($d['percent']) ? $t->t('discountPercent', ['label' => $label, 'percent' => $t->number((float) $d['percent'])]) : $label, -(int) $d['amount']];
            }
        } elseif ($price['discount'] > 0) {
            $totals[] = [$t->t('discount'), -$price['discount']];
        }
        $totals[] = [$t->t('totalExVat'), $price['net'] - $price['discount']];
        $totals[] = [$t->t('vat'), $price['vat']];
        $this->need(16 * count($totals) + 40);
        foreach ($totals as [$k, $v]) {
            $p->textRight(self::RIGHT, $this->y, $t->money((int) $v, $cur), 9.5);
            // A discount's own label can be long; the amount column starts about 80 pt left of the edge.
            foreach ($p->wrap($k, self::RIGHT - 330 - 85, 9.5) as $part) {
                $p->text(330, $this->y, $part, 9.5, false, 0.35);
                $this->y += 14;
            }
        }
        $this->y += 4;
        $p->box(320, $this->y - 13, self::RIGHT - 315, 20, 0.93);
        $p->text(330, $this->y, $t->t('total'), 11, true);
        $p->textRight(self::RIGHT, $this->y, $t->money((int) $price['gross'], $cur), 11, true);
        $this->y += 30;

        if (($price['missing'] ?? []) !== []) {
            $this->paragraph($t->t('missing', ['items' => implode(', ', $price['missing'])]), 9.5);
        }

        if (trim((string) ($q['message'] ?? '')) !== '') {
            $this->heading($t->t('message'));
            $this->paragraph((string) $q['message'], 9.5);
        }

        if (($q['acceptUrl'] ?? '') !== '') {
            $this->need(50);
            $this->heading($t->t('accept'));
            $this->paragraph($t->t('acceptText', ['date' => $t->date((string) $q['validUntil'])]), 9.5);
            $url = (string) $q['acceptUrl'];
            foreach ($p->wrap($url, self::RIGHT - self::LEFT, 9) as $line) {
                $this->need(12);
                $p->text(self::LEFT, $this->y, $line, 9, false, 0.1);
                $p->link(self::LEFT, $this->y - 9, $p->width($line, 9), 12, $url);
                $this->y += 12;
            }
            $this->y += 8;
        }

        if (trim($seller['terms'] ?? '') !== '') {
            $this->heading($t->t('terms'));
            $this->paragraph((string) $seller['terms'], 8.5, 0.3);
        }
    }

    /**
     * The price table's rows: each line, except that lines of one `group` (a product whose price
     * lines customers do not see, Pricing::grouped) are one row in the group's name with their sum.
     *
     * @param list<array<string,mixed>> $lines
     * @return list<array{label:string,unit:string,factor:float,unitAmount:int,vatPercent:?float,net:int}>
     */
    public static function rows(array $lines, int $quantity): array
    {
        $rows = [];
        $at = [];
        foreach ($lines as $l) {
            $group = (string) ($l['group'] ?? '');
            if ($group === '') {
                $rows[] = ['label' => (string) $l['label'], 'unit' => (string) $l['unit'], 'factor' => (float) $l['factor'],
                    'unitAmount' => (int) $l['unitAmount'], 'vatPercent' => (float) $l['vatPercent'], 'net' => (int) $l['net']];
                continue;
            }
            $i = $at[$group . "\0" . ($l['groupItem'] ?? '')] ??= count($rows);
            $r = $rows[$i] ?? ['label' => $group, 'unit' => 'each', 'factor' => (float) max(1, (int) ($l['groupQuantity'] ?? 1)), 'unitAmount' => 0, 'vatPercent' => (float) $l['vatPercent'], 'net' => 0];
            $r['net'] += (int) $l['net'];
            if ($r['vatPercent'] !== (float) $l['vatPercent']) {
                $r['vatPercent'] = null;
            }
            $rows[$i] = $r;
        }
        foreach ($at as $i) {
            $rows[$i]['unitAmount'] = (int) round($rows[$i]['net'] / max(1, $rows[$i]['factor'] * $quantity));
        }
        return $rows;
    }

    private function heading(string $text): void
    {
        $this->need(30);
        $this->pdf->text(self::LEFT, $this->y, $text, 11, true);
        $this->y += 16;
    }

    private function paragraph(string $text, float $size, float $gray = 0): void
    {
        foreach ($this->pdf->wrap($text, self::RIGHT - self::LEFT, $size) as $line) {
            $this->need($size + 4);
            $this->pdf->text(self::LEFT, $this->y, $line, $size, false, $gray);
            $this->y += $size + 4;
        }
        $this->y += 6;
    }

    private function need(float $height): void
    {
        if ($this->y + $height > self::BOTTOM) {
            $this->pdf->addPage();
            $this->y = 50;
        }
    }
}
