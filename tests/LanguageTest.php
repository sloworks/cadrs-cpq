<?php
declare(strict_types=1);

use Cpq\Core\I18n;

// Every language has a file with en.php's keys and placeholders, and every key the code uses is in en.php.
$placeholders = function (string $s): array {
    preg_match_all('/\{(\w+)\}/', $s, $m);
    $p = array_unique($m[1]);
    sort($p);
    return $p;
};
$en = I18n::messages('en');
foreach (I18n::LANGUAGES as $lang) {
    $file = __DIR__ . "/../src/Lang/$lang.php";
    check(is_file($file), "src/Lang/$lang.php exists");
    $other = require $file;
    check(array_diff_key($en, $other) === [], "$lang has every key of en: missing " . implode(', ', array_keys(array_diff_key($en, $other))));
    check(array_diff_key($other, $en) === [], "$lang has no key en lacks: " . implode(', ', array_keys(array_diff_key($other, $en))));
    foreach (array_intersect_key($other, $en) as $k => $v) {
        check($placeholders($v) === $placeholders($en[$k]), "$lang $k has the placeholders of en");
    }
}
$used = [];
foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator(__DIR__ . '/../src', FilesystemIterator::SKIP_DOTS)) as $f) {
    if (str_ends_with((string) $f, '.php') && !str_contains((string) $f, '/Lang/')) {
        preg_match_all("/(?:->t|->error|new (?:UserError|ManifestError|UploadError|Msg))\\('([A-Za-z.]+)'[,)]/", (string) file_get_contents((string) $f), $m);
        $used = array_merge($used, $m[1]);
    }
}
$unknown = array_diff(array_unique($used), array_keys($en));
check(count($used) > 100 && $unknown === [], 'every key the code names is in en.php: ' . implode(', ', $unknown));
check((new I18n('fi'))->t('handlerMissing', ['items' => 'A, B']) === ' Hinnoittelematta: A, B.', 'placeholders filled');
check(I18n::fromRequest(null, 'de-DE,de;q=0.9,fi;q=0.8', 'en') === 'fi' && I18n::fromRequest('sv', 'fi', 'en') === 'fi' && I18n::fromRequest(null, null, 'fi') === 'fi', 'language from ?lang=, then the header, then the default');
