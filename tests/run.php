<?php
declare(strict_types=1);

// Tiny test runner, no dependencies: php tests/run.php
require __DIR__ . '/../src/bootstrap.php';

$failures = 0;
$count = 0;
function check(bool $ok, string $what): void
{
    global $failures, $count;
    $count++;
    if (!$ok) {
        $failures++;
        echo "FAIL: $what\n";
    }
}
function throws(callable $fn, string $class, string $what): void
{
    try {
        $fn();
        check(false, "$what (no exception)");
    } catch (Throwable $e) {
        check($e instanceof $class, "$what (got " . get_class($e) . ': ' . $e->getMessage() . ')');
    }
}

foreach (glob(__DIR__ . '/*Test.php') as $file) {
    require $file;
}

echo "$count checks, $failures failed\n";
exit($failures > 0 ? 1 : 0);
