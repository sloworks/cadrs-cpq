<?php
declare(strict_types=1);

namespace Cpq\Infra;

interface Mailer
{
    /** @throws \RuntimeException when the mail could not be handed over */
    public function send(Mail $mail): void;
}
