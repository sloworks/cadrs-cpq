<?php
declare(strict_types=1);

use Cpq\Core\Configurator;
use Cpq\Core\Expression;
use Cpq\Core\Labels;
use Cpq\Core\Manifest;
use Cpq\Core\ManifestError;
use Cpq\Core\Pricing;

// Expression
$v = ['length' => 1900.0, 'top' => 'glass', 'drawer' => true];
check(Expression::evaluate("top == 'glass'", $v), 'string equality');
check(!Expression::evaluate('length <= 1800', $v), 'number comparison');
check(Expression::evaluate("top == 'oak' or (length > 1800 and drawer)", $v), 'or/and/parentheses');
check(Expression::evaluate('not (length < 1000)', $v), 'not');
check(Expression::identifiers("top == 'x' and length > 2") === ['top', 'length'], 'identifiers');
throws(fn () => Expression::evaluate('colour == 1', $v), InvalidArgumentException::class, 'unknown input');
throws(fn () => Expression::evaluate('length >', $v), InvalidArgumentException::class, 'incomplete expression');

// Manifest + Configurator
$manifest = [
    'format' => 'cadrs-cpq-package', 'formatVersion' => 0,
    'product' => ['id' => 'table-basic', 'version' => 't.1'],
    'inputs' => [
        ['id' => 'length', 'label' => ['en' => 'Length', 'fi' => 'Pituus'], 'type' => 'value', 'unit' => 'mm', 'default' => 1600, 'min' => 800, 'max' => 2400, 'step' => 100],
        ['id' => 'height', 'label' => 'Height', 'type' => 'value', 'unit' => 'mm', 'default' => 740, 'allowed' => [720, 740, 900]],
        ['id' => 'top', 'type' => 'list', 'rows' => [['id' => 'oak'], ['id' => 'glass']]],
    ],
    'rules' => [
        ['id' => 'glass-max', 'kind' => 'restrict', 'when' => "top == 'glass'", 'require' => 'length <= 1800', 'message' => 'Glass tops are made up to 1800 mm.'],
    ],
    'combinations' => ['keyInputs' => ['length', 'height', 'top']],
    'files' => [
        ['path' => 'combinations/1600_740_oak.glb', 'size' => 3, 'sha256' => str_repeat('a', 64)],
        ['path' => 'combinations/1600_740_glass.glb', 'size' => 3, 'sha256' => str_repeat('b', 64)],
        ['path' => 'combinations/2000_740_oak.glb', 'size' => 3, 'sha256' => str_repeat('c', 64)],
    ],
];
$m = Manifest::fromArray($manifest);
check($m->builtKeys() === ['1600_740_glass', '1600_740_oak', '2000_740_oak'], 'built keys from files');
check($m->defaults() === ['length' => 1600, 'height' => 740, 'top' => 'oak'], 'defaults');
$c = new Configurator($m);
$r = $c->check([]);
check($r['ok'] && $r['key'] === '1600_740_oak', 'default combination is ok');
$r = $c->check(['length' => '2000', 'top' => 'glass']);
check(!$r['ok'] && $r['messages'] === ['Glass tops are made up to 1800 mm.'], 'restrict rule message');
$r = $c->check(['length' => 1650]);
check(!$r['ok'] && str_contains($r['messages'][0], 'steps of 100'), 'step check');
$r = $c->check(['length' => 3000]);
check(!$r['ok'] && $r['messages'][0] === 'Length: 800 to 2400 mm.', 'limit check uses English label');
$r = $c->check(['height' => 730]);
check(!$r['ok'] && str_contains($r['messages'][0], '720, 740, 900'), 'allowed values');
$r = $c->check(['length' => 1700]);
check(!$r['ok'] && $r['messages'] === ['This combination has no model yet.'], 'missing pre-built model');
check(Configurator::key(['a', 'b', 'c'], ['a' => 1.5, 'b' => true, 'c' => 'x']) === '1.5_1_x', 'key formatting');

$bad = $manifest;
$bad['rules'][0]['require'] = 'width < 3';
throws(fn () => Manifest::fromArray($bad), ManifestError::class, 'rule on unknown input');
$bad = $manifest;
$bad['files'][0]['path'] = '../etc/passwd';
throws(fn () => Manifest::fromArray($bad), ManifestError::class, 'path traversal refused');
$bad = $manifest;
unset($bad['inputs'][0]['step']);
throws(fn () => Manifest::fromArray($bad), ManifestError::class, 'value input must be stepped');

// Labels: package labels, admin edit wins
check(Labels::merge(['en' => 'Length', 'fi' => 'Pituus'], ['fi' => 'Pöydän pituus']) === ['en' => 'Length', 'fi' => 'Pöydän pituus'], 'admin label wins');
check(Labels::merge('Top', ['sv' => 'Skiva']) === ['en' => 'Top', 'sv' => 'Skiva'], 'plain string label + new language');
check(Labels::pick(null, 'fi') === null, 'no label');

// Pricing
$p = new Pricing([
    'BASE' => ['amount' => 10000, 'unit' => 'fixed'],
    'TOP-OAK' => ['amount' => 20000, 'unit' => 'm2'],
    'LEG' => ['amount' => 2500],
    'DELIVERY' => ['amount' => 4900, 'unit' => 'fixed', 'vatPercent' => 25.5],
], [['percent' => 10, 'minNet' => 100000]], 25.5);
$bom = [
    ['partNumber' => 'TOP-OAK-1600-900', 'priceCode' => 'TOP-OAK', 'quantity' => 1, 'areaM2' => 1.44],
    ['partNumber' => 'LEG-710', 'priceCode' => 'LEG', 'quantity' => 4],
    ['partNumber' => 'SCREW', 'quantity' => 16],
];
$q = $p->quote($bom, ['DELIVERY']);
// 100.00 + 1.44 m² × 200.00 = 288.00 + 4 × 25.00 + 49.00 = 537.00
check($q['net'] === 53700 && $q['discount'] === 0, 'net price');
check($q['missing'] === ['SCREW'], 'unpriced part listed');
check($q['vat'] === 13694 && $q['gross'] === 67394, 'VAT 25.5 %');
$q = $p->quote($bom, [], 2);
check($q['net'] === 97600 && $q['discount'] === 0, 'quantity 2 below discount threshold');
$q = $p->quote($bom, [], 3);
check($q['net'] === 146400 && $q['discount'] === 14640, '10 % discount over 1000.00');
