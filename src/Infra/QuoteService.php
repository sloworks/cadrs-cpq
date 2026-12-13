<?php
declare(strict_types=1);

namespace Cpq\Infra;

use Cpq\Core\Money;
use Cpq\Core\QuoteDocument;
use Cpq\Core\QuoteEdit;

/**
 * Quotes after the price is checked: stores the quote and its PDF, emails the customer and the
 * order handler, and takes the customer's acceptance through the secret link in the email.
 *
 * Status: requested (waiting for the order handler) -> sent (customer has the PDF and link) -> accepted.
 * An edit sends a quote back to requested.
 */
final class QuoteService
{
    public function __construct(
        private readonly \PDO $db,
        private readonly FileStore $files,
        private readonly Mailer $mailer,
        private readonly SettingsRepository $settings,
        private readonly string $baseUrl,
    ) {
    }

    /**
     * @param array{productId:string,version:string,key:string,values:array<string,mixed>,extras:list<string>,quantity:int,
     *   name:string,email:string,note:string,language:string,priceListId:string,price:array<string,mixed>,
     *   productName:string,partNumber:?string,options:list<array{0:string,1:string}>,image:?string} $q
     * @return array{id:string,status:string,validUntil:string}
     */
    public function create(array $q): array
    {
        $s = $this->settings->all();
        $row = [
            'id' => strtoupper(bin2hex(random_bytes(5))), 'token' => bin2hex(random_bytes(16)),
            'valid_until' => gmdate('Y-m-d', time() + 86400 * max(1, (int) $s['quoteValidDays'])),
            'customer_name' => $q['name'], 'customer_email' => $q['email'], 'product_name' => $q['productName'], 'part_number' => $q['partNumber'],
            'options_json' => json_encode($q['options'], JSON_THROW_ON_ERROR), 'quantity' => $q['quantity'],
            'price_json' => json_encode($q['price'], JSON_THROW_ON_ERROR), 'image_sha' => $q['image'] === null ? null : $this->files->putBytes($q['image']),
            'message' => null,
        ];
        $id = $row['id'];
        $validUntil = $row['valid_until'];

        $this->db->prepare('INSERT INTO quotes (id, product_id, version, combination_key, values_json, extras_json, quantity, customer_name, customer_email, customer_note, language, price_list_id, price_json, product_name, part_number, options_json, image_sha, message, pdf_sha, token, status, valid_until, created_at, sent_at, accepted_at, edited_at, edited_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL)')
            ->execute([
                $id, $q['productId'], $q['version'], $q['key'], json_encode($q['values'], JSON_THROW_ON_ERROR), json_encode($q['extras'], JSON_THROW_ON_ERROR),
                $q['quantity'], $q['name'], $q['email'], $q['note'] === '' ? null : $q['note'], $q['language'], $q['priceListId'],
                $row['price_json'], $q['productName'], $q['partNumber'], $row['options_json'], $row['image_sha'], $this->renderPdf($row, gmdate('Y-m-d')),
                $row['token'], 'requested', $validUntil, Db::now(),
            ]);

        // Unpriced items need the order handler before the customer sees a total.
        $autoSend = $s['autoSendQuotes'] === '1' && ($q['price']['missing'] ?? []) === [];
        $status = 'requested';
        if ($autoSend) {
            try {
                $this->send($id);
                $status = 'sent';
            } catch (\RuntimeException $e) {
                error_log("CPQ: quote $id not emailed to the customer: {$e->getMessage()}");
            }
        }
        $row = $this->row($id);
        $this->notifyHandler($row, $status === 'sent'
            ? "A quote was emailed to the customer. They can accept it online until $validUntil."
            : 'This quote has NOT been sent to the customer yet. Check it and send it from the admin page.' . (($q['price']['missing'] ?? []) !== [] ? ' Not priced: ' . implode(', ', $q['price']['missing']) . '.' : ''));
        return ['id' => $id, 'status' => $status, 'validUntil' => $validUntil];
    }

    /** Emails the PDF and the accept link to the customer. */
    public function send(string $id): void
    {
        $row = $this->row($id);
        if ($row === null) {
            throw new \InvalidArgumentException('No such quote.');
        }
        if ($row['status'] === 'accepted') {
            throw new \InvalidArgumentException('This quote is already accepted.');
        }
        $s = $this->settings->all();
        $price = json_decode($row['price_json'], true, 64, JSON_THROW_ON_ERROR);
        $from = $s['sellerName'] !== '' ? $s['sellerName'] : 'us';
        $this->mailer->send(new Mail(
            $row['customer_email'],
            "Your quote {$row['id']}: {$row['product_name']}",
            "Hello {$row['customer_name']},\n\n"
            . "Thank you for your interest. Your quote for {$row['quantity']} × {$row['product_name']} is attached: "
            . Money::format((int) $price['gross'], (string) $price['currency']) . " including VAT, valid until {$row['valid_until']}.\n\n"
            . ($row['message'] !== null ? "{$row['message']}\n\n" : '')
            . "To order, accept the quote online:\n" . $this->link($row['id'], $row['token']) . "\n\n"
            . "Or reply to this email if you have questions.\n\nBest regards,\n$from\n",
            [$this->attachment($row)],
            $s['orderHandlerEmail'] !== '' ? $s['orderHandlerEmail'] : ($s['sellerEmail'] ?: null),
        ));
        $this->db->prepare("UPDATE quotes SET status = 'sent', sent_at = ? WHERE id = ? AND status <> 'accepted'")->execute([Db::now(), $id]);
    }

    /**
     * Everything the order handler can edit, or null when there is no such quote.
     * @return array<string,mixed>|null
     */
    public function forAdmin(string $id): ?array
    {
        $r = $this->row($id);
        if ($r === null) {
            return null;
        }
        $price = json_decode($r['price_json'], true, 64, JSON_THROW_ON_ERROR);
        return [
            'id' => $r['id'], 'status' => $r['status'], 'expired' => $this->expired($r), 'createdAt' => $r['created_at'],
            'productId' => $r['product_id'], 'productName' => $r['product_name'], 'partNumber' => $r['part_number'],
            'options' => json_decode($r['options_json'], true, 64, JSON_THROW_ON_ERROR), 'note' => $r['customer_note'],
            'customerName' => $r['customer_name'], 'customerEmail' => $r['customer_email'], 'quantity' => (int) $r['quantity'],
            'price' => $price, 'validUntil' => $r['valid_until'], 'message' => $r['message'],
            'sentAt' => $r['sent_at'], 'acceptedAt' => $r['accepted_at'], 'editedAt' => $r['edited_at'], 'editedBy' => $r['edited_by'],
        ];
    }

    /**
     * Applies the order handler's edit and prints the PDF again. A quote that was already sent gets
     * a new accept link and goes back to waiting, so the customer cannot accept the old figures.
     *
     * @param array<string,mixed> $edit see QuoteEdit::apply()
     * @return array<string,mixed> the edited quote, as forAdmin()
     */
    public function edit(string $id, array $edit, string $by): array
    {
        $row = $this->row($id);
        if ($row === null) {
            throw new \InvalidArgumentException('No such quote.');
        }
        if ($row['status'] === 'accepted') {
            throw new \InvalidArgumentException('An accepted quote cannot be changed.');
        }
        $e = QuoteEdit::apply($edit, json_decode($row['price_json'], true, 64, JSON_THROW_ON_ERROR), gmdate('Y-m-d'));
        $row = array_replace($row, [
            'price_json' => json_encode($e['price'], JSON_THROW_ON_ERROR), 'quantity' => $e['quantity'], 'valid_until' => $e['validUntil'],
            'message' => $e['message'], 'customer_name' => $e['customerName'], 'customer_email' => $e['customerEmail'],
            'token' => $row['status'] === 'sent' ? bin2hex(random_bytes(16)) : $row['token'],
        ]);
        $done = $this->db->prepare("UPDATE quotes SET price_json = ?, quantity = ?, valid_until = ?, message = ?, customer_name = ?, customer_email = ?, token = ?, pdf_sha = ?, status = 'requested', sent_at = NULL, edited_at = ?, edited_by = ? WHERE id = ? AND status <> 'accepted'");
        $done->execute([
            $row['price_json'], $row['quantity'], $row['valid_until'], $row['message'], $row['customer_name'], $row['customer_email'], $row['token'],
            $this->renderPdf($row, gmdate('Y-m-d')), Db::now(), $by, $id,
        ]);
        if ($done->rowCount() === 0) {
            throw new \InvalidArgumentException('The customer accepted this quote while you were editing it.');
        }
        return (array) $this->forAdmin($id);
    }

    /**
     * What the customer sees from their link, or null when the id and secret do not match.
     * @return array<string,mixed>|null
     */
    public function forCustomer(string $id, string $token): ?array
    {
        $row = $this->row($id);
        if ($row === null || !hash_equals($row['token'], $token)) {
            return null;
        }
        $price = json_decode($row['price_json'], true, 64, JSON_THROW_ON_ERROR);
        return [
            'id' => $row['id'], 'productName' => $row['product_name'], 'quantity' => (int) $row['quantity'],
            'customerName' => $row['customer_name'], 'status' => $row['status'], 'validUntil' => $row['valid_until'],
            'expired' => $this->expired($row), 'acceptedAt' => $row['accepted_at'],
            'currency' => $price['currency'], 'gross' => $price['gross'], 'net' => $price['net'] - $price['discount'], 'vat' => $price['vat'],
        ];
    }

    /** @return array<string,mixed> the customer's view after accepting */
    public function accept(string $id, string $token): array
    {
        $view = $this->forCustomer($id, $token);
        if ($view === null) {
            throw new \InvalidArgumentException('This link is not valid.');
        }
        if ($view['status'] === 'accepted') {
            return $view;
        }
        if ($view['expired']) {
            throw new \InvalidArgumentException("This quote was valid until {$view['validUntil']}. Ask us for a new one.");
        }
        $this->db->prepare("UPDATE quotes SET status = 'accepted', accepted_at = ? WHERE id = ? AND status <> 'accepted'")->execute([Db::now(), $id]);
        $row = $this->row($id);
        $this->notifyHandler($row, "The customer ACCEPTED this quote online on {$row['accepted_at']} (UTC). Confirm the order to them.", 'Accepted');
        return (array) $this->forCustomer($id, $token);
    }

    /** The stored PDF; null if the quote does not exist. */
    public function pdf(string $id): ?string
    {
        $row = $this->row($id);
        return $row === null ? null : (string) file_get_contents($this->files->path($row['pdf_sha']));
    }

    public function pdfForCustomer(string $id, string $token): ?string
    {
        return $this->forCustomer($id, $token) === null ? null : $this->pdf($id);
    }

    /** @return list<array<string,mixed>> newest first */
    public function list(int $limit = 200): array
    {
        $q = $this->db->prepare('SELECT * FROM quotes ORDER BY created_at DESC, id LIMIT ' . max(1, min(1000, $limit)));
        $q->execute();
        return array_map(function (array $r) {
            $price = json_decode($r['price_json'], true, 64, JSON_THROW_ON_ERROR);
            return [
                'id' => $r['id'], 'createdAt' => $r['created_at'], 'status' => $r['status'], 'expired' => $this->expired($r),
                'productId' => $r['product_id'], 'productName' => $r['product_name'], 'quantity' => (int) $r['quantity'],
                'customerName' => $r['customer_name'], 'customerEmail' => $r['customer_email'], 'note' => $r['customer_note'],
                'currency' => $price['currency'], 'gross' => $price['gross'], 'missing' => $price['missing'] ?? [],
                'validUntil' => $r['valid_until'], 'sentAt' => $r['sent_at'], 'acceptedAt' => $r['accepted_at'], 'editedAt' => $r['edited_at'],
            ];
        }, $q->fetchAll());
    }

    /** @param array<string,mixed> $row */
    private function notifyHandler(array $row, string $what, string $subjectTag = 'New'): void
    {
        $s = $this->settings->all();
        if ($s['orderHandlerEmail'] === '') {
            return;
        }
        $price = json_decode($row['price_json'], true, 64, JSON_THROW_ON_ERROR);
        try {
            $this->mailer->send(new Mail(
                $s['orderHandlerEmail'],
                "$subjectTag quote {$row['id']}: {$row['quantity']} × {$row['product_name']}, {$row['customer_name']}",
                "$what\n\nQuote: {$row['id']}\nCustomer: {$row['customer_name']} <{$row['customer_email']}>\n"
                . "Product: {$row['quantity']} × {$row['product_name']}\nTotal: " . Money::format((int) $price['gross'], (string) $price['currency']) . " incl. VAT\n"
                . ($row['customer_note'] !== null ? "Message from the customer:\n{$row['customer_note']}\n" : '')
                . "\nAdmin: " . rtrim($this->baseUrl, '/') . "/admin.html#quotes\n",
                [$this->attachment($row)],
                $row['customer_email'],
            ));
        } catch (\RuntimeException $e) {
            error_log("CPQ: order handler not emailed about quote {$row['id']}: {$e->getMessage()}");
        }
    }

    /** @param array<string,mixed> $row @return array{name:string,type:string,data:string} */
    private function attachment(array $row): array
    {
        return ['name' => "quote-{$row['id']}.pdf", 'type' => 'application/pdf', 'data' => (string) file_get_contents($this->files->path($row['pdf_sha']))];
    }

    private function link(string $id, string $token): string
    {
        return rtrim($this->baseUrl, '/') . '/quote.html?id=' . rawurlencode($id) . '&t=' . $token;
    }

    /** @param array<string,mixed> $row */
    private function expired(array $row): bool
    {
        return $row['status'] !== 'accepted' && $row['valid_until'] < gmdate('Y-m-d');
    }

    /**
     * Prints the quote PDF from its row and stores it; returns its hash.
     * @param array<string,mixed> $row
     */
    private function renderPdf(array $row, string $date): string
    {
        return $this->files->putBytes(QuoteDocument::render([
            'number' => $row['id'], 'date' => $date, 'validUntil' => $row['valid_until'],
            'customerName' => $row['customer_name'], 'customerEmail' => $row['customer_email'],
            'productName' => $row['product_name'], 'partNumber' => $row['part_number'],
            'options' => json_decode($row['options_json'], true, 64, JSON_THROW_ON_ERROR), 'quantity' => (int) $row['quantity'],
            'price' => json_decode($row['price_json'], true, 64, JSON_THROW_ON_ERROR),
            'image' => $row['image_sha'] === null ? null : (string) file_get_contents($this->files->path($row['image_sha'])),
            'message' => $row['message'], 'acceptUrl' => $this->link($row['id'], $row['token']),
        ], $this->seller($this->settings->all())));
    }

    /** @param array<string,string> $s @return array<string,string> */
    private function seller(array $s): array
    {
        return ['name' => $s['sellerName'], 'address' => $s['sellerAddress'], 'email' => $s['sellerEmail'], 'phone' => $s['sellerPhone'], 'vatId' => $s['sellerVatId'], 'terms' => $s['quoteTerms']];
    }

    /** @return array<string,mixed>|null */
    private function row(string $id): ?array
    {
        $q = $this->db->prepare('SELECT * FROM quotes WHERE id = ?');
        $q->execute([$id]);
        $r = $q->fetch();
        return $r === false ? null : $r;
    }
}
