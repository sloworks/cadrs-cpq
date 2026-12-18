<?php
declare(strict_types=1);

namespace Cpq\Infra;

/** Writes each mail as an .eml file instead of sending it, for local runs. */
final class FileMailer implements Mailer
{
    public function __construct(private readonly string $dir, private readonly string $from = 'cpq@localhost')
    {
    }

    public function send(Mail $mail): void
    {
        if (!is_dir($this->dir) && !mkdir($this->dir, 0775, true) && !is_dir($this->dir)) {
            throw new \RuntimeException("Cannot create {$this->dir}.");
        }
        ['headers' => $h, 'body' => $b] = $mail->mime($this->from);
        $file = $this->dir . '/' . gmdate('Ymd-His') . '-' . bin2hex(random_bytes(3)) . '.eml';
        file_put_contents($file, "To: {$mail->to}\r\nSubject: {$mail->encodedSubject()}\r\n$h\r\n\r\n$b");
    }
}
