<?php
declare(strict_types=1);

namespace Cpq\Core;

/** A message by key, put into words by I18n in the language of whoever reads it; vars may hold more Msgs. */
final class Msg
{
    /** @param array<string,mixed> $vars */
    public function __construct(public readonly string $key, public readonly array $vars = [])
    {
    }

    /** A number with its unit (CADrs's mm or degrees), written in the reader's style. */
    public static function value(float $v, string $kind): self
    {
        return new self('@value', ['v' => $v, 'kind' => $kind]);
    }

    /** Items joined with commas. @param list<mixed> $items */
    public static function list(array $items): self
    {
        return new self('@list', $items);
    }
}
