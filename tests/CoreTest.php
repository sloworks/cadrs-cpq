<?php
declare(strict_types=1);

use Cpq\Core\Configurator;
use Cpq\Core\Labels;
use Cpq\Core\Manifest;
use Cpq\Core\ManifestError;
use Cpq\Core\Pricing;
use Cpq\Core\Rules;
use Cpq\Core\ValueLimits;

// ValueLimits: CADrs's checks and messages
$l = new ValueLimits(3.0, 30.0);
check($l->check(40.0, 'length') === '40 mm is above the maximum, 30 mm', 'above the maximum, as CADrs says it');
check($l->check(30.0 + 1e-12, 'length') === null, 'ends included, up to rounding');
check((new ValueLimits(null, null, [3.0, 5.0]))->check(4.0, 'length') === '4 mm is not one of the allowed values (3 mm, 5 mm)', 'allowed values');
check((new ValueLimits(10.0, 5.0))->problem('angle') === 'the minimum, 10 deg, is above the maximum, 5 deg', 'minimum above maximum');
check((new ValueLimits(0.0, 10.0, [20.0]))->problem('number') === 'an allowed value: 20 is above the maximum, 10', 'allowed value outside the range');

// Rules: the core test from CADrs's spec (docs/work/studio/config-rules.md)
$inputs = [
    'material' => ['id' => 'material', 'type' => 'list', 'rows' => [['id' => 'steel'], ['id' => 'aluminium']]],
    'thickness' => ['id' => 'thickness', 'type' => 'value', 'kind' => 'length', 'min' => 1, 'max' => 10, 'step' => 1],
    'lid' => ['id' => 'lid', 'type' => 'checkbox'],
];
$rules = Rules::validate([
    ['name' => 'Aluminium thickness', 'when' => ['input' => 'material', 'op' => '=', 'value' => 'aluminium'],
        'then' => ['restrict' => 'thickness', 'allowed' => [3, 5]]],
], $inputs);
check(Rules::check($rules, $inputs, ['material' => 'aluminium', 'thickness' => 4.0, 'lid' => false])
    === ['Aluminium thickness: thickness: 4 mm is not one of the allowed values (3 mm, 5 mm).'], 'aluminium with 4 mm refused, rule named');
check(Rules::check($rules, $inputs, ['material' => 'aluminium', 'thickness' => 5.0, 'lid' => false]) === [], 'aluminium with 5 mm accepted');
check(Rules::check($rules, $inputs, ['material' => 'steel', 'thickness' => 4.0, 'lid' => false]) === [], 'condition not met');

// Order: a condition sees earlier drives; unknowns skip the rule; disabled rules are off.
$rules = Rules::validate([
    ['name' => 'Heavy', 'when' => ['all' => [['input' => 'thickness', 'op' => '>=', 'value' => 6], ['not' => ['input' => 'lid', 'op' => '=', 'value' => true]]]],
        'then' => ['drive' => 'heavy', 'value' => true]],
    ['name' => 'Heavy is steel', 'when' => ['input' => 'heavy', 'op' => '=', 'value' => true],
        'then' => ['restrict' => 'material', 'allowed' => ['steel']]],
    ['name' => 'Cut out', 'when' => ['feature' => 'Pocket 1', 'suppressed' => false],
        'then' => ['restrict' => 'thickness', 'max' => 2]],
    ['name' => 'Off', 'enabled' => false, 'when' => ['always' => true], 'then' => ['restrict' => 'thickness', 'max' => 1]],
], $inputs);
check(Rules::check($rules, $inputs, ['material' => 'aluminium', 'thickness' => 6.0, 'lid' => false])
    === ['Heavy is steel: material: this choice is not available.'], 'a drive feeds a later condition');
check(Rules::check($rules, $inputs, ['material' => 'aluminium', 'thickness' => 6.0, 'lid' => true]) === [], 'not, all');
check(Rules::check($rules, $inputs, ['material' => 'steel', 'thickness' => 9.0, 'lid' => false]) === [], 'unknown feature and disabled rule skipped');

throws(fn () => Rules::validate([['name' => 'x', 'then' => ['drive' => 'thickness', 'value' => 2]]], $inputs), ManifestError::class, 'drive of a customer option refused');
throws(fn () => Rules::validate([['name' => 'x', 'when' => ['input' => 'lid', 'op' => '~', 'value' => 1], 'then' => ['restrict' => 'thickness', 'max' => 2]]], $inputs), ManifestError::class, 'unknown operator');
throws(fn () => Rules::validate([['name' => 'x', 'then' => ['restrict' => 'thickness', 'min' => 5, 'max' => 2]]], $inputs), ManifestError::class, 'restriction with minimum above maximum');
throws(fn () => Rules::validate([['name' => 'x', 'then' => ['restrict' => 'material', 'allowed' => ['gold']]]], $inputs), ManifestError::class, 'restriction to a row the list lacks');
throws(fn () => Rules::validate([['when' => ['always' => true], 'then' => ['restrict' => 'thickness', 'max' => 2]]], $inputs), ManifestError::class, 'rule without a name');

// Manifest + Configurator
$manifest = [
    'format' => 'cadrs-cpq-package', 'formatVersion' => 0,
    'product' => ['id' => 'table-basic', 'version' => 't.1'],
    'inputs' => [
        ['id' => 'length', 'label' => ['en' => 'Length', 'fi' => 'Pituus'], 'type' => 'value', 'kind' => 'length', 'default' => 1600, 'min' => 800, 'max' => 2400, 'step' => 100],
        ['id' => 'height', 'label' => 'Height', 'type' => 'value', 'kind' => 'length', 'default' => 740, 'allowed' => [720, 740, 900]],
        ['id' => 'top', 'type' => 'list', 'rows' => [['id' => 'oak'], ['id' => 'glass']]],
    ],
    'rules' => [
        ['name' => 'Glass up to 1800', 'when' => ['input' => 'top', 'op' => '=', 'value' => 'glass'], 'then' => ['restrict' => 'length', 'max' => 1800],
            'message' => ['en' => 'Glass tops are made up to 1800 mm.']],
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
check(!$r['ok'] && $r['messages'][0] === 'Length: 1650 mm is not in steps of 100 mm from 800 mm.', 'step check');
$r = $c->check(['length' => 3000]);
check(!$r['ok'] && $r['messages'][0] === 'Length: 3000 mm is above the maximum, 2400 mm.', 'limit check in CADrs words, English label');
$r = $c->check(['height' => 730]);
check(!$r['ok'] && $r['messages'][0] === 'Height: 730 mm is not one of the allowed values (720 mm, 740 mm, 900 mm).', 'allowed values');
$r = $c->check(['length' => 1700]);
check(!$r['ok'] && $r['messages'] === ['This combination has no model yet.'], 'missing pre-built model');
check(Configurator::key(['a', 'b', 'c'], ['a' => 1.5, 'b' => true, 'c' => 'x']) === '1.5_1_x', 'key formatting');

$bad = $manifest;
$bad['rules'][0]['when']['input'] = 'width';
throws(fn () => Manifest::fromArray($bad), ManifestError::class, 'rule on unknown input');
$bad = $manifest;
$bad['inputs'][0]['default'] = 3000;
throws(fn () => Manifest::fromArray($bad), ManifestError::class, 'default outside the limits');
$bad = $manifest;
unset($bad['inputs'][1]['kind']);
throws(fn () => Manifest::fromArray($bad), ManifestError::class, 'value input needs a CADrs kind');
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
