<?php
declare(strict_types=1);

namespace Cpq\Core;

/**
 * The order handler's changes to a quote before it goes out: price lines, quantity, discount,
 * validity and a message to the customer. The configuration itself is not editable, since it
 * picks the model and BOM.
 *
 * Line units are Pricing's (each, m2, fixed: × quantity) plus `order`: once for the whole quote.
 */
final class QuoteEdit
{
    public const UNITS = ['each', 'm2', 'fixed', 'order'];

    /**
     * Checks an edit and prices it.
     *
     * @param array<string,mixed> $edit {quantity, lines: [{code?, label, unit, factor, unitAmount, vatPercent}],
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
            throw new \InvalidArgumentException('Quantity must be a whole number from 1 to 100000.');
        }
        if (!is_array($edit['lines'] ?? null) || !array_is_list($edit['lines']) || $edit['lines'] === [] || count($edit['lines']) > 200) {
            throw new \InvalidArgumentException('A quote needs 1 to 200 price lines.');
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
                throw new \InvalidArgumentException("Line $n needs a description (at most 255 characters) and a code of at most 64.");
            }
            if (!in_array($unit, self::UNITS, true)) {
                throw new \InvalidArgumentException("Line $n: unit must be one of " . implode(', ', self::UNITS) . '.');
            }
            if (!is_int($factor) && !is_float($factor) || $factor <= 0 || $factor > 1_000_000) {
                throw new \InvalidArgumentException("Line $n: quantity must be above 0.");
            }
            if (!is_int($amount) || $amount < 0 || $amount > 100_000_000_000) {
                throw new \InvalidArgumentException("Line $n: unit price must be 0 or more.");
            }
            if (!is_int($vat) && !is_float($vat) || $vat < 0 || $vat > 100) {
                throw new \InvalidArgumentException("Line $n: VAT must be 0 to 100 %.");
            }
            $factor = round((float) $factor, 4);
            $each = (int) round($amount * $factor);
            $lines[] = [
                'code' => $code, 'label' => $label, 'unit' => $unit, 'factor' => $factor, 'unitAmount' => $amount,
                'net' => $unit === 'order' ? $each : $each * $quantity, 'vatPercent' => (float) $vat,
            ];
        }

        $discount = $edit['discount'] ?? 0;
        if (!is_int($discount) || $discount < 0) {
            throw new \InvalidArgumentException('Discount must be 0 or more.');
        }
        $totals = Pricing::totals($lines, $discount);
        if ($discount > $totals['net']) {
            throw new \InvalidArgumentException('The discount is more than the subtotal.');
        }

        // Only items the calculation could not price can stay listed, and a line with the code prices one.
        $missing = array_values(array_diff(
            array_intersect(array_map('strval', (array) ($edit['missing'] ?? [])), (array) ($price['missing'] ?? [])),
            array_column($lines, 'code'),
        ));

        $validUntil = (string) ($edit['validUntil'] ?? '');
        $d = \DateTimeImmutable::createFromFormat('!Y-m-d', $validUntil);
        if ($d === false || $d->format('Y-m-d') !== $validUntil || $validUntil < $today) {
            throw new \InvalidArgumentException('Valid until must be a date from today on.');
        }

        $message = trim((string) ($edit['message'] ?? ''));
        if (mb_strlen($message) > 4000) {
            throw new \InvalidArgumentException('The message to the customer can be at most 4000 characters.');
        }
        $name = trim((string) ($edit['customerName'] ?? ''));
        $email = trim((string) ($edit['customerEmail'] ?? ''));
        if ($name === '' || mb_strlen($name) > 255 || !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            throw new \InvalidArgumentException('The customer needs a name and a valid email address.');
        }

        return [
            'price' => ['currency' => $price['currency'], 'lines' => $lines, 'missing' => $missing] + $totals,
            'quantity' => $quantity, 'validUntil' => $validUntil, 'message' => $message === '' ? null : $message,
            'customerName' => $name, 'customerEmail' => $email,
        ];
    }
}
