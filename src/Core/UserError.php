<?php
declare(strict_types=1);

namespace Cpq\Core;

/**
 * A refusal to show to a person, by key in src/Lang/; the message is the English text, for logs and tests.
 * The API answers it in the request's language.
 */
class UserError extends \InvalidArgumentException
{
    /** @param array<string,mixed> $vars strings, numbers or Msgs */
    public function __construct(public readonly string $key, public readonly array $vars = [])
    {
        parent::__construct((new I18n('en'))->t($key, $vars));
    }

    public function in(I18n $t): string
    {
        return $t->t($this->key, $this->vars);
    }
}
