<?php
declare(strict_types=1);

namespace Cpq\Core;

/**
 * The fixed words and number styles of a quote (PDF, emails, accept page) in one language.
 * Languages: en, fi; any other code gets English. Labels from the package are picked elsewhere.
 */
final class QuoteText
{
    public const LANGUAGES = ['en', 'fi'];

    private const TEXT = [
        'en' => [
            'quote' => 'Quote', 'quoteNo' => 'Quote no.', 'date' => 'Date', 'validUntil' => 'Valid until', 'for' => 'For', 'vatId' => 'VAT ID',
            'configuration' => 'Configuration', 'quantity' => 'Quantity', 'price' => 'Price', 'item' => 'Item', 'unitPrice' => 'Unit price',
            'vat' => 'VAT', 'amount' => 'Amount', 'pcs' => 'pcs', 'subtotal' => 'Subtotal', 'discount' => 'Discount',
            'totalExVat' => 'Total excluding VAT', 'total' => 'Total', 'yes' => 'Yes', 'no' => 'No',
            'missing' => 'Not priced yet, to be confirmed by us: {items}.', 'message' => 'Message', 'accept' => 'Accept',
            'acceptText' => 'To order, accept this quote online by {date}, or reply to the email it came with.', 'terms' => 'Terms',
            'file' => 'quote-{id}.pdf',

            'mailSubject' => 'Your quote {id}: {product}',
            'mailBody' => "Hello {name},\n\nThank you for your interest. Your quote for {quantity} × {product} is attached: {total} including VAT, valid until {date}.\n\n{message}"
                . "To order, accept the quote online:\n{link}\n\nOr reply to this email if you have questions.\n\nBest regards,\n{seller}\n",
            'us' => 'us',

            'handlerNew' => 'New', 'handlerAccepted' => 'Accepted',
            'handlerSubject' => '{tag} quote {id}: {quantity} × {product}, {customer}',
            'handlerSent' => 'A quote was emailed to the customer. They can accept it online until {date}.',
            'handlerHeld' => 'This quote has NOT been sent to the customer yet. Check it and send it from the admin page.',
            'handlerMissing' => ' Not priced: {items}.',
            'handlerAcceptedText' => 'The customer ACCEPTED this quote online on {at} (UTC). Confirm the order to them.',
            'handlerBody' => "{what}\n\nQuote: {id} ({language})\nCustomer: {customer} <{email}>\nProduct: {quantity} × {product}\nTotal: {total} incl. VAT\n{note}\nAdmin: {admin}\n",
            'handlerNote' => "Message from the customer:\n{note}\n",
            'expired' => 'This quote was valid until {date}. Ask us for a new one.',
            'en' => 'English', 'fi' => 'Finnish',
        ],
        'fi' => [
            'quote' => 'Tarjous', 'quoteNo' => 'Tarjous nro', 'date' => 'Päiväys', 'validUntil' => 'Voimassa', 'for' => 'Asiakas', 'vatId' => 'Y-tunnus',
            'configuration' => 'Valinnat', 'quantity' => 'Määrä', 'price' => 'Hinta', 'item' => 'Nimike', 'unitPrice' => 'À-hinta',
            'vat' => 'ALV', 'amount' => 'Summa', 'pcs' => 'kpl', 'subtotal' => 'Välisumma', 'discount' => 'Alennus',
            'totalExVat' => 'Veroton yhteensä', 'total' => 'Yhteensä', 'yes' => 'Kyllä', 'no' => 'Ei',
            'missing' => 'Vielä hinnoittelematta, vahvistamme hinnan: {items}.', 'message' => 'Viesti', 'accept' => 'Hyväksyminen',
            'acceptText' => 'Tilaa hyväksymällä tarjous verkossa viimeistään {date} tai vastaamalla sähköpostiin, jonka liitteenä se tuli.', 'terms' => 'Ehdot',
            'file' => 'tarjous-{id}.pdf',

            'mailSubject' => 'Tarjouksesi {id}: {product}',
            'mailBody' => "Hei {name},\n\nkiitos kiinnostuksestasi. Liitteenä on tarjous: {quantity} × {product}, {total} sis. ALV, voimassa {date} asti.\n\n{message}"
                . "Tilaa hyväksymällä tarjous verkossa:\n{link}\n\nJos sinulla on kysyttävää, vastaa tähän sähköpostiin.\n\nYstävällisin terveisin\n{seller}\n",
            'us' => '',

            'handlerNew' => 'Uusi', 'handlerAccepted' => 'Hyväksytty',
            'handlerSubject' => '{tag} tarjous {id}: {quantity} × {product}, {customer}',
            'handlerSent' => 'Tarjous lähetettiin asiakkaalle sähköpostilla. Asiakas voi hyväksyä sen verkossa {date} asti.',
            'handlerHeld' => 'Tätä tarjousta EI ole vielä lähetetty asiakkaalle. Tarkista se ja lähetä se hallintasivulta.',
            'handlerMissing' => ' Hinnoittelematta: {items}.',
            'handlerAcceptedText' => 'Asiakas HYVÄKSYI tarjouksen verkossa {at} (UTC). Vahvista tilaus asiakkaalle.',
            'handlerBody' => "{what}\n\nTarjous: {id} ({language})\nAsiakas: {customer} <{email}>\nTuote: {quantity} × {product}\nYhteensä: {total} sis. ALV\n{note}\nHallinta: {admin}\n",
            'handlerNote' => "Asiakkaan viesti:\n{note}\n",
            'expired' => 'Tarjous oli voimassa {date} asti. Pyydä meiltä uusi tarjous.',
            'en' => 'englanti', 'fi' => 'suomi',
        ],
    ];

    public readonly string $language;

    public function __construct(string $language)
    {
        $this->language = self::supported($language);
    }

    /** "fi", "fi-FI" -> fi; anything not translated -> en. */
    public static function supported(string $language): string
    {
        $base = strtolower(substr($language, 0, 2));
        return in_array($base, self::LANGUAGES, true) ? $base : 'en';
    }

    /** @param array<string,string|int|float> $vars */
    public function t(string $key, array $vars = []): string
    {
        $s = self::TEXT[$this->language][$key] ?? self::TEXT['en'][$key];
        return strtr($s, array_combine(array_map(fn ($k) => '{' . $k . '}', array_keys($vars)), array_map('strval', $vars)) ?: []);
    }

    /** en "1 234.50 EUR" (unchanged), fi "1 234,50 €". */
    public function money(int $minor, string $currency): string
    {
        if ($this->language === 'en') {
            return Money::format($minor, $currency);
        }
        $d = Money::decimals($currency);
        $cur = strtoupper($currency);
        return number_format($minor / 10 ** $d, $d, ',', ' ') . ' ' . ($cur === 'EUR' ? '€' : $cur);
    }

    /** Y-m-d as en 2026-12-14, fi 14.12.2026. */
    public function date(string $ymd): string
    {
        if ($this->language !== 'fi' || !preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $ymd, $m)) {
            return $ymd;
        }
        return (int) $m[3] . '.' . (int) $m[2] . '.' . $m[1];
    }

    public function number(int|float $v): string
    {
        $s = Configurator::number($v);
        return $this->language === 'fi' ? str_replace('.', ',', $s) : $s;
    }

    /** The seller's id with its name; in Finnish a business id (1234567-8) is a Y-tunnus, anything else an ALV-numero. */
    public function vatId(string $id): string
    {
        if ($this->language === 'fi' && !preg_match('/^\d{7}-\d$/', $id)) {
            return "ALV-numero $id";
        }
        return $this->t('vatId') . " $id";
    }
}
