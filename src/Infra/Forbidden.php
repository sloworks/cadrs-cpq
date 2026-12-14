<?php
declare(strict_types=1);

namespace Cpq\Infra;

/** The signed-in admin may see this but not change it; answered with 403. */
final class Forbidden extends \Exception
{
}
