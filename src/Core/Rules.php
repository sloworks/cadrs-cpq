<?php
declare(strict_types=1);

namespace Cpq\Core;

/**
 * A package's configuration rules, in the shape of CADrs's rules list (#850,
 * docs/work/studio/config-rules.md there): ordered, named, each a condition and an effect.
 *
 * Rules run in order, each condition seeing the earlier drives; every matched restriction
 * applies to the final values. What the CPQ cannot know (a feature's suppression, a value
 * driven by a CADrs expression) makes a condition unknown, and that rule is skipped: the
 * combination lookup still refuses what CADrs did not build.
 */
final class Rules
{
    public const OPS = ['=' => '=', '!=' => '≠', '≠' => '≠', '<' => '<', '<=' => '≤', '≤' => '≤', '>' => '>', '>=' => '≥', '≥' => '≥'];

    /**
     * Checks the rules' shape against the inputs; returns them as given.
     *
     * @param list<mixed> $rules
     * @param array<string,array<string,mixed>> $inputs
     * @return list<array<string,mixed>>
     */
    public static function validate(array $rules, array $inputs): array
    {
        $driven = [];
        foreach ($rules as $r) {
            if (is_string($r['then']['drive'] ?? null)) {
                $driven[$r['then']['drive']] = true;
            }
        }
        $out = [];
        foreach ($rules as $i => $r) {
            $name = is_array($r) && is_string($r['name'] ?? null) && $r['name'] !== '' ? $r['name'] : null;
            if ($name === null) {
                throw new ManifestError('manifest.ruleName', ['i' => $i]);
            }
            self::validateCondition($r['when'] ?? null, $inputs, $driven, $name);
            $then = $r['then'] ?? null;
            if (is_string($then['drive'] ?? null)) {
                if (isset($inputs[$then['drive']])) {
                    throw new ManifestError('manifest.ruleDrivesInput', ['rule' => $name, 'input' => $then['drive']]);
                }
                if (!array_key_exists('value', $then) && !is_string($then['expression'] ?? null)) {
                    throw new ManifestError('manifest.ruleDriveValue', ['rule' => $name]);
                }
            } elseif (is_string($then['suppress'] ?? null)) {
                if (!is_bool($then['suppressed'] ?? null)) {
                    throw new ManifestError('manifest.ruleSuppressed', ['rule' => $name]);
                }
            } elseif (is_string($then['restrict'] ?? null)) {
                $in = $inputs[$then['restrict']] ?? null;
                if ($in === null) {
                    throw new ManifestError('manifest.ruleUnknownInput', ['rule' => $name, 'input' => $then['restrict']]);
                }
                if ($in['type'] === 'value') {
                    $p = ValueLimits::fromArray($then)->problem($in['kind']);
                    if ($p !== null || (!isset($then['min']) && !isset($then['max']) && empty($then['allowed']))) {
                        throw new ManifestError('manifest.ruleProblem', ['rule' => $name, 'problem' => $p ?? new Msg('manifest.ruleNeedsLimits')]);
                    }
                } elseif ($in['type'] === 'list') {
                    $rows = array_column($in['rows'], 'id');
                    if (isset($then['min']) || isset($then['max']) || !is_array($then['allowed'] ?? null) || $then['allowed'] === []
                        || array_diff($then['allowed'], $rows) !== []) {
                        throw new ManifestError('manifest.ruleRows', ['rule' => $name, 'input' => $then['restrict']]);
                    }
                } else {
                    throw new ManifestError('manifest.ruleCheckbox', ['rule' => $name]);
                }
            } else {
                throw new ManifestError('manifest.ruleEffect', ['rule' => $name]);
            }
            $out[] = $r;
        }
        return $out;
    }

    /**
     * Messages for the restrictions the values break, one a broken rule.
     *
     * @param list<array<string,mixed>> $rules
     * @param array<string,array<string,mixed>> $inputs
     * @param array<string,mixed> $values every input's value
     * @param array<string,string> $labels input id => label in $lang, when the admin edited it
     * @return list<string>
     */
    public static function check(array $rules, array $inputs, array $values, string $lang = 'en', array $labels = []): array
    {
        $known = $values;
        $features = [];
        $restricts = [];
        foreach ($rules as $r) {
            if (($r['enabled'] ?? true) === false) {
                continue;
            }
            $then = $r['then'];
            $hit = self::condition($r['when'] ?? ['always' => true], $known, $features);
            if ($hit === null) {
                // It may or may not have driven its target.
                if (isset($then['drive'])) {
                    unset($known[$then['drive']]);
                } elseif (isset($then['suppress'])) {
                    $features[$then['suppress']] = null;
                }
                continue;
            }
            if (!$hit) {
                continue;
            }
            if (isset($then['drive'])) {
                if (array_key_exists('value', $then)) {
                    $known[$then['drive']] = $then['value'];
                } else {
                    unset($known[$then['drive']]);
                }
            } elseif (isset($then['suppress'])) {
                $features[$then['suppress']] = $then['suppressed'];
            } else {
                $restricts[] = $r;
            }
        }

        $t = new I18n($lang);
        $messages = [];
        foreach ($restricts as $r) {
            $id = $r['then']['restrict'];
            $in = $inputs[$id];
            $v = $values[$id];
            $error = $in['type'] === 'list'
                ? (in_array($v, $r['then']['allowed'], true) ? null : new Msg('rule.notAvailable'))
                : ValueLimits::fromArray($r['then'])->check((float) $v, $in['kind']);
            if ($error !== null) {
                $label = $labels[$id] ?? Labels::pick($in['label'] ?? null, $t->language) ?? $id;
                $messages[] = Labels::pick($r['message'] ?? null, $t->language) ?? $t->t('rule.broken', ['rule' => $r['name'], 'input' => $label, 'problem' => $error]);
            }
        }
        return $messages;
    }

    /**
     * @param array<string,mixed> $known
     * @param array<string,?bool> $features
     */
    private static function condition(array $c, array $known, array $features): ?bool
    {
        if (isset($c['always'])) {
            return true;
        }
        if (isset($c['all']) || isset($c['any'])) {
            $any = isset($c['any']);
            $unknown = false;
            foreach ($c['all'] ?? $c['any'] as $sub) {
                $r = self::condition($sub, $known, $features);
                if ($r === $any) {
                    return $any;
                }
                $unknown = $unknown || $r === null;
            }
            return $unknown ? null : !$any;
        }
        if (isset($c['not'])) {
            $r = self::condition($c['not'], $known, $features);
            return $r === null ? null : !$r;
        }
        if (isset($c['feature'])) {
            $s = $features[$c['feature']] ?? null;
            return $s === null ? null : $s === $c['suppressed'];
        }
        if (!array_key_exists($c['input'], $known) || !array_key_exists('value', $c)) {
            return null;
        }
        $a = $known[$c['input']];
        $b = $c['value'];
        $op = self::OPS[$c['op']];
        if ((is_int($a) || is_float($a)) && (is_int($b) || is_float($b))) {
            $eq = ValueLimits::same((float) $b, (float) $a);
            return match ($op) {
                '=' => $eq,
                '≠' => !$eq,
                '<' => $a < $b && !$eq,
                '≤' => $a < $b || $eq,
                '>' => $a > $b && !$eq,
                '≥' => $a > $b || $eq,
            };
        }
        return match ($op) {
            '=' => $a === $b,
            '≠' => $a !== $b,
            default => null,
        };
    }

    /**
     * @param array<string,array<string,mixed>> $inputs
     * @param array<string,bool> $driven
     */
    private static function validateCondition(mixed $c, array $inputs, array $driven, string $where): void
    {
        if ($c === null || isset($c['always'])) {
            return;
        }
        if (!is_array($c)) {
            throw new ManifestError('manifest.conditionObject', ['rule' => $where]);
        }
        foreach (['all', 'any'] as $k) {
            if (isset($c[$k])) {
                if (!is_array($c[$k]) || $c[$k] === []) {
                    throw new ManifestError('manifest.conditionEmpty', ['rule' => $where, 'what' => $k]);
                }
                foreach ($c[$k] as $sub) {
                    self::validateCondition($sub, $inputs, $driven, $where);
                }
                return;
            }
        }
        if (isset($c['not'])) {
            self::validateCondition($c['not'], $inputs, $driven, $where);
            return;
        }
        if (isset($c['feature'])) {
            if (!is_bool($c['suppressed'] ?? null)) {
                throw new ManifestError('manifest.conditionFeature', ['rule' => $where, 'feature' => (string) $c['feature']]);
            }
            return;
        }
        $input = $c['input'] ?? null;
        if (!is_string($input) || (!isset($inputs[$input]) && !isset($driven[$input]))) {
            throw new ManifestError('manifest.conditionInput', ['rule' => $where, 'input' => json_encode($input)]);
        }
        if (!isset(self::OPS[$c['op'] ?? ''])) {
            throw new ManifestError('manifest.conditionOp', ['rule' => $where, 'op' => json_encode($c['op'] ?? null)]);
        }
        if (!array_key_exists('value', $c) && !is_string($c['expression'] ?? null)) {
            throw new ManifestError('manifest.conditionValue', ['rule' => $where]);
        }
    }
}
