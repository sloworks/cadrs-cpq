<?php
declare(strict_types=1);

namespace Cpq\Infra;

use Cpq\Core\I18n;
use Cpq\Core\QuoteDocument;
use Cpq\Core\QuoteEdit;
use Cpq\Core\UserError;

/**
 * Quotes after the price is checked: stores the quote and its PDF, emails the customer and the
 * order handler, and takes the customer's acceptance through the secret link in the email.
 * The customer's PDF and email are in the quote's language; the order handler's email is in the
 * orderHandlerLanguage setting.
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
     *   productName:string,partNumber:?string,options:list<array{0:string,1:string}>,image:?string,
     *   room?:array<string,mixed>,items?:list<array<string,mixed>>} $q a room quote's layout and its products (App::createRoomQuote)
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
            'message' => null, 'language' => I18n::supported($q['language']),
        ];
        $id = $row['id'];
        $validUntil = $row['valid_until'];

        $this->db->beginTransaction();
        try {
            $this->db->prepare('INSERT INTO quotes (id, product_id, version, combination_key, values_json, extras_json, quantity, customer_name, customer_email, customer_note, language, price_list_id, price_json, product_name, part_number, options_json, image_sha, message, pdf_sha, token, status, valid_until, created_at, sent_at, accepted_at, edited_at, edited_by, room_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?)')
                ->execute([
                    $id, $q['productId'], $q['version'], $q['key'], json_encode($q['values'], JSON_THROW_ON_ERROR), json_encode($q['extras'], JSON_THROW_ON_ERROR),
                    $q['quantity'], $q['name'], $q['email'], $q['note'] === '' ? null : $q['note'], $row['language'], $q['priceListId'],
                    $row['price_json'], $q['productName'], $q['partNumber'], $row['options_json'], $row['image_sha'], $this->renderPdf($row, gmdate('Y-m-d')),
                    $row['token'], 'requested', $validUntil, Db::now(), isset($q['room']) ? json_encode($q['room'], JSON_THROW_ON_ERROR) : null,
                ]);
            $item = $this->db->prepare('INSERT INTO quote_items (quote_id, position, product_id, version, combination_key, values_json, extras_json, quantity, product_name, part_number, price_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
            foreach ($q['items'] ?? [] as $i => $it) {
                $item->execute([$id, $i, $it['productId'], $it['version'], $it['key'], json_encode($it['values'], JSON_THROW_ON_ERROR), json_encode($it['extras'], JSON_THROW_ON_ERROR),
                    $it['quantity'], mb_substr((string) $it['name'], 0, 255), $it['partNumber'], json_encode($it['price'], JSON_THROW_ON_ERROR)]);
            }
            $this->db->commit();
        } catch (\Throwable $e) {
            $this->db->rollBack();
            throw $e;
        }

        // Unpriced items need the order handler before the customer sees a total.
        $autoSend = $s['sendQuotesAtOnce'] === '1' && ($q['price']['missing'] ?? []) === [];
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
        $h = $this->handlerText();
        $this->notifyHandler($row, $status === 'sent'
            ? $h->t('handlerSent', ['date' => $h->date($validUntil)])
            : $h->t('handlerHeld') . (($q['price']['missing'] ?? []) !== [] ? $h->t('handlerMissing', ['items' => implode(', ', $q['price']['missing'])]) : ''));
        return ['id' => $id, 'status' => $status, 'validUntil' => $validUntil];
    }

    /** Emails the PDF and the accept link to the customer. */
    public function send(string $id): void
    {
        $row = $this->row($id);
        if ($row === null) {
            throw new UserError('err.noQuote');
        }
        if ($row['status'] === 'accepted') {
            throw new UserError('err.quoteAccepted');
        }
        $s = $this->settings->all();
        $price = json_decode($row['price_json'], true, 64, JSON_THROW_ON_ERROR);
        $t = new I18n((string) $row['language']);
        $this->mailer->send(new Mail(
            $row['customer_email'],
            $t->t('mailSubject', ['id' => $row['id'], 'product' => $row['product_name']]),
            $t->t('mailBody', [
                'name' => $row['customer_name'], 'quantity' => $row['quantity'], 'product' => $row['product_name'],
                'total' => $t->money((int) $price['gross'], (string) $price['currency']), 'date' => $t->date($row['valid_until']),
                'message' => $row['message'] !== null ? "{$row['message']}\n\n" : '', 'link' => $this->link($row['id'], $row['token']),
                'seller' => $s['sellerName'] !== '' ? $s['sellerName'] : $t->t('us'),
            ]),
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
            'language' => $r['language'], 'price' => $price, 'validUntil' => $r['valid_until'], 'message' => $r['message'],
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
            throw new UserError('err.noQuote');
        }
        if ($row['status'] === 'accepted') {
            throw new UserError('err.acceptedNoEdit');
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
            throw new UserError('err.acceptedWhileEditing');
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
            'expired' => $this->expired($row), 'acceptedAt' => $row['accepted_at'], 'language' => I18n::supported((string) $row['language']),
            'currency' => $price['currency'], 'gross' => $price['gross'], 'net' => $price['net'] - $price['discount'], 'vat' => $price['vat'],
            'room' => $row['room_json'] === null ? null : json_decode($row['room_json'], true, 64, JSON_THROW_ON_ERROR),
        ];
    }

    /** @return array<string,mixed> the customer's view after accepting */
    public function accept(string $id, string $token): array
    {
        $view = $this->forCustomer($id, $token);
        if ($view === null) {
            throw new UserError('err.badLink');
        }
        if ($view['status'] === 'accepted') {
            return $view;
        }
        if ($view['expired']) {
            throw new UserError('expired', ['date' => (new I18n($view['language']))->date($view['validUntil'])]);
        }
        $this->db->prepare("UPDATE quotes SET status = 'accepted', accepted_at = ? WHERE id = ? AND status <> 'accepted'")->execute([Db::now(), $id]);
        $row = $this->row($id);
        $this->notifyHandler($row, $this->handlerText()->t('handlerAcceptedText', ['at' => $row['accepted_at']]), 'handlerAccepted');
        return (array) $this->forCustomer($id, $token);
    }

    /** The quote's language, en if there is no such quote. */
    public function language(string $id): string
    {
        return I18n::supported((string) ($this->row($id)['language'] ?? 'en'));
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
    public function list(int $limit = 1000): array
    {
        $q = $this->db->prepare('SELECT * FROM quotes ORDER BY created_at DESC, id LIMIT ' . max(1, min(1000, $limit)));
        $q->execute();
        return array_map(function (array $r) {
            $price = json_decode($r['price_json'], true, 64, JSON_THROW_ON_ERROR);
            return [
                'id' => $r['id'], 'createdAt' => $r['created_at'], 'status' => $r['status'], 'expired' => $this->expired($r),
                'productId' => $r['product_id'], 'productName' => $r['product_name'], 'quantity' => (int) $r['quantity'],
                'customerName' => $r['customer_name'], 'customerEmail' => $r['customer_email'], 'note' => $r['customer_note'], 'language' => $r['language'],
                'currency' => $price['currency'], 'gross' => $price['gross'], 'missing' => $price['missing'] ?? [],
                'validUntil' => $r['valid_until'], 'sentAt' => $r['sent_at'], 'acceptedAt' => $r['accepted_at'], 'editedAt' => $r['edited_at'],
            ];
        }, $q->fetchAll());
    }

    /** @param array<string,mixed> $row */
    private function notifyHandler(array $row, string $what, string $subjectTag = 'handlerNew'): void
    {
        $s = $this->settings->all();
        $to = $s['orderHandlerEmail'] !== '' ? $s['orderHandlerEmail'] : $s['sellerEmail'];
        if ($to === '') {
            return;
        }
        $price = json_decode($row['price_json'], true, 64, JSON_THROW_ON_ERROR);
        $h = $this->handlerText();
        try {
            $this->mailer->send(new Mail(
                $to,
                $h->t('handlerSubject', ['tag' => $h->t($subjectTag), 'id' => $row['id'], 'quantity' => $row['quantity'], 'product' => $row['product_name'], 'customer' => $row['customer_name']]),
                $h->t('handlerBody', [
                    'what' => $what, 'id' => $row['id'], 'language' => $h->t('lang.' . I18n::supported((string) $row['language'])),
                    'customer' => $row['customer_name'], 'email' => $row['customer_email'], 'quantity' => $row['quantity'], 'product' => $row['product_name'],
                    'total' => $h->money((int) $price['gross'], (string) $price['currency']),
                    'note' => $row['customer_note'] !== null ? $h->t('handlerNote', ['note' => $row['customer_note']]) : '',
                    'admin' => rtrim($this->baseUrl, '/') . '/admin.html#quotes',
                ]),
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
        return ['name' => (new I18n((string) $row['language']))->t('file', ['id' => $row['id']]), 'type' => 'application/pdf', 'data' => (string) file_get_contents($this->files->path($row['pdf_sha']))];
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
            'message' => $row['message'], 'acceptUrl' => $this->link($row['id'], $row['token']), 'language' => $row['language'],
        ], $this->seller($this->settings->all(), I18n::supported((string) $row['language']))));
    }

    /** @param array<string,string> $s @return array<string,string> */
    private function seller(array $s, string $language): array
    {
        // A language's own terms fall back to the main terms when the admin has not written them.
        $terms = ($s[SettingsRepository::termsKey($language)] ?? '') !== '' ? $s[SettingsRepository::termsKey($language)] : $s['quoteTerms'];
        return ['name' => $s['sellerName'], 'address' => $s['sellerAddress'], 'email' => $s['sellerEmail'], 'phone' => $s['sellerPhone'], 'vatId' => $s['sellerVatId'], 'terms' => $terms];
    }

    private function handlerText(): I18n
    {
        return new I18n($this->settings->all()['orderHandlerLanguage']);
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
