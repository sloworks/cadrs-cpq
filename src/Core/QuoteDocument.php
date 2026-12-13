<?php
declare(strict_types=1);

namespace Cpq\Core;

/**
 * Lays out the customer's quote as a PDF, in English.
 *
 * $q keys:
 *   number, date, validUntil (Y-m-d), customerName, customerEmail,
 *   productName, partNumber?, options: list<array{0:string,1:string}>, quantity,
 *   price: Pricing::quote() result plus currency, acceptUrl?, image? (JPEG bytes), message? (from the order handler)
 * $seller keys: name, address, email, phone, vatId, terms (all optional strings)
 */
final class QuoteDocument
{
    private const LEFT = 40.0;
    private const RIGHT = 555.0;
    private const BOTTOM = 790.0;

    private Pdf $pdf;
    private float $y = 0;

    /** @param array<string,mixed> $q @param array<string,string> $seller */
    public static function render(array $q, array $seller): string
    {
        $doc = new self();
        $doc->build($q, $seller);
        return $doc->pdf->output();
    }

    private function __construct()
    {
        $this->pdf = new Pdf();
        $this->pdf->addPage();
        $this->y = 50;
    }

    /** @param array<string,mixed> $q @param array<string,string> $seller */
    private function build(array $q, array $seller): void
    {
        $p = $this->pdf;
        $cur = (string) $q['price']['currency'];

        $p->text(self::LEFT, $this->y, $seller['name'] ?? '', 15, true);
        $p->textRight(self::RIGHT, $this->y, 'Quote', 20, true);
        $top = $this->y + 16;
        $this->y = $top;
        foreach (array_filter(array_merge(preg_split('/\R/', $seller['address'] ?? '') ?: [], [$seller['email'] ?? '', $seller['phone'] ?? '', ($seller['vatId'] ?? '') !== '' ? 'VAT ID ' . $seller['vatId'] : ''])) as $l) {
            $p->text(self::LEFT, $this->y, $l, 9, false, 0.35);
            $this->y += 12;
        }
        $ry = $top;
        foreach ([['Quote no.', $q['number']], ['Date', $q['date']], ['Valid until', $q['validUntil']]] as [$k, $v]) {
            $p->text(400, $ry, $k, 9, false, 0.35);
            $p->textRight(self::RIGHT, $ry, (string) $v, 9);
            $ry += 12;
        }
        $this->y = max($this->y, $ry) + 14;

        $p->text(self::LEFT, $this->y, 'For', 9, false, 0.35);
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

        $this->heading('Configuration');
        foreach ($q['options'] as [$label, $value]) {
            $this->need(14);
            $p->text(self::LEFT, $this->y, (string) $label, 9.5, false, 0.35);
            $p->text(220, $this->y, (string) $value, 9.5);
            $this->y += 14;
        }
        $this->need(14);
        $p->text(self::LEFT, $this->y, 'Quantity', 9.5, false, 0.35);
        $p->text(220, $this->y, (string) $q['quantity'], 9.5);
        $this->y += 20;

        $this->heading('Price');
        // Right edges of the number columns.
        [$qtyR, $unitR, $vatR] = [310.0, 395.0, 445.0];
        $p->text(self::LEFT, $this->y, 'Item', 8.5, true, 0.35);
        $p->textRight($qtyR, $this->y, 'Quantity', 8.5, true, 0.35);
        $p->textRight($unitR, $this->y, 'Unit price', 8.5, true, 0.35);
        $p->textRight($vatR, $this->y, 'VAT', 8.5, true, 0.35);
        $p->textRight(self::RIGHT, $this->y, 'Amount', 8.5, true, 0.35);
        $this->y += 5;
        $p->line(self::LEFT, $this->y, self::RIGHT, $this->y);
        $this->y += 12;
        foreach ($q['price']['lines'] as $l) {
            $label = $p->wrap((string) $l['label'], 200, 9.5);
            $this->need(13 * count($label));
            $qty = (float) $l['factor'] * ($l['unit'] === 'order' ? 1 : (int) $q['quantity']);
            $p->textRight($qtyR, $this->y, Configurator::number(round($qty, 2)) . match ((string) $l['unit']) { 'm2' => ' m²', default => ' pcs' }, 9.5);
            $p->textRight($unitR, $this->y, Money::format((int) $l['unitAmount'], $cur), 9.5);
            $p->textRight($vatR, $this->y, Configurator::number((float) $l['vatPercent']) . ' %', 9.5);
            $p->textRight(self::RIGHT, $this->y, Money::format((int) $l['net'], $cur), 9.5);
            foreach ($label as $t) {
                $p->text(self::LEFT, $this->y, $t, 9.5);
                $this->y += 13;
            }
        }
        $p->line(self::LEFT, $this->y - 6, self::RIGHT, $this->y - 6);
        $this->y += 6;

        $price = $q['price'];
        $totals = [['Subtotal', $price['net']]];
        if ($price['discount'] > 0) {
            $totals[] = ['Discount', -$price['discount']];
        }
        $totals[] = ['Total excluding VAT', $price['net'] - $price['discount']];
        $totals[] = ['VAT', $price['vat']];
        $this->need(16 * count($totals) + 24);
        foreach ($totals as [$k, $v]) {
            $p->text(330, $this->y, $k, 9.5, false, 0.35);
            $p->textRight(self::RIGHT, $this->y, Money::format((int) $v, $cur), 9.5);
            $this->y += 14;
        }
        $this->y += 4;
        $p->box(320, $this->y - 13, self::RIGHT - 315, 20, 0.93);
        $p->text(330, $this->y, 'Total', 11, true);
        $p->textRight(self::RIGHT, $this->y, Money::format((int) $price['gross'], $cur), 11, true);
        $this->y += 30;

        if (($price['missing'] ?? []) !== []) {
            $this->paragraph('Not priced yet, to be confirmed by us: ' . implode(', ', $price['missing']) . '.', 9.5);
        }

        if (trim((string) ($q['message'] ?? '')) !== '') {
            $this->heading('Message');
            $this->paragraph((string) $q['message'], 9.5);
        }

        if (($q['acceptUrl'] ?? '') !== '') {
            $this->need(50);
            $this->heading('Accept');
            $this->paragraph('To order, accept this quote online by ' . $q['validUntil'] . ', or reply to the email it came with.', 9.5);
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
            $this->heading('Terms');
            $this->paragraph((string) $seller['terms'], 8.5, 0.3);
        }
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
