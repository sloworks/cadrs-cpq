<?php
declare(strict_types=1);

namespace Cpq\Infra;

/** One email, plain text, with optional attachments. */
final class Mail
{
    /** @param list<array{name:string,type:string,data:string}> $attachments */
    public function __construct(
        public readonly string $to,
        public readonly string $subject,
        public readonly string $text,
        public readonly array $attachments = [],
        public readonly ?string $replyTo = null,
    ) {
    }

    /**
     * Headers and body as MIME, for PHP's mail() or a file.
     * @return array{headers:string,body:string}
     */
    public function mime(string $from): array
    {
        $headers = ["From: $from", 'MIME-Version: 1.0'];
        if ($this->replyTo !== null && $this->replyTo !== '') {
            $headers[] = 'Reply-To: ' . self::clean($this->replyTo);
        }
        $text = chunk_split(base64_encode($this->text));
        if ($this->attachments === []) {
            $headers[] = 'Content-Type: text/plain; charset=UTF-8';
            $headers[] = 'Content-Transfer-Encoding: base64';
            return ['headers' => implode("\r\n", $headers), 'body' => $text];
        }
        $boundary = 'cpq-' . bin2hex(random_bytes(12));
        $headers[] = "Content-Type: multipart/mixed; boundary=\"$boundary\"";
        $body = "--$boundary\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n$text";
        foreach ($this->attachments as $a) {
            $name = self::clean($a['name']);
            $body .= "--$boundary\r\nContent-Type: {$a['type']}; name=\"$name\"\r\nContent-Transfer-Encoding: base64\r\n"
                . "Content-Disposition: attachment; filename=\"$name\"\r\n\r\n" . chunk_split(base64_encode($a['data']));
        }
        return ['headers' => implode("\r\n", $headers), 'body' => $body . "--$boundary--\r\n"];
    }

    public function encodedSubject(): string
    {
        return '=?UTF-8?B?' . base64_encode(self::clean($this->subject)) . '?=';
    }

    private static function clean(string $header): string
    {
        return str_replace(["\r", "\n", '"'], '', $header);
    }
}
