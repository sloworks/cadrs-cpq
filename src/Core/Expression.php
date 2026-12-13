<?php
declare(strict_types=1);

namespace Cpq\Core;

/**
 * Evaluates rule expressions from a package manifest, for example
 * "top == 'glass' and length <= 1800".
 *
 * Grammar: or > and > not > comparison > primary.
 * Primaries: numbers, 'quoted' or "quoted" strings, true/false, input ids, (parentheses).
 */
final class Expression
{
    /** @var list<array{0:string,1:string|float|bool}> */
    private array $tokens;
    private int $pos = 0;
    /** @var array<string,mixed> */
    private array $values = [];

    private function __construct(string $source)
    {
        $this->tokens = self::tokenize($source);
    }

    /** @param array<string,mixed> $values */
    public static function evaluate(string $source, array $values): bool
    {
        $e = new self($source);
        $e->values = $values;
        $result = $e->parseOr();
        if ($e->pos !== count($e->tokens)) {
            throw new \InvalidArgumentException("Unexpected text in expression: $source");
        }
        return (bool) $result;
    }

    /** Input ids an expression refers to. @return list<string> */
    public static function identifiers(string $source): array
    {
        $ids = [];
        foreach (self::tokenize($source) as [$type, $value]) {
            if ($type === 'id') {
                $ids[(string) $value] = true;
            }
        }
        return array_keys($ids);
    }

    /** @return list<array{0:string,1:string|float|bool}> */
    private static function tokenize(string $s): array
    {
        $tokens = [];
        $re = '/\s*(?:(?<num>\d+(?:\.\d+)?)|(?<str>\'[^\']*\'|"[^"]*")|(?<op>==|!=|<=|>=|<|>|\(|\))|(?<word>[A-Za-z_][A-Za-z0-9_]*))/A';
        $offset = 0;
        $len = strlen($s);
        while ($offset < $len) {
            if (trim(substr($s, $offset)) === '') {
                break;
            }
            if (!preg_match($re, $s, $m, 0, $offset)) {
                throw new \InvalidArgumentException("Cannot read expression at: " . substr($s, $offset));
            }
            $offset += strlen($m[0]);
            if (($m['num'] ?? '') !== '') {
                $tokens[] = ['lit', (float) $m['num']];
            } elseif (($m['str'] ?? '') !== '') {
                $tokens[] = ['lit', substr($m['str'], 1, -1)];
            } elseif (($m['op'] ?? '') !== '') {
                $tokens[] = ['op', $m['op']];
            } else {
                $w = $m['word'];
                $tokens[] = match ($w) {
                    'and', 'or', 'not' => ['op', $w],
                    'true' => ['lit', true],
                    'false' => ['lit', false],
                    default => ['id', $w],
                };
            }
        }
        return $tokens;
    }

    private function peekOp(string ...$ops): ?string
    {
        $t = $this->tokens[$this->pos] ?? null;
        return ($t !== null && $t[0] === 'op' && in_array($t[1], $ops, true)) ? (string) $t[1] : null;
    }

    private function parseOr(): mixed
    {
        $left = $this->parseAnd();
        while ($this->peekOp('or') !== null) {
            $this->pos++;
            $right = $this->parseAnd();
            $left = (bool) $left || (bool) $right;
        }
        return $left;
    }

    private function parseAnd(): mixed
    {
        $left = $this->parseNot();
        while ($this->peekOp('and') !== null) {
            $this->pos++;
            $right = $this->parseNot();
            $left = (bool) $left && (bool) $right;
        }
        return $left;
    }

    private function parseNot(): mixed
    {
        if ($this->peekOp('not') !== null) {
            $this->pos++;
            return !(bool) $this->parseNot();
        }
        return $this->parseComparison();
    }

    private function parseComparison(): mixed
    {
        $left = $this->parsePrimary();
        $op = $this->peekOp('==', '!=', '<', '<=', '>', '>=');
        if ($op === null) {
            return $left;
        }
        $this->pos++;
        $right = $this->parsePrimary();
        if (is_numeric($left) && is_numeric($right)) {
            $left = (float) $left;
            $right = (float) $right;
        }
        return match ($op) {
            '==' => $left == $right,
            '!=' => $left != $right,
            '<' => $left < $right,
            '<=' => $left <= $right,
            '>' => $left > $right,
            '>=' => $left >= $right,
        };
    }

    private function parsePrimary(): mixed
    {
        $t = $this->tokens[$this->pos++] ?? throw new \InvalidArgumentException('Expression ends too early');
        if ($t[0] === 'lit') {
            return $t[1];
        }
        if ($t[0] === 'id') {
            if (!array_key_exists((string) $t[1], $this->values)) {
                throw new \InvalidArgumentException("Unknown input in expression: {$t[1]}");
            }
            return $this->values[$t[1]];
        }
        if ($t[1] === '(') {
            $v = $this->parseOr();
            if ($this->peekOp(')') === null) {
                throw new \InvalidArgumentException('Missing )');
            }
            $this->pos++;
            return $v;
        }
        throw new \InvalidArgumentException("Unexpected {$t[1]} in expression");
    }
}
