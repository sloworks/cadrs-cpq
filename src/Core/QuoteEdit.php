<?php
declare(strict_types=1);

namespace Cpq\Core;

/**
 * The order handler's changes to a quote before it goes out: price lines, quantity, discount,
 * validity and a message to the customer. The configuration itself is not editable, since it
 * picks the model and BOM.
 *
 * Line units are Pricing's (each, m2, m, fixed: × quantity) plus `order`: once for the whole quote.
 */
final class QuoteEdit
{
    public const UNITS = ['each', 'm2', 'm', 'fixed', 'order'];

    /**
     * Checks an edit and prices it.
     *
     * @param array<string,mixed> $edit {quantity, lines: [{code?, label, unit, factor, unitAmount, vatPercent, group?, groupQuantity?, groupItem?}],
     *   discount (minor units), missing: [code], validUntil (Y-m-d), message?, customerName, customerEmail}
     * @param array<string,mixed> $price the stored price (Pricing::quote() plus currency)
     * @param string $today Y-m-d
     * @return array{price:array<string,mixed>,quantity:int,validUntil:string,message:?string,customerName:string,customerEmail:string}
     * @throws \InvalidArgumentException naming the first wrong field
     */
    public static function apply(array $edit, array $price, string $today): array
    {
        $quantity = filter_var($edit['quantity'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1, 'max_range' => 100000]]);
        if ($quantity === false) {
            throw new UserError('err.quantity');
        }
        if (!is_array($edit['lines'] ?? null) || !array_is_list($edit['lines']) || $edit['lines'] === [] || count($edit['lines']) > 200) {
            throw new UserError('err.lineCount');
        }
        $lines = [];
        foreach ($edit['lines'] as $i => $l) {
            $n = $i + 1;
            $label = trim((string) ($l['label'] ?? ''));
            $code = trim((string) ($l['code'] ?? ''));
            $unit = (string) ($l['unit'] ?? 'each');
            $factor = $l['factor'] ?? null;
            $amount = $l['unitAmount'] ?? null;
            $vat = $l['vatPercent'] ?? null;
            if ($label === '' || mb_strlen($label) > 255 || mb_strlen($code) > 64) {
                throw new UserError('err.lineLabel', ['n' => $n]);
            }
            if (!in_array($unit, self::UNITS, true)) {
                throw new UserError('err.lineUnit', ['n' => $n, 'units' => implode(', ', self::UNITS)]);
            }
            if (!is_int($factor) && !is_float($factor) || $factor <= 0 || $factor > 1_000_000) {
                throw new UserError('err.lineQuantity', ['n' => $n]);
            }
            if (!is_int($amount) || $amount < 0 || $amount > 100_000_000_000) {
                throw new UserError('err.linePrice', ['n' => $n]);
            }
            if (!is_int($vat) && !is_float($vat) || $vat < 0 || $vat > 100) {
                throw new UserError('err.lineVat', ['n' => $n]);
            }
            $factor = round((float) $factor, 4);
            $each = (int) round($amount * $factor);
            $group = trim((string) ($l['group'] ?? ''));
            $lines[] = [
                'code' => $code, 'label' => $label, 'unit' => $unit, 'factor' => $factor, 'unitAmount' => $amount,
                'net' => $unit === 'order' ? $each : $each * $quantity, 'vatPercent' => (float) $vat,
            ] + ($group === '' ? [] : ['group' => mb_substr($group, 0, 255), 'groupQuantity' => max(1, min(100000, (int) ($l['groupQuantity'] ?? 1)))]
                + (isset($l['groupItem']) ? ['groupItem' => max(0, (int) $l['groupItem'])] : []));
        }

        $discount = $edit['discount'] ?? 0;
        if (!is_int($discount) || $discount < 0) {
            throw new UserError('err.discountNegative');
        }
        $totals = Pricing::totals($lines, $discount);
        if ($discount > $totals['net']) {
            throw new UserError('err.discountTooBig');
        }

        // Only items the calculation could not price can stay listed, and a line with the code prices one.
        $missing = array_values(array_diff(
            array_intersect(array_map('strval', (array) ($edit['missing'] ?? [])), (array) ($price['missing'] ?? [])),
            array_column($lines, 'code'),
        ));

        $validUntil = (string) ($edit['validUntil'] ?? '');
        $d = \DateTimeImmutable::createFromFormat('!Y-m-d', $validUntil);
        if ($d === false || $d->format('Y-m-d') !== $validUntil || $validUntil < $today) {
            throw new UserError('err.validUntil');
        }

        $message = trim((string) ($edit['message'] ?? ''));
        if (mb_strlen($message) > 4000) {
            throw new UserError('err.messageLength');
        }
        $name = trim((string) ($edit['customerName'] ?? ''));
        $email = trim((string) ($edit['customerEmail'] ?? ''));
        if ($name === '' || mb_strlen($name) > 255 || !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            throw new UserError('err.customer');
        }

        // The named discounts stay on the PDF while the order handler keeps their sum.
        $named = $discount === (int) ($price['discount'] ?? -1) ? ['discounts' => (array) ($price['discounts'] ?? [])] : [];
        return [
            'price' => ['currency' => $price['currency'], 'lines' => $lines, 'missing' => $missing] + $totals + $named,
            'quantity' => $quantity, 'validUntil' => $validUntil, 'message' => $message === '' ? null : $message,
            'customerName' => $name, 'customerEmail' => $email,
        ];
    }
}
