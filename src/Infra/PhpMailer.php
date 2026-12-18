<?php
declare(strict_types=1);

namespace Cpq\Infra;

/** Sends through PHP's mail(), which web hotels wire to their own mail server. */
final class PhpMailer implements Mailer
{
    public function __construct(private readonly string $from)
    {
    }

    public function send(Mail $mail): void
    {
        if ($this->from === '') {
            throw new \RuntimeException('Set mail.from in config.php.');
        }
        if (!filter_var($mail->to, FILTER_VALIDATE_EMAIL)) {
            throw new \RuntimeException("Not an email address: {$mail->to}");
        }
        ['headers' => $h, 'body' => $b] = $mail->mime($this->from);
        // -f sets the envelope sender; many web hotels drop mail whose sender is not one of their domains.
        $address = preg_replace('/^.*<([^>]+)>.*$/', '$1', $this->from) ?? $this->from;
        if (!mail($mail->to, $mail->encodedSubject(), $b, $h, '-f' . escapeshellarg($address))) {
            throw new \RuntimeException("mail() refused the message to {$mail->to}.");
        }
    }
}
