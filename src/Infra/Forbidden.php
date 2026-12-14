<?php
declare(strict_types=1);

namespace Cpq\Infra;

use Cpq\Core\I18n;

/** The signed-in admin may see this but not change it; answered with 403, by key in src/Lang/. */
final class Forbidden extends \Exception
{
    /** @param array<string,mixed> $vars */
    public function __construct(public readonly string $key, public readonly array $vars = [])
    {
        parent::__construct((new I18n('en'))->t($key, $vars));
    }

    public function in(I18n $t): string
    {
        return $t->t($this->key, $this->vars);
    }
}
