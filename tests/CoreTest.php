<?php
declare(strict_types=1);

use Cpq\Core\Bom;
use Cpq\Core\Configurator;
use Cpq\Core\Labels;
use Cpq\Core\Manifest;
use Cpq\Core\ManifestError;
use Cpq\Core\Money;
use Cpq\Core\Pdf;
use Cpq\Core\Pricing;
use Cpq\Core\I18n;
use Cpq\Core\Rules;
use Cpq\Core\ValueLimits;

// ValueLimits: CADrs's checks and messages
$l = new ValueLimits(3.0, 30.0);
$en = new I18n('en');
$fi = new I18n('fi');
check($en->msg($l->check(40.0, 'length')) === '40 mm is above the maximum, 30 mm', 'above the maximum, as CADrs says it');
check($fi->msg($l->check(40.5, 'length')) === '40,5 mm on yli maksimin 30 mm', 'the same in Finnish, with a decimal comma');
check($l->check(30.0 + 1e-12, 'length') === null, 'ends included, up to rounding');
check($en->msg((new ValueLimits(null, null, [3.0, 5.0]))->check(4.0, 'length')) === '4 mm is not one of the allowed values (3 mm, 5 mm)', 'allowed values');
check($en->msg((new ValueLimits(10.0, 5.0))->problem('angle')) === 'the minimum, 10 deg, is above the maximum, 5 deg', 'minimum above maximum');
check($en->msg((new ValueLimits(0.0, 10.0, [20.0]))->problem('number')) === 'an allowed value: 20 is above the maximum, 10', 'allowed value outside the range');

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
// CADrs's product.json (PR 29) as CADrs writes it, plus combinations and files.
$combo = fn ($key, $l, $h, $t) => ['key' => $key, 'values' => ['in-length' => $l, 'in-height' => $h, 'in-top' => $t]];
$manifest = [
    'format' => 'cadrs-product', 'version' => 1, 'name' => 'Table', 'generator' => 'CADrs 0.1.0',
    'document' => ['id' => 'doc-1', 'name' => 'Tables'], 'studio' => ['id' => 'table-basic', 'name' => 'Table'],
    'inputs' => [
        ['id' => 'in-length', 'name' => 'Length', 'type' => 'value', 'unit' => 'mm', 'default' => 1600.0, 'limits' => ['min' => 800, 'max' => 2400, 'allowed' => []], 'step' => 100],
        ['id' => 'in-height', 'name' => 'Height', 'type' => 'value', 'unit' => 'mm', 'default' => 740.0, 'limits' => ['min' => null, 'max' => null, 'allowed' => [720, 740, 900]]],
        ['id' => 'in-top', 'name' => 'Top', 'type' => 'list', 'options' => [['id' => 'r-oak', 'name' => 'Oak'], ['id' => 'r-glass', 'name' => 'Glass']], 'default' => 'r-oak'],
    ],
    'rules' => [
        ['name' => 'Glass up to 1800', 'when' => ['input' => 'in-top', 'op' => '=', 'value' => 'r-glass'], 'then' => ['restrict' => 'in-length', 'max' => 1800],
            'message' => ['en' => 'Glass tops are made up to 1800 mm.']],
    ],
    'combinations' => [$combo('c1', 1600, 740, 'r-oak'), $combo('c2', 1600, 740, 'r-glass'), $combo('c3', 2000, 740, 'r-oak'), $combo('c4', 1700, 740, 'r-oak')],
    'files' => [
        ['path' => 'combinations/c1/model.glb', 'size' => 3, 'sha256' => str_repeat('a', 64)],
        ['path' => 'combinations/c2/model.glb', 'size' => 3, 'sha256' => str_repeat('b', 64)],
        ['path' => 'combinations/c3/model.glb', 'size' => 3, 'sha256' => str_repeat('c', 64)],
        ['path' => 'model.cadrs', 'size' => 3, 'sha256' => str_repeat('d', 64)],
    ],
];
$m = Manifest::fromArray($manifest);
check($m->builtKeys() === ['c1', 'c2', 'c3'], 'built keys: combinations with a model file');
check($m->defaults() === ['in-length' => 1600.0, 'in-height' => 740.0, 'in-top' => 'r-oak'], 'defaults');
check($m->id() === 'table-basic' && strlen($m->version()) === 16, 'product id is the studio id, version a content hash');
check($m->explode('c1') === [], 'no exploded view');
$exploded = $manifest;
$exploded['explode'] = [
    ['parts' => ['f1.0'], 'order' => 0, 'direction' => [0, 1, 0], 'distance' => 0.1],
    ['parts' => ['f2.0'], 'order' => 1, 'rotate' => ['point' => [0, 0, 0], 'axis' => [0, 0, 1], 'angle' => 1.5]],
    ['parts' => ['f3.0'], 'direction' => [0, 1]],
    ['parts' => [], 'direction' => [0, 1, 0], 'distance' => 1],
];
$exploded['combinations'][1]['explode'] = [['parts' => ['f9.0'], 'direction' => [1, 0, 0], 'distance' => 0.2]];
$steps = Manifest::fromArray($exploded)->explode('c1');
check(count($steps) === 2 && $steps[0]['direction'] === [0.0, 1.0, 0.0] && $steps[1]['rotate']['angle'] === 1.5, 'explode steps kept, malformed ones dropped');
check(Manifest::fromArray($exploded)->explode('c2')[0]['parts'] === ['f9.0'], "a combination's own explode wins");
$fromBom = [['parts' => ['f3.0'], 'direction' => [0, 0, 1], 'distance' => 0.1]];
check(Manifest::fromArray($exploded)->explode('c1', $fromBom)[0]['parts'] === ['f3.0'], "bom.json's explode wins over the product's");
check(Manifest::fromArray($exploded)->explode('c2', $fromBom)[0]['parts'] === ['f9.0'], "product.json's combination explode wins over bom.json's");
check(count(Manifest::fromArray($exploded)->explode('c1', [])) === 2, "an empty bom.json explode keeps the product's");
check($m->floor('c1') === null, 'no floor plane');
$floored = $manifest;
$floored['floor'] = ['origin' => [0, 0, 0], 'normal' => [0, 0, 1], 'xAxis' => [1, 0, 0]];
$floored['combinations'][1]['floor'] = ['origin' => [0, 0.1, 0], 'normal' => [0, 1, 0], 'xAxis' => [0, 1, 0]];
check(Manifest::fromArray($floored)->floor('c1')['normal'] === [0.0, 0.0, 1.0], "the product's floor plane");
check(Manifest::fromArray($floored)->floor('c2') === null, 'a floor plane with parallel axes is dropped');
check(Manifest::fromArray($floored)->floor('c1', ['name' => 'cpq-floor-plane', 'origin' => [0, 0, 0], 'normal' => [1, 0, 0]])['xAxis'] === [0.0, 0.0, 1.0], 'a floor plane without an x axis gets one across its normal');
check(Manifest::fromArray($floored)->floor('c1', ['origin' => [0, 0, 0.5], 'normal' => [0, 1, 0], 'xAxis' => [1, 0, 0]])['origin'] === [0.0, 0.0, 0.5], "bom.json's floor plane wins over the product's");
$c = new Configurator($m);
$r = $c->check([]);
check($r['ok'] && $r['key'] === 'c1', 'default combination is ok');
$r = $c->check(['in-length' => '2000', 'in-top' => 'r-glass']);
check(!$r['ok'] && $r['messages'] === ['Glass tops are made up to 1800 mm.'], 'restrict rule message');
$r = $c->check(['in-length' => 1650]);
check(!$r['ok'] && $r['messages'][0] === 'Length: 1650 mm is not in steps of 100 mm from 800 mm.', 'step check');
$r = $c->check(['in-length' => 3000]);
check(!$r['ok'] && $r['messages'][0] === 'Length: 3000 mm is above the maximum, 2400 mm.', 'limit check in CADrs words, English label');
$r = $c->check(['in-height' => 730]);
check(!$r['ok'] && $r['messages'][0] === 'Height: 730 mm is not one of the allowed values (720 mm, 740 mm, 900 mm).', 'allowed values');
$r = $c->check(['in-length' => 1700]);
check(!$r['ok'] && $r['key'] === 'c4' && $r['messages'] === ['This combination has no model yet.'], 'combination without its model file');
$r = $c->check(['in-length' => 1800]);
check(!$r['ok'] && $r['key'] === null && $r['messages'] === ['This combination has no model yet.'], 'values with no combination');

$bad = $manifest;
$bad['rules'][0]['when']['input'] = 'in-width';
throws(fn () => Manifest::fromArray($bad), ManifestError::class, 'rule on unknown input');
$bad = $manifest;
$bad['inputs'][0]['default'] = 3000;
throws(fn () => Manifest::fromArray($bad), ManifestError::class, 'default outside the limits');
$bad = $manifest;
$bad['inputs'][1]['unit'] = 'cm';
throws(fn () => Manifest::fromArray($bad), ManifestError::class, 'a unit CADrs does not write');
$bad = $manifest;
$bad['combinations'][0]['values'] = ['in-length' => 1600];
throws(fn () => Manifest::fromArray($bad), ManifestError::class, 'combination without every input');
$bad = $manifest;
$bad['version'] = 2;
throws(fn () => Manifest::fromArray($bad), ManifestError::class, 'newer product.json version refused');
$bad = $manifest;
$bad['target'] = 'viewer';
throws(fn () => Manifest::fromArray($bad), ManifestError::class, "a full viewer's package refused");
$cpq = $manifest;
$cpq['target'] = 'cpq';
check(Manifest::fromArray($cpq)->product['id'] === Manifest::fromArray($manifest)->product['id'], "the CPQ's package, and one from before target, accepted");

// Bom: CADrs get_bom cells to pricing rows
$b = Bom::fromCadrs(['properties' => ['Part number' => 'TBL-1'], 'rows' => [
    ['quantity' => 4, 'cells' => ['Part number' => 'LEG-710', 'Price code for CPQ' => 'LEG', 'Area m²' => 0.1]],
    ['quantity' => 1, 'excluded' => true, 'cells' => ['Part number' => 'X']],
]]);
check($b['partNumber'] === 'TBL-1' && $b['bom'] === [['partNumber' => 'LEG-710', 'priceCode' => 'LEG', 'areaM2' => 0.1, 'quantity' => 4]], 'BOM cells by property label, excluded rows left out');
$b = Bom::fromCadrs(['rows' => [
    ['quantity' => 1, 'parts' => ['top'], 'cells' => ['Part number' => 'TOP-OAK-1800-900', 'Price code for CPQ' => 'OLD']],
    ['quantity' => 4, 'parts' => ['leg-1', 'leg-2'], 'cells' => ['Part number' => 'LEG-710']],
    ['quantity' => 1, 'cells' => ['Part number' => 'FRAME-1800']],
    ['quantity' => 1, 'parts' => ['screw'], 'cells' => ['Part number' => 'SCREW', 'Price code for CPQ' => 'FIX']],
    ['quantity' => 2, 'parts' => ['foot'], 'cells' => ['Part number' => 'FOOT']],
], 'parts' => [
    'top' => ['partNumber' => 'TOP-OAK-1800-900', 'properties' => ['Price code for CPQ' => 'TOP-OAK', 'Area m²' => ['value' => 1.62, 'unit' => 'm²']]],
    'leg-1' => ['partNumber' => 'LEG-710', 'properties' => ['Price code for CPQ' => '']],
    'leg-2' => ['partNumber' => 'LEG-710', 'properties' => ['Price code for CPQ' => 'LEG']],
    'frame' => ['partNumber' => 'FRAME-1800', 'properties' => ['Price code for CPQ' => 'FRAME']],
    'screw' => ['partNumber' => 'SCREW'],
]]);
check(array_map(fn ($r) => [$r['priceCode'] ?? null, $r['areaM2'] ?? null], $b['bom']) === [
    ['TOP-OAK', 1.62], ['LEG', null], ['FRAME', null], ['FIX', null], [null, null],
], 'price code and area from part properties, then row cells, then none (part number prices it)');
$b = Bom::fromCadrs(['rows' => [
    ['quantity' => 1, 'parts' => ['a'], 'cells' => ['Part number' => 'P-1']],
    ['quantity' => 1, 'parts' => ['b'], 'cells' => ['Part number' => 'P-2']],
    ['quantity' => 1, 'cells' => ['Part number' => 'P-3', 'Price code' => 'OLD-CELL']],
], 'parts' => [
    'a' => ['partNumber' => 'P-1', 'properties' => ['Price code' => 'OLD', 'Price code for CPQ' => 'NEW']],
    'b' => ['partNumber' => 'P-2', 'properties' => ['Price code' => 'OLD', 'Price code for CPQ' => '']],
]]);
check(array_map(fn ($r) => $r['priceCode'] ?? null, $b['bom']) === ['NEW', 'OLD', 'OLD-CELL'],
    'older packages\' "Price code" prices when "Price code for CPQ" is missing or empty');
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
$p = new Pricing(['RAIL' => ['amount' => 3000, 'unit' => 'm']]);
$q = $p->quote([['priceCode' => 'RAIL', 'quantity' => 2, 'lengthM' => 1.25]]);
// 2 × 1.25 m × 30.00
check($q['net'] === 7500 && $q['lines'][0]['factor'] === 2.5, 'per metre: length × quantity');
check(Bom::fromCadrs(['parts' => ['p1' => ['properties' => ['Length m' => '1.25']]], 'rows' => [['parts' => ['p1'], 'cells' => []]]])['bom'][0]['lengthM'] === '1.25', 'Length m read from the part');

// Money, PDF
check(Money::format(123456, 'EUR') === '1 234.56 EUR' && Money::format(1500, 'JPY') === '1 500 JPY' && Money::format(1234, 'KWD') === '1.234 KWD', 'minor units per currency');
$pdf = new Pdf();
check($pdf->wrap('Oak top, oiled and brushed', 70, 10) === ['Oak top, oiled', 'and brushed'] && count($pdf->wrap(str_repeat('x', 80), 100, 10)) > 1, 'wrap at spaces, cut long words');
check(abs($pdf->width('€ ä', 10) - (5.56 + 2.78 + 5.56)) < 0.01, 'widths of Windows-1252 characters');
$pdf->text(40, 40, 'Pöytä (oak) \\ 100 €');
$out = $pdf->output();
preg_match('/startxref\n(\d+)\n/', $out, $xm);
check(str_starts_with($out, '%PDF-1.4') && substr($out, (int) $xm[1], 4) === 'xref', 'PDF ends with a cross-reference table where startxref says');
preg_match_all('/^(\d{10}) 00000 n $/m', $out, $offsets);
check(array_map(fn ($o) => strtok(substr($out, (int) $o, 12), "\n"), $offsets[1]) === array_map(fn ($i) => ($i + 1) . ' 0 obj', array_keys($offsets[1])), 'every object at its listed offset');

// Quote edit: a line with the code of an unpriced item prices it; only unpriced items can stay listed
$stored = ['currency' => 'EUR', 'lines' => [], 'missing' => ['LEG', 'FRAME']];
$base = ['quantity' => 3, 'discount' => 0, 'validUntil' => '2030-01-01', 'customerName' => 'A', 'customerEmail' => 'a@example.com'];
$e = Cpq\Core\QuoteEdit::apply($base + ['missing' => ['LEG', 'FRAME', 'BASE'], 'lines' => [
    ['code' => 'LEG', 'label' => 'Leg', 'unit' => 'each', 'factor' => 4, 'unitAmount' => 2500, 'vatPercent' => 25.5],
    ['label' => 'Delivery', 'unit' => 'order', 'factor' => 1, 'unitAmount' => 5000, 'vatPercent' => 0],
]], $stored, '2026-12-13');
check($e['price']['missing'] === ['FRAME'] && $e['price']['net'] === 3 * 4 * 2500 + 5000 && $e['price']['vat'] === (int) round(30000 * 0.255), 'quote edit prices lines and keeps only unpriced items');
throws(fn () => Cpq\Core\QuoteEdit::apply(['lines' => [['label' => 'X', 'unit' => 'each', 'factor' => 1, 'unitAmount' => 100, 'vatPercent' => 0]], 'discount' => 301] + $base, $stored, '2026-12-13'),
    InvalidArgumentException::class, 'a discount above the subtotal is refused');
throws(fn () => Cpq\Core\QuoteEdit::apply($base + ['lines' => [['label' => 'X', 'unit' => 'each', 'factor' => 1, 'unitAmount' => 1.5, 'vatPercent' => 0]]], $stored, '2026-12-13'),
    InvalidArgumentException::class, 'a unit price must be whole minor units');

// Quote language
$fiText = new I18n('fi');
check(I18n::supported('fi-FI') === 'fi' && I18n::supported('sv') === 'en', 'quote language falls back to English');
check($fiText->money(123450, 'EUR') === '1 234,50 €' && $fiText->money(-500, 'SEK') === '-5,00 SEK' && (new I18n('en'))->money(123450, 'EUR') === '1 234.50 EUR', 'money per language');
check($fiText->date('2026-03-05') === '5.3.2026' && $fiText->number(25.5) === '25,5' && $fiText->vatId('FI12345678') === 'ALV-numero FI12345678', 'Finnish dates, numbers, VAT id');
